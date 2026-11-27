const mongoose = require("mongoose");
const crypto = require("crypto");

const dbState = {
  status: "disconnected", // disconnected | connecting | connected | reconnecting
  lastConnectedAt: null,
  lastErrorAt: null,
  lastErrorCode: null,
  lastErrorSummary: null,
  reconnectAttempts: 0,
  initialCheckDone: false,
};

let reconnectTimer = null;
let lastLogAt = 0;
let listenersBound = false;

function getMongooseConnectionOptions() {
  return {
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 8000,
    socketTimeoutMS: 25000,
    heartbeatFrequencyMS: 10000,
    maxPoolSize: 10,
    minPoolSize: 1,
    family: 4, // Avoid IPv6/happy-eyeballs stalls on dual-stack mobile hotspots
  };
}

function classifyMongoError(err) {
  const msg = String(err?.message || "");
  const code = err?.code || err?.cause?.code || "";
  if (
    code === "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR" ||
    msg.includes("tlsv1 alert internal error") ||
    msg.includes("SSL alert number 80") ||
    msg.includes("IP that isn't whitelisted") ||
    msg.includes("IP whitelist")
  ) {
    return {
      code: "ATLAS_TLS_OR_IP_BLOCKED",
      summary: "MongoDB Atlas TLS handshake failed (commonly caused by current public/hotspot IP not in Atlas IP Access List).",
      userMessage: "Database connection is temporarily unavailable. Verify MongoDB Atlas Network Access (IP Access List) and retry.",
    };
  }
  if (
    err?.name === "MongoServerSelectionError" ||
    msg.includes("ReplicaSetNoPrimary") ||
    msg.includes("MongoNetworkError") ||
    msg.includes("ECONNREFUSED") ||
    msg.includes("ETIMEDOUT")
  ) {
    return {
      code: "DB_UNREACHABLE",
      summary: "Unable to reach MongoDB Atlas primary node within timeout.",
      userMessage: "The database is temporarily unreachable. Please try again in a few moments.",
    };
  }
  return {
    code: "DB_ERROR",
    summary: "Database operation error.",
    userMessage: "A temporary database error occurred. Please try again.",
  };
}

function logThrottledMongoError(prefix, err) {
  const now = Date.now();
  const info = classifyMongoError(err);
  dbState.lastErrorAt = new Date(now).toISOString();
  dbState.lastErrorCode = info.code;
  dbState.lastErrorSummary = info.summary;
  if (now - lastLogAt > 15000) {
    lastLogAt = now;
    console.error(`[MongoDB] ${prefix} (${info.code}): ${info.summary}`);
  }
}

function scheduleReconnect(mongoUrl) {
  if (reconnectTimer || !mongoUrl) return;
  if (mongoose.connection.readyState === 1 || mongoose.connection.readyState === 2) return;

  dbState.reconnectAttempts += 1;
  const delayMs = Math.min(3000 * Math.pow(1.5, Math.min(dbState.reconnectAttempts - 1, 5)), 30000);
  dbState.status = "reconnecting";

  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    if (mongoose.connection.readyState === 1) {
      dbState.status = "connected";
      dbState.reconnectAttempts = 0;
      return;
    }
    try {
      await mongoose.connect(mongoUrl, getMongooseConnectionOptions());
    } catch (err) {
      logThrottledMongoError("Reconnect attempt failed", err);
      scheduleReconnect(mongoUrl);
    }
  }, delayMs);

  if (reconnectTimer.unref) reconnectTimer.unref();
}

function bindConnectionListeners(mongoUrl) {
  if (listenersBound) return;
  listenersBound = true;

  mongoose.connection.on("connected", () => {
    dbState.status = "connected";
    dbState.lastConnectedAt = new Date().toISOString();
    dbState.reconnectAttempts = 0;
    dbState.lastErrorCode = null;
    dbState.lastErrorSummary = null;
    console.log("[MongoDB] Connection Successful (TLS verified, readyState=1)");
  });

  mongoose.connection.on("reconnected", () => {
    dbState.status = "connected";
    dbState.lastConnectedAt = new Date().toISOString();
    dbState.reconnectAttempts = 0;
    dbState.lastErrorCode = null;
    dbState.lastErrorSummary = null;
    console.log("[MongoDB] Reconnected cleanly.");
  });

  mongoose.connection.on("disconnected", () => {
    if (dbState.status !== "disconnected") {
      console.warn("[MongoDB] Connection lost. Background reconnect scheduled.");
    }
    dbState.status = "disconnected";
    scheduleReconnect(mongoUrl);
  });

  mongoose.connection.on("error", (err) => {
    logThrottledMongoError("Connection event error", err);
    if (mongoose.connection.readyState !== 1) {
      dbState.status = "disconnected";
      scheduleReconnect(mongoUrl);
    }
  });
}

