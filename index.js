const express = require("express");
const app = express();
const path = require("path");
const crypto = require("crypto");
const mongoose = require("mongoose");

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

const dburl = process.env.ATLAS_URL;
const apiKey = process.env.GEMINI_API_KEY || process.env.api_Key;
const sessionSecret = process.env.SESSION_SECRET;
const isProduction = process.env.NODE_ENV === "production";
const DEFAULT_SESSION_MAX_AGE = 24 * 60 * 60 * 1000; // 24 hours
const REMEMBER_ME_MAX_AGE = 30 * 24 * 60 * 60 * 1000; // 30 days

if (!dburl) {
  throw new Error("ATLAS_URL environment variable is required.");
}
if (!sessionSecret) {
  throw new Error("SESSION_SECRET environment variable is required.");
}

// Render / reverse proxy support for secure cookies and client IP rate limiting
app.set("trust proxy", 1);

// Middleware
app.use(express.urlencoded({ extended: true, limit: "2mb" }));
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "/public")));
app.set("views", path.join(__dirname, "views"));
app.set("view engine", "ejs");

function isAuthenticated(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated()) {
    return next();
  }
  res.redirect("/login");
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

function createRateLimiter({ name, windowMs, max, keyGenerator, onLimit }) {
  const hits = new Map();
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits.entries()) {
      if (now >= entry.resetAt) hits.delete(k);
    }
  }, windowMs);
  if (cleanupTimer.unref) cleanupTimer.unref();

  const middleware = (req, res, next) => {
    const now = Date.now();
    const keyPart = keyGenerator ? keyGenerator(req) : (req.ip || "unknown");
    const key = `${name}:${keyPart}`;
    let entry = hits.get(key);

    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    res.setHeader("RateLimit-Limit", String(max));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(retryAfterSec));

    if (entry.count > max) {
      res.setHeader("Retry-After", String(retryAfterSec));
      return onLimit(req, res, retryAfterSec);
    }
    return next();
  };

  middleware._hits = hits;
  return middleware;
}

const loginLimiter = createRateLimiter({
  name: "login",
  windowMs: 15 * 60 * 1000,
  max: 10,
  onLimit: (_req, res) =>
    res.status(429).render("../views/users/login.ejs", {
      error: "Too many login attempts. Please wait 15 minutes and try again.",
      registered: null,
    }),
});

const signupLimiter = createRateLimiter({
  name: "signup",
  windowMs: 15 * 60 * 1000,
  max: 5,
  onLimit: (req, res) =>
    res.status(429).render("../views/users/signup.ejs", {
      error: "Too many registration attempts. Please wait 15 minutes and try again.",
      formData: {
        username: typeof req.body?.username === "string" ? req.body.username.trim() : "",
        email: typeof req.body?.email === "string" ? req.body.email.trim() : "",
        educationLevel: typeof req.body?.educationLevel === "string" ? req.body.educationLevel.trim() : "",
      },
    }),
});

const quizLimiter = createRateLimiter({
  name: "quiz",
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: (req) => req.user?._id?.toString() || req.ip || "unknown",
  onLimit: (_req, res) =>
    res.status(429).render("quiz", {
      error: "You have generated several quizzes recently. Please wait a few minutes before trying again.",
    }),
});

const resourceLimiter = createRateLimiter({
  name: "resource",
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: (req) => req.user?._id?.toString() || req.ip || "unknown",
  onLimit: (_req, res) =>
    res.status(429).render("error", {
      statusCode: 429,
      title: "Too Many Requests",
      message: "You have generated several learning plans recently. Please wait a few minutes and try again.",
    }),
});

