const express = require("express");
const app = express();
const path = require("path");
const crypto = require("crypto");
const mongoose = require("mongoose");
const topicResources = require("./topicResources");

const passport = require("passport");
const LocalStrategy = require("passport-local");
const User = require("./models/profile.js");
const Quiz = require("./models/quiz.js");
const QuizAssignment = require("./models/quizAssignment.js");
const QuizAttempt = require("./models/quizAttempt.js");
const { buildStudentAssessmentsRouter, loadStudentAssignedQuizzesData } = require("./routes/studentAssessments.js");
const buildInterviewRouter = require("./routes/interview.js");
const session = require("express-session");
const MongoStore = require("connect-mongo");
require("dotenv").config();
const db = require("./services/db.js");
const { computeStudentAnalytics, parseValidDate } = require("./services/studentAnalytics");

// Database Configuration Resolver & Loopback Detector
function isLoopbackUri(uriString) {
  if (!uriString || typeof uriString !== "string") return false;
  try {
    const atIndex = uriString.indexOf("@");
    const protoEnd = uriString.indexOf("://");
    if (protoEnd === -1) return false;

    const hostAndRest = atIndex !== -1 ? uriString.substring(atIndex + 1) : uriString.substring(protoEnd + 3);
    const slashIdx = hostAndRest.indexOf("/");
    const questionIdx = hostAndRest.indexOf("?");
    let hostPortion = hostAndRest;
    if (slashIdx !== -1) {
      hostPortion = hostPortion.substring(0, slashIdx);
    } else if (questionIdx !== -1) {
      hostPortion = hostPortion.substring(0, questionIdx);
    }

    const hosts = hostPortion.split(",").map((h) => h.trim().toLowerCase());
    for (const h of hosts) {
      const colonIdx = h.lastIndexOf(":");
      const hostOnly = colonIdx !== -1 && !h.endsWith("]") ? h.substring(0, colonIdx) : h;
      const cleanHost = hostOnly.replace(/^[|]$/g, "");

      if (
        cleanHost === "localhost" ||
        cleanHost === "127.0.0.1" ||
        cleanHost === "::1" ||
        cleanHost === "0.0.0.0" ||
        cleanHost === "0" ||
        cleanHost.startsWith("127.") ||
        cleanHost.endsWith(".localhost")
      ) {
        return true;
      }
    }
  } catch (_) {
    if (/(?:@|\/\/)(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)(?::|\/|\?|,|$)/i.test(uriString)) {
      return true;
    }
  }
  return false;
}

function resolveDatabaseUri() {
  const isProd = process.env.NODE_ENV === "production";
  const canonical = process.env.MONGODB_URI;
  const legacyAtlas = process.env.ATLAS_URL;
  const aliasMongo = process.env.MONGO_URI;
  const aliasDatabase = process.env.DATABASE_URL;

  let candidate = (canonical || legacyAtlas || aliasMongo || aliasDatabase || "").trim();

  if (canonical && legacyAtlas && canonical.trim() !== legacyAtlas.trim()) {
    console.warn(
      "[Database Configuration] Both MONGODB_URI and ATLAS_URL are defined. " +
      "Using MONGODB_URI as the canonical database connection string."
    );
  }

  if (isProd) {
    if (!candidate) {
      return { isValid: false, uri: null, error: "MISSING_PRODUCTION_URI" };
    }
    if (!/^mongodb(\+srv)?:\/\//i.test(candidate)) {
      return { isValid: false, uri: null, error: "INVALID_PROTOCOL" };
    }
    if (isLoopbackUri(candidate)) {
      return { isValid: false, uri: null, error: "LOOPBACK_IN_PRODUCTION" };
    }
    return { isValid: true, uri: candidate };
  }

  if (!candidate) {
    candidate = "mongodb://127.0.0.1:27017/learnsmart";
  }

  return { isValid: true, uri: candidate };
}

const isProduction = process.env.NODE_ENV === "production";
const dbConfig = resolveDatabaseUri();
if (isProduction && !dbConfig.isValid) {
  console.error("[FATAL] Production database configuration invalid:", dbConfig.error);
  process.exit(1);
}
const dburl = dbConfig.uri || "mongodb://127.0.0.1:27017/learnsmart";
const DEFAULT_SESSION_MAX_AGE = 24 * 60 * 60 * 1000;
const REMEMBER_ME_MAX_AGE = 30 * 24 * 60 * 60 * 1000;

// HTTP Security Headers (Helmet) mounted at the very front of the middleware chain
const { defaultSecurityHeaders } = require("./services/securityHeaders");
app.use(defaultSecurityHeaders);

// Reverse proxy support
const trustProxyVal = process.env.TRUST_PROXY;
if (isProduction && trustProxyVal !== undefined) {
  const parsedProxy = parseInt(trustProxyVal, 10);
  app.set("trust proxy", isNaN(parsedProxy) ? trustProxyVal : parsedProxy);
} else {
  app.set("trust proxy", 1);
}

// Body Parsers & Static Assets
app.use(express.json());
app.use(express.urlencoded({ extended: true, limit: "2mb" }));
app.use(express.static(path.join(__dirname, "/public")));
app.set("views", path.join(__dirname, "views"));
app.set("view engine", "ejs");

// Auth & RBAC Middlewares
function isAuthenticated(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated()) {
    return next();
  }
  return res.redirect("/login");
}

function isAdmin(req, res, next) {
  if (!req.isAuthenticated || !req.isAuthenticated()) {
    return res.redirect("/login");
  }
  if (!req.user || !req.user.isAdmin) {
    return res.status(403).render("error", {
      statusCode: 403,
      title: "Access Denied",
      message: "You do not have permission to view this admin resource.",
    });
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated() && req.user && req.user.isAdmin) {
    return next();
  }
  if (req.xhr || req.headers.accept?.includes("json") || req.path.startsWith("/api/")) {
    return res.status(403).json({
      success: false,
      error: "Access denied. Administrator privileges required.",
    });
  }
  if (!req.isAuthenticated || !req.isAuthenticated()) {
    return res.redirect("/login");
  }
  return res.status(403).render("error", {
    title: "Administrator Access Restricted",
    message: "You must be signed in with an authorized LearnSmart administrator account to access this page.",
    statusCode: 403,
  });
}

function isStudent(req, res, next) {
  if (!req.isAuthenticated || !req.isAuthenticated()) {
    return res.redirect("/login");
  }
  if (req.user && req.user.isAdmin) {
    return res.status(403).render("error", {
      statusCode: 403,
      title: "Student Feature Restricted",
      message: "Administrator accounts cannot access student quiz or dashboard pages.",
    });
  }
  return next();
}

function parseValidIndex(rawIndex, length) {
  if (typeof rawIndex !== "string" && typeof rawIndex !== "number") return -1;
  const str = String(rawIndex).trim();
  if (!/^\d+$/.test(str)) return -1;
  const idx = Number.parseInt(str, 10);
  return idx >= 0 && idx < length ? idx : -1;
}

// Session Secret Resolution
let resolvedSessionSecret = process.env.SESSION_SECRET;
if (isProduction) {
  if (!resolvedSessionSecret || resolvedSessionSecret.trim().length < 16) {
    console.error("[FATAL] SESSION_SECRET (min 16 chars) is required in production.");
    process.exit(1);
  }
} else if (!resolvedSessionSecret) {
  resolvedSessionSecret = crypto.randomBytes(32).toString("hex");
  console.warn(
    "[SECURITY NOTICE] No SESSION_SECRET specified in development. Using ephemeral session secret."
  );
}

// Health Check & Favicon before DB gate / session middleware
app.get("/favicon.ico", (_req, res) => res.status(204).end());

app.get("/health", (_req, res) => {
  const mongo = db.getHealthSnapshot();
  const isDbReady = mongo.connected;
  const statusCode = isDbReady ? 200 : 503;

  res.status(statusCode).json({
    ok: isDbReady,
    status: isDbReady ? "healthy" : "unhealthy",
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    database: isDbReady ? "connected" : "disconnected",
    server: "running",
    mongodb: mongo,
    service: "LearnSmart — AI-Powered Learning Platform",
  });
});

// Fail fast on DB-backed routes when MongoDB is disconnected
app.use((req, res, next) => {
  if (db.isDbReady()) {
    return next();
  }
  const publicOfflineRoutes = new Set(["/", "/terms", "/privacy"]);
  if (publicOfflineRoutes.has(req.path)) {
    res.locals.currentUser = null;
    res.locals.csrfToken = "";
    if (req.path === "/") return res.render("home.ejs");
    if (req.path === "/terms") return res.render("terms");
    if (req.path === "/privacy") return res.render("privacy");
  }
  return db.renderServiceUnavailable(req, res);
});

// MongoDB Session Store
const store = MongoStore.create({
  mongoUrl: dburl,
  mongoOptions: db.getMongooseConnectionOptions(),
  crypto: {
    secret: resolvedSessionSecret,
  },
  touchAfter: 24 * 3600,
});

