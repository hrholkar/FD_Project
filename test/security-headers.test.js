const assert = require("assert");
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const mongoose = require("mongoose");

const {
  createSecurityHeadersMiddleware,
  defaultSecurityHeaders,
} = require("../services/securityHeaders");

console.log("=================================================");
console.log("   LEARNSMART HTTP SECURITY HEADERS (HELMET)     ");
console.log("=================================================\n");

// ---------------------------------------------------------------------
// SUITE 1: STATIC CODE AUDIT & CONFIGURATION VERIFICATION
// ---------------------------------------------------------------------
const indexSource = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
const headerSource = fs.readFileSync(path.join(__dirname, "..", "services", "securityHeaders.js"), "utf8");
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));

// 1.1 Helmet dependency check
assert(
  pkg.dependencies && pkg.dependencies.helmet,
  "FAIL: helmet must be listed in package.json dependencies"
);
console.log(`PASS 1: Helmet dependency declared in package.json (${pkg.dependencies.helmet}).`);

// 1.2 Security headers service imported and mounted in index.js
assert(
  indexSource.includes('require("./services/securityHeaders")') ||
  indexSource.includes("require('./services/securityHeaders')"),
  "FAIL: securityHeaders service must be imported in index.js"
);
assert(
  indexSource.includes("app.use(defaultSecurityHeaders)"),
  "FAIL: defaultSecurityHeaders must be mounted via app.use in index.js"
);
console.log("PASS 2: securityHeaders service imported and mounted via app.use(defaultSecurityHeaders).");

// 1.3 Pipeline placement: Mounted before express.json(), express.static(), and routes
const headerIdx = indexSource.indexOf("app.use(defaultSecurityHeaders)");
const jsonIdx = indexSource.indexOf("app.use(express.json())");
const staticIdx = indexSource.indexOf("app.use(express.static");
assert(
  headerIdx !== -1 && jsonIdx !== -1 && headerIdx < jsonIdx,
  "FAIL: Security headers middleware must be mounted BEFORE express.json()"
);
assert(
  headerIdx < staticIdx,
  "FAIL: Security headers middleware must be mounted BEFORE express.static()"
);
console.log("PASS 3: Security headers middleware mounted early in the Express pipeline before body parsers and static assets.");

// 1.4 Clickjacking protection configuration
assert(
  headerSource.includes('xFrameOptions: { action: "sameorigin" }') ||
  headerSource.includes("xFrameOptions: { action: 'sameorigin' }"),
  "FAIL: X-Frame-Options must be set to sameorigin"
);
assert(
  headerSource.includes("frameAncestors: [\"'self'\"]") ||
  headerSource.includes("frameAncestors: ['\\'self\\'']"),
  "FAIL: CSP frame-ancestors must be set to 'self'"
);
console.log("PASS 4: Clickjacking protection configured with X-Frame-Options: SAMEORIGIN and CSP frame-ancestors: 'self'.");

// 1.5 MIME-sniffing protection configuration
assert(
  headerSource.includes("xContentTypeOptions: true"),
  "FAIL: xContentTypeOptions must be enabled"
);
console.log("PASS 5: MIME-sniffing protection configured with X-Content-Type-Options: nosniff.");

// 1.6 Referrer-Policy configuration
assert(
  headerSource.includes("strict-origin-when-cross-origin"),
  "FAIL: Referrer-Policy must be strict-origin-when-cross-origin"
);
console.log("PASS 6: Referrer-Policy configured with strict-origin-when-cross-origin.");

// 1.7 Cross-Origin Resource Policy & Cross-Origin Embedder Policy configuration
assert(
  headerSource.includes('crossOriginResourcePolicy: { policy: "cross-origin" }') ||
  headerSource.includes("crossOriginResourcePolicy: { policy: 'cross-origin' }"),
  "FAIL: Cross-Origin-Resource-Policy must be cross-origin"
);
assert(
  headerSource.includes("crossOriginEmbedderPolicy: false"),
  "FAIL: crossOriginEmbedderPolicy must be false to avoid blocking CDN stylesheets & fonts"
);
console.log("PASS 7: Cross-Origin policies configured (CORP: cross-origin, COEP: disabled for external CDNs).");

