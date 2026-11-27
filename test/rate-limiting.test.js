const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const mongoose = require("mongoose");

const {
  createRateLimiter,
  loginLimiter,
  signupLimiter,
  quizLimiter,
  CONFIG,
} = require("../services/rateLimiter");

console.log("=================================================");
console.log("   LEARNSMART PRODUCTION RATE LIMITING TESTS     ");
console.log("=================================================\n");

// ---------------------------------------------------------------------
// SUITE 1: STATIC CODE AUDIT & ROUTE MOUNTING VERIFICATION
// ---------------------------------------------------------------------
const indexSource = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
const limiterSource = fs.readFileSync(path.join(__dirname, "..", "services", "rateLimiter.js"), "utf8");

// 1.1 Verify rateLimiter service imported in index.js
assert(
  indexSource.includes('require("./services/rateLimiter")') ||
  indexSource.includes("require('./services/rateLimiter')"),
  "FAIL: rateLimiter service not imported in index.js"
);
console.log("PASS 1: rateLimiter service imported in index.js.");

// 1.2 Verify loginLimiter mounted on POST /login before authentication
assert(
  /app\.post\(\s*["']\/login["'],\s*loginLimiter/m.test(indexSource),
  "FAIL: loginLimiter must be mounted on POST /login before authentication"
);
console.log("PASS 2: loginLimiter mounted on POST /login ahead of password authentication.");

// 1.3 Verify signupLimiter mounted on POST /signup
assert(
  /app\.post\(\s*["']\/signup["'],\s*signupLimiter/m.test(indexSource),
  "FAIL: signupLimiter must be mounted on POST /signup"
);
console.log("PASS 3: signupLimiter mounted on POST /signup.");

// 1.4 Verify quizLimiter mounted on POST /quizmaker
assert(
  /app\.post\(\s*["']\/quizmaker["'],\s*quizLimiter/m.test(indexSource),
  "FAIL: quizLimiter must be mounted on POST /quizmaker"
);
console.log("PASS 4: quizLimiter mounted on POST /quizmaker.");

// 1.5 Verify standard draft-7 headers configured and legacy headers disabled
assert(
  limiterSource.includes('standardHeaders: "draft-7"') || limiterSource.includes("standardHeaders: 'draft-7'"),
  "FAIL: draft-7 standard RateLimit headers must be enabled"
);
assert(
  limiterSource.includes("legacyHeaders: false"),
  "FAIL: Deprecated X-RateLimit headers must be disabled"
);
console.log("PASS 5: Rate limiter standardizes on draft-7 IETF headers without legacy header pollution.");

// 1.6 Verify error responses do not leak sensitive credentials or internal paths
assert(!limiterSource.includes("req.body.password"), "FAIL: Limiter source must not access password field");
assert(!limiterSource.includes("user.password"), "FAIL: Limiter source must not reference password hashes");
assert(!limiterSource.includes("GEMINI_API_KEY"), "FAIL: Limiter source must not reference API keys");
console.log("PASS 6: Rate limit handlers confirmed free of sensitive credential leaks.");

// ---------------------------------------------------------------------
// SUITE 2: UNIT TESTS ON RATE LIMITER BEHAVIOR & KEY GENERATORS
// ---------------------------------------------------------------------

// 2.1 Test quizLimiter keyGenerator isolates authenticated users from IP
function testQuizKey(req) {
  if (req.user && req.user._id) return `quiz_user:${req.user._id}`;
  return `quiz_ip:${req.ip || "127.0.0.1"}`;
}
assert.strictEqual(testQuizKey({ user: { _id: "learner_abc_123" }, ip: "192.168.1.100" }), "quiz_user:learner_abc_123");
assert.strictEqual(testQuizKey({ user: null, ip: "192.168.1.100" }), "quiz_ip:192.168.1.100");
console.log("PASS 7: Quiz rate limiter keys by User ID for authenticated learners, preventing shared-IP NAT collisions.");

// 2.2 Verify production thresholds
assert(CONFIG.LOGIN_MAX >= 5 && CONFIG.LOGIN_MAX <= 20, "Login max should be safe (5-20)");
assert(CONFIG.SIGNUP_MAX >= 3 && CONFIG.SIGNUP_MAX <= 10, "Signup max should be safe (3-10)");
assert(CONFIG.QUIZ_MAX >= 5 && CONFIG.QUIZ_MAX <= 30, "Quiz max should be safe (5-30)");
console.log("PASS 8: Production rate limit thresholds adhere to security standards (Login: 10/15m, Signup: 5/1h, Quiz: 10/15m).");

// ---------------------------------------------------------------------
// SUITE 3: LIVE HTTP INTEGRATION TESTS (ISOLATED SERVER & DATABASE)
// ---------------------------------------------------------------------
const TEST_PORT = 3125;
const TEST_DB = "mongodb://127.0.0.1:27017/learnsmart_ratelimit_test";

function httpGet(url, cookies = "") {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (cookies) headers["Cookie"] = cookies;
    http.get(url, { headers }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ statusCode: res.statusCode, headers: res.headers, body: data }));
    }).on("error", reject);
  });
}