// MongoDB Session Store
const store = MongoStore.create({
  mongoUrl: dburl,
  mongoOptions: db.getMongooseConnectionOptions(),
  crypto: {
    secret: sessionSecret,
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

// Session configuration
const sessionOptions = {
  store,
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: DEFAULT_SESSION_MAX_AGE,
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
  },
};
const sessionMiddleware = session(sessionOptions);

// Health Check Endpoint (reflects actual MongoDB Atlas state without leaking credentials)
app.get("/health", (_req, res) => {
  const mongo = db.getHealthSnapshot();
  const statusCode = mongo.connected ? 200 : 503;
  res.status(statusCode).json({
    ok: mongo.connected,
    server: "running",
    mongodb: mongo,
    timestamp: new Date().toISOString(),
  });
});

// Fail fast on DB-backed routes when MongoDB is disconnected instead of hanging 30s or crashing
app.use((req, res, next) => {
  const staticOrPublicRoutes = new Set(["/", "/terms", "/privacy", "/health"]);
  if (!db.isDbReady()) {
    if (staticOrPublicRoutes.has(req.path)) {
      return next();
    }
    return db.renderServiceUnavailable(req, res);
  }
  return sessionMiddleware(req, res, (err) => {
    if (!err) return next();
    if (db.isMongoConnectivityError(err)) {
      db.logThrottledMongoError("Session middleware failure", err);
      if (staticOrPublicRoutes.has(req.path)) {
        return next();
      }
      return db.renderServiceUnavailable(req, res, err);
    }
    return next(err);
  });
});

// Passport configuration (skip passport.session cleanly on degraded public static pages without req.session)
const passportInit = passport.initialize();
const passportSess = passport.session();
app.use((req, res, next) => {
  if (!req.session) return next();
  return passportInit(req, res, (err) => {
    if (err) return next(err);
    return passportSess(req, res, next);
  });
});
passport.use(new LocalStrategy(User.authenticate()));
passport.serializeUser(User.serializeUser());
passport.deserializeUser(User.deserializeUser());

// Current User & Session-Backed CSRF Middleware
app.use((req, res, next) => {
  res.locals.currentUser = req.user || null;
  if (req.session) {
    if (!req.session.csrfToken) {
      req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    }
    res.locals.csrfToken = req.session.csrfToken;
  } else {
    res.locals.csrfToken = "";
  }
  next();
});

app.use((req, res, next) => {
  const safeMethods = ["GET", "HEAD", "OPTIONS"];
  if (safeMethods.includes(req.method)) {
    return next();
  }
  const submitted = req.body?._csrf || req.get("x-csrf-token");
  const expected = req.session?.csrfToken;
  const csrfInvalid =
    typeof submitted !== "string" ||
    typeof expected !== "string" ||
    submitted.length === 0 ||
    submitted.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(submitted, "utf8"), Buffer.from(expected, "utf8"));

  if (csrfInvalid) {
    const msg = "Your form session expired or could not be verified. Please refresh the page and try again.";
    if (db.wantsJsonResponse(req)) {
      return res.status(403).json({ success: false, message: msg });
    }
    return res.status(403).render("error", {
      statusCode: 403,
      title: "Invalid Security Token",
      message: msg,
    });
  }
  return next();
});

app.locals.rateLimiters = {
  loginLimiter,
  signupLimiter,
  quizLimiter,
  resourceLimiter,
};

// MongoDB Connection managed centrally with verified TLS, explicit timeouts & auto-recovery
const dbConnectPromise = db.connectInitial(dburl);

// Google Generative AI Setup (uses resilient multi-model service)
const geminiService = require("./services/geminiService.js");

function saveSession(req) {
  return new Promise((resolve, reject) => {
    if (!req.session) return resolve();
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

// Routes
app.get("/", async (req, res) => {
  try {
    res.render("../views/home.ejs");
  } catch (e) {
    console.error("Error rendering home:", e);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Page Load Error",
      message: "Unable to load the home page right now.",
    });
  }
});

app.get("/quiz", async (req, res) => {
  try {
    if (!req.isAuthenticated || !req.isAuthenticated()) {
      return res.redirect("/login");
    }

    // If user is admin → block
    if (req.user && req.user.isAdmin) {
      return res.render("quiz", { error: "admin" });
    }

    // Normal render (no error)
    res.render("quiz", { error: null });
  } catch (e) {
    console.error("Error rendering quiz page:", e);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Quiz Page Error",
      message: "Unable to load the quiz generator right now.",
    });
  }
});