// 1.8 Content Security Policy directives audit
assert(headerSource.includes("defaultSrc: [\"'self'\"]"), "FAIL: CSP default-src must be 'self'");
assert(headerSource.includes("https://cdn.jsdelivr.net"), "FAIL: CSP script-src must permit cdn.jsdelivr.net (Chart.js, Marked)");
assert(headerSource.includes("https://cdnjs.cloudflare.com"), "FAIL: CSP script-src must permit cdnjs.cloudflare.com (Chart.js, html2canvas, jspdf)");
assert(headerSource.includes("https://fonts.googleapis.com"), "FAIL: CSP style-src must permit Google Fonts stylesheets");
assert(headerSource.includes("https://fonts.gstatic.com"), "FAIL: CSP font-src must permit Google Fonts woff2 assets");
assert(headerSource.includes("https://images.unsplash.com"), "FAIL: CSP img-src must permit Unsplash hero images");
assert(headerSource.includes("'unsafe-inline'"), "FAIL: CSP must allow unsafe-inline for dynamic EJS charts and inline handlers");
assert(headerSource.includes("scriptSrcAttr: [\"'unsafe-inline'\"]"), "FAIL: CSP scriptSrcAttr must allow unsafe-inline for EJS onclick handlers");
console.log("PASS 8: Content Security Policy directives explicitly accommodate Chart.js, Marked, FontAwesome, Google Fonts, Unsplash, and inline EJS analytics.");

// 1.9 Environment variable toggles
assert(headerSource.includes("CSP_REPORT_ONLY"), "FAIL: CSP_REPORT_ONLY environment flag must be supported");
assert(headerSource.includes("CSP_DISABLED"), "FAIL: CSP_DISABLED environment flag must be supported");
console.log("PASS 9: CSP operational flags (CSP_REPORT_ONLY and CSP_DISABLED) verified.");

// ---------------------------------------------------------------------
// SUITE 2: UNIT TESTS ON MIDDLEWARE GENERATION & CONDITIONAL HEADERS
// ---------------------------------------------------------------------
function mockExpressResponse() {
  const headers = {};
  return {
    headers,
    setHeader(key, val) {
      headers[key.toLowerCase()] = val;
    },
    getHeader(key) {
      return headers[key.toLowerCase()];
    },
    removeHeader(key) {
      delete headers[key.toLowerCase()];
    },
  };
}

// 2.1 Development mode headers: HSTS must be omitted
const devMw = createSecurityHeadersMiddleware({ isProduction: false });
const devRes = mockExpressResponse();
devMw({}, devRes, () => {});

assert.strictEqual(devRes.getHeader("x-content-type-options"), "nosniff");
assert.strictEqual(devRes.getHeader("x-frame-options"), "SAMEORIGIN");
assert.strictEqual(devRes.getHeader("referrer-policy"), "strict-origin-when-cross-origin");
assert.strictEqual(devRes.getHeader("cross-origin-resource-policy"), "cross-origin");
assert.strictEqual(devRes.getHeader("strict-transport-security"), undefined, "FAIL: HSTS must NOT be set in development mode");
const devCsp = devRes.getHeader("content-security-policy");
assert(devCsp && !devCsp.includes("upgrade-insecure-requests"), "FAIL: upgrade-insecure-requests must NOT be set on local HTTP");
console.log("PASS 10: Development mode emits expected headers and strictly omits HSTS and upgrade-insecure-requests.");

// 2.2 Production mode headers: HSTS must be enabled
const prodMw = createSecurityHeadersMiddleware({ isProduction: true });
const prodRes = mockExpressResponse();
prodMw({}, prodRes, () => {});

assert.strictEqual(
  prodRes.getHeader("strict-transport-security"),
  "max-age=15552000; includeSubDomains",
  "FAIL: HSTS must be set to 180 days with includeSubDomains in production"
);
const prodCsp = prodRes.getHeader("content-security-policy");
assert(prodCsp && prodCsp.includes("upgrade-insecure-requests"), "FAIL: upgrade-insecure-requests must be present in production CSP");
console.log("PASS 11: Production mode strictly enforces HSTS (180 days) and upgrades insecure requests.");

// 2.3 CSP Report-Only mode
const reportMw = createSecurityHeadersMiddleware({ reportOnly: true });
const reportRes = mockExpressResponse();
reportMw({}, reportRes, () => {});

assert.strictEqual(reportRes.getHeader("content-security-policy"), undefined);
assert(reportRes.getHeader("content-security-policy-report-only"), "FAIL: Content-Security-Policy-Report-Only must be set when reportOnly is true");
console.log("PASS 12: CSP reportOnly flag switches to Content-Security-Policy-Report-Only header.");

// 2.4 CSP Disabled mode
const disabledMw = createSecurityHeadersMiddleware({ disableCsp: true });
const disabledRes = mockExpressResponse();
disabledMw({}, disabledRes, () => {});