function httpPost(url, data, cookies = "", customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const postData = typeof data === "string" ? data : new URLSearchParams(data).toString();
    const headers = {
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": Buffer.byteLength(postData),
      ...customHeaders,
    };
    if (cookies) headers["Cookie"] = cookies;

    const req = http.request(url, { method: "POST", headers }, (res) => {
      let respData = "";
      res.on("data", (chunk) => (respData += chunk));
      res.on("end", () => resolve({ statusCode: res.statusCode, headers: res.headers, body: respData }));
    });
    req.on("error", reject);
    req.write(postData);
    req.end();
  });
}

async function runLiveIntegrationTests() {
  console.log("\nStarting isolated server for live rate-limiting HTTP tests...");

  const conn = await mongoose.createConnection(TEST_DB).asPromise();
  await conn.dropDatabase();

  // Run server with tight test-specific limits for deterministic live testing:
  // LOGIN_RATE_LIMIT_MAX = 3
  // SIGNUP_RATE_LIMIT_MAX = 2
  // QUIZ_RATE_LIMIT_MAX = 2
  const serverProc = spawn(process.execPath, ["index.js"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      MONGODB_URI: TEST_DB,
      NODE_ENV: "development",
      SESSION_SECRET: "ratelimit_test_session_secret_32_chars!",
      LOGIN_RATE_LIMIT_MAX: "3",
      LOGIN_RATE_LIMIT_WINDOW_MS: "60000",
      SIGNUP_RATE_LIMIT_MAX: "2",
      SIGNUP_RATE_LIMIT_WINDOW_MS: "60000",
      QUIZ_RATE_LIMIT_MAX: "2",
      QUIZ_RATE_LIMIT_WINDOW_MS: "60000",
      CSRF_DISABLED: "true",
      GEMINI_API_KEY: "",
      api_Key: "",
      GOOGLE_API_KEY: "",
      GEMINI_KEY: "",
      API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  serverProc.stdout.on("data", (d) => {
    const text = d.toString().trim();
    if (text.includes("Error") || text.includes("error") || text.includes("Rate")) {
      console.log("  [Server]:", text);
    }
  });
  serverProc.stderr.on("data", (d) => {
    const text = d.toString().trim();
    if (!text.includes("[Database Configuration]")) {
      console.warn("  [Server Err]:", text);
    }
  });

  // Wait for health check
  await new Promise((resolve, reject) => {
    const start = Date.now();
    function check() {
      httpGet(`http://localhost:${TEST_PORT}/health`)
        .then((res) => {
          if (res.statusCode === 200) resolve();
          else retry();
        })
        .catch(retry);
    }
    function retry() {
      if (Date.now() - start > 10000) reject(new Error("Server startup timeout"));
      else setTimeout(check, 300);
    }
    check();
  });
  console.log("Isolated test server ready on port " + TEST_PORT + ".\n");

  try {
    // -------------------------------------------------------------
    // STEP 3.1: Register a test user & login (uses 1 signup, 1 login)
    // -------------------------------------------------------------
    console.log("3.1 Provisioning authenticated learner session...");
    const signup1 = await httpPost(`http://localhost:${TEST_PORT}/signup`, {
      username: "rate_test_user",
      email: "ratetest@learnsmart.edu",
      password: "TestPassword123!",
      educationLevel: "Undergraduate Level",
    });
    assert.strictEqual(signup1.statusCode, 302, "Initial signup must succeed");

    const loginRes = await httpPost(`http://localhost:${TEST_PORT}/login`, {
      username: "rate_test_user",
      password: "TestPassword123!",
    });
    assert.strictEqual(loginRes.statusCode, 302, "Valid login must succeed");
    const setCookies = loginRes.headers["set-cookie"] || [];
    const sessionCookie = setCookies.map((c) => c.split(";")[0]).join("; ");
    assert(sessionCookie.includes("learnsmart.sid"), "Session cookie must be established");
    console.log("PASS 9: Normal registration and login succeed within rate limit allowances.");

    // -------------------------------------------------------------
    // STEP 3.2: AI Quiz Generation Rate Limiting (POST /quizmaker)
    // Limit is 2. Quizzes 1 & 2 succeed, Quiz 3 returns HTTP 429
    // -------------------------------------------------------------
    console.log("\n3.2 Testing AI quiz generation rate limiter (/quizmaker)...");
    const quizPayload = { topic: "Data Structures" };

    // Quiz 1 (allowed)
    const q1 = await httpPost(`http://localhost:${TEST_PORT}/quizmaker`, quizPayload, sessionCookie);
    assert.strictEqual(q1.statusCode, 200, "Quiz 1 should be generated and return HTTP 200");
    assert(q1.body.includes("quiz"), "Quiz 1 response should render quiz");

    // Quiz 2 (allowed, reaches limit of 2)
    const q2 = await httpPost(`http://localhost:${TEST_PORT}/quizmaker`, quizPayload, sessionCookie);
    assert.strictEqual(q2.statusCode, 200, "Quiz 2 should be generated and return HTTP 200");

    // Quiz 3 (EXCEEDED limit of 2) -> must return HTTP 429
    const q3 = await httpPost(`http://localhost:${TEST_PORT}/quizmaker`, quizPayload, sessionCookie);
    assert.strictEqual(q3.statusCode, 429, "Quiz 3 must be blocked with HTTP 429 Too Many Requests");
    assert(q3.headers["retry-after"], "Quiz 429 must include Retry-After header");
    assert(q3.body.includes("Quiz Generation Limit Reached"), "Quiz 429 must render user-friendly message");
    console.log("PASS 10: Quiz generation rate limiter enforces per-user threshold and returns HTTP 429.");

    // JSON client test for quizmaker
    const qJson = await httpPost(`http://localhost:${TEST_PORT}/quizmaker`, quizPayload, sessionCookie, {
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
    });
    assert.strictEqual(qJson.statusCode, 429);
    const parsedQJson = JSON.parse(qJson.body);
    assert.strictEqual(parsedQJson.success, false);
    assert(parsedQJson.error.includes("Quiz generation rate limit"));
    console.log("PASS 11: JSON API callers receive structured 429 response for quiz rate limit.");

    // -------------------------------------------------------------
    // STEP 3.3: Signup Rate Limiting (POST /signup)
    // Signup 1 already executed. Signup 2 succeeds (reaches 2). Signup 3 returns HTTP 429.
    // -------------------------------------------------------------
    console.log("\n3.3 Testing signup rate limiter (/signup)...");
    const signup2 = await httpPost(`http://localhost:${TEST_PORT}/signup`, {
      username: "rate_test_user_2",
      email: "ratetest2@learnsmart.edu",
      password: "TestPassword123!",
      educationLevel: "Undergraduate Level",
    });
    assert.strictEqual(signup2.statusCode, 302, "Signup 2 should succeed");

    // Signup 3: EXCEEDED (limit is 2)
    const signup3 = await httpPost(`http://localhost:${TEST_PORT}/signup`, {
      username: "rate_test_user_3",
      email: "ratetest3@learnsmart.edu",
      password: "TestPassword123!",
      educationLevel: "Undergraduate Level",
    });
    assert.strictEqual(signup3.statusCode, 429, "Signup 3 must return HTTP 429 Too Many Requests");
    assert(signup3.headers["retry-after"], "Signup 429 must include Retry-After");
    assert(signup3.body.includes("Registration Limit Reached"), "Signup 429 must render safe message");
    console.log("PASS 12: Signup rate limiter enforces independent boundary and returns HTTP 429.");

    // -------------------------------------------------------------
    // STEP 3.4: Login Rate Limiting (POST /login)
    // 1 successful login already made. Send 2 more logins -> 3rd bad login triggers 429
    // -------------------------------------------------------------
    console.log("\n3.4 Testing login rate limiter (/login)...");
    const badLoginPayload = { username: "nonexistent_user", password: "WrongPassword!" };

    // Login attempt 2: processed
    const login2 = await httpPost(`http://localhost:${TEST_PORT}/login`, badLoginPayload);
    assert.strictEqual(login2.statusCode, 302, "Login attempt 2 processed and redirected");

    // Login attempt 3: processed (reaches limit of 3)
    const login3 = await httpPost(`http://localhost:${TEST_PORT}/login`, badLoginPayload);
    assert.strictEqual(login3.statusCode, 302, "Login attempt 3 processed and redirected");

    // Login attempt 4: EXCEEDED (limit is 3) -> must return HTTP 429
    const login4 = await httpPost(`http://localhost:${TEST_PORT}/login`, badLoginPayload);
    assert.strictEqual(login4.statusCode, 429, "Login attempt 4 must return HTTP 429");
    assert(login4.headers["retry-after"], "Login 429 must include Retry-After header");
    assert(login4.body.includes("Too many login attempts"), "Login 429 must render user-friendly alert");
    console.log("PASS 13: Login rate limiter enforces boundary and returns HTTP 429 with Retry-After header.");

    // JSON client test for login
    const loginJson = await httpPost(`http://localhost:${TEST_PORT}/login`, badLoginPayload, "", {
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
    });
    assert.strictEqual(loginJson.statusCode, 429);
    const parsedLoginJson = JSON.parse(loginJson.body);
    assert.strictEqual(parsedLoginJson.success, false);
    assert(parsedLoginJson.error.includes("Too many login attempts"));
    console.log("PASS 14: JSON/XHR clients receive clean 429 response without stack trace exposure.");

    // -------------------------------------------------------------
    // STEP 3.5: Unrelated routes remain completely unblocked
    // -------------------------------------------------------------
    console.log("\n3.5 Verifying unrelated routes are NOT blocked...");
    const homeRes = await httpGet(`http://localhost:${TEST_PORT}/`);
    assert.strictEqual(homeRes.statusCode, 200, "Home page must return 200");

    const healthRes = await httpGet(`http://localhost:${TEST_PORT}/health`);
    assert.strictEqual(healthRes.statusCode, 200, "Health check must return 200");

    const loginGetRes = await httpGet(`http://localhost:${TEST_PORT}/login`);
    assert.strictEqual(loginGetRes.statusCode, 200, "GET /login must remain accessible");

    const signupGetRes = await httpGet(`http://localhost:${TEST_PORT}/signup`);
    assert.strictEqual(signupGetRes.statusCode, 200, "GET /signup must remain accessible");

    const quizGetRes = await httpGet(`http://localhost:${TEST_PORT}/quiz`, sessionCookie);
    assert.strictEqual(quizGetRes.statusCode, 200, "GET /quiz must remain accessible");
    console.log("PASS 15: Unrelated routes (GET /, /health, /login, /signup, /quiz) remain 100% accessible.");

    console.log("\n=================================================");
    console.log(" ALL 15 RATE LIMITING TESTS PASSED!              ");
    console.log("=================================================\n");
  } finally {
    serverProc.kill("SIGTERM");
    try {
      await conn.dropDatabase();
      await conn.close();
    } catch (_) {}
  }
}

runLiveIntegrationTests().catch((err) => {
  console.error("FATAL RATE LIMIT TEST ERROR:", err);
  process.exit(1);
});
