const assert = require("assert");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const mongoose = require("mongoose");

const {
  createShutdownHandler,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
} = require("../services/gracefulShutdown");
const { setupGracefulShutdown } = require("../index");

console.log("=================================================");
console.log("   LEARNSMART GRACEFUL SHUTDOWN & LIFECYCLE TESTS");
console.log("=================================================\n");

function createMockLogger() {
  const logs = [];
  const errors = [];
  const warns = [];
  return {
    log: (...args) => logs.push(args.join(" ")),
    error: (...args) => errors.push(args.join(" ")),
    warn: (...args) => warns.push(args.join(" ")),
    logs,
    errors,
    warns,
  };
}

async function runAllTests() {
  // 1. Factory defaults and export structure
  assert.strictEqual(typeof createShutdownHandler, "function");
  assert.strictEqual(typeof DEFAULT_SHUTDOWN_TIMEOUT_MS, "number");
  assert.strictEqual(DEFAULT_SHUTDOWN_TIMEOUT_MS, 10000);
  assert.strictEqual(typeof setupGracefulShutdown, "function");
  console.log("PASS 1: Factory exports and default timeout (10,000ms) verified.");

  // 2. Clean SIGTERM shutdown sequence
  {
    let serverClosed = false;
    let idleClosed = false;
    let dbClosed = false;
    let storeClosed = false;
    let exitCode = null;

    const mockServer = {
      closeIdleConnections: () => {
        idleClosed = true;
      },
      close: (cb) => {
        serverClosed = true;
        cb();
      },
    };

    const mockMongoose = {
      connection: {
        readyState: 1,
        close: async (force) => {
          assert.strictEqual(force, false, "Must gracefully close without force");
          dbClosed = true;
        },
      },
    };

    const mockStore = {
      close: async () => {
        storeClosed = true;
      },
    };

    const logger = createMockLogger();
    const handler = createShutdownHandler({
      server: mockServer,
      mongooseInstance: mockMongoose,
      sessionStore: mockStore,
      logger,
      exit: (code) => {
        exitCode = code;
      },
    });

    const result = await handler.shutdown("SIGTERM");
    assert.strictEqual(result, true);
    assert.strictEqual(idleClosed, true, "Idle connections must be closed");
    assert.strictEqual(serverClosed, true, "HTTP server must be closed");
    assert.strictEqual(dbClosed, true, "MongoDB connection must be closed");
    assert.strictEqual(storeClosed, true, "Session store must be closed");
    assert.strictEqual(exitCode, 0, "Must exit with code 0 on clean shutdown");
    assert.strictEqual(handler.isShuttingDown, true);
    console.log("PASS 2: SIGTERM clean shutdown closes server, idle sockets, DB, and store with code 0.");
  }

  // 3. Clean SIGINT shutdown sequence
  {
    let serverClosed = false;
    let dbClosed = false;
    let exitCode = null;

    const mockServer = {
      close: (cb) => {
        serverClosed = true;
        cb();
      },
    };

    const mockMongoose = {
      connection: {
        readyState: 1,
        close: async () => {
          dbClosed = true;
        },
      },
    };

    const logger = createMockLogger();
    const handler = createShutdownHandler({
      server: mockServer,
      mongooseInstance: mockMongoose,
      logger,
      exit: (code) => {
        exitCode = code;
      },
    });

    const result = await handler.shutdown("SIGINT");
    assert.strictEqual(result, true);
    assert.strictEqual(serverClosed, true);
    assert.strictEqual(dbClosed, true);
    assert.strictEqual(exitCode, 0);
    console.log("PASS 3: SIGINT clean shutdown executes identical graceful sequence with code 0.");
  }

  // 4. Duplicate signal handling (Idempotent execution guard)
  {
    let closeCallCount = 0;
    let exitCount = 0;

    const mockServer = {
      close: (cb) => {
        closeCallCount++;
        setTimeout(cb, 20);
      },
    };

    const logger = createMockLogger();
    const handler = createShutdownHandler({
      server: mockServer,
      logger,
      exit: () => {
        exitCount++;
      },
    });

    const p1 = handler.shutdown("SIGTERM");
    const p2 = handler.shutdown("SIGINT");

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.strictEqual(r1, true, "First shutdown call must proceed");
    assert.strictEqual(r2, false, "Duplicate shutdown call must be rejected");
    assert.strictEqual(closeCallCount, 1, "server.close must only be called once");
    assert.strictEqual(exitCount, 1, "exit must only be called once");
    assert(
      logger.warns.some((w) => w.includes("Shutdown already in progress")),
      "Duplicate signal must log a warning"
    );
    console.log("PASS 4: Duplicate signal handling is strictly guarded against concurrent execution.");
  }

  // 5. HTTP server close error handling
  {
    let dbClosed = false;
    let exitCode = null;

    const mockServer = {
      close: (cb) => {
        cb(new Error("Simulated server close failure"));
      },
    };

    const mockMongoose = {
      connection: {
        readyState: 1,
        close: async () => {
          dbClosed = true;
        },
      },
    };

    const logger = createMockLogger();
    const handler = createShutdownHandler({
      server: mockServer,
      mongooseInstance: mockMongoose,
      logger,
      exit: (code) => {
        exitCode = code;
      },
    });

    await handler.shutdown("SIGTERM");
    assert.strictEqual(dbClosed, true, "DB close must still be attempted even if server close fails");
    assert.strictEqual(exitCode, 1, "Must exit with non-zero code on server close error");
    assert(
      logger.errors.some((e) => e.includes("Simulated server close failure")),
      "Server close error must be logged safely"
    );
    console.log("PASS 5: Server close errors are handled gracefully and still trigger DB cleanup.");
  }

  // 6. MongoDB connection close error handling
  {
    let exitCode = null;

    const mockMongoose = {
      connection: {
        readyState: 1,
        close: async () => {
          throw new Error("Simulated MongoDB connection close timeout");
        },
      },
    };

    const logger = createMockLogger();
    const handler = createShutdownHandler({
      mongooseInstance: mockMongoose,
      logger,
      exit: (code) => {
        exitCode = code;
      },
    });

    await handler.shutdown("SIGTERM");
    assert.strictEqual(exitCode, 1, "Must exit with code 1 if DB cleanup fails");
    assert(
      logger.errors.some((e) => e.includes("Simulated MongoDB connection close timeout")),
      "DB close error must be logged safely"
    );
    console.log("PASS 6: MongoDB close errors are trapped and log cleanly without unhandled rejections.");
  }

  // 7. Bounded shutdown timeout prevents hanging processes
  {
    let exitCode = null;

    const hangingServer = {
      close: () => {
        // Intentionally does not invoke callback
      },
    };

    const logger = createMockLogger();
    const handler = createShutdownHandler({
      server: hangingServer,
      timeoutMs: 40,
      logger,
      exit: (code) => {
        exitCode = code;
      },
    });

    handler.shutdown("SIGTERM");

    await new Promise((r) => setTimeout(r, 80));

    assert.strictEqual(exitCode, 1, "Timed-out shutdown must force exit with code 1");
    assert(
      logger.errors.some((e) => e.includes("Timed out after 40ms. Forcing process exit.")),
      "Timeout must log a clear fatal message"
    );
    console.log("PASS 7: Bounded shutdown timeout fires and forces process exit with code 1.");
  }

  // 8. Signal listener registration and unregistration
  {
    const handler = createShutdownHandler();
    const beforeSigtermCount = process.listenerCount("SIGTERM");
    const beforeSigintCount = process.listenerCount("SIGINT");

    const reg = handler.registerSignalHandlers();
    assert.strictEqual(process.listenerCount("SIGTERM"), beforeSigtermCount + 1);
    assert.strictEqual(process.listenerCount("SIGINT"), beforeSigintCount + 1);

    reg.unregister();
    assert.strictEqual(process.listenerCount("SIGTERM"), beforeSigtermCount);
    assert.strictEqual(process.listenerCount("SIGINT"), beforeSigintCount);
    console.log("PASS 8: Signal listeners register and unregister cleanly without memory leaks.");
  }

  // 9. Live HTTP server stops accepting new connections while completing in-flight requests
  {
    let inFlightFinished = false;

    const testServer = http.createServer((req, res) => {
      if (req.url === "/long-request") {
        setTimeout(() => {
          inFlightFinished = true;
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("COMPLETED_IN_FLIGHT");
        }, 100);
      } else {
        res.writeHead(200);
        res.end("OK");
      }
    });

    await new Promise((resolve) => testServer.listen(0, "127.0.0.1", resolve));
    const port = testServer.address().port;

    let exitedCode = null;
    const logger = createMockLogger();
    const handler = createShutdownHandler({
      server: testServer,
      timeoutMs: 3000,
      logger,
      exit: (code) => {
        exitedCode = code;
      },
    });

    // Start in-flight request
    const inFlightPromise = new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/long-request`, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ statusCode: res.statusCode, data }));
      }).on("error", reject);
    });

    // Wait 25ms so in-flight request is active, then trigger shutdown
    await new Promise((r) => setTimeout(r, 25));
    const shutdownPromise = handler.shutdown("SIGTERM");

    // Attempt a NEW connection while shutdown is in progress (should be refused/rejected)
    let newConnectionRejected = false;
    try {
      await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/new-request`, resolve);
        req.on("error", (err) => {
          newConnectionRejected = true;
          reject(err);
        });
      });
    } catch (_) {
      newConnectionRejected = true;
    }

    const inFlightRes = await inFlightPromise;
    await shutdownPromise;

    assert.strictEqual(inFlightRes.statusCode, 200);
    assert.strictEqual(inFlightRes.data, "COMPLETED_IN_FLIGHT");
    assert.strictEqual(inFlightFinished, true);
    assert.strictEqual(newConnectionRejected, true, "New connections must be refused after shutdown begins");
    assert.strictEqual(exitedCode, 0, "Graceful draining must exit with code 0");
    console.log("PASS 9: Live HTTP server finishes active in-flight requests and rejects new connections.");
  }

  // 10. End-to-end child process graceful shutdown via message/signal
  {
    const childTestPort = 3149;
    const childTestDb = "mongodb://127.0.0.1:27017/learnsmart_shutdown_test";

    const serverProc = spawn(process.execPath, ["-e", `
      const { startServer, setupGracefulShutdown } = require('./index');
      startServer().then((server) => {
        const manager = setupGracefulShutdown(server);
        process.on('message', async (msg) => {
          if (msg === 'trigger-shutdown') {
            await manager.shutdown('SIGTERM');
          }
        });
        console.log('SHUTDOWN_TEST_SERVER_ONLINE');
      }).catch(err => {
        console.error(err);
        process.exit(1);
      });
    `], {
      cwd: path.join(__dirname, ".."),
      env: {
        ...process.env,
        PORT: String(childTestPort),
        MONGODB_URI: childTestDb,
        ATLAS_URL: "",
        NODE_ENV: "development",
        SESSION_SECRET: "shutdown_test_secret_at_least_32_chars!",
      },
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    });

    let serverStarted = false;
    serverProc.stdout.on("data", (d) => {
      const text = d.toString();
      if (text.includes("SHUTDOWN_TEST_SERVER_ONLINE")) {
        serverStarted = true;
      }
    });

    for (let i = 0; i < 40; i++) {
      if (serverStarted) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert(serverStarted, "FAIL: Child test server failed to start");

    const exitCodePromise = new Promise((resolve) => {
      serverProc.on("exit", (code) => resolve(code));
    });

    serverProc.send("trigger-shutdown");
    const exitCode = await exitCodePromise;

    assert.strictEqual(exitCode, 0, "Child process must exit with code 0 on graceful shutdown");

    try {
      const conn = await mongoose.createConnection(childTestDb).asPromise();
      await conn.dropDatabase();
      await conn.close();
    } catch (_) {}

    console.log("PASS 10: End-to-end application process executes graceful shutdown cleanly with code 0.");
  }

  // 11. Startup failure exit behavior in production mode
  {
    const failProc = spawn(process.execPath, ["-e", `
      const { startServer } = require('./index');
      startServer().catch(() => process.exit(1));
    `], {
      cwd: path.join(__dirname, ".."),
      env: {
        ...process.env,
        PORT: "3151",
        NODE_ENV: "production",
        MONGODB_URI: "", // Missing production URI triggers immediate fatal exit
        ATLAS_URL: "",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const exitPromise = new Promise((resolve) => {
      failProc.on("exit", (code) => resolve(code));
    });

    const exitCode = await exitPromise;
    assert.strictEqual(exitCode, 1, "Production startup failure must exit with non-zero code (1)");
    console.log("PASS 11: Production startup failure halts with non-zero exit code (1) as required.");
  }

  console.log("\n=================================================");
  console.log("   ALL 11 GRACEFUL SHUTDOWN TESTS PASSED!        ");
  console.log("=================================================\n");
}

runAllTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Test execution failed:", err);
    process.exit(1);
  });
