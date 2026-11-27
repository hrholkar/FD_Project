/**
 * LearnSmart HTTP Security Headers Middleware (Helmet)
 *
 * Provides defense-in-depth protection against common web vulnerabilities:
 * - Clickjacking (X-Frame-Options / frame-ancestors)
 * - MIME-sniffing attacks (X-Content-Type-Options: nosniff)
 * - Cross-site leaks (Referrer-Policy, Cross-Origin-Resource-Policy)
 * - Man-in-the-middle attacks (Strict-Transport-Security in production HTTPS)
 * - Content-Security-Policy (CSP): Custom-tailored for LearnSmart's educational
 *   architecture (supporting Chart.js, Marked, Google Fonts, FontAwesome, Unsplash).
 */

const helmet = require("helmet");

function createSecurityHeadersMiddleware(options = {}) {
  const isProduction = options.isProduction !== undefined
    ? options.isProduction
    : process.env.NODE_ENV === "production";

  const isReportOnly = options.reportOnly !== undefined
    ? options.reportOnly
    : process.env.CSP_REPORT_ONLY === "true";

  const disableCsp = options.disableCsp !== undefined
    ? options.disableCsp
    : process.env.CSP_DISABLED === "true";

  // Content-Security-Policy Directives
  const cspDirectives = {
    defaultSrc: ["'self'"],
    scriptSrc: [
      "'self'",
      "'unsafe-inline'", // Required for dynamic EJS analytics scripts & Chart.js instances
      "https://cdn.jsdelivr.net", // Chart.js, Marked
      "https://cdnjs.cloudflare.com", // Chart.js, html2canvas, jspdf
    ],
    scriptSrcAttr: ["'unsafe-inline'"], // Required for EJS inline button handlers (onclick)
    styleSrc: [
      "'self'",
      "'unsafe-inline'", // Required for component styling, CSS variables & dynamic headers
      "https://fonts.googleapis.com", // Google Fonts stylesheets
      "https://cdnjs.cloudflare.com", // FontAwesome stylesheets
    ],
    fontSrc: [
      "'self'",
      "https://fonts.gstatic.com", // Google Fonts woff2 assets
      "https://cdnjs.cloudflare.com", // FontAwesome webfonts
      "data:",
    ],
    imgSrc: [
      "'self'",
      "data:", // Inline SVG favicon and canvas exports
      "https://images.unsplash.com", // Hero banners and learning subject images
      "https://res.cloudinary.com", // Hero banners
      "https://img.freepik.com", // Auth illustrations
    ],
    frameSrc: ["'self'", "https://sameet-ai-updated.vercel.app"],
    connectSrc: ["'self'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
    frameAncestors: ["'self'"], // Restricts framing to same-origin
  };

  // Only upgrade insecure requests when deployed in production HTTPS;
  // In development and testing, explicitly disable so plain HTTP on localhost is not upgraded.
  if (isProduction) {
    cspDirectives.upgradeInsecureRequests = [];
  } else {
    cspDirectives.upgradeInsecureRequests = null;
  }

  return helmet({
    // Content-Security-Policy configuration
    contentSecurityPolicy: disableCsp
      ? false
      : {
          useDefaults: false,
          directives: cspDirectives,
          reportOnly: isReportOnly,
        },

    // Strict-Transport-Security (HSTS): Enabled in production HTTPS only;
    // Disabled in local dev/testing so http://localhost does not force HTTPS
    strictTransportSecurity: isProduction
      ? {
          maxAge: 15552000, // 180 days
          includeSubDomains: true,
          preload: false,
        }
      : false,

    // X-Frame-Options: Protect against Clickjacking attacks
    xFrameOptions: { action: "sameorigin" },

    // X-Content-Type-Options: Protect against MIME-sniffing
    xContentTypeOptions: true,

    // Referrer-Policy: Protect privacy on outbound navigation
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },

    // Cross-Origin-Resource-Policy: Allow same-origin and subresource delivery
    crossOriginResourcePolicy: { policy: "cross-origin" },

    // Cross-Origin-Embedder-Policy: Disabled to prevent blocking external CDN fonts & styles
    crossOriginEmbedderPolicy: false,

    // Cross-Origin-Opener-Policy
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },

    // DNS prefetch control
    dnsPrefetchControl: { allow: true },
  });
}

const defaultSecurityHeaders = createSecurityHeadersMiddleware();

module.exports = {
  createSecurityHeadersMiddleware,
  defaultSecurityHeaders,
};