store.on("error", (error) => {
  db.logThrottledMongoError("Session store error", error);
});
if (store.clientP && typeof store.clientP.catch === "function") {
  store.clientP.catch((error) => {
    db.logThrottledMongoError("Session store client init error", error);
  });
}

// Hardened Session Cookie Configuration
const sessionOptions = {
  name: "learnsmart.sid",
  store,
  secret: resolvedSessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "strict" : "lax",
    maxAge: DEFAULT_SESSION_MAX_AGE,
  },
};
app.use(session(sessionOptions));

// Passport Configuration
app.use(passport.initialize());
app.use(passport.session());
passport.use(new LocalStrategy(User.authenticate()));
passport.serializeUser(User.serializeUser());
passport.deserializeUser(User.deserializeUser());

// Current User Middleware
app.use((req, res, next) => {
  res.locals.currentUser = req.user || null;
  next();
});

// Session-Bound CSRF Protection Middleware
const { csrfProtection, rotateCsrfToken } = require("./services/csrfProtection");
app.use(csrfProtection);

app.get("/api/csrf-token", (req, res) => {
  res.json({
    success: true,
    csrfToken: req.csrfToken ? req.csrfToken() : ((req.session && req.session.csrfToken) || ""),
  });
});

function saveSession(req) {
  return new Promise((resolve, reject) => {
    if (!req.session) return resolve();
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

// MongoDB Connection & Safe Optional Admin Provisioning
async function ensureAdminExists() {
  try {
    const adminCount = await User.countDocuments({ isAdmin: true });
    if (adminCount === 0) {
      const initialUsername = (process.env.ADMIN_INITIAL_USERNAME || "").trim();
      const initialPassword = process.env.ADMIN_INITIAL_PASSWORD || "";
      const initialEmail = (process.env.ADMIN_INITIAL_EMAIL || "admin@learnsmart.edu").trim();

      if (initialUsername && initialPassword) {
        const existingUser = await User.findOne({ username: initialUsername });
        if (existingUser) {
          existingUser.isAdmin = true;
          if (initialEmail) existingUser.email = initialEmail;
          await existingUser.save();
        } else {
          const newAdmin = new User({
            username: initialUsername,
            email: initialEmail,
            educationLevel: "Postgraduate Level",
            isAdmin: true,
          });
          await User.register(newAdmin, initialPassword);
        }
      } else {
        console.log(
          "[SECURITY NOTICE] No administrator account currently exists. Run 'npm run create-admin' or POST /admin/bootstrap with ADMIN_SETUP_KEY."
        );
      }
    }
  } catch (err) {
    console.warn("Admin initialization notice:", err.message);
  }
}

async function connectDatabase() {
  const config = resolveDatabaseUri();
  if (!config.isValid) {
    if (isProduction) {
      console.error("[FATAL] Production database configuration is invalid. Halting startup.");
      process.exit(1);
    }
    return false;
  }

  try {
    const connected = await db.connectInitial(config.uri);
    if (connected) {
      await ensureAdminExists();
    } else if (isProduction) {
      console.error("[FATAL] Initial production database connection failed. Server halting.");
      process.exit(1);
    }
    return connected;
  } catch (err) {
    db.logThrottledMongoError("Database connect error", err);
    if (isProduction) {
      process.exit(1);
    }
    return false;
  }
}

// Official Google GenAI SDK & Centralized Services
const { GoogleGenAI } = require("@google/genai");
const geminiService = require("./services/geminiService");
const {
  getActiveApiKey,
  runGemini,
  extractJson,
  validateQuizQuestion,
  SUPPORTED_MODELS,
  QUIZ_JSON_SCHEMA,
} = geminiService;

// Production Rate Limiting Services
const {
  loginLimiter,
  signupLimiter,
  quizLimiter,
} = require("./services/rateLimiter");

app.locals.rateLimiters = {
  loginLimiter,
  signupLimiter,
  quizLimiter,
};

async function run(promptMsg, options = 15000) {
  return runGemini(promptMsg, options);
}

function extractJsonArray(rawText) {
  if (!rawText || typeof rawText !== "string") return null;
  let clean = rawText.trim();
  clean = clean.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();

  try {
    const direct = JSON.parse(clean);
    if (Array.isArray(direct) && direct.length > 0) return direct;
  } catch (_) {}

  const start = clean.indexOf("[");
  const end = clean.lastIndexOf("]");
  if (start !== -1 && end !== -1 && end > start) {
    try {
      const parsed = JSON.parse(clean.substring(start, end + 1));
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch (e) {
      console.warn("Failed substring JSON parse:", e.message);
    }
  }
  return null;
}

// Educational curriculum quiz fallback for guaranteed 100% quiz generation availability
function generateFallbackQuiz(topic, educationLevel, difficulty) {
  const normTopic = (topic || "General").trim().toLowerCase();

  if (normTopic.includes("c++") || normTopic.includes("cpp") || normTopic.includes("c plus plus")) {
    const beginnerCpp = [
      {
        question: "Which header file is required for standard input and output streams (std::cout, std::cin) in C++?",
        options: ["<iostream>", "<stdio.h>", "<conio.h>", "<fstream>"],
        answer: "<iostream>",
        explanation: "<iostream> defines standard stream objects like cout, cin, and cerr.",
      },
      {
        question: "What is the primary difference between a struct and a class in C++?",
        options: [
          "Members of a class are private by default, while members of a struct are public by default",
          "Classes cannot have member functions",
          "Structs cannot inherit other structs",
          "Classes are value types while structs are reference types",
        ],
        answer: "Members of a class are private by default, while members of a struct are public by default",
        explanation: "In C++, class members default to private whereas struct members default to public.",
      },
      {
        question: "Which operator is used to allocate memory dynamically on the heap in modern C++?",
        options: ["new", "malloc", "alloc", "create"],
        answer: "new",
        explanation: "The 'new' operator allocates heap memory and calls the constructor.",
      },
      {
        question: "What does the scope resolution operator (::) do in C++?",
        options: [
          "Qualifies identifiers belonging to a specific namespace or class scope",
          "Performs pointer dereferencing",
          "Compares equality between two objects",
          "Defines bitwise shifting",
        ],
        answer: "Qualifies identifiers belonging to a specific namespace or class scope",
        explanation: "The '::' operator resolves names to their enclosing namespace or class.",
      },
      {
        question: "Which keyword is used to prevent modifications to a variable's value in C++?",
        options: ["const", "final", "static", "readonly"],
        answer: "const",
        explanation: "'const' enforces immutability for variables, references, and member functions.",
      },
    ];
    const intermediateCpp = [
      {
        question: "Which keyword enables runtime (dynamic) polymorphism in C++?",
        options: ["virtual", "inline", "static", "friend"],
        answer: "virtual",
        explanation: "Declaring a base class function as 'virtual' enables dynamic dispatch in derived classes.",
      },
      {
        question: "Which smart pointer provides exclusive ownership in Modern C++?",
        options: ["std::unique_ptr", "std::shared_ptr", "std::weak_ptr", "std::auto_ptr"],
        answer: "std::unique_ptr",
        explanation: "std::unique_ptr enforces unique ownership and cannot be copied, only moved.",
      },
    ];
    let pool = beginnerCpp;
    if (difficulty === "advanced" || difficulty === "college-advanced") {
      pool = [...intermediateCpp, ...beginnerCpp].slice(0, 5);
    }
    return pool.slice(0, 5);
  }

  if (normTopic.includes("python")) {
    return [
      {
        question: "Which of the following data structures is immutable in Python?",
        options: ["Tuple", "List", "Dictionary", "Set"],
        answer: "Tuple",
        explanation: "Tuples cannot be modified after creation, making them immutable.",
      },
      {
        question: "Which keyword is used to define a function in Python?",
        options: ["def", "function", "func", "define"],
        answer: "def",
        explanation: "'def' introduces a function definition in Python syntax.",
      },
      {
        question: "What is the output of `type([1, 2, 3])` in Python?",
        options: ["<class 'list'>", "<class 'array'>", "<class 'tuple'>", "<class 'set'>"],
        answer: "<class 'list'>",
        explanation: "Square brackets denote list instances in Python.",
      },
      {
        question: "Which built-in function returns the number of elements in a container in Python?",
        options: ["len()", "size()", "count()", "length()"],
        answer: "len()",
        explanation: "len() computes the length of strings, lists, tuples, and dictionaries.",
      },
      {
        question: "How are runtime exceptions handled in Python?",
        options: ["try / except blocks", "try / catch blocks", "do / rescue blocks", "attempt / error blocks"],
        answer: "try / except blocks",
        explanation: "Python uses 'try' followed by one or more 'except' blocks for exception handling.",
      },
    ];
  }

  if (normTopic.includes("java")) {
    return [
      {
        question: "What is the signature of the entry point method in a standard Java application?",
        options: ["public static void main(String[] args)", "public void main(String[] args)", "static void start(String[] args)", "void main()"],
        answer: "public static void main(String[] args)",
        explanation: "JVM requires 'public static void main(String[] args)' as the execution entry point.",
      },
      {
        question: "Which keyword is used to inherit a class in Java?",
        options: ["extends", "implements", "inherits", "super"],
        answer: "extends",
        explanation: "'extends' is used for class inheritance, while 'implements' is used for interface realization.",
      },
      {
        question: "Which memory region in the JVM holds object instances?",
        options: ["Heap Memory", "Stack Memory", "PC Register", "Native Method Stack"],
        answer: "Heap Memory",
        explanation: "Object instances are allocated on the Java Heap and managed by the Garbage Collector.",
      },
      {
        question: "What does `.equals()` compare for standard String objects in Java?",
        options: ["Logical character content equivalence", "Only thread ID", "Only array length", "Classloader hash"],
        answer: "Logical character content equivalence",
        explanation: "String.equals() evaluates character-by-character value equality.",
      },
      {
        question: "Which interface defines the `run()` method for a Java Thread task?",
        options: ["Runnable", "Executable", "Callable", "Threadable"],
        answer: "Runnable",
        explanation: "java.lang.Runnable defines the single `run()` method.",
      },
    ];
  }

  const capTopic = (topic || "General Knowledge").trim();
  const displayTopic = capTopic.charAt(0).toUpperCase() + capTopic.slice(1);
  return [
    {
      question: `What is the foundational purpose of ${displayTopic}?`,
      options: [
        `Core principles and methods governing ${displayTopic}`,
        "A deprecated legacy standard",
        "An isolated mathematical anomaly",
        "A proprietary single-vendor lock",
      ],
      answer: `Core principles and methods governing ${displayTopic}`,
      explanation: `${displayTopic} provides foundational methodologies and practical principles in its domain.`,
    },
    {
      question: `Which approach reflects best practice when applying ${displayTopic}?`,
      options: [
        "Modular design, clear conventions, and systematic testing",
        "Avoiding documentation and validation",
        "Hardcoding secrets into source files",
        "Skipping edge-case analysis",
      ],
      answer: "Modular design, clear conventions, and systematic testing",
      explanation: `Reliable mastery of ${displayTopic} emphasizes modularity, clarity, and validation.`,
    },
    {
      question: `How is proficiency in ${displayTopic} most effectively measured?`,
      options: [
        "Structured problem-solving and accurate benchmarking",
        "Random guessing without review",
        "Ignoring correctness guarantees",
        "Skipping conceptual prerequisites",
      ],
      answer: "Structured problem-solving and accurate benchmarking",
      explanation: `Structured evaluation measures real comprehension in ${displayTopic}.`,
    },
    {
      question: `What is a common pitfall when learning ${displayTopic}?`,
      options: [
        "Overlooking foundational prerequisites and boundary cases",
        "Reviewing worked examples carefully",
        "Testing edge cases systematically",
        "Consulting authoritative references",
      ],
      answer: "Overlooking foundational prerequisites and boundary cases",
      explanation: `Mastering prerequisites and boundary conditions prevents frequent mistakes in ${displayTopic}.`,
    },
    {
      question: `Why does mastering ${displayTopic} strengthen engineering readiness?`,
      options: [
        "It improves analytical reasoning and practical execution",
        "It eliminates all need for design reviews",
        "It applies only to obsolete hardware",
        "It prevents writing maintainable code",
      ],
      answer: "It improves analytical reasoning and practical execution",
      explanation: `Deep comprehension of ${displayTopic} builds stronger problem-solving skills.`,
    },
  ];
}

// ==========================================
// PUBLIC & LANDING ROUTES
// ==========================================
app.get("/", async (_req, res) => {
  try {
    res.render("home.ejs");
  } catch (e) {
    console.error("Error rendering home:", e);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Page Load Error",
      message: "Unable to load the home page right now.",
    });
  }
});

app.get("/terms", (_req, res) => {
  res.render("terms");
});

app.get("/privacy", (_req, res) => {
  res.render("privacy");
});

// ==========================================
// PERSONAL AI QUIZ ENGINE
// ==========================================
app.get("/quiz", async (req, res) => {
  try {
    if (!req.isAuthenticated || !req.isAuthenticated()) {
      return res.redirect("/login");
    }
    if (req.user && req.user.isAdmin) {
      return res.render("quiz", { error: "admin" });
    }
    res.render("quiz", { error: null });
  } catch (e) {
    console.error("Error rendering quiz page:", e);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Quiz Page Error",
      message: "Unable to load the quiz portal right now.",
    });
  }
});