app.post("/quizmaker", isStudent, quizLimiter, async (req, res) => {
  try {
    const rawTopic = req.body.topic;
    const topic = typeof rawTopic === "string" ? rawTopic.trim() : "";
    if (!topic) {
      return res.status(400).render("quiz", {
        error: "Please enter a valid topic before generating a quiz.",
      });
    }

    let educationLevel = req.user?.educationLevel;
    console.log(
      `User selected topic: ${topic}, education level: ${educationLevel}`
    );

    // Determine difficulty based on education level
    let difficulty = "";

    switch (educationLevel) {
      case "Primary (Classes 1-5)":
        difficulty = "beginner";   // instead of basic
        break;

      case "Middle (Classes 6-8)":
        difficulty = "easy";       // instead of intermediate
        break;

      case "Secondary (Classes 9-10)":
        difficulty = "intermediate";
        break;

      case "Higher Secondary (Classes 11-12)":
        difficulty = "advanced";   // not "expert", fits better
        break;

      case "1st Year":
      case "2nd Year":
        difficulty = "college-basic";  // covers intro-level courses
        break;

      case "3rd Year":
      case "4th Year":
        difficulty = "college-advanced"; // higher-level, more depth
        break;

      default:
        difficulty = "general";
        break;
    }


    console.log(`Assigned difficulty: ${difficulty}`);

    const { questions: quiz } = await geminiService.generateQuizQuestions({
      topic,
      educationLevel: educationLevel || "General",
      difficulty,
      count: 5,
    });

    req.session.activeQuiz = {
      topic,
      assessmentType: "personal",
      quiz: quiz.map((item) => ({
        question: item.question,
        options: item.options,
        answer: item.answer,
        explanation: item.explanation,
      })),
    };
    await saveSession(req);

    res.render("quizgive.ejs", {
      quiz,
      topic,
      educationLevel,
      difficulty,
    });
  } catch (e) {
    console.error("Error generating quiz:", e.message);
    const { userMessage } = geminiService.classifyGeminiError(e);
    res.status(502).render("quiz", {
      error: userMessage,
    });
  }
});

app.post("/submit-quiz", isStudent, async (req, res) => {
  try {
    const activeQuiz = req.session?.activeQuiz;
    const topic = typeof req.body.topic === "string" && req.body.topic.trim()
      ? req.body.topic.trim()
      : activeQuiz?.topic;

    if (!activeQuiz || !Array.isArray(activeQuiz.quiz) || activeQuiz.quiz.length === 0 || activeQuiz.topic !== topic) {
      return res.status(400).render("error", {
        statusCode: 400,
        title: "Quiz Session Expired",
        message: "Your active quiz session could not be verified. Please generate a new quiz.",
      });
    }

    let score = 0;
    const results = [];

    for (let i = 0; i < activeQuiz.quiz.length; i++) {
      const q = activeQuiz.quiz[i];
      const userAnswer = req.body[`q${i}`];
      const isCorrect = userAnswer === q.answer;
      if (isCorrect) score++;
      results.push({
        questionNumber: i + 1,
        question: q.question,
        yourAnswer: userAnswer ?? "",
        correctAnswer: q.answer,
        isCorrect,
      });
    }

    req.session.lastQuizResult = {
      topic,
      score,
      total: activeQuiz.quiz.length,
      results,
    };
    await saveSession(req);

    res.render("quiz-result.ejs", {
      topic,
      score,
      total: activeQuiz.quiz.length,
      results,
    });
  } catch (err) {
    console.error("Error scoring quiz:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Quiz Submission Error",
      message: "Something went wrong while grading your quiz.",
    });
  }
});

