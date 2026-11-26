/**
 * LearnSmart Production Rate Limiting Service
 * 
 * Implements dedicated, production-appropriate rate limiters for sensitive endpoints:
 * 1. Login: Protects against credential stuffing and brute-force password guessing.
 * 2. Signup: Prevents automated bot registrations and database resource exhaustion.
 * 3. AI Quiz Generation: Protects external Gemini API quotas and server generation resources.
 * 
 * Production Considerations & Multi-Instance Architecture:
 * - Default store: In-Memory (MemoryStore). In single-process deployments (standard PM2,
 *   Docker container, single PaaS dyno), MemoryStore delivers high throughput with zero latency
 *   and zero database load.
 * - Multi-Instance Scaling Boundary: If the application scales horizontally to multiple Node.js
 *   processes or clustered instances, MemoryStore maintains independent counters per process.
 *   For multi-instance deployments, configure a distributed shared store (e.g. Redis via
 *   'rate-limit-redis' or a MongoDB store) by passing a custom store to createRateLimiter.
 */

const { rateLimit } = require("express-rate-limit");

// Environment-configurable thresholds (with secure production defaults)
const LOGIN_WINDOW_MS = parseInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000; // 15 minutes
const LOGIN_MAX = parseInt(process.env.LOGIN_RATE_LIMIT_MAX, 10) || 10; // 10 attempts per 15 min

const SIGNUP_WINDOW_MS = parseInt(process.env.SIGNUP_RATE_LIMIT_WINDOW_MS, 10) || 60 * 60 * 1000; // 1 hour
const SIGNUP_MAX = parseInt(process.env.SIGNUP_RATE_LIMIT_MAX, 10) || 5; // 5 accounts per hour

const QUIZ_WINDOW_MS = parseInt(process.env.QUIZ_RATE_LIMIT_WINDOW_MS, 10) || 15 * 60 * 1000; // 15 minutes
const QUIZ_MAX = parseInt(process.env.QUIZ_RATE_LIMIT_MAX, 10) || 10; // 10 quizzes per 15 min

/**
 * Factory to create a rate limiter with standard LearnSmart headers and options
 */
function createRateLimiter(options = {}) {
  // Allow disabling globally if explicitly set in environment for specific non-rate-limit tests
  if (process.env.RATE_LIMIT_DISABLED === "true") {
    return (req, res, next) => next();
  }

  const {
    windowMs = 15 * 60 * 1000,
    max = 10,
    message = "Too many requests. Please try again later.",
    keyGenerator,
    handler,
    store,
    skip,
  } = options;

  const rateLimitConfig = {
    windowMs,
    limit: max,
    standardHeaders: "draft-7", // RateLimit-* headers
    legacyHeaders: false, // Disable X-RateLimit-* headers
    store,
    validate: {
      trustProxy: false, // Express handles trust proxy via app.set('trust proxy', 1)
      xForwardedForHeader: false,
      keyGeneratorIpFallback: false,
    },
    skip: skip || (() => false),
    handler: handler || ((req, res, next, opts) => {
      const retryAfterSec = Math.ceil(opts.windowMs / 1000);
      res.setHeader("Retry-After", retryAfterSec);

      if (req.xhr || req.headers.accept?.includes("json") || req.path.startsWith("/api/")) {
        return res.status(429).json({
          success: false,
          error: message,
          retryAfterSeconds: retryAfterSec,
        });
      }

      return res.status(429).render("error.ejs", {
        title: "Rate Limit Exceeded",
        message,
        statusCode: 429,
      });
    }),
  };

  // Only assign custom keyGenerator when explicitly provided to let express-rate-limit use default ipKeyGenerator
  if (typeof keyGenerator === "function") {
    rateLimitConfig.keyGenerator = keyGenerator;
  }

  return rateLimit(rateLimitConfig);
}

/**
 * 1. Login Rate Limiter
 * Targets: POST /login
 * Purpose: Defends against brute-force password guessing and credential stuffing.
 * Returns: Branded login page with clear error alert when exceeded.
 */