app.post("/quizmaker", quizLimiter, isStudent, async (req, res) => {
  try {
    const rawTopic = req.body.topic;
    const topic = typeof rawTopic === "string" && rawTopic.trim() ? rawTopic.trim() : "General Knowledge";
    const educationLevel = req.user?.educationLevel || "Higher Secondary (Classes 11-12)";

    let difficulty = "general";
    switch (educationLevel) {
      case "Primary (Classes 1-5)":
        difficulty = "beginner";
        break;
      case "Middle (Classes 6-8)":
        difficulty = "easy";
        break;
      case "Secondary (Classes 9-10)":
        difficulty = "intermediate";
        break;
      case "Higher Secondary (Classes 11-12)":
        difficulty = "advanced";
        break;
      case "1st Year":
      case "2nd Year":
        difficulty = "college-basic";
        break;
      case "3rd Year":
      case "4th Year":
        difficulty = "college-advanced";
        break;
      default:
        difficulty = "intermediate";
        break;
    }

    let quiz = null;
    let generationSource = "fallback";

    // 1. Attempt AI Generation with Gemini
    try {
      const activeKey = getActiveApiKey();
      if (activeKey) {
        const aiResult = await geminiService.generateQuizQuestions({
          topic,
          educationLevel,
          difficulty,
          count: 5,
        });
        if (aiResult && Array.isArray(aiResult.questions) && aiResult.questions.length >= 5) {
          const validated = aiResult.questions.map((q) => validateQuizQuestion(q)).filter(Boolean);
          if (validated.length >= 5) {
            quiz = validated.slice(0, 5);
            generationSource = "ai";
          }
        }
      }
    } catch (aiErr) {
      console.warn("AI generation exception, trying fallback:", aiErr.message);
    }

    // Also try Interactions API path if active key is configured and primary did not populate
    if ((!quiz || quiz.length < 5) && getActiveApiKey()) {
      try {
        const prompt = `Create a 5-question multiple choice quiz on the topic "${topic}" appropriate for ${educationLevel} (${difficulty} difficulty level). Output ONLY raw JSON array.`;
        const aiRaw = await run(prompt, { schema: QUIZ_JSON_SCHEMA, timeoutMs: 25000 });
        if (aiRaw) {
          const candidateQuestions = extractJson(aiRaw) || extractJsonArray(aiRaw);
          if (Array.isArray(candidateQuestions)) {
            const validatedQuestions = candidateQuestions.map((c) => validateQuizQuestion(c)).filter(Boolean);
            if (validatedQuestions.length >= 5) {
              quiz = validatedQuestions.slice(0, 5);
              generationSource = "ai";
            }
          }
        }
      } catch (e) {
        console.warn("Secondary AI quiz call warning:", e.message);
      }
    }

    // 2. Guaranteed curriculum fallback if AI is unconfigured or unavailable
    if (!quiz || !Array.isArray(quiz) || quiz.length < 5) {
      quiz = generateFallbackQuiz(topic, educationLevel, difficulty);
      generationSource = "fallback";
    }

    quiz = quiz.map((q, idx) => {
      const validated = validateQuizQuestion(q);
      if (validated) return validated;
      return {
        question: String(q && q.question ? q.question : `Question ${idx + 1}`).trim(),
        options: Array.isArray(q && q.options) ? q.options.map(String) : [],
        answer: String((q && q.answer) || ""),
        explanation: String((q && q.explanation) || `The correct answer is ${q && q.answer}.`).trim(),
      };
    });

    const attemptId = crypto.randomBytes(16).toString("hex");
    if (!req.session.activeQuizzes) {
      req.session.activeQuizzes = {};
    }

    const now = Date.now();
    Object.keys(req.session.activeQuizzes).forEach((id) => {
      if (now - req.session.activeQuizzes[id].createdAt > 3600000) {
        delete req.session.activeQuizzes[id];
      }
    });
    const activeKeys = Object.keys(req.session.activeQuizzes);
    if (activeKeys.length > 10) {
      delete req.session.activeQuizzes[activeKeys[0]];
    }

    // Server-authoritative storage (answer keys NEVER sent to client)
    req.session.activeQuizzes[attemptId] = {
      attemptId,
      userId: String(req.user._id),
      topic,
      educationLevel,
      difficulty,
      generationSource,
      createdAt: now,
      submitted: false,
      questions: quiz.map((q, idx) => ({
        index: idx,
        question: q.question,
        options: q.options,
        answer: q.answer,
        explanation: q.explanation,
      })),
    };
    await saveSession(req);

    // Client receives sanitized questions and options only — NO answer keys
    const clientQuiz = quiz.map((q) => ({
      question: q.question,
      options: q.options,
    }));

    res.render("quizgive.ejs", {
      quiz: clientQuiz,
      topic,
      educationLevel,
      difficulty,
      attemptId,
      generationSource,
    });
  } catch (e) {
    console.error("Error in /quizmaker:", e);
    res.status(502).render("error", {
      statusCode: 502,
      title: "Quiz Generation Notice",
      message: "An issue occurred while generating the quiz. Please return to the quiz page and try again.",
    });
  }
});