async function connectInitial(mongoUrl) {
  bindConnectionListeners(mongoUrl);
  if (mongoose.connection.readyState === 1) {
    dbState.status = "connected";
    dbState.initialCheckDone = true;
    return true;
  }

  dbState.status = "connecting";
  try {
    await mongoose.connect(mongoUrl, getMongooseConnectionOptions());
    dbState.status = "connected";
    dbState.initialCheckDone = true;
    return true;
  } catch (err) {
    dbState.status = "disconnected";
    dbState.initialCheckDone = true;
    logThrottledMongoError("Initial connection failed", err);
    scheduleReconnect(mongoUrl);
    return false;
  }
}

function isDbReady() {
  return mongoose.connection.readyState === 1;
}

function getHealthSnapshot() {
  const readyStateMap = {
    0: "disconnected",
    1: "connected",
    2: "connecting",
    3: "disconnecting",
  };
  const readyState = mongoose.connection.readyState;
  return {
    connected: readyState === 1,
    readyState,
    readyStateLabel: readyStateMap[readyState] || "unknown",
    status: readyState === 1 ? "connected" : dbState.status,
    lastConnectedAt: dbState.lastConnectedAt,
    lastErrorAt: dbState.lastErrorAt,
    lastErrorCode: dbState.lastErrorCode,
    reconnectAttempts: dbState.reconnectAttempts,
  };
}

function createErrorId() {
  return `ERR-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function isMongoConnectivityError(err) {
  if (!err) return false;
  const name = String(err.name || "");
  const code = String(err.code || err?.cause?.code || "");
  const msg = String(err.message || "");
  return (
    name === "MongoServerSelectionError" ||
    name === "MongoNetworkError" ||
    name === "MongoNetworkTimeoutError" ||
    name === "MongooseServerSelectionError" ||
    code === "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR" ||
    msg.includes("ReplicaSetNoPrimary") ||
    msg.includes("tlsv1 alert internal error") ||
    msg.includes("Client must be connected before running operations") ||
    msg.includes("buffering timed out")
  );
}

function wantsJsonResponse(req) {
  const accept = (req.get("accept") || "").toLowerCase();
  const contentType = (req.get("content-type") || "").toLowerCase();
  return (
    req.xhr ||
    accept.includes("application/json") ||
    contentType.includes("application/json") ||
    req.path.endsWith("-json") ||
    req.path.includes("/ai-generate") ||
    req.path.includes("/syllabus-extract") ||
    req.path.includes("/syllabus-generate") ||
    req.path.includes("/generate-problem") ||
    req.path.includes("/generate-question")
  );
}

function renderServiceUnavailable(req, res, customErr = null) {
  const errId = createErrorId();
  const classified = customErr
    ? classifyMongoError(customErr)
    : dbState.lastErrorCode === "ATLAS_TLS_OR_IP_BLOCKED"
    ? {
        code: "ATLAS_TLS_OR_IP_BLOCKED",
        userMessage: "Database connection is temporarily unavailable. Verify MongoDB Atlas Network Access (IP Access List) and retry.",
      }
    : classifyMongoError(null);
  console.warn(`[HTTP 503] [${errId}] ${req.method} ${req.originalUrl} -> ${classified.code}`);
  if (wantsJsonResponse(req)) {
    return res.status(503).json({
      success: false,
      code: classified.code,
      errorId: errId,
      message: `${classified.userMessage} (Ref: ${errId})`,
    });
  }
  return res.status(503).render("error", {
    statusCode: 503,
    title: "Database Temporarily Unavailable",
    message: `${classified.userMessage} Reference ID: ${errId}`,
  });
}

function requireDbReady(req, res, next) {
  if (isDbReady()) {
    return next();
  }
  return renderServiceUnavailable(req, res);
}

module.exports = {
  connectInitial,
  getMongooseConnectionOptions,
  classifyMongoError,
  logThrottledMongoError,
  isDbReady,
  getHealthSnapshot,
  createErrorId,
  isMongoConnectivityError,
  wantsJsonResponse,
  renderServiceUnavailable,
  requireDbReady,
};