assert.strictEqual(disabledRes.getHeader("content-security-policy"), undefined);
assert.strictEqual(disabledRes.getHeader("content-security-policy-report-only"), undefined);
console.log("PASS 13: CSP disableCsp flag omits CSP headers completely.");

// ---------------------------------------------------------------------
// SUITE 3: LIVE HTTP INTEGRATION TESTS (ISOLATED SERVER & DATABASE)
// ---------------------------------------------------------------------
const TEST_PORT = 3128;
const TEST_DB = "mongodb://127.0.0.1:27017/learnsmart_headers_test";

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ statusCode: res.statusCode, headers: res.headers, body: data }));
    }).on("error", reject);
  });
}

async function runLiveIntegrationTests() {
  console.log("\nStarting isolated server for live security headers HTTP verification...");

  const conn = await mongoose.createConnection(TEST_DB).asPromise();
  await conn.dropDatabase();

  const serverProc = spawn(process.execPath, ["index.js"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(TEST_PORT),
      MONGODB_URI: TEST_DB,
      ATLAS_URL: "",
      NODE_ENV: "development",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let serverStarted = false;
  serverProc.stdout.on("data", (data) => {
    const text = data.toString();
    if (text.includes("Server running on port") || text.includes("Connected to MongoDB successfully")) {
      serverStarted = true;
    }
  });

  // Wait for server to come up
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

  assert(serverStarted, "FAIL: Test server failed to launch within timeout");
  console.log(`PASS 14: Isolated test server running on port ${TEST_PORT}.`);

  try {
    // 3.1 Live API endpoint (/health)
    const healthRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/health`);
    assert.strictEqual(healthRes.statusCode, 200);
    assert.strictEqual(healthRes.headers["x-content-type-options"], "nosniff");
    assert.strictEqual(healthRes.headers["x-frame-options"], "SAMEORIGIN");
    assert.strictEqual(healthRes.headers["referrer-policy"], "strict-origin-when-cross-origin");
    assert.strictEqual(healthRes.headers["cross-origin-resource-policy"], "cross-origin");
    assert(healthRes.headers["content-security-policy"], "FAIL: CSP header must be present on API responses");
    assert.strictEqual(healthRes.headers["x-powered-by"], undefined, "FAIL: X-Powered-By must be removed");
    assert.strictEqual(healthRes.headers["strict-transport-security"], undefined, "FAIL: HSTS must not be sent on localhost");
    console.log("PASS 15: /health JSON API responds with complete security headers without X-Powered-By or HSTS.");

    // 3.2 Live HTML Page (/login)
    const loginRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/login`);
    assert.strictEqual(loginRes.statusCode, 200);
    assert.strictEqual(loginRes.headers["x-content-type-options"], "nosniff");
    assert.strictEqual(loginRes.headers["x-frame-options"], "SAMEORIGIN");
    assert.strictEqual(loginRes.headers["referrer-policy"], "strict-origin-when-cross-origin");
    assert(loginRes.headers["content-security-policy"], "FAIL: CSP header must be present on /login");
    console.log("PASS 16: /login HTML view responds with complete security headers.");

    // 3.3 Live Landing Page (/)
    const homeRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/`);
    assert.strictEqual(homeRes.statusCode, 200);
    assert.strictEqual(homeRes.headers["x-content-type-options"], "nosniff");
    assert.strictEqual(homeRes.headers["x-frame-options"], "SAMEORIGIN");
    assert(homeRes.headers["content-security-policy"], "FAIL: CSP header must be present on landing page");
    console.log("PASS 17: / root page responds with complete security headers.");

    // 3.4 Live Static Asset (/css/learnsmart-theme.css)
    const staticRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/css/learnsmart-theme.css`);
    assert.strictEqual(staticRes.statusCode, 200);
    assert.strictEqual(staticRes.headers["x-content-type-options"], "nosniff");
    assert.strictEqual(staticRes.headers["cross-origin-resource-policy"], "cross-origin");
    assert(staticRes.headers["content-security-policy"], "FAIL: CSP header must be present on static assets");
    console.log("PASS 18: Static CSS asset served with nosniff, CORP cross-origin, and CSP headers.");

    // 3.5 React Student Management Route (/students)
    const studentsRes = await httpGet(`http://127.0.0.1:${TEST_PORT}/students`);
    // /students requires authentication and redirects (302) to /login
    assert.strictEqual(studentsRes.headers["x-content-type-options"], "nosniff");
    assert.strictEqual(studentsRes.headers["x-frame-options"], "SAMEORIGIN");
    console.log("PASS 19: /students React route carries security headers through redirects.");

    console.log("\n=================================================");
    console.log("   ALL 19 SECURITY HEADERS TESTS PASSED         ");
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