app.post("/submit-quiz", isStudent, async (req, res) => {
  let lockedActiveQuiz = null;
  try {
    const attemptId = (req.body.attemptId || "").trim();
    if (!attemptId) {
      return res.status(400).render("error", {
        statusCode: 400,
        title: "Invalid Submission",
        message: "No quiz attempt identifier was provided. Please return to the quiz page and take a quiz.",
      });
    }

    const activeQuizzes = req.session.activeQuizzes || {};
    const activeQuiz = activeQuizzes[attemptId];
    if (!activeQuiz) {
      return res.status(400).render("error", {
        statusCode: 400,
        title: "Quiz Expired or Invalid",
        message: "This quiz session does not exist, has expired, or has already been submitted. Please start a new quiz.",
      });
    }

    if (activeQuiz.userId && activeQuiz.userId !== String(req.user._id)) {
      return res.status(403).render("error", {
        statusCode: 403,
        title: "Unauthorized Quiz Attempt",
        message: "This quiz session belongs to another user account.",
      });
    }

    if (Date.now() - activeQuiz.createdAt > 3600000) {
      delete activeQuizzes[attemptId];
      return res.status(400).render("error", {
        statusCode: 400,
        title: "Quiz Expired",
        message: "Your quiz session has timed out. Please generate a new quiz.",
      });
    }

    if (activeQuiz.submitted) {
      return res.redirect("/progress");
    }
    activeQuiz.submitted = true;
    lockedActiveQuiz = activeQuiz;

    let score = 0;
    const results = [];
    const questions = activeQuiz.questions;
    const totalQuestions = questions.length;

    for (let i = 0; i < totalQuestions; i++) {
      const qObj = questions[i];
      const submittedAnswer = typeof req.body[`q${i}`] === "string" ? req.body[`q${i}`].trim() : "";
      const isAllowedOption = qObj.options.includes(submittedAnswer);
      const isCorrect = isAllowedOption && submittedAnswer === qObj.answer;
      if (isCorrect) score++;

      results.push({
        questionNumber: i + 1,
        question: qObj.question,
        yourAnswer: isAllowedOption ? submittedAnswer : (submittedAnswer ? "Invalid choice" : "Unanswered"),
        correctAnswer: qObj.answer,
        isCorrect,
        explanation: qObj.explanation || "",
      });
    }

    const percentage = totalQuestions > 0 ? Math.round((score / totalQuestions) * 100) : 0;
    const topic = activeQuiz.topic || "General";
    const difficulty = activeQuiz.difficulty || "general";

    const user = await User.findById(req.user._id);
    if (!user) {
      throw new Error("Authenticated user record could not be loaded for quiz persistence.");
    }
    if (!user.quizzes) user.quizzes = [];
    const alreadySaved = user.quizzes.some((q) => q.attemptId === attemptId);
    if (!alreadySaved) {
      user.quizzes.push({
        attemptId,
        topic,
        difficulty,
        score,
        totalQuestions,
        percentage,
        date: new Date(),
        results,
      });

      if (!user.testScores) user.testScores = [];
      const topicScoreEntry = user.testScores.find(
        (ts) => ts.topic.toLowerCase() === topic.toLowerCase()
      );
      if (topicScoreEntry) {
        topicScoreEntry.scores.push(percentage);
      } else {
        user.testScores.push({ topic, scores: [percentage] });
      }
      await user.save();
    }

    req.session.lastQuizResult = {
      topic,
      score,
      total: totalQuestions,
      percentage,
      results,
    };

    delete activeQuizzes[attemptId];
    lockedActiveQuiz = null;
    await saveSession(req);

    res.render("quiz-result.ejs", {
      topic,
      score,
      total: totalQuestions,
      percentage,
      results,
    });
  } catch (err) {
    if (lockedActiveQuiz) {
      lockedActiveQuiz.submitted = false;
    }
    console.error("Error scoring quiz:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Quiz Evaluation Notice",
      message: "We could not save your quiz attempt due to a temporary issue. Please try again.",
    });
  }
});

app.post("/generate-resource", isStudent, async (req, res) => {
  try {
    const requestedTopic = typeof req.body.topic === "string" ? req.body.topic.trim() : "";
    const sessionResult = req.session?.lastQuizResult;
    let topic = requestedTopic || "General";
    let quizResults = [];

    if (sessionResult && Array.isArray(sessionResult.results) && (!requestedTopic || sessionResult.topic === requestedTopic)) {
      topic = sessionResult.topic;
      quizResults = sessionResult.results;
    } else if (req.body.quizResults) {
      try {
        const parsed = typeof req.body.quizResults === "string" ? JSON.parse(req.body.quizResults) : req.body.quizResults;
        if (Array.isArray(parsed)) quizResults = parsed;
      } catch (_) {}
    }

    const score = quizResults.filter((q) => q.isCorrect).length;
    const total = quizResults.length || 5;
    const percentage = total > 0 ? Math.round((score / total) * 100) : 0;

    let resource = null;
    try {
      const prompt = `You are an intelligent learning assistant. A student completed a quiz on **"${topic}"** (${score}/${total}, ${percentage}%).\nPerformance:\n${JSON.stringify(quizResults, null, 2)}\nGenerate a concise markdown study roadmap covering Performance Summary, Weak Areas, Practice Problems, and Recommended Next Steps.`;
      if (getActiveApiKey()) {
        const aiOut = await geminiService.generateTextContent(prompt);
        resource = aiOut?.text || null;
      }
    } catch (aiErr) {
      console.warn("AI resource generation notice:", aiErr.message);
    }

    const norm = topic.toLowerCase();
    let matched = topicResources.find((t) => t.topic.toLowerCase() === norm);
    if (!matched) {
      if (norm.includes("c++") || norm.includes("cpp") || norm.includes("c plus plus")) {
        matched = topicResources.find((t) => t.topic === "C++");
      } else if (norm.includes("c ") || norm === "c") {
        matched = topicResources.find((t) => t.topic === "C Programming");
      } else if (norm.includes("python")) {
        matched = topicResources.find((t) => t.topic === "Python");
      } else if (norm.includes("java")) {
        matched = topicResources.find((t) => t.topic === "Java");
      } else {
        matched = topicResources[0];
      }
    }

    const videos = matched?.videos || [
      { title: `${topic} Complete Tutorial`, url: `https://www.youtube.com/results?search_query=${encodeURIComponent(topic + " tutorial")}` },
    ];
    const articles = matched?.articles || [
      { title: `${topic} Documentation & Reference`, url: `https://www.google.com/search?q=${encodeURIComponent(topic + " documentation")}` },
    ];

    if (!resource || resource.trim() === "") {
      resource = `### Focus & Improvement Areas\n- **Core Principles**: Review key definitions and architecture in **${topic}**.\n- **Practical Application**: Practice targeted exercises covering your missed questions.\n\n### Recommended Next Steps\n- Explore the video tutorials and guides below.\n- Retake an assessment on LearnSmart to track improvement.`;
    }

    if (req.user && req.user._id) {
      const user = await User.findById(req.user._id);
      if (user) {
        if (!user.resources) user.resources = [];
        user.resources.push({ topic, content: resource });
        await user.save();
      }
    }

    res.render("resource-page.ejs", {
      topic,
      resource,
      score,
      total,
      percentage,
      quizResults,
      videos,
      articles,
    });
  } catch (e) {
    console.error("Error generating resource:", e);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Resource Generation Notice",
      message: "We could not generate your personalized learning plan right now. Please try again.",
    });
  }
});

// ==========================================
// STUDENT ASSESSMENTS & INTERVIEW PREPARATION HUB
// ==========================================
app.use("/assigned-quizzes", buildStudentAssessmentsRouter({ isStudent }));
app.use("/interview", buildInterviewRouter({ isStudent }));

app.get("/dashboard", isStudent, async (req, res) => {
  try {
    const [user, assignedData] = await Promise.all([
      User.findById(req.user._id).lean(),
      loadStudentAssignedQuizzesData(req.user._id),
    ]);
    if (!user) return res.redirect("/login");
    const analytics = computeStudentAnalytics(user);

    res.render("dashboard", {
      user,
      analytics,
      assignedCards: assignedData.cards || [],
      institutionalAttempts: assignedData.allSubmittedAttempts || [],
    });
  } catch (err) {
    console.error("Dashboard fetch error:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Dashboard Error",
      message: "Unable to load your dashboard right now.",
    });
  }
});

