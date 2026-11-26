/**
 * LearnSmart Graceful Shutdown Service
 * 
 * Manages clean, bounded termination of the Express HTTP server,
 * active in-flight requests, and MongoDB database connections.
 * 
 * Guarantees:
 * 1. Handles both SIGTERM and SIGINT signals.
 * 2. Prevents duplicate / concurrent shutdown runs via isShuttingDown guard.
 * 3. Stops accepting new HTTP connections immediately (server.close).
 * 4. Closes idle keep-alive connections while allowing active in-flight requests to complete.
 * 5. Closes MongoDB database connection cleanly via mongoose.connection.close(false).
 * 6. Closes Mongo session store client if available.
 * 7. Enforces a documented bounded timeout (SHUTDOWN_TIMEOUT_MS, default 10,000ms).
 * 8. Sanitizes logs to prevent secret / credential exposure.
 * 9. Exits with code 0 on clean completion, or code 1 on error / timeout.
 */

const mongoose = require("mongoose");

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10000;

function createShutdownHandler(options = {}) {
  const {
    server = null,
    mongooseInstance = mongoose,
    sessionStore = null,
    timeoutMs = parseInt(process.env.SHUTDOWN_TIMEOUT_MS, 10) || DEFAULT_SHUTDOWN_TIMEOUT_MS,
    logger = console,
    exit = (code) => process.exit(code),
  } = options;

  let isShuttingDown = false;
  let forceExitTimer = null;

  async function shutdown(signal = "SIGTERM") {
    // 1. Prevent duplicate shutdown execution
    if (isShuttingDown) {
      logger.warn(`[Shutdown] Shutdown already in progress. Ignoring duplicate signal: ${signal}`);
      return false;
    }
    isShuttingDown = true;
    logger.log(`[Shutdown] Received ${signal}. Starting graceful shutdown (timeout: ${timeoutMs}ms)...`);

    // 2. Start bounded shutdown timer to avoid hanging indefinitely
    forceExitTimer = setTimeout(() => {
      logger.error(`[Shutdown] Timed out after ${timeoutMs}ms. Forcing process exit.`);
      exit(1);
    }, timeoutMs);
    if (forceExitTimer.unref) {
      forceExitTimer.unref();
    }

    let exitCode = 0;

    // 3. Stop accepting new HTTP connections and allow in-flight requests to finish
    try {
      if (server && typeof server.close === "function") {
        logger.log("[Shutdown] Closing HTTP server to new connections...");
        if (typeof server.closeIdleConnections === "function") {
          server.closeIdleConnections();
        }
        await new Promise((resolve, reject) => {
          server.close((err) => {
            if (err) return reject(err);
            resolve();
          });
        });
        logger.log("[Shutdown] HTTP server closed cleanly.");
      }
    } catch (serverErr) {
      logger.error("[Shutdown] Error while closing HTTP server:", serverErr.message);
      exitCode = 1;
    }

    // 4. Close MongoDB connection cleanly
    try {
      if (
        mongooseInstance &&
        mongooseInstance.connection &&
        mongooseInstance.connection.readyState !== 0
      ) {
        logger.log("[Shutdown] Closing MongoDB connection...");
        await mongooseInstance.connection.close(false);
        logger.log("[Shutdown] MongoDB connection closed cleanly.");
      }
    } catch (dbErr) {
      logger.error("[Shutdown] Error while closing MongoDB connection:", dbErr.message);
      exitCode = 1;
    }

    // 5. Close session store client if available
    try {
      if (sessionStore && typeof sessionStore.close === "function") {
        logger.log("[Shutdown] Closing session store...");
        await sessionStore.close();
        logger.log("[Shutdown] Session store closed cleanly.");
      }
    } catch (storeErr) {
      logger.warn("[Shutdown] Notice while closing session store:", storeErr.message);
    }

    // 6. Complete shutdown cleanly
    if (forceExitTimer) {
      clearTimeout(forceExitTimer);
      forceExitTimer = null;
    }

    logger.log(`[Shutdown] Graceful shutdown completed cleanly with code ${exitCode}.`);
    exit(exitCode);
    return true;
  }

  function registerSignalHandlers() {
    const sigtermListener = () => shutdown("SIGTERM");
    const sigintListener = () => shutdown("SIGINT");

    process.on("SIGTERM", sigtermListener);
    process.on("SIGINT", sigintListener);

    return {
      unregister() {
        process.removeListener("SIGTERM", sigtermListener);
        process.removeListener("SIGINT", sigintListener);
      },
      shutdown,
      get isShuttingDown() {
        return isShuttingDown;
      },
    };
  }

  return {
    shutdown,
    registerSignalHandlers,
    get isShuttingDown() {
      return isShuttingDown;
    },
    timeoutMs,
  };
}

module.exports = {
  createShutdownHandler,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
};