app.post("/generate-resource", isStudent, resourceLimiter, async (req, res) => {
  try {
    const requestedTopic = typeof req.body.topic === "string" ? req.body.topic.trim() : "";
    const sessionResult = req.session?.lastQuizResult;
    let topic = requestedTopic;
    let quizResults = null;

    if (sessionResult && Array.isArray(sessionResult.results) && (!requestedTopic || sessionResult.topic === requestedTopic)) {
      topic = sessionResult.topic;
      quizResults = sessionResult.results;
    } else if (req.body.quizResults) {
      let parsed = req.body.quizResults;
      if (typeof parsed === "string") {
        try {
          parsed = JSON.parse(parsed);
        } catch (_) {
          return res.status(400).render("error", {
            statusCode: 400,
            title: "Invalid Quiz Results",
            message: "Submitted quiz results format is invalid.",
          });
        }
      }
      if (Array.isArray(parsed) && parsed.length > 0) {
        quizResults = parsed;
      }
    }

    if (!topic || !Array.isArray(quizResults) || quizResults.length === 0) {
      return res.status(400).render("error", {
        statusCode: 400,
        title: "Missing Quiz Results",
        message: "No valid quiz results were found to generate a learning plan.",
      });
    }

    console.log("Generating resource for topic:", topic);

    const prompt = `You are an intelligent learning assistant. A student completed a quiz on the topic: **"${topic}"**.

Below is their performance data in JSON format:

${JSON.stringify(quizResults, null, 2)}

Your tasks:

1. Analyze the student's performance:
   - Show total number of questions.
   - Count correct vs incorrect answers.
   - Identify strengths (concepts with correct answers).
   - Identify weaknesses (concepts with incorrect answers).

2. Generate a personalized study plan with these clearly formatted sections:

---

✨ **Performance Summary** ✨  
- 📊 **Total Questions**: [number]  
- ✅ **Correct Answers**: [number] — highlight strongest concepts.  
- ❌ **Incorrect Answers**: [number] — list weakest areas.  
- 💡 **Key Observations**: 1–2 lines summarizing their performance.

---

🎯 **Common Mistakes and Weak Areas** 🎯  
Use emojis to classify types of issues:  
- 🔴 **Repeated Errors**: [Concept] – short explanation.  
- 🔄 **Needs More Practice**: [Concept] – explain why it’s tricky.  
- ⚠️ **Critical Gaps**: [Concept] – explain why it's essential to master.

---

📚 **Recommended Learning Resources** 📚  

📹 *Video Resources*:  
- ▶️ [**Title**](https://full-url.com) – Covers [concept] clearly.  
- ▶️ [**Title**](https://full-url.com) – Step-by-step explanation of [skill].

📄 *Articles / Blogs*:  
- 📖 [**Title**](https://full-url.com) – Explains [concept] with examples.  
- 📖 [**Title**](https://full-url.com) – Common mistakes and how to fix them.

---

🧠 **Practice Problems** 🧠  
Focus only on the student’s weak areas:  
- 🔹 **Problem 1**: [Clear equation or question]  
  *(e.g., Solve for x: 3x - 7 = 14)*  
- 🔹 **Problem 2**: [Another practice question]  
- 🔹 **System of Equations**:  
  ⎧ 2x + y = 5  
  ⎨ x - y = 1  
  ⎩ *(Solve for x and y)*

---

🚀 **Next Steps** 🚀  
- If score is **≥80%**:  
  - 🚀 Explore advanced topics like [Topic 1](https://url)  
  - 🚀 Try [Topic 2](https://url) with in-depth resources.

- If score is **<80%**:  
  - 🔄 Focus on [weak topic] with daily 10-minute reviews.  
  - ⏳ Use a spaced repetition routine (e.g., every 3 days).

---

📌 **Formatting Rules**:  
- Use full clickable URLs like \`[Text](https://...)\`.  
- Use **bold** for emphasis, *italics* for minor notes.  
- Put equations or math expressions on **new lines**.  
- Use markdown-style structure — this output will be converted into HTML or EJS for display.
`;

    const { text: generatedResource } = await geminiService.generateTextContent(prompt);
    let resource = generatedResource;

    if (!resource || resource.trim() === "") {
      resource = "⚠️ Sorry, no resource could be generated. Please try again.";
    }

    if (req.user) {
      const user = await User.findById(req.user._id);

      // Save quiz
      user.quizzes.push({ topic, results: quizResults });

      // Save resource
      user.resources.push({ topic, content: resource });

      // Save test score
      const score = quizResults.filter((q) => q.isCorrect).length;
      if (!user.testScores) user.testScores = [];

      let topicScoreEntry = user.testScores.find((ts) => ts.topic === topic);
      if (topicScoreEntry) {
        topicScoreEntry.scores.push(score);
      } else {
        user.testScores.push({ topic, scores: [score] });
      }

      await user.save();
    }

    res.render("resource-page.ejs", { topic, resource });
  } catch (e) {
    console.error("Error generating resource:", e);
    res.status(502).render("error", {
      statusCode: 502,
      title: "Resource Generation Failed",
      message: "We could not generate your personalized learning plan right now. Please try again.",
    });
  }
});