app.get("/progress", isStudent, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).lean();
    if (!user) return res.redirect("/login");
    const analytics = computeStudentAnalytics(user);
    const testScores = user.testScores || [];

    res.render("progress", { testScores, user, analytics });
  } catch (err) {
    console.error("Progress fetch error:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Progress Error",
      message: "Unable to load your progress analytics right now.",
    });
  }
});

app.get("/quiz/review/:attemptIdOrIndex", isStudent, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).lean();
    if (!user) return res.redirect("/login");

    const param = (req.params.attemptIdOrIndex || "").trim();
    const rawQuizzes = Array.isArray(user.quizzes) ? user.quizzes : [];
    const quizzes = [...rawQuizzes].sort((a, b) => {
      const da = parseValidDate(a.date);
      const dbDate = parseValidDate(b.date);
      return (da ? da.getTime() : 0) - (dbDate ? dbDate.getTime() : 0);
    });

    let quiz = quizzes.find(
      (q) =>
        (q.attemptId && String(q.attemptId) === param) ||
        (q._id && String(q._id) === param)
    );
    if (!quiz && /^\d+$/.test(param)) {
      const idx = parseInt(param, 10);
      if (idx >= 0 && idx < quizzes.length) {
        quiz = quizzes[idx];
      }
    }

    if (!quiz) {
      return res.status(404).render("error", {
        statusCode: 404,
        title: "Assessment Not Found",
        message: "The requested quiz attempt could not be found in your learning history.",
      });
    }

    const results = quiz.results || [];
    const score =
      typeof quiz.score === "number" && !isNaN(quiz.score)
        ? quiz.score
        : results.filter((r) => r.isCorrect).length;
    const total =
      typeof quiz.totalQuestions === "number" && quiz.totalQuestions > 0
        ? quiz.totalQuestions
        : results.length;
    const percentage =
      typeof quiz.percentage === "number" && !isNaN(quiz.percentage)
        ? quiz.percentage
        : total > 0
          ? Math.round((score / total) * 100)
          : 0;

    res.render("quiz-result.ejs", {
      topic: quiz.topic || "General",
      score,
      total,
      percentage,
      results,
      isReview: true,
    });
  } catch (err) {
    console.error("Error retrieving quiz review:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Quiz Review Notice",
      message: "An issue occurred while loading your quiz attempt review.",
    });
  }
});

app.get("/api/student/analytics", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).lean();
    if (!user) return res.status(404).json({ success: false, error: "User not found" });
    const analytics = computeStudentAnalytics(user);
    res.json({ success: true, ...analytics });
  } catch (err) {
    console.error("Student analytics error:", err);
    res.status(500).json({ success: false, error: "Failed to load student analytics" });
  }
});

app.get("/delete", requireAdmin, (_req, res) => {
  res.status(403).json({
    success: false,
    error: "Direct deletion endpoint is disabled.",
  });
});

app.get("/user", isAuthenticated, (req, res) => {
  const { _id, email, username, educationLevel, isAdmin: adminFlag } = req.user;
  res.json({
    id: _id,
    email,
    username,
    educationLevel,
    isAdmin: !!adminFlag,
  });
});

// ==========================================
// AUTHENTICATION & BOOTSTRAP ROUTES
// ==========================================
app.get("/signup", (_req, res) => {
  res.render("../views/users/signup.ejs", { error: null, formData: {} });
});

app.get("/login", async (req, res) => {
  const signupSuccess = Boolean(req.session && req.session.signupSuccess);
  if (req.session && req.session.signupSuccess) {
    delete req.session.signupSuccess;
    try {
      await saveSession(req);
    } catch (_) {}
  }
  res.render("../views/users/login.ejs", {
    error: req.query.error || null,
    registered: req.query.registered || (signupSuccess ? "1" : null),
  });
});

app.post("/signup", signupLimiter, async (req, res) => {
  const rawUsername = typeof req.body.username === "string" ? req.body.username.trim() : "";
  const rawEmail = typeof req.body.email === "string" ? req.body.email.trim() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";
  const educationLevel = typeof req.body.educationLevel === "string" ? req.body.educationLevel.trim() : "";
  const formData = { username: rawUsername, email: rawEmail, educationLevel };

  try {
    if (!rawUsername || !rawEmail || !password || !educationLevel) {
      return res.status(400).render("../views/users/signup.ejs", {
        error: "All fields are required.",
        formData,
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      return res.status(400).render("../views/users/signup.ejs", {
        error: "Please enter a valid email address.",
        formData,
      });
    }

    if (password.length < 8 || !/\d/.test(password)) {
      return res.status(400).render("../views/users/signup.ejs", {
        error: "Password must be at least 8 characters long and include at least 1 number.",
        formData,
      });
    }

    const normalizedEmail = rawEmail.toLowerCase();
    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const existingUsername = await User.findOne({
      username: new RegExp(`^${escapeRegex(rawUsername)}$`, "i"),
    });
    if (existingUsername) {
      return res.status(409).render("../views/users/signup.ejs", {
        error: "Username already exists. Please choose another one.",
        formData,
      });
    }

    const existingEmail = await User.findOne({
      email: new RegExp(`^${escapeRegex(normalizedEmail)}$`, "i"),
    });
    if (existingEmail) {
      return res.status(409).render("../views/users/signup.ejs", {
        error: "Email already exists. Please log in or use a different email.",
        formData,
      });
    }

    const newUser = new User({
      email: normalizedEmail,
      username: rawUsername,
      educationLevel,
      isAdmin: false,
    });
    await User.register(newUser, password);

    if (req.session) {
      req.session.signupSuccess = true;
      await saveSession(req).catch(() => {});
    }
    return res.redirect("/login");
  } catch (e) {
    console.error("Error during signup:", e);
    return res.status(400).render("../views/users/signup.ejs", {
      error: e.message || "Registration failed. Please check your details and try again.",
      formData,
    });
  }
});

app.post("/admin/bootstrap", signupLimiter, async (req, res) => {
  try {
    const configuredKey = process.env.ADMIN_SETUP_KEY;
    const submittedKey =
      (typeof req.body?.setupKey === "string" && req.body.setupKey) ||
      req.get("x-admin-setup-key") ||
      "";

    if (!configuredKey) {
      return res.status(403).json({
        success: false,
        message: "Admin bootstrap is disabled because ADMIN_SETUP_KEY is not configured.",
      });
    }

    const configuredBuf = Buffer.from(configuredKey, "utf8");
    const submittedBuf = Buffer.from(submittedKey, "utf8");
    if (
      configuredBuf.length === 0 ||
      configuredBuf.length !== submittedBuf.length ||
      !crypto.timingSafeEqual(configuredBuf, submittedBuf)
    ) {
      return res.status(403).json({
        success: false,
        message: "Invalid admin setup key.",
      });
    }

    const existingAdmin = await User.exists({ isAdmin: true });
    if (existingAdmin) {
      return res.status(403).json({
        success: false,
        message: "Administrator account already exists. Bootstrap is disabled.",
      });
    }

    const rawUsername = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const educationLevel =
      typeof req.body?.educationLevel === "string" && req.body.educationLevel.trim()
        ? req.body.educationLevel.trim()
        : "Administration";

    if (!rawUsername || !rawEmail || !password) {
      return res.status(400).json({
        success: false,
        message: "Username, email, and password are required.",
      });
    }

    const adminUser = new User({
      username: rawUsername,
      email: rawEmail,
      educationLevel,
      isAdmin: true,
    });
    await User.register(adminUser, password);

    return res.status(201).json({
      success: true,
      message: "First administrator account created.",
      admin: {
        username: adminUser.username,
        email: adminUser.email,
        isAdmin: true,
      },
    });
  } catch (err) {
    console.error("Error during admin bootstrap:", err.message);
    return res.status(500).json({
      success: false,
      message: "Unable to create administrator account.",
    });
  }
});

app.post(
  "/login",
  loginLimiter,
  (req, _res, next) => {
    if (typeof req.body?.username === "string") {
      req.body.username = req.body.username.trim();
    }
    next();
  },
  passport.authenticate("local", { failureRedirect: "/login?error=1" }),
  async (req, res) => {
    try {
      const user = req.user;
      if (!user) {
        return res.redirect("/login?error=1");
      }

      rotateCsrfToken(req);

      if (req.session && req.session.cookie) {
        const remember = Boolean(req.body && req.body.rememberMe);
        req.session.cookie.maxAge = remember
          ? REMEMBER_ME_MAX_AGE
          : DEFAULT_SESSION_MAX_AGE;
        await saveSession(req);
      }

      if (user.isAdmin) {
        return res.redirect("/admin/dashboard");
      }

      return res.redirect("/dashboard");
    } catch (error) {
      console.error("Error during login:", error);
      return res.redirect("/login?error=1");
    }
  }
);

// ==========================================
// NOTES & TO-DO ROUTES
// ==========================================
app.post("/notes", isAuthenticated, async (req, res) => {
  try {
    const title = typeof req.body.title === "string" ? req.body.title.trim() : "";
    const content = typeof req.body.content === "string" ? req.body.content.trim() : "";
    if (!title || !content) {
      return res.redirect("/notes?error=invalid");
    }
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");
    user.notes.push({ title, content });
    await user.save();
    return res.redirect("/notes");
  } catch (err) {
    console.error("Error creating note:", err);
    return res.status(500).render("error", {
      statusCode: 500,
      title: "Notes Error",
      message: "Unable to save your note right now.",
    });
  }
});

app.get("/notes", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");
    const errorMap = {
      invalid: "Both title and content are required.",
      notfound: "The requested note could not be found.",
    };
    const error = errorMap[req.query.error] || null;
    res.render("notes", { user, error });
  } catch (err) {
    console.error("Error loading notes:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Notes Error",
      message: "Unable to load your notes right now.",
    });
  }
});

