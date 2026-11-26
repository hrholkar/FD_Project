const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const mongoose = require("mongoose");
const passportLocalMongoose = require("passport-local-mongoose");

const {
  csrfProtection,
  createCsrfMiddleware,
  rotateCsrfToken,
  generateToken,
  isValidToken,
  extractToken,
} = require("../services/csrfProtection");

console.log("=================================================");
console.log("   LEARNSMART CSRF PROTECTION UNIT & E2E TESTS   ");
console.log("=================================================\n");

// ---------------------------------------------------------------------
// SUITE 1: STATIC CODE AUDIT & MIDDLEWARE PLACEMENT
// ---------------------------------------------------------------------
const indexSource = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
const csrfSource = fs.readFileSync(path.join(__dirname, "..", "services", "csrfProtection.js"), "utf8");

// 1.1 Verify csrfProtection service imported and mounted in index.js
assert(
  indexSource.includes('require("./services/csrfProtection")') ||
  indexSource.includes("require('./services/csrfProtection')"),
  "FAIL: csrfProtection service must be imported in index.js"
);
assert(
  indexSource.includes("app.use(csrfProtection)"),
  "FAIL: csrfProtection must be mounted via app.use in index.js"
);
console.log("PASS 1: csrfProtection service imported and mounted via app.use(csrfProtection).");