function parseValidIndex(rawIndex, length) {
  if (typeof rawIndex !== "string" && typeof rawIndex !== "number") return -1;
  const str = String(rawIndex).trim();
  if (!/^\d+$/.test(str)) return -1;
  const idx = Number.parseInt(str, 10);
  return idx >= 0 && idx < length ? idx : -1;
}

app.use("/assigned-quizzes", buildStudentAssessmentsRouter({ isStudent }));
app.use("/interview", buildInterviewRouter({ isStudent }));

app.get("/dashboard", isStudent, async (req, res) => {
  try {
    const [user, assignedData] = await Promise.all([
      User.findById(req.user._id),
      loadStudentAssignedQuizzesData(req.user._id),
    ]);
    if (!user) return res.redirect("/login");

    res.render("dashboard", {
      user,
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
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");
    const testScores = user.testScores || [];

    res.render("progress", { testScores, user });
  } catch (err) {
    console.error("Progress fetch error:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Progress Error",
      message: "Unable to load your progress analytics right now.",
    });
  }
});

// User Routes
app.get("/user", isAuthenticated, (req, res) => {
  const { _id, email, username, educationLevel } = req.user;

  res.json({
    id: _id,
    email,
    username,
    educationLevel,
  });
});

// Terms & Privacy Routes
app.get("/terms", (req, res) => {
  res.render("terms");
});

app.get("/privacy", (req, res) => {
  res.render("privacy");
});

// Signup Render Route
app.get("/signup", (req, res) => {
  res.render("../views/users/signup.ejs", { error: null, formData: {} });
});

// Login Render Route
app.get("/login", (req, res) => {
  res.render("../views/users/login.ejs", {
    error: req.query.error || null,
    registered: req.query.registered || null,
  });
});

// Signup Logic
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
    return res.redirect("/login?registered=1");
  } catch (e) {
    console.error("Error during signup:", e);
    return res.status(400).render("../views/users/signup.ejs", {
      error: e.message || "Registration failed. Please check your details and try again.",
      formData,
    });
  }
});

// Secure One-Time First-Admin Bootstrap (only when zero admins exist & ADMIN_SETUP_KEY is configured)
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

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid email address.",
      });
    }

    const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const duplicate = await User.findOne({
      $or: [
        { username: new RegExp(`^${escapeRegex(rawUsername)}$`, "i") },
        { email: new RegExp(`^${escapeRegex(rawEmail)}$`, "i") },
      ],
    });
    if (duplicate) {
      return res.status(409).json({
        success: false,
        message: "Username or email is already registered.",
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

// Login Logic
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

    const idx = parseValidIndex(req.params.index, user.notes.length);
    if (idx === -1) {
      return res.redirect("/notes?error=notfound");
    }

    res.render("editNote", { note: user.notes[idx], index: idx, error: null });
  } catch (err) {
    console.error("Error loading edit note:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "Notes Error",
      message: "Unable to load the selected note.",
    });
  }
});