app.get("/notes/edit/:index", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");
    const index = parseInt(req.params.index, 10);
    if (isNaN(index) || index < 0 || !user.notes || index >= user.notes.length) {
      return res.redirect("/notes?error=notfound");
    }
    res.render("editNote", { note: user.notes[index], index, error: null });
  } catch (err) {
    console.error("Notes edit render error:", err);
    res.redirect("/notes");
  }
});

app.post("/notes/edit/:index", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");
    const index = parseInt(req.params.index, 10);
    if (isNaN(index) || index < 0 || !user.notes || index >= user.notes.length) {
      return res.redirect("/notes?error=notfound");
    }
    const title = typeof req.body.title === "string" ? req.body.title.trim() : "";
    const content = typeof req.body.content === "string" ? req.body.content.trim() : "";
    if (!title || !content) {
      return res.status(400).render("editNote", {
        note: { title: req.body.title || "", content: req.body.content || "" },
        index,
        error: "Both title and content are required.",
      });
    }
    user.notes[index].title = title;
    user.notes[index].content = content;
    await user.save();
    return res.redirect("/notes");
  } catch (err) {
    console.error("Notes edit save error:", err);
    return res.redirect("/notes");
  }
});

app.post("/notes/delete/:index", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");
    const index = parseInt(req.params.index, 10);
    if (isNaN(index) || index < 0 || !user.notes || index >= user.notes.length) {
      return res.redirect("/notes?error=notfound");
    }
    user.notes.splice(index, 1);
    await user.save();
    return res.redirect("/notes");
  } catch (err) {
    console.error("Notes delete error:", err);
    return res.redirect("/notes");
  }
});

app.get(["/todo", "/todos"], isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");
    const errorMap = {
      invalid: "Please enter a non-empty task.",
      notfound: "The requested task could not be found.",
    };
    res.render("todos", {
      todos: user.todos || [],
      error: errorMap[req.query.error] || null,
    });
  } catch (err) {
    console.error("Todo render error:", err);
    res.redirect("/dashboard");
  }
});

app.get("/todo/add", isAuthenticated, (_req, res) => {
  res.set("Allow", "POST");
  return res.status(405).render("error", {
    title: "Method Not Allowed (405)",
    message: "Adding a todo requires a secure POST request with CSRF protection.",
    statusCode: 405,
  });
});

app.post("/todo/add", isAuthenticated, async (req, res) => {
  try {
    const task = typeof req.body?.task === "string" ? req.body.task.trim() : "";
    if (!task) {
      return res.redirect("/todo?error=invalid");
    }
    await User.findByIdAndUpdate(req.user._id, {
      $push: { todos: { task } },
    });
    return res.redirect("/todo");
  } catch (err) {
    console.error("Todo add error:", err);
    return res.redirect("/todo");
  }
});

app.get(["/todo/complete", "/todo/complete/:index"], isAuthenticated, (_req, res) => {
  res.set("Allow", "POST");
  return res.status(405).render("error", {
    title: "Method Not Allowed (405)",
    message: "Completing a todo requires a secure POST request with CSRF protection.",
    statusCode: 405,
  });
});

app.post(["/todo/complete/:index", "/todo/complete"], isAuthenticated, async (req, res) => {
  try {
    const index = parseInt(req.params.index !== undefined ? req.params.index : req.body.index, 10);
    const user = await User.findById(req.user._id);
    if (isNaN(index) || index < 0 || !user || !user.todos || index >= user.todos.length) {
      return res.redirect("/todo?error=notfound");
    }
    user.todos[index].completed = true;
    await user.save();
    return res.redirect("/todo");
  } catch (err) {
    console.error("Todo complete error:", err);
    return res.redirect("/todo");
  }
});

app.get(["/todo/delete", "/todo/delete/:index"], isAuthenticated, (_req, res) => {
  res.set("Allow", "POST");
  return res.status(405).render("error", {
    title: "Method Not Allowed (405)",
    message: "Deleting a todo requires a secure POST request with CSRF protection.",
    statusCode: 405,
  });
});

app.post(["/todo/delete/:index", "/todo/delete"], isAuthenticated, async (req, res) => {
  try {
    const index = parseInt(req.params.index !== undefined ? req.params.index : req.body.index, 10);
    const user = await User.findById(req.user._id);
    if (isNaN(index) || index < 0 || !user || !user.todos || index >= user.todos.length) {
      return res.redirect("/todo?error=notfound");
    }
    user.todos.splice(index, 1);
    await user.save();
    return res.redirect("/todo");
  } catch (err) {
    console.error("Todo delete error:", err);
    return res.redirect("/todo");
  }
});

// ==========================================
// ADMIN HUB, QUIZ MANAGEMENT, INSTITUTIONAL SCORES & ANALYTICS
// ==========================================
const buildAdminQuizzesRouter = require("./routes/adminQuizzes.js");
app.use("/admin/quizzes", buildAdminQuizzesRouter({ isAdmin }));

app.get("/admin", isAdmin, (_req, res) => {
  res.redirect("/admin/dashboard");
});

app.get("/admin/dashboard", isAdmin, async (req, res) => {
  try {
    const allowedRanges = new Set(["7d", "30d", "all"]);
    const range = allowedRanges.has(req.query.range) ? req.query.range : "30d";
    const rangeLabels = {
      "7d": "Last 7 Days",
      "30d": "Last 30 Days",
      all: "All Time",
    };

    const now = Date.now();
    const cutoffMs =
      range === "7d"
        ? now - 7 * 24 * 60 * 60 * 1000
        : range === "30d"
          ? now - 30 * 24 * 60 * 60 * 1000
          : null;

    // Query non-admin student profiles and institutional assessments only;
    // never read personal practice quizzes, personal resources, notes, or private interview records.
    const [learners, instQuizzes, instAssignments, instSubmittedAttempts] = await Promise.all([
      User.find({ isAdmin: { $ne: true } }, "username email educationLevel isAdmin").lean(),
      Quiz.find({ assessmentType: "institutional" }).select("title subject status totalMarks createdAt").lean(),
      QuizAssignment.find({ assessmentType: "institutional" }).select("quizId studentId").lean(),
      QuizAttempt.find({ assessmentType: "institutional", status: "submitted" })
        .populate("quizId", "title subject")
        .populate("studentId", "username email educationLevel")
        .sort({ submittedAt: -1 })
        .lean(),
    ]);

    const attemptsInRange = instSubmittedAttempts.filter((att) => {
      if (cutoffMs === null) return true;
      const t = att.submittedAt ? new Date(att.submittedAt).getTime() : 0;
      return t >= cutoffMs;
    });

    const activeLearnerIds = new Set(
      attemptsInRange.map((att) => String(att.studentId?._id || att.studentId)).filter(Boolean)
    );

    const assignmentsByStudent = new Map();
    for (const asg of instAssignments) {
      const sid = String(asg.studentId);
      assignmentsByStudent.set(sid, (assignmentsByStudent.get(sid) || 0) + 1);
    }

    const attemptsByStudent = new Map();
    for (const att of instSubmittedAttempts) {
      const sid = String(att.studentId?._id || att.studentId);
      if (!attemptsByStudent.has(sid)) attemptsByStudent.set(sid, []);
      attemptsByStudent.get(sid).push(att);
    }

    const studentRecords = learners.map((learner) => {
      const sid = String(learner._id);
      const stuAtts = attemptsByStudent.get(sid) || [];
      const avgScore =
        stuAtts.length > 0
          ? Math.round(stuAtts.reduce((sum, a) => sum + (Number(a.percentage) || 0), 0) / stuAtts.length)
          : 0;
      const topics = [...new Set(stuAtts.map((a) => a.quizId?.subject).filter(Boolean))];
      return {
        username: learner.username,
        email: learner.email || "",
        educationLevel: learner.educationLevel || "",
        assignedCount: assignmentsByStudent.get(sid) || 0,
        quizCount: stuAtts.length,
        avgScore,
        topics,
      };
    });

    const resourceRecords = instQuizzes.map((q) => ({
      username: q.subject || "Subject",
      topic: `${q.title} (${q.status})`,
      date: q.createdAt || null,
    }));

    const quizzesInRange = attemptsInRange.map((att) => ({
      username: att.studentId?.username || "Student",
      topic: att.quizId?.title || att.quizId?.subject || "Institutional Quiz",
      date: att.submittedAt ? new Date(att.submittedAt) : null,
      pct: Number(att.percentage) || 0,
    }));

    const registeredLearners = learners.length;
    const activeLearners = activeLearnerIds.size;
    const quizzesTaken = quizzesInRange.length;
    const avgQuizScore =
      quizzesTaken > 0
        ? Math.round(quizzesInRange.reduce((sum, q) => sum + q.pct, 0) / quizzesTaken)
        : 0;

    const sortedQuizzes = quizzesInRange
      .slice()
      .sort((a, b) => (a.date ? a.date.getTime() : 0) - (b.date ? b.date.getTime() : 0));

    const dayBuckets = new Map();
    sortedQuizzes.forEach((q) => {
      const d = q.date || new Date();
      const isoDay = d.toISOString().slice(0, 10);
      const label = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      if (!dayBuckets.has(isoDay)) {
        dayBuckets.set(isoDay, { label, totalPct: 0, count: 0 });
      }
      const bucket = dayBuckets.get(isoDay);
      bucket.totalPct += q.pct;
      bucket.count += 1;
    });

    const trajectoryData = Array.from(dayBuckets.values()).map((b) => ({
      label: b.label,
      avgScore: Math.round(b.totalPct / b.count),
      count: b.count,
    }));

    let distHigh = 0;
    let distMid = 0;
    let distLow = 0;
    quizzesInRange.forEach((q) => {
      if (q.pct >= 80) distHigh += 1;
      else if (q.pct >= 50) distMid += 1;
      else distLow += 1;
    });

    const pctOf = (count) => (quizzesTaken > 0 ? Math.round((count / quizzesTaken) * 100) : 0);
    const distribution = {
      high: { count: distHigh, pct: pctOf(distHigh) },
      mid: { count: distMid, pct: pctOf(distMid) },
      low: { count: distLow, pct: pctOf(distLow) },
    };

    const recentActivity = quizzesInRange
      .slice()
      .sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0))
      .slice(0, 5);

    resourceRecords.sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));

    res.render("admin/dashboard", {
      user: req.user,
      range,
      rangeLabel: rangeLabels[range],
      stats: {
        registeredLearners,
        activeLearners,
        quizzesTaken,
        avgQuizScore,
      },
      trajectoryData,
      distribution,
      studentRecords,
      resourceRecords,
      recentActivity,
    });
  } catch (err) {
    console.error("Error loading admin dashboard:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Admin Dashboard Error",
      message: "Unable to load the admin dashboard right now.",
    });
  }
});

