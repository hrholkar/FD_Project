/**
 * LearnSmart Session-Bound CSRF Protection Middleware
 * 
 * Implements the OWASP Synchronizer Token Pattern (STP):
 * - Tokens are cryptographically generated (32 bytes = 64 hex characters)
 * - Cryptographically bound to the authenticated Express session (req.session.csrfToken)
 * - Validated using timing-safe comparison (crypto.timingSafeEqual)
 * - Protects all state-changing HTTP methods (POST, PUT, PATCH, DELETE)
 * - Safe methods (GET, HEAD, OPTIONS) are exempt from validation
 * - Supports token extraction from request body (_csrf) and headers (X-CSRF-Token, CSRF-Token)
 * - Provides token rotation on authentication state changes to prevent fixation attacks
 * - Tokens are never accepted via query strings / URLs, and never logged
 */

const crypto = require("crypto");

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const CSRF_HEADER_NAMES = [
  "x-csrf-token",
  "csrf-token",
  "x-xsrf-token",
  "xsrf-token",
];

function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

function extractToken(req) {
  // 1. Check parsed request body (_csrf field)
  if (req.body && typeof req.body === "object" && typeof req.body._csrf === "string") {
    const token = req.body._csrf.trim();
    if (token.length > 0) return token;
  }

  // 2. Check standard headers (X-CSRF-Token, etc.)
  for (const headerName of CSRF_HEADER_NAMES) {
    const val = req.headers[headerName];
    if (typeof val === "string") {
      const token = val.trim();
      if (token.length > 0) return token;
    }
  }

  return null;
}

function isValidToken(candidate, expected) {
  if (!candidate || !expected) return false;
  if (typeof candidate !== "string" || typeof expected !== "string") return false;

  const candidateBuf = Buffer.from(candidate);
  const expectedBuf = Buffer.from(expected);

  if (candidateBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(candidateBuf, expectedBuf);
}

function rotateCsrfToken(req) {
  if (req.session) {
    req.session.csrfToken = generateToken();
    return req.session.csrfToken;
  }
  return null;
}

function createCsrfMiddleware(options = {}) {
  const isProduction = options.isProduction !== undefined
    ? options.isProduction
    : process.env.NODE_ENV === "production";

  return function csrfProtection(req, res, next) {
    // Diagnostic switch for isolated tests if explicitly configured.
    // Strictly prohibited in production: test bypass is only active when !isProduction.
    const isTestBypass = !isProduction && (process.env.CSRF_DISABLED === "true" || options.disabled === true);
    if (isTestBypass) {
      if (req.session && !req.session.csrfToken) {
        req.session.csrfToken = generateToken();
      }
      res.locals.csrfToken = req.session ? req.session.csrfToken : "";
      req.csrfToken = () => res.locals.csrfToken;
      return next();
    }

    if (!req.session) {
      return res.status(500).json({
        success: false,
        error: "Session middleware must be initialized before CSRF protection.",
      });
    }

    // Ensure session has an active CSRF token
    if (!req.session.csrfToken) {
      req.session.csrfToken = generateToken();
    }

    const sessionToken = req.session.csrfToken;

    // Attach token accessor to req and view locals
    req.csrfToken = () => req.session.csrfToken;
    res.locals.csrfToken = sessionToken;

    // Set non-HttpOnly cookie for SPA / AJAX client convenience
    res.cookie("XSRF-TOKEN", sessionToken, {
      httpOnly: false,
      secure: isProduction,
      sameSite: isProduction ? "strict" : "lax",
      path: "/",
    });

    // Safe methods (GET, HEAD, OPTIONS) do not alter server state
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      return next();
    }

    // Validate state-changing methods (POST, PUT, PATCH, DELETE)
    const candidateToken = extractToken(req);

    if (!candidateToken || !isValidToken(candidateToken, sessionToken)) {
      const isJsonExpected =
        req.xhr ||
        req.headers?.accept?.includes("json") ||
        (typeof req.path === "string" && req.path.startsWith("/api/"));

      if (isJsonExpected) {
        return res.status(403).json({
          success: false,
          error: "Invalid or missing CSRF token.",
        });
      }

      return res.status(403).render("error.ejs", {
        title: "Forbidden (CSRF Protection)",
        message: "Your submission could not be verified due to an invalid or missing security token. Please refresh the page and try again.",
        statusCode: 403,
      });
    }

    next();
  };
}

const defaultCsrfProtection = createCsrfMiddleware();

module.exports = {
  csrfProtection: defaultCsrfProtection,
  createCsrfMiddleware,
  rotateCsrfToken,
  generateToken,
  isValidToken,
  extractToken,
};