// Handle Edit
app.post("/notes/edit/:index", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");

    const idx = parseValidIndex(req.params.index, user.notes.length);
    if (idx === -1) {
      return res.redirect("/notes?error=notfound");
    }

    const title = typeof req.body.title === "string" ? req.body.title.trim() : "";
    const content = typeof req.body.content === "string" ? req.body.content.trim() : "";
    if (!title || !content) {
      return res.status(400).render("editNote", {
        note: { title: req.body.title || "", content: req.body.content || "" },
        index: idx,
        error: "Both title and content are required.",
      });
    }

    // Update fields in place to preserve createdAt and _id
    user.notes[idx].title = title;
    user.notes[idx].content = content;
    await user.save();
    return res.redirect("/notes");
  } catch (err) {
    console.error("Error updating note:", err);
    return res.status(500).render("error", {
      statusCode: 500,
      title: "Notes Error",
      message: "Unable to update your note right now.",
    });
  }
});

// Handle Delete
app.post("/notes/delete/:index", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");

    const idx = parseValidIndex(req.params.index, user.notes.length);
    if (idx === -1) {
      return res.redirect("/notes?error=notfound");
    }

    user.notes.splice(idx, 1);
    await user.save();
    return res.redirect("/notes");
  } catch (err) {
    console.error("Error deleting note:", err);
    return res.status(500).render("error", {
      statusCode: 500,
      title: "Notes Error",
      message: "Unable to delete your note right now.",
    });
  }
});

// TODO page - view list
app.get("/todo", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");

    const errorMap = {
      invalid: "Please enter a valid task description.",
      notfound: "The requested task could not be found.",
    };
    const error = errorMap[req.query.error] || null;

    res.render("todos", { todos: user.todos || [], error });
  } catch (err) {
    console.error("Error loading todos:", err);
    res.status(500).render("error", {
      statusCode: 500,
      title: "To-Do Error",
      message: "Unable to load your to-do list right now.",
    });
  }
});

// Add a todo
app.post("/todo/add", isAuthenticated, async (req, res) => {
  try {
    const task = typeof req.body.task === "string" ? req.body.task.trim() : "";
    if (!task) {
      return res.redirect("/todo?error=invalid");
    }

    await User.findByIdAndUpdate(req.user._id, {
      $push: { todos: { task } },
    });
    return res.redirect("/todo");
  } catch (err) {
    console.error("Error adding todo:", err);
    return res.status(500).render("error", {
      statusCode: 500,
      title: "To-Do Error",
      message: "Unable to add your task right now.",
    });
  }
});

// Complete a todo
app.post("/todo/complete", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");

    const idx = parseValidIndex(req.body.index, user.todos.length);
    if (idx === -1) {
      return res.redirect("/todo?error=notfound");
    }

    user.todos[idx].completed = true;
    await user.save();
    return res.redirect("/todo");
  } catch (err) {
    console.error("Error completing todo:", err);
    return res.status(500).render("error", {
      statusCode: 500,
      title: "To-Do Error",
      message: "Unable to update your task right now.",
    });
  }
});

// Delete a todo
app.post("/todo/delete", isAuthenticated, async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.redirect("/login");

    const idx = parseValidIndex(req.body.index, user.todos.length);
    if (idx === -1) {
      return res.redirect("/todo?error=notfound");
    }

    user.todos.splice(idx, 1);
    await user.save();
    return res.redirect("/todo");
  } catch (err) {
    console.error("Error deleting todo:", err);
    return res.status(500).render("error", {
      statusCode: 500,
      title: "To-Do Error",
      message: "Unable to delete your task right now.",
    });
  }
});




//admin panel code 
// // Admin Dashboard: View all scores
// app.get("/admin/scores", async (req, res) => {
//   try {
//     const { topic, student } = req.query;

//     let query = {};
//     if (topic) query["testScores.topic"] = topic;
//     if (student) query["username"] = student;

//     // Get all users with scores
//     const users = await User.find(query, "username testScores educationLevel");

//     // Flatten for easier display
//     const scores = [];
//     users.forEach(user => {
//       user.testScores.forEach(ts => {
//         if (!topic || ts.topic === topic) {
//           scores.push({
//             username: user.username,
//             educationLevel: user.educationLevel,
//             topic: ts.topic,
//             scores: ts.scores,   // array of scores
//             avgScore: (
//               ts.scores.reduce((a, b) => a + b, 0) / ts.scores.length
//             ).toFixed(2),
//           });
//         }
//       });
//     });