// Institutional Quiz Performance Analytics (strictly institutional assessments)
app.get("/admin/scores", isAdmin, async (req, res) => {
  try {
    const allowedRanges = new Set(["7d", "30d", "all"]);
    const range = allowedRanges.has(req.query.range) ? req.query.range : "all";
    const topicFilter = typeof req.query.topic === "string" ? req.query.topic.trim() : "";
    const quizFilter = typeof req.query.quizId === "string" ? req.query.quizId.trim() : "";
    const studentFilter = typeof req.query.student === "string" ? req.query.student.trim() : "";
    const eduFilter = typeof req.query.educationLevel === "string" ? req.query.educationLevel.trim() : "";

    const now = Date.now();
    const cutoffMs =
      range === "7d"
        ? now - 7 * 24 * 60 * 60 * 1000
        : range === "30d"
          ? now - 30 * 24 * 60 * 60 * 1000
          : null;

    const [students, instQuizzes, instAssignments, allInstAttempts] = await Promise.all([
      User.find({ isAdmin: { $ne: true } }, "username email educationLevel").lean(),
      Quiz.find({ assessmentType: "institutional" }).select("title subject status totalMarks passPercentage questions").lean(),
      QuizAssignment.find({ assessmentType: "institutional" }).lean(),
      QuizAttempt.find({ assessmentType: "institutional", status: { $in: ["submitted", "in_progress"] } })
        .populate("quizId", "title subject totalMarks passPercentage")
        .populate("studentId", "username email educationLevel")
        .sort({ submittedAt: -1, updatedAt: -1 })
        .lean(),
    ]);

    const publishedQuizzesCount = instQuizzes.filter((q) => q.status === "published").length;

    const studentMap = new Map(students.map((s) => [String(s._id), s]));
    const quizMap = new Map(instQuizzes.map((q) => [String(q._id), q]));

    const filteredAssignments = instAssignments.filter((asg) => {
      const qDoc = quizMap.get(String(asg.quizId));
      const sDoc = studentMap.get(String(asg.studentId));
      if (!qDoc || !sDoc) return false;
      if (topicFilter && qDoc.subject !== topicFilter) return false;
      if (quizFilter && String(qDoc._id) !== quizFilter) return false;
      if (studentFilter && sDoc.username !== studentFilter) return false;
      if (eduFilter && sDoc.educationLevel !== eduFilter) return false;
      return true;
    });

    const submittedPairSet = new Set();
    const inProgressPairSet = new Set();
    for (const att of allInstAttempts) {
      const qid = String(att.quizId?._id || att.quizId);
      const sid = String(att.studentId?._id || att.studentId);
      const key = `${qid}:${sid}`;
      if (att.status === "submitted") submittedPairSet.add(key);
      else if (att.status === "in_progress") inProgressPairSet.add(key);
    }

    const filteredAttempts = allInstAttempts.filter((att) => {
      const qDoc = att.quizId;
      const sDoc = att.studentId;
      if (!qDoc || !sDoc) return false;
      if (topicFilter && qDoc.subject !== topicFilter) return false;
      if (quizFilter && String(qDoc._id) !== quizFilter) return false;
      if (studentFilter && sDoc.username !== studentFilter) return false;
      if (eduFilter && sDoc.educationLevel !== eduFilter) return false;
      if (cutoffMs !== null && att.status === "submitted") {
        const t = att.submittedAt ? new Date(att.submittedAt).getTime() : 0;
        if (t < cutoffMs) return false;
      }
      return true;
    });

    const submittedAttempts = filteredAttempts.filter((a) => a.status === "submitted");
    const scores = [];

    for (const att of submittedAttempts) {
      scores.push({
        attemptId: String(att._id),
        quizId: String(att.quizId._id),
        quizTitle: att.quizId.title,
        username: att.studentId.username,
        email: att.studentId.email || "",
        educationLevel: att.studentId.educationLevel || "",
        topic: att.quizId.subject || "General",
        score: att.score,
        totalMarks: att.totalMarks,
        percentage: att.percentage,
        passed: att.passed,
        status: "Submitted",
        submittedAt: att.submittedAt,
        durationSeconds: att.durationSeconds || 0,
      });
    }

    for (const asg of filteredAssignments) {
      const qDoc = quizMap.get(String(asg.quizId));
      const sDoc = studentMap.get(String(asg.studentId));
      const key = `${asg.quizId}:${asg.studentId}`;
      if (submittedPairSet.has(key)) continue;
      scores.push({
        attemptId: null,
        quizId: String(qDoc._id),
        quizTitle: qDoc.title,
        username: sDoc.username,
        email: sDoc.email || "",
        educationLevel: sDoc.educationLevel || "",
        topic: qDoc.subject || "General",
        score: null,
        totalMarks: qDoc.totalMarks || 0,
        percentage: null,
        passed: null,
        status: inProgressPairSet.has(key) ? "In Progress" : "Pending",
        submittedAt: null,
        durationSeconds: 0,
      });
    }

    const stuAggMap = new Map();
    for (const row of scores) {
      if (!stuAggMap.has(row.username)) {
        stuAggMap.set(row.username, {
          username: row.username,
          educationLevel: row.educationLevel,
          assigned: 0,
          completed: 0,
          pctSum: 0,
          highest: 0,
          lastSubmittedAt: null,
        });
      }
      const agg = stuAggMap.get(row.username);
      agg.assigned += 1;
      if (row.status === "Submitted") {
        agg.completed += 1;
        agg.pctSum += row.percentage || 0;
        if ((row.percentage || 0) > agg.highest) agg.highest = row.percentage || 0;
        if (row.submittedAt && (!agg.lastSubmittedAt || new Date(row.submittedAt) > new Date(agg.lastSubmittedAt))) {
          agg.lastSubmittedAt = row.submittedAt;
        }
      }
    }
    const studentSummary = Array.from(stuAggMap.values()).map((s) => ({
      ...s,
      avgPct: s.completed > 0 ? Math.round(s.pctSum / s.completed) : 0,
    }));

    const topicAggMap = new Map();
    for (const att of submittedAttempts) {
      const subj = att.quizId?.subject || "General";
      if (!topicAggMap.has(subj)) {
        topicAggMap.set(subj, { topic: subj, attempts: 0, pctSum: 0, passCount: 0 });
      }
      const tAgg = topicAggMap.get(subj);
      tAgg.attempts += 1;
      tAgg.pctSum += att.percentage || 0;
      if (att.passed) tAgg.passCount += 1;
    }
    const topicAnalytics = Array.from(topicAggMap.values()).map((t) => ({
      topic: t.topic,
      attempts: t.attempts,
      avgPct: t.attempts > 0 ? Math.round(t.pctSum / t.attempts) : 0,
      passRate: t.attempts > 0 ? Math.round((t.passCount / t.attempts) * 100) : 0,
    }));

    const questionMistakeMap = new Map();
    for (const att of submittedAttempts) {
      const qTitle = att.quizId?.title || "Quiz";
      for (const ans of att.answers || []) {
        if (ans.isCorrect) continue;
        const key = `${att.quizId?._id}:${ans.questionId || ans.questionText}`;
        if (!questionMistakeMap.has(key)) {
          questionMistakeMap.set(key, {
            quizTitle: qTitle,
            subject: att.quizId?.subject || "General",
            questionText: ans.questionText,
            incorrectCount: 0,
          });
        }
        questionMistakeMap.get(key).incorrectCount += 1;
      }
    }
    const frequentMistakes = Array.from(questionMistakeMap.values())
      .sort((a, b) => b.incorrectCount - a.incorrectCount)
      .slice(0, 6);

    const totalAssignmentsCount = filteredAssignments.length;
    const completedSubmissionsCount = submittedAttempts.length;
    const pendingSubmissionsCount = Math.max(0, totalAssignmentsCount - submittedPairSet.size);
    const overallAvg =
      completedSubmissionsCount > 0
        ? Math.round(submittedAttempts.reduce((s, a) => s + (a.percentage || 0), 0) / completedSubmissionsCount)
        : 0;
    const passCount = submittedAttempts.filter((a) => a.passed).length;
    const passRate = completedSubmissionsCount > 0 ? Math.round((passCount / completedSubmissionsCount) * 100) : 0;
    const completionRate = totalAssignmentsCount > 0 ? Math.round((submittedPairSet.size / totalAssignmentsCount) * 100) : 0;

    const uniqueTopics = [...new Set(instQuizzes.map((q) => q.subject).filter(Boolean))].sort();
    const uniqueStudents = students.map((s) => s.username).sort();
    const uniqueEducationLevels = [...new Set(students.map((s) => s.educationLevel).filter(Boolean))].sort();

    res.render("admin/scores", {
      scores,
      uniqueTopics,
      uniqueStudents,
      uniqueEducationLevels,
      instQuizzes,
      topic: topicFilter,
      quizId: quizFilter,
      student: studentFilter,
      educationLevel: eduFilter,
      range,
      summary: {
        totalStudents: students.length,
        publishedQuizzes: publishedQuizzesCount,
        totalAssignments: totalAssignmentsCount,
        totalAttempts: allInstAttempts.filter((a) => a.status === "submitted" || a.status === "in_progress").length,
        completedSubmissions: completedSubmissionsCount,
        pendingSubmissions: pendingSubmissionsCount,
        overallAvg,
        completionRate,
        passRate,
      },
      studentSummary,
      topicAnalytics,
      frequentMistakes,
    });
  } catch (err) {
    console.error("Error fetching institutional analytics:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Admin Analytics Error",
      message: "Unable to load institutional performance analytics right now.",
    });
  }
});