// 1.2 Verify pipeline ordering: mounted after session and passport, before routes
const sessionIdx = indexSource.indexOf("app.use(session(");
const csrfIdx = indexSource.indexOf("app.use(csrfProtection)");
const routeIdx = indexSource.search(/app\.post\(\s*["']\/login["']/);
assert(
  sessionIdx !== -1 && csrfIdx !== -1 && sessionIdx < csrfIdx,
  "FAIL: csrfProtection must be mounted AFTER express-session middleware"
);
assert(
  routeIdx !== -1 && csrfIdx < routeIdx,
  "FAIL: csrfProtection must be mounted BEFORE state-changing routes"
);
console.log("PASS 2: Middleware ordering verified: session -> passport -> csrfProtection -> routes.");

// 1.3 Verify timing-safe comparison used
assert(
  csrfSource.includes("crypto.timingSafeEqual"),
  "FAIL: csrfProtection must use crypto.timingSafeEqual for constant-time token comparison"
);
console.log("PASS 3: Timing-safe token comparison (crypto.timingSafeEqual) verified.");

// 1.4 Verify token extraction does not allow query parameter exposure
assert(
  !csrfSource.includes("req.query._csrf") && !csrfSource.includes("req.query.csrf"),
  "FAIL: CSRF token must NOT be accepted via query parameters/URLs"
);
console.log("PASS 4: Query parameter / URL token exposure strictly prevented.");

// ---------------------------------------------------------------------
// SUITE 2: CRYPTOGRAPHIC LOGIC & TOKEN EXTRACTION UNIT TESTS
// ---------------------------------------------------------------------

// 2.1 Unpredictable token generation
const t1 = generateToken();
const t2 = generateToken();
assert.strictEqual(typeof t1, "string");
assert.strictEqual(t1.length, 64, "Token must be 64-character hex string (32 bytes)");
assert.notStrictEqual(t1, t2, "Tokens must be cryptographically random and unique");
console.log("PASS 5: Cryptographically random 32-byte (64 hex character) tokens verified.");

// 2.2 Token validation logic
assert.strictEqual(isValidToken(t1, t1), true, "Identical tokens must match");
assert.strictEqual(isValidToken(t1, t2), false, "Mismatched tokens must fail");
assert.strictEqual(isValidToken(t1, ""), false, "Empty candidate must fail");
assert.strictEqual(isValidToken("", t1), false, "Empty session token must fail");
assert.strictEqual(isValidToken(null, t1), false, "Null token must fail");
assert.strictEqual(isValidToken(t1.slice(0, 32), t1), false, "Unequal length tokens must safely return false");
console.log("PASS 6: Token validation handles matches, mismatches, nulls, and unequal lengths securely.");

// 2.3 Token extraction from body and multiple header variants
assert.strictEqual(extractToken({ body: { _csrf: t1 }, headers: {} }), t1);
assert.strictEqual(extractToken({ body: {}, headers: { "x-csrf-token": t1 } }), t1);
assert.strictEqual(extractToken({ body: {}, headers: { "csrf-token": t1 } }), t1);
assert.strictEqual(extractToken({ body: {}, headers: { "xsrf-token": t1 } }), t1);
assert.strictEqual(extractToken({ body: {}, headers: {} }), null);
console.log("PASS 7: Token extraction from body (_csrf) and headers (x-csrf-token, csrf-token) verified.");

// 2.4 Verify production mode strictly prevents CSRF_DISABLED bypass
const prodCsrf = createCsrfMiddleware({ isProduction: true, disabled: true });
let nextCalled = false;
let statusSet = null;
const mockReq = { method: "POST", path: "/submit", session: { csrfToken: t1 }, body: {}, headers: {} };
const mockRes = {
  cookie: () => {},
  status: (code) => {
    statusSet = code;
    return {
      json: () => {},
      render: () => {},
    };
  },
  locals: {},
};
prodCsrf(mockReq, mockRes, () => { nextCalled = true; });
assert.strictEqual(nextCalled, false, "Production mode must NOT allow test bypass");
assert.strictEqual(statusSet, 403, "Production mode must enforce 403 on missing CSRF token even with disabled:true");
console.log("PASS 8: Production mode strictly prohibits CSRF bypass even if bypass flags are configured.");

// ---------------------------------------------------------------------
// SUITE 3: LIVE HTTP INTEGRATION TESTS (ISOLATED SERVER & DATABASE)
// ---------------------------------------------------------------------
const TEST_PORT = 3135;
const TEST_DB = "mongodb://127.0.0.1:27017/learnsmart_csrf_test";

function httpRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ statusCode: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function httpGet(url, cookies = "") {
  const headers = {};
  if (cookies) headers["Cookie"] = cookies;
  return httpRequest(url, { method: "GET", headers });
}

function httpPost(url, data, cookies = "", customHeaders = {}) {
  const postData = typeof data === "string" ? data : new URLSearchParams(data).toString();
  const headers = {
    "Content-Type": "application/x-www-form-urlencoded",
    "Content-Length": Buffer.byteLength(postData),
    ...customHeaders,
  };
  if (cookies) headers["Cookie"] = cookies;
  return httpRequest(url, { method: "POST", headers, body: postData });
}

function httpJson(url, method, data, cookies = "", customHeaders = {}) {
  const postData = JSON.stringify(data);
  const headers = {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(postData),
    "Accept": "application/json",
    ...customHeaders,
  };
  if (cookies) headers["Cookie"] = cookies;
  return httpRequest(url, { method, headers, body: postData });
}

async function runLiveIntegrationTests() {
  console.log("\nStarting isolated test server for live CSRF verification...");

  const conn = await mongoose.createConnection(TEST_DB).asPromise();
  await conn.dropDatabase();

  const userSchema = new mongoose.Schema({
    username: String,
    email: String,
    educationLevel: String,
    isAdmin: Boolean,
    quizzes: Array,
    notes: Array,
    todos: Array,
  });
  userSchema.plugin(passportLocalMongoose);
  const AuthUser = conn.model("User", userSchema, "users");

  await AuthUser.register(new AuthUser({ username: "student_csrf", email: "student_csrf@test.edu", isAdmin: false }), "Student123!");
  await AuthUser.register(new AuthUser({ username: "admin_csrf", email: "admin_csrf@test.edu", isAdmin: true }), "Admin123!");

  const serverProc = spawn(process.execPath, ["index.js"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      MONGODB_URI: TEST_DB,
      ATLAS_URL: "",
      NODE_ENV: "development",
      SESSION_SECRET: "csrf_test_session_secret_at_least_32_chars!",
      CSRF_DISABLED: "false",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let serverStarted = false;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const res = await httpGet(`http://127.0.0.1:${TEST_PORT}/health`);
      if (res.statusCode === 200) {
        serverStarted = true;
        break;
      }
    } catch {}
  }
  assert(serverStarted, "FAIL: Test server failed to launch");
  console.log(`PASS 9: Isolated test server running on port ${TEST_PORT} with CSRF protection enforcing.`);

  try {
    // 3.1 Read-only GET requests remain functional without CSRF token
    const healthRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/health`);
    assert.strictEqual(healthRes.statusCode, 200);

    const loginPage = await httpGet(`http://127.0.0.1:${TEST_PORT}/login`);
    assert.strictEqual(loginPage.statusCode, 200);
    assert(loginPage.body.includes('name="_csrf"'), "FAIL: Login page must include hidden _csrf field");

    const rootPage = await httpGet(`http://127.0.0.1:${TEST_PORT}/`);
    assert.strictEqual(rootPage.statusCode, 200);

    const staticCss = await httpGet(`http://127.0.0.1:${TEST_PORT}/css/learnsmart-theme.css`);
    assert.strictEqual(staticCss.statusCode, 200);
    console.log("PASS 10: Read-only GET endpoints (/health, /login, /, static assets) remain 100% accessible.");

    // 3.2 Obtain CSRF token via GET /api/csrf-token
    const tokenRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/api/csrf-token`);
    assert.strictEqual(tokenRes.statusCode, 200);
    const tokenBody = JSON.parse(tokenRes.body);
    assert(tokenBody.success && tokenBody.csrfToken, "FAIL: /api/csrf-token must return csrfToken");
    const sessionCookie = (tokenRes.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");
    assert(sessionCookie.includes("learnsmart.sid"), "FAIL: Session cookie must be issued");
    const validToken = tokenBody.csrfToken;
    console.log("PASS 11: GET /api/csrf-token endpoint returns valid session-bound token and session cookie.");

    // 3.3 Missing CSRF token is rejected (HTTP 403)
    const missingRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/login`, {
      username: "student_csrf",
      password: "Student123!",
    }, sessionCookie);
    assert.strictEqual(missingRes.statusCode, 403, "FAIL: Missing CSRF token must return 403 Forbidden");
    console.log("PASS 12: State-changing POST without CSRF token is rejected with HTTP 403.");

    // 3.4 Invalid CSRF token is rejected (HTTP 403)
    const invalidRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/login`, {
      username: "student_csrf",
      password: "Student123!",
      _csrf: "invalid_tampered_csrf_token_000000000000000000000000000000000000",
    }, sessionCookie);
    assert.strictEqual(invalidRes.statusCode, 403, "FAIL: Tampered CSRF token must return 403 Forbidden");
    console.log("PASS 13: State-changing POST with invalid/tampered token is rejected with HTTP 403.");

    // 3.5 Token from another session is rejected (HTTP 403)
    const tokenRes2 = await httpGet(`http://127.0.0.1:${TEST_PORT}/api/csrf-token`);
    const sessionCookie2 = (tokenRes2.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");
    const foreignToken = JSON.parse(tokenRes2.body).csrfToken;

    // Use Session 1 cookie with Session 2 token
    const foreignRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/login`, {
      username: "student_csrf",
      password: "Student123!",
      _csrf: foreignToken,
    }, sessionCookie);
    assert.strictEqual(foreignRes.statusCode, 403, "FAIL: Token from another session must be rejected");
    console.log("PASS 14: Cross-session CSRF token injection is strictly rejected with HTTP 403.");

    // 3.6 Valid CSRF token permits state-changing request (Login)
    const validLoginRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/login`, {
      username: "student_csrf",
      password: "Student123!",
      _csrf: validToken,
    }, sessionCookie);
    assert.strictEqual(validLoginRes.statusCode, 302, "FAIL: Valid CSRF token must permit login");
    assert.strictEqual(validLoginRes.headers["location"], "/dashboard");
    const authCookies = (validLoginRes.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");
    const studentAuthCookie = authCookies || sessionCookie;
    console.log("PASS 15: Valid CSRF token permits student authentication (/login -> 302 to /dashboard).");

    // 3.7 Valid CSRF token permits Signup
    const tokenSignupRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/api/csrf-token`);
    const signupToken = JSON.parse(tokenSignupRes.body).csrfToken;
    const signupCookie = (tokenSignupRes.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");

    const validSignupRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/signup`, {
      username: "new_csrf_user",
      email: "new_csrf@test.edu",
      password: "NewPassword123!",
      educationLevel: "Undergraduate Level",
      _csrf: signupToken,
    }, signupCookie);
    assert.strictEqual(validSignupRes.statusCode, 302, "FAIL: Valid CSRF token must permit signup");
    assert.strictEqual(validSignupRes.headers["location"], "/login");
    console.log("PASS 16: Valid CSRF token permits registration (/signup -> 302 to /login).");

    // 3.8 Quiz Generation with CSRF token
    const studentTokenRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/api/csrf-token`, studentAuthCookie);
    const studentToken = JSON.parse(studentTokenRes.body).csrfToken;

    const quizGenRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/quizmaker`, {
      topic: "C++",
      difficulty: "easy",
      _csrf: studentToken,
    }, studentAuthCookie);
    assert.strictEqual(quizGenRes.statusCode, 200, "FAIL: Valid token must permit quiz generation");
    assert(quizGenRes.body.includes('name="_csrf"'), "FAIL: Rendered quiz must include hidden _csrf field");
    console.log("PASS 17: Quiz generation (/quizmaker) succeeds with CSRF token and renders hidden token in form.");

    // 3.9 Admin REST API with X-CSRF-Token header (/api/students)
    // First, login as administrator
    const adminTokenRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/api/csrf-token`);
    const adminToken = JSON.parse(adminTokenRes.body).csrfToken;
    const adminInitCookie = (adminTokenRes.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");

    const adminLoginRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/login`, {
      username: "admin_csrf",
      password: "Admin123!",
      _csrf: adminToken,
    }, adminInitCookie);
    assert.strictEqual(adminLoginRes.statusCode, 302);
    const adminAuthCookie = (adminLoginRes.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");

    // Fetch fresh token for authenticated admin session
    const adminAuthTokenRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/api/csrf-token`, adminAuthCookie);
    const adminAuthToken = JSON.parse(adminAuthTokenRes.body).csrfToken;

    // React SPA API call with X-CSRF-Token header
    const addStudentRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/students`,
      "POST",
      {
        name: "Test Learner",
        rollNumber: "CS-999",
        email: "learner@csrf.edu",
        course: "Computer Science & Engineering",
        academicYear: "3rd Year",
      },
      adminAuthCookie,
      { "X-CSRF-Token": adminAuthToken }
    );
    assert.strictEqual(addStudentRes.statusCode, 201, "FAIL: Admin POST /api/students must succeed with X-CSRF-Token: " + addStudentRes.body);
    const addedStudentId = JSON.parse(addStudentRes.body).data._id;
    console.log("PASS 18: React SPA state-changing API call (POST /api/students) succeeds with X-CSRF-Token header.");

    // Missing X-CSRF-Token on /api/students is rejected (403)
    const rejectedStudentRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/students`,
      "POST",
      {
        name: "Attacker Student",
        rollNumber: "CS-888",
        email: "attacker@csrf.edu",
        course: "Computer Science & Engineering",
        academicYear: "3rd Year",
      },
      adminAuthCookie
    );
    assert.strictEqual(rejectedStudentRes.statusCode, 403, "FAIL: API call without X-CSRF-Token must be rejected");
    assert(rejectedStudentRes.body.includes("CSRF"), "API response must explain CSRF failure in clean JSON");
    console.log("PASS 19: Admin API call missing X-CSRF-Token header rejected with HTTP 403 JSON error.");

    // 3.10 Unauthenticated user cannot bypass auth by supplying valid CSRF token
    const bypassRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/students`,
      "POST",
      { name: "Sneaky Student" },
      sessionCookie, // unauthenticated session cookie
      { "X-CSRF-Token": validToken } // valid CSRF token, but no admin credentials
    );
    assert(bypassRes.statusCode === 401 || bypassRes.statusCode === 403, "FAIL: Unauthenticated caller must be denied");
    console.log("PASS 20: Supplying a valid CSRF token does not bypass RBAC / authentication checks.");

    // 3.11 Secure Todo POST endpoints with CSRF tokens
    const addTodoRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/todo/add`, {
      task: "Study CSRF Defense",
      _csrf: studentToken,
    }, studentAuthCookie);
    assert.strictEqual(addTodoRes.statusCode, 302, "FAIL: POST /todo/add with CSRF token must succeed");
    console.log("PASS 21: Secure state-changing POST /todo/add succeeds with CSRF token.");

    // 3.12 GET /todo/add returns 405 Method Not Allowed with Allow: POST
    const getTodoAddRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/todo/add?task=Unauthorized+Task`, studentAuthCookie);
    assert.strictEqual(getTodoAddRes.statusCode, 405, "FAIL: GET /todo/add must return 405 Method Not Allowed");
    assert.strictEqual(getTodoAddRes.headers["allow"], "POST", "FAIL: GET /todo/add must set Allow: POST header");
    // Verify task was NOT added to database
    const studentUser = await AuthUser.findOne({ username: "student_csrf" });
    assert(!studentUser.todos.some((t) => t.task === "Unauthorized Task"), "FAIL: GET /todo/add must NOT modify database state");
    console.log("PASS 22: GET /todo/add rejected with HTTP 405 (Allow: POST) and no state change.");

    // 3.13 GET /todo/complete returns 405 Method Not Allowed with Allow: POST
    const getTodoCompRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/todo/complete?index=0`, studentAuthCookie);
    assert.strictEqual(getTodoCompRes.statusCode, 405, "FAIL: GET /todo/complete must return 405 Method Not Allowed");
    assert.strictEqual(getTodoCompRes.headers["allow"], "POST", "FAIL: GET /todo/complete must set Allow: POST header");
    console.log("PASS 23: GET /todo/complete rejected with HTTP 405 (Allow: POST).");

    // 3.14 GET /todo/delete returns 405 Method Not Allowed with Allow: POST
    const getTodoDelRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/todo/delete?index=0`, studentAuthCookie);
    assert.strictEqual(getTodoDelRes.statusCode, 405, "FAIL: GET /todo/delete must return 405 Method Not Allowed");
    assert.strictEqual(getTodoDelRes.headers["allow"], "POST", "FAIL: GET /todo/delete must set Allow: POST header");
    console.log("PASS 24: GET /todo/delete rejected with HTTP 405 (Allow: POST).");

    // 3.15 GET /logout returns 405 Method Not Allowed and preserves session
    const getLogoutRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/logout`, studentAuthCookie);
    assert.strictEqual(getLogoutRes.statusCode, 405, "FAIL: GET /logout must return 405 Method Not Allowed");
    assert.strictEqual(getLogoutRes.headers["allow"], "POST", "FAIL: GET /logout must set Allow: POST header");
    // Verify session was NOT destroyed - student is still authenticated
    const dashboardCheck = await httpGet(`http://127.0.0.1:${TEST_PORT}/dashboard`, studentAuthCookie);
    assert.strictEqual(dashboardCheck.statusCode, 200, "FAIL: Session must remain intact after GET /logout");
    console.log("PASS 25: GET /logout rejected with HTTP 405 (Allow: POST) and preserves active session.");

    // 3.16 POST /logout without CSRF token is rejected (403)
    const missingLogoutRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/logout`, {}, studentAuthCookie);
    assert.strictEqual(missingLogoutRes.statusCode, 403, "FAIL: POST /logout without CSRF token must return 403 Forbidden");
    console.log("PASS 26: POST /logout without CSRF token is rejected with HTTP 403.");

    // 3.17 POST /logout with invalid CSRF token is rejected (403)
    const invalidLogoutRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/logout`, {
      _csrf: "tampered_logout_csrf_token_000000000000000000000000000000000000",
    }, studentAuthCookie);
    assert.strictEqual(invalidLogoutRes.statusCode, 403, "FAIL: POST /logout with invalid CSRF token must return 403 Forbidden");
    console.log("PASS 27: POST /logout with invalid CSRF token is rejected with HTTP 403.");

    // 3.18 POST /logout with valid CSRF token destroys session and redirects to /login
    const validLogoutRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/logout`, {
      _csrf: studentToken,
    }, studentAuthCookie);
    assert.strictEqual(validLogoutRes.statusCode, 302, "FAIL: POST /logout with valid CSRF token must redirect");
    assert.strictEqual(validLogoutRes.headers["location"], "/login");
    // Verify student is no longer authenticated with that cookie
    const postLogoutDashboard = await httpGet(`http://127.0.0.1:${TEST_PORT}/dashboard`, studentAuthCookie);
    assert.strictEqual(postLogoutDashboard.statusCode, 302, "FAIL: Session must be destroyed; /dashboard should redirect to /login");
    assert.strictEqual(postLogoutDashboard.headers["location"], "/login");
    console.log("PASS 28: POST /logout with valid CSRF token destroys session and redirects to /login.");

    // 3.19 Session Fixation Protection & Session ID Regeneration Verification
    // Step A: Anonymous visitor gets initial session
    const anonRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/api/csrf-token`);
    const anonCookie = (anonRes.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");
    const anonToken = JSON.parse(anonRes.body).csrfToken;
    const anonSidMatch = anonCookie.match(/learnsmart\.sid=([^;]+)/);
    const anonSid = anonSidMatch ? anonSidMatch[1] : null;
    assert(anonSid, "FAIL: Initial session cookie must contain session ID");

    // Step B: Authenticate with credentials and anonymous CSRF token
    const fixLoginRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/login`, {
      username: "student_csrf",
      password: "Student123!",
      _csrf: anonToken,
    }, anonCookie);
    assert.strictEqual(fixLoginRes.statusCode, 302);
    const postLoginCookie = (fixLoginRes.headers["set-cookie"] || []).map((c) => c.split(";")[0]).join("; ");
    const postLoginSidMatch = postLoginCookie.match(/learnsmart\.sid=([^;]+)/);
    const postLoginSid = postLoginSidMatch ? postLoginSidMatch[1] : null;
    assert(postLoginSid, "FAIL: Post-login response must set regenerated session cookie");

    // Assert session ID was regenerated (session fixation defense)
    assert.notStrictEqual(anonSid, postLoginSid, "FAIL: Session ID MUST be regenerated upon login to prevent session fixation");

    // Step C: Verify CSRF token was rotated
    const freshTokenRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/api/csrf-token`, postLoginCookie);
    const freshAuthToken = JSON.parse(freshTokenRes.body).csrfToken;
    assert.notStrictEqual(anonToken, freshAuthToken, "FAIL: CSRF token MUST be rotated upon authentication");
    console.log("PASS 29: Session fixation defense verified: Session ID regenerated upon login and CSRF token rotated.");

    // 3.20 Complete and Delete Todo via CSRF-protected POST routes
    const postCompRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/todo/complete/0`, {
      _csrf: freshAuthToken,
    }, postLoginCookie);
    assert.strictEqual(postCompRes.statusCode, 302);
    assert.strictEqual(postCompRes.headers["location"], "/todo");

    const postDelRes = await httpPost(`http://127.0.0.1:${TEST_PORT}/todo/delete/0`, {
      _csrf: freshAuthToken,
    }, postLoginCookie);
    assert.strictEqual(postDelRes.statusCode, 302);
    assert.strictEqual(postDelRes.headers["location"], "/todo");
    console.log("PASS 30: POST /todo/complete/:index and POST /todo/delete/:index succeed with CSRF tokens.");

    // 3.21 Direct CSRF verification: POST /api/interviews/generate
    // A. Missing CSRF token is rejected with HTTP 403
    const genNoCsrfRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews/generate`,
      "POST",
      { domain: "C++", difficulty: "Intermediate", questionCount: 5 },
      postLoginCookie
    );
    assert.strictEqual(genNoCsrfRes.statusCode, 403, "FAIL: POST /api/interviews/generate without token must return 403");
    assert(genNoCsrfRes.body.includes("CSRF"), "FAIL: Rejection must originate from CSRF middleware before reaching route handler");

    // B. Invalid CSRF token is rejected with HTTP 403
    const genBadCsrfRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews/generate`,
      "POST",
      { domain: "C++", difficulty: "Intermediate", questionCount: 5 },
      postLoginCookie,
      { "X-CSRF-Token": "invalid_interview_csrf_token_00000000000000000000000000000000" }
    );
    assert.strictEqual(genBadCsrfRes.statusCode, 403, "FAIL: POST /api/interviews/generate with invalid token must return 403");
    console.log("PASS 31: POST /api/interviews/generate rejects missing and invalid CSRF tokens with HTTP 403 (no Gemini call).");

    // 3.22 Direct CSRF verification: POST /api/interviews/evaluate
    // A. Missing CSRF token is rejected with HTTP 403
    const evalNoCsrfRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews/evaluate`,
      "POST",
      {
        question: "Explain RAII in C++.",
        studentAnswer: "Resource Acquisition Is Initialization ties resource lifetime to object lifetime.",
        domain: "C++",
        difficulty: "Intermediate",
      },
      postLoginCookie
    );
    assert.strictEqual(evalNoCsrfRes.statusCode, 403, "FAIL: POST /api/interviews/evaluate without token must return 403");
    assert(evalNoCsrfRes.body.includes("CSRF"), "FAIL: Rejection must originate from CSRF middleware before reaching route handler");

    // B. Invalid CSRF token is rejected with HTTP 403
    const evalBadCsrfRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews/evaluate`,
      "POST",
      {
        question: "Explain RAII in C++.",
        studentAnswer: "Resource Acquisition Is Initialization ties resource lifetime to object lifetime.",
        domain: "C++",
        difficulty: "Intermediate",
      },
      postLoginCookie,
      { "X-CSRF-Token": "invalid_interview_csrf_token_00000000000000000000000000000000" }
    );
    assert.strictEqual(evalBadCsrfRes.statusCode, 403, "FAIL: POST /api/interviews/evaluate with invalid token must return 403");
    console.log("PASS 32: POST /api/interviews/evaluate rejects missing and invalid CSRF tokens with HTTP 403 (no Gemini call).");

    // 3.23 Direct CSRF verification: POST /api/interviews (Create Session)
    const sessionPayload = {
      domain: "C++",
      difficulty: "Intermediate",
      interviewType: "Technical interview",
      questionCount: 1,
      questions: [
        {
          questionNumber: 1,
          question: "Explain virtual destructors in C++.",
          difficulty: "Intermediate",
        },
      ],
      userResponses: [],
    };
    const beforeSessionCount = await conn.collection("interviewsessions").countDocuments();

    // A. Missing CSRF token is rejected with HTTP 403 and creates no DB records
    const saveNoCsrfRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews`,
      "POST",
      sessionPayload,
      postLoginCookie
    );
    assert.strictEqual(saveNoCsrfRes.statusCode, 403, "FAIL: POST /api/interviews without token must return 403");
    assert.strictEqual(
      await conn.collection("interviewsessions").countDocuments(),
      beforeSessionCount,
      "FAIL: Missing CSRF token must not create any interview session in DB"
    );

    // B. Invalid CSRF token is rejected with HTTP 403 and creates no DB records
    const saveBadCsrfRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews`,
      "POST",
      sessionPayload,
      postLoginCookie,
      { "X-CSRF-Token": "invalid_interview_csrf_token_00000000000000000000000000000000" }
    );
    assert.strictEqual(saveBadCsrfRes.statusCode, 403, "FAIL: POST /api/interviews with invalid token must return 403");
    assert.strictEqual(
      await conn.collection("interviewsessions").countDocuments(),
      beforeSessionCount,
      "FAIL: Invalid CSRF token must not create any interview session in DB"
    );

    // C. Legitimate request with valid CSRF token succeeds and creates record
    const saveValidRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews`,
      "POST",
      sessionPayload,
      postLoginCookie,
      { "X-CSRF-Token": freshAuthToken }
    );
    assert.strictEqual(saveValidRes.statusCode, 201, "FAIL: POST /api/interviews with valid CSRF token must return 201");
    const saveValidBody = JSON.parse(saveValidRes.body);
    assert(saveValidBody.success && saveValidBody.data?._id, "FAIL: Saved session must return session id");
    const testInterviewSessionId = saveValidBody.data._id;
    assert.strictEqual(
      await conn.collection("interviewsessions").countDocuments(),
      beforeSessionCount + 1,
      "FAIL: Valid CSRF token must commit exactly one session record to DB"
    );
    console.log("PASS 33: POST /api/interviews rejects missing/invalid tokens with 403 (no DB record created) and succeeds with valid token.");

    // 3.24 Direct CSRF verification: DELETE /api/interviews/:id
    // A. Missing CSRF token is rejected with HTTP 403 and does NOT delete the session
    const delNoCsrfRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews/${testInterviewSessionId}`,
      "DELETE",
      {},
      postLoginCookie
    );
    assert.strictEqual(delNoCsrfRes.statusCode, 403, "FAIL: DELETE /api/interviews/:id without token must return 403");
    const checkStillExists1 = await conn.collection("interviewsessions").findOne({
      _id: new mongoose.Types.ObjectId(testInterviewSessionId),
    });
    assert(checkStillExists1 !== null, "FAIL: Missing CSRF token must not delete interview session from DB");

    // B. Invalid CSRF token is rejected with HTTP 403 and does NOT delete the session
    const delBadCsrfRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews/${testInterviewSessionId}`,
      "DELETE",
      {},
      postLoginCookie,
      { "X-CSRF-Token": "invalid_interview_csrf_token_00000000000000000000000000000000" }
    );
    assert.strictEqual(delBadCsrfRes.statusCode, 403, "FAIL: DELETE /api/interviews/:id with invalid token must return 403");
    const checkStillExists2 = await conn.collection("interviewsessions").findOne({
      _id: new mongoose.Types.ObjectId(testInterviewSessionId),
    });
    assert(checkStillExists2 !== null, "FAIL: Invalid CSRF token must not delete interview session from DB");

    // C. Legitimate request with valid CSRF token succeeds and deletes the record
    const delValidRes = await httpJson(
      `http://127.0.0.1:${TEST_PORT}/api/interviews/${testInterviewSessionId}`,
      "DELETE",
      {},
      postLoginCookie,
      { "X-CSRF-Token": freshAuthToken }
    );
    assert.strictEqual(delValidRes.statusCode, 200, "FAIL: DELETE /api/interviews/:id with valid CSRF token must return 200");
    const checkDeleted = await conn.collection("interviewsessions").findOne({
      _id: new mongoose.Types.ObjectId(testInterviewSessionId),
    });
    assert.strictEqual(checkDeleted, null, "FAIL: Valid CSRF token must delete interview session from DB");
    console.log("PASS 34: DELETE /api/interviews/:id rejects missing/invalid tokens with 403 (DB record preserved) and succeeds with valid token.");

    console.log("\n=================================================");
    console.log("   ALL 34 CSRF PROTECTION TESTS PASSED!          ");
    console.log("=================================================\n");
  } finally {
    serverProc.kill("SIGINT");
    await conn.dropDatabase();
    await conn.close();
  }
}

runLiveIntegrationTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