//     res.render("admin-scores", { scores, topic, student });
//   } catch (err) {
//     console.error("Error fetching scores:", err);
//     res.status(500).send("Error fetching scores");
//   }
// });




// Admin Dashboard Hub
const buildAdminQuizzesRouter = require("./routes/adminQuizzes.js");
app.use("/admin/quizzes", buildAdminQuizzesRouter({ isAdmin }));

app.get("/admin", isAdmin, (req, res) => {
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

    // Trajectory grouped chronologically by calendar day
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

    // Score distribution brackets: 80-100%, 50-79%, <50%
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

// Institutional Quiz Performance Analytics (Strictly institutional — ZERO personal practice or interview data)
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
      Quiz.find({ assessmentType: "institutional" }).select("title subject educationLevel status totalMarks passingPercentage").lean(),
      QuizAssignment.find({ assessmentType: "institutional" }).select("quizId studentId").lean(),
      QuizAttempt.find({ assessmentType: "institutional" })
        .populate("quizId", "title subject educationLevel passingPercentage")
        .populate("studentId", "username email educationLevel")
        .sort({ submittedAt: -1 })
        .lean(),
    ]);

    const submitted = allInstAttempts.filter((a) => {
      if (a.status !== "submitted" || !a.quizId || !a.studentId) return false;
      if (cutoffMs !== null && (!a.submittedAt || new Date(a.submittedAt).getTime() < cutoffMs)) return false;
      if (topicFilter && a.quizId.subject !== topicFilter) return false;
      if (quizFilter && String(a.quizId._id) !== quizFilter) return false;
      if (studentFilter && a.studentId.username !== studentFilter) return false;
      if (eduFilter && a.studentId.educationLevel !== eduFilter) return false;
      return true;
    });

    const rowMap = new Map();
    for (const att of submitted) {
      const uname = att.studentId.username;
      const subj = att.quizId.subject || "General";
      const key = `${uname}::${subj}`;
      if (!rowMap.has(key)) {
        rowMap.set(key, {
          username: uname,
          educationLevel: att.studentId.educationLevel || "",
          topic: subj,
          scores: [],
          totalPct: 0,
        });
      }
      const entry = rowMap.get(key);
      const pct = Number(att.percentage) || 0;
      entry.scores.push(pct);
      entry.totalPct += pct;
    }

    const scores = Array.from(rowMap.values()).map((r) => ({
      username: r.username,
      educationLevel: r.educationLevel,
      topic: r.topic,
      scores: r.scores,
      avgScore: r.scores.length > 0 ? (r.totalPct / r.scores.length).toFixed(2) : "0.00",
    }));

    const studentSummary = students
      .filter((st) => (!studentFilter || st.username === studentFilter) && (!eduFilter || st.educationLevel === eduFilter))
      .map((st) => {
        const sid = String(st._id);
        const stAssigned = instAssignments.filter((asg) => String(asg.studentId) === sid);
        const stSubs = submitted.filter((att) => String(att.studentId._id) === sid);
        const avgPct = stSubs.length > 0 ? Math.round(stSubs.reduce((s, a) => s + (Number(a.percentage) || 0), 0) / stSubs.length) : 0;
        const bestPct = stSubs.length > 0 ? Math.max(...stSubs.map((a) => Number(a.percentage) || 0)) : 0;
        const attemptedQuizSet = new Set(stSubs.map((a) => String(a.quizId._id)));
        const pendingCount = stAssigned.filter((asg) => !attemptedQuizSet.has(String(asg.quizId))).length;
        return {
          username: st.username,
          email: st.email || "",
          educationLevel: st.educationLevel || "",
          assigned: stAssigned.length,
          attempted: stSubs.length,
          avgPct,
          bestPct,
          pending: pendingCount,
        };
      });

    const topicPerfMap = new Map();
    const missedQuestionMap = new Map();
    for (const att of submitted) {
      for (const ans of att.answers || []) {
        const t = ans.topic || att.quizId.subject || "General";
        if (!topicPerfMap.has(t)) topicPerfMap.set(t, { topic: t, earned: 0, total: 0, correct: 0, count: 0 });
        const tp = topicPerfMap.get(t);
        tp.earned += Number(ans.marksAwarded) || 0;
        tp.total += Number(ans.maxMarks) || 1;
        tp.count += 1;
        if (ans.isCorrect) tp.correct += 1;

        const qKey = `${att.quizId.title}::${ans.question}`;
        if (!missedQuestionMap.has(qKey)) {
          missedQuestionMap.set(qKey, { quizTitle: att.quizId.title, topic: t, question: ans.question, total: 0, wrong: 0 });
        }
        const mq = missedQuestionMap.get(qKey);
        mq.total += 1;
        if (!ans.isCorrect) mq.wrong += 1;
      }
    }

    const topicAnalytics = Array.from(topicPerfMap.values())
      .map((t) => ({ ...t, pct: t.total > 0 ? Math.round((t.earned / t.total) * 100) : 0 }))
      .sort((a, b) => b.pct - a.pct);

    const frequentMistakes = Array.from(missedQuestionMap.values())
      .filter((m) => m.wrong > 0)
      .map((m) => ({ ...m, errorRate: Math.round((m.wrong / m.total) * 100) }))
      .sort((a, b) => b.errorRate - a.errorRate)
      .slice(0, 8);

    const publishedQuizzesCount = instQuizzes.filter((q) => q.status === "published").length;
    const totalAssignmentsCount = instAssignments.length;
    const completedSubmissionsCount = submitted.length;
    const submittedPairSet = new Set(submitted.map((a) => `${a.quizId._id}::${a.studentId._id}`));
    const pendingSubmissionsCount = Math.max(0, totalAssignmentsCount - submittedPairSet.size);
    const overallAvg = completedSubmissionsCount > 0
      ? (submitted.reduce((s, a) => s + (Number(a.percentage) || 0), 0) / completedSubmissionsCount).toFixed(1)
      : "0.0";
    const passCount = submitted.filter((a) => a.passed).length;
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