// React Student Management SPA static assets
const reactDistPath = path.join(__dirname, "practicals", "react-student-management", "dist");
app.use("/admin/students/assets", express.static(path.join(reactDistPath, "assets")));
app.use("/admin/assets", express.static(path.join(reactDistPath, "assets")));
app.use("/assets", express.static(path.join(reactDistPath, "assets")));

// Additional Admin, Student API, and AI Interview REST API routers
const adminRoutes = require("./routes/admin");
app.use("/admin", adminRoutes);

const interviewApiRoutes = require("./routes/interviews");
app.use("/api/interviews", interviewApiRoutes);

const studentRoutes = require("./routes/students");
app.use("/api/students", studentRoutes);

app.use("/admin/students", requireAdmin, express.static(reactDistPath));
app.get("/admin/students*", requireAdmin, (_req, res) => {
  res.sendFile(path.join(reactDistPath, "index.html"));
});

// Role-aware & legacy route redirections
app.get("/students*", (req, res) => {
  if (req.isAuthenticated && req.isAuthenticated() && req.user && req.user.isAdmin) {
    return res.redirect("/admin/students");
  }
  if (!req.isAuthenticated || !req.isAuthenticated()) {
    return res.redirect("/login");
  }
  return res.redirect("/dashboard");
});

app.get(["/analytics", "/practical/bootstrap-dashboard"], (req, res) => {
  if (req.isAuthenticated && req.isAuthenticated() && req.user && req.user.isAdmin) {
    return res.redirect("/admin/analytics");
  }
  return res.redirect("/dashboard");
});

app.get(["/courses", "/practical/static-site"], (_req, res) => res.redirect("/"));
app.get(["/mobile", "/practical/mobile"], (_req, res) => res.redirect("/dashboard"));
app.get("/practical/student-management*", (req, res) => {
  if (req.isAuthenticated && req.isAuthenticated() && req.user && req.user.isAdmin) {
    return res.redirect("/admin/students");
  }
  return res.redirect("/dashboard");
});

// Secure Logout (POST + CSRF; GET /logout returns 405 Method Not Allowed)
app.get("/logout", (_req, res) => {
  res.set("Allow", "POST");
  return res.status(405).render("error", {
    title: "Method Not Allowed (405)",
    message: "Signing out requires a secure POST request with CSRF protection.",
    statusCode: 405,
  });
});

app.post("/logout", (req, res, next) => {
  req.logout(function (error) {
    if (error) {
      return next(error);
    }
    if (req.session) {
      req.session.destroy(function () {
        res.clearCookie("learnsmart.sid");
        return res.redirect("/login");
      });
    } else {
      res.clearCookie("learnsmart.sid");
      return res.redirect("/login");
    }
  });
});

// Dedicated Error Page & 404 Fallback
app.get("/error", (req, res) => {
  res.status(500).render("error", {
    statusCode: 500,
    title: "Something went wrong",
    message: req.query.msg || "An unexpected error occurred. Please try again.",
  });
});

app.use((_req, res) => {
  res.status(404).render("error", {
    statusCode: 404,
    title: "Page Not Found",
    message: "The page you are looking for does not exist.",
  });
});

// Centralized Error Handler
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  if (db.isMongoConnectivityError(err)) {
    db.logThrottledMongoError("Route MongoDB failure", err);
    return db.renderServiceUnavailable(req, res, err);
  }

  const errId = db.createErrorId();
  let status = err.status || err.statusCode || 500;
  let title = "Server Error";
  let message = `An unexpected server error occurred. Please try again. (Ref: ${errId})`;

  if (err.type === "entity.parse.failed" || (err instanceof SyntaxError && status === 400)) {
    status = 400;
    title = "Invalid Request Payload";
    message = "The submitted JSON payload could not be parsed.";
  } else if (err.name === "CastError") {
    status = 404;
    title = "Resource Not Found";
    message = "The requested identifier is invalid or does not exist.";
  } else if (err.name === "ValidationError") {
    status = 400;
    title = "Validation Error";
    message = err.message || "Submitted data failed validation.";
  } else if (err.code === "LIMIT_FILE_SIZE") {
    status = 400;
    title = "File Too Large";
    message = "Uploaded file exceeds the 5 MB limit.";
  }

  console.error(`[HTTP ${status}] [${errId}] ${req.method} ${req.originalUrl}:`, err.message);

  if (db.wantsJsonResponse(req)) {
    return res.status(status).json({
      success: false,
      errorId: errId,
      message,
    });
  }

  return res.status(status).render("error", {
    statusCode: status,
    title,
    message,
  });
});

// Graceful Shutdown & Server Lifecycle
const { createShutdownHandler } = require("./services/gracefulShutdown");
const PORT = process.env.PORT || 3000;
let shutdownManager = null;

function setupGracefulShutdown(server) {
  shutdownManager = createShutdownHandler({
    server,
    mongooseInstance: mongoose,
    sessionStore: store,
  });
  return shutdownManager.registerSignalHandlers();
}

async function startServer() {
  const isConnected = await connectDatabase();
  if (isProduction && !isConnected) {
    console.error("[FATAL] Production startup aborted due to database connection failure.");
    process.exit(1);
  }
  if (!isConnected) {
    console.warn("[Startup] MongoDB initial connection failed — degraded 503 mode active with auto-reconnect.");
  }

  return new Promise((resolve) => {
    const server = app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer()
    .then((server) => {
      setupGracefulShutdown(server);
    })
    .catch((err) => {
      console.error("Server startup fatal exception:", err.message);
      process.exit(1);
    });
}

module.exports = {
  app,
  computeStudentAnalytics,
  connectDatabase,
  startServer,
  setupGracefulShutdown,
  createShutdownHandler,
  resolveDatabaseUri,
  isLoopbackUri,
  defaultSecurityHeaders,
  csrfProtection,
  rotateCsrfToken,
};