const loginLimiter = createRateLimiter({
  windowMs: LOGIN_WINDOW_MS,
  max: LOGIN_MAX,
  message: "Too many login attempts from this connection. For your security, please wait 15 minutes before trying again.",
  handler: (req, res, next, options) => {
    const retryAfterSec = Math.ceil(options.windowMs / 1000);
    res.setHeader("Retry-After", retryAfterSec);

    if (req.xhr || req.headers.accept?.includes("json") || req.path.startsWith("/api/")) {
      return res.status(429).json({
        success: false,
        error: "Too many login attempts. For security reasons, please try again in 15 minutes.",
        retryAfterSeconds: retryAfterSec,
      });
    }

    return res.status(429).render("../views/users/login.ejs", {
      error: "Too many login attempts from this connection. For your security, please wait 15 minutes before trying again.",
    });
  },
});

/**
 * 2. Signup Rate Limiter
 * Targets: POST /signup
 * Purpose: Prevents automated registration spam, bot abuse, and database flooding.
 * Returns: Clean LearnSmart error page with 429 status code.
 */
const signupLimiter = createRateLimiter({
  windowMs: SIGNUP_WINDOW_MS,
  max: SIGNUP_MAX,
  message: "Too many accounts created from this connection recently. Please wait an hour before attempting to register another account.",
  handler: (req, res, next, options) => {
    const retryAfterSec = Math.ceil(options.windowMs / 1000);
    res.setHeader("Retry-After", retryAfterSec);

    if (req.xhr || req.headers.accept?.includes("json") || req.path.startsWith("/api/")) {
      return res.status(429).json({
        success: false,
        error: "Too many accounts created from this IP address. Please try again later.",
        retryAfterSeconds: retryAfterSec,
      });
    }

    return res.status(429).render("error.ejs", {
      title: "Registration Limit Reached",
      message: "Too many accounts have been created from your connection recently. Please wait an hour before attempting to register another account.",
      statusCode: 429,
    });
  },
});

/**
 * 3. AI Quiz Generation Rate Limiter
 * Targets: POST /quizmaker
 * Purpose: Protects external Gemini API quotas, prevents cost escalation, and guards server resources.
 * Strategy: Keys by authenticated User ID (req.user._id) to prevent shared-IP NAT collisions
 * in institutional environments (e.g. computer labs or classrooms sharing one public IP).
 * Falls back to IP for unauthenticated requests.
 */
const quizLimiter = createRateLimiter({
  windowMs: QUIZ_WINDOW_MS,
  max: QUIZ_MAX,
  keyGenerator: (req) => {
    if (req.user && req.user._id) {
      return `quiz_user:${req.user._id}`;
    }
    return `quiz_ip:${req.ip || req.socket?.remoteAddress || "127.0.0.1"}`;
  },
  message: "You have generated several quizzes recently. To protect learning resources and API availability, please wait a few minutes before generating another quiz.",
  handler: (req, res, next, options) => {
    const retryAfterSec = Math.ceil(options.windowMs / 1000);
    res.setHeader("Retry-After", retryAfterSec);

    if (req.xhr || req.headers.accept?.includes("json") || req.path.startsWith("/api/")) {
      return res.status(429).json({
        success: false,
        error: "Quiz generation rate limit exceeded. Please wait a few minutes before trying again.",
        retryAfterSeconds: retryAfterSec,
      });
    }

    return res.status(429).render("error.ejs", {
      title: "Quiz Generation Limit Reached",
      message: "You have generated several quizzes in a short period. To protect API availability and platform resources, please wait a few minutes before generating another quiz.",
      statusCode: 429,
    });
  },
});

module.exports = {
  createRateLimiter,
  loginLimiter,
  signupLimiter,
  quizLimiter,
  CONFIG: {
    LOGIN_WINDOW_MS,
    LOGIN_MAX,
    SIGNUP_WINDOW_MS,
    SIGNUP_MAX,
    QUIZ_WINDOW_MS,
    QUIZ_MAX,
  },
};