// Logout Logic
app.get("/logout", (req, res, next) => {
  req.logout(function (error) {
    if (error) {
      return next(error);
    }

    res.redirect("/login");
  });
});

// Error Route
app.get("/error", (req, res) => {
  res.status(500).render("error", {
    statusCode: 500,
    title: "Something went wrong",
    message: "An unexpected error occurred. Please try again.",
  });
});

// 404 Fallback
app.use((req, res) => {
  res.status(404).render("error", {
    statusCode: 404,
    title: "Page Not Found",
    message: "The page you are looking for does not exist.",
  });
});

// Global Error Handler (Centralized, safe, zero secret/stack leakage)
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

process.on("unhandledRejection", (reason) => {
  const errId = db.createErrorId();
  if (db.isMongoConnectivityError(reason)) {
    db.logThrottledMongoError(`UnhandledRejection [${errId}]`, reason);
    return;
  }
  console.error(`[UnhandledRejection] [${errId}]:`, reason?.message || reason);
});

process.on("uncaughtException", (err) => {
  const errId = db.createErrorId();
  if (db.isMongoConnectivityError(err)) {
    db.logThrottledMongoError(`UncaughtException [${errId}]`, err);
    return;
  }
  console.error(`[UncaughtException] [${errId}]:`, err?.message || err);
});

// Server Start (awaits initial DB check before accepting HTTP traffic)
const port = process.env.PORT || 3000;
if (require.main === module) {
  dbConnectPromise.then((connected) => {
    if (!connected) {
      console.warn("[Startup] MongoDB Atlas initial connection failed — server starting in degraded 503 mode with auto-reconnect active. Check /health and Atlas IP Access List.");
    }
    app.listen(port, () => {
      console.log(`Server running on port ${port}`);
    });
  });
}

module.exports = app;

