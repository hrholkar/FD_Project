const express = require("express");
const mongoose = require("mongoose");
const {
  InterviewQuestion,
  InterviewSession,
  InterviewProgress,
  CodingPracticeSubmission,
  PlacementRoadmap,
} = require("../models/interview.js");
const geminiService = require("../services/geminiService.js");
const interviewAi = require("../services/interviewAiService.js");
const documentService = require("../services/documentService.js");

const TECHNICAL_SUBJECTS = [
  "Data Structures & Algorithms",
  "C & C++",
  "Java",
  "Python",
  "Object-Oriented Programming",
  "DBMS",
  "SQL",
  "Operating Systems",
  "Computer Networks",
  "Software Engineering",
  "Web Development",
  "JavaScript",
  "React",
  "Node.js",
  "Machine Learning",
  "Artificial Intelligence",
  "Deep Learning",
  "Data Science",
  "Computer Vision",
  "Cloud Computing",
  "DevOps",
  "System Design",
];

const TARGET_ROLES = [
  "Software Development Engineer",
  "Full-Stack Developer",
  "Frontend Developer",
  "Backend Developer",
  "AI/ML Engineer",
  "Data Scientist",
  "Data Analyst",
];

const HR_CATEGORIES = [
  "Behavioral (STAR)",
  "Leadership & Teamwork",
  "Conflict & Problem Solving",
  "Career Goals & Motivation",
  "Company & Role Fit",
];

const HR_QUESTIONS = [
  "Tell me about yourself and your academic/project background.",
  "What are your greatest strengths and one area you are actively improving?",
  "Why should we hire you for this role?",
  "Why do you want to join our engineering team or organization?",
  "Describe a challenging technical project you built and how you resolved blockers.",
  "Where do you see yourself professionally in the next three to five years?",
  "Explain a setback or mistake you made and what you learned from it.",
];

const CODING_TOPICS = [
  { topic: "Arrays", prompt: "Given an array of integers nums and target, return indices of two numbers that add up to target." },
  { topic: "Strings", prompt: "Find the length of the longest substring without repeating characters." },
  { topic: "Linked Lists", prompt: "Reverse a singly linked list iteratively or recursively and detect cycles." },
  { topic: "Stacks & Queues", prompt: "Check whether a string containing brackets ()[]{} is valid and balanced." },
  { topic: "Trees", prompt: "Perform level-order traversal (BFS) on a binary tree and compute maximum depth." },
  { topic: "Graphs", prompt: "Detect cycle in a directed graph using DFS/Kahn's topological sort algorithm." },
  { topic: "Sorting", prompt: "Implement Merge Sort or Quick Sort cleanly and analyze stability." },
  { topic: "Searching", prompt: "Search a target in a rotated sorted array in O(log n) time using binary search." },
  { topic: "Recursion", prompt: "Generate all distinct subsets (power set) of an integer array." },
  { topic: "Dynamic Programming", prompt: "Compute the minimum number of coins needed to make a given amount (Coin Change)." },
  { topic: "Greedy Algorithms", prompt: "Select maximum non-overlapping intervals (Activity Selection Problem)." },
  { topic: "Backtracking", prompt: "Solve N-Queens or generate all valid balanced parentheses combinations for n pairs." },
  { topic: "SQL Problems", prompt: "Write a SQL query to find the second highest salary or top N earners per department." },
];

async function getOrCreateProgress(studentId) {
  let prog = await InterviewProgress.findOne({ studentId });
  if (!prog) {
    prog = await InterviewProgress.create({ studentId });
  }
  return prog;
}

function buildInterviewRouter({ isStudent }) {
  const router = express.Router();

  // Strictly private to authenticated students; admins receive 403
  router.use(isStudent);

  // GET /interview — Interview Preparation Overview Dashboard
  router.get("/", async (req, res) => {
    try {
      const [prog, sessions, codingSubs, roadmaps, questionSets] = await Promise.all([
        getOrCreateProgress(req.user._id),
        InterviewSession.find({ studentId: req.user._id }).sort({ createdAt: -1 }).limit(8).lean(),
        CodingPracticeSubmission.find({ studentId: req.user._id }).sort({ createdAt: -1 }).limit(5).lean(),
        PlacementRoadmap.findOne({ studentId: req.user._id }).sort({ createdAt: -1 }).lean(),
        InterviewQuestion.find({ studentId: req.user._id }).sort({ createdAt: -1 }).limit(5).lean(),
      ]);

      const completedMocks = sessions.filter((s) => s.sessionType === "mock_technical" && s.status === "completed").length;
      const techScore = Math.min(100, (prog.technicalSessionsCount || 0) * 20);
      const hrScore = Math.min(100, (prog.hrSessionsCount || 0) * 25);
      const codingScore = Math.min(100, (prog.codingSessionsCount || 0) * 20);
      const mockScore = Math.min(100, (prog.mockInterviewsCompleted || completedMocks) * 25);

      let roadmapPct = 0;
      if (roadmaps && Array.isArray(roadmaps.tasks) && roadmaps.tasks.length > 0) {
        const done = roadmaps.tasks.filter((t) => t.completed).length;
        roadmapPct = Math.round((done / roadmaps.tasks.length) * 100);
      }

      const hasResume = Boolean(
        prog.resumeProfile &&
          (prog.resumeProfile.fileName || (prog.resumeProfile.extractedSkills || []).length > 0)
      );
      const overallProgress = Math.round(
        (techScore + hrScore + codingScore + Math.max(mockScore, roadmapPct)) / 4
      );

      res.render("interview/hub", {
        prog,
        overallProgress,
        techScore,
        hrScore,
        codingScore,
        roadmapPct,
        hasResume,
        sessions,
        codingSubs,
        questionSets,
        roadmaps,
      });
    } catch (err) {
      console.error("Interview hub error:", err);
      res.status(500).render("error", {
        statusCode: 500,
        title: "Interview Prep Error",
        message: "Unable to load your private interview preparation dashboard.",
      });
    }
  });

  // B. Technical Interview Preparation
  router.get("/technical", async (req, res) => {
    try {
      const sets = await InterviewQuestion.find({ studentId: req.user._id, category: "technical" })
        .sort({ createdAt: -1 })
        .limit(8)
        .lean();
      res.render("interview/technical", {
        subjects: TECHNICAL_SUBJECTS,
        sets,
        error: null,
      });
    } catch (err) {
      console.error("Technical prep page error:", err);
      res.status(500).render("error", { statusCode: 500, title: "Error", message: "Unable to load technical preparation." });
    }
  });

  router.post("/technical/generate", async (req, res) => {
    try {
      const subject = typeof req.body.subject === "string" ? req.body.subject.trim() : "";
      const customSubject = typeof req.body.customSubject === "string" ? req.body.customSubject.trim() : "";
      const chosenSubject = subject === "Other" && customSubject ? customSubject : subject;
      const topic = typeof req.body.topic === "string" ? req.body.topic.trim() : "";
      const difficulty = typeof req.body.difficulty === "string" ? req.body.difficulty.trim() : "Medium";
      const count = Math.min(Math.max(Number.parseInt(req.body.count, 10) || 5, 1), 15);

      if (!chosenSubject || chosenSubject === "Other") {
        const sets = await InterviewQuestion.find({ studentId: req.user._id, category: "technical" })
          .sort({ createdAt: -1 })
          .limit(8)
          .lean();
        return res.status(400).render("interview/technical", {
          subjects: TECHNICAL_SUBJECTS,
          sets,
          error: "Please select or enter a valid technical subject.",
        });
      }

      const { questions } = await interviewAi.generateTechnicalQuestions({
        subject: chosenSubject,
        topic,
        difficulty,
        count,
      });

      await InterviewQuestion.create({
        studentId: req.user._id,
        category: "technical",
        subject: chosenSubject,
        topic: topic || chosenSubject,
        difficulty,
        questions,
      });

      const prog = await getOrCreateProgress(req.user._id);
      prog.technicalSessionsCount += 1;
      prog.questionsPracticed += questions.length;
      prog.recommendedNext = `Try an interactive AI Mock Technical Interview focusing on ${chosenSubject}.`;
      await prog.save();

      return res.redirect("/interview/technical");
    } catch (err) {
      console.error("Technical question generation error:", err.message);
      const sets = await InterviewQuestion.find({ studentId: req.user._id, category: "technical" })
        .sort({ createdAt: -1 })
        .limit(8)
        .lean()
        .catch(() => []);
      return res.status(502).render("interview/technical", {
        subjects: TECHNICAL_SUBJECTS,
        sets,
        error: geminiService.classifyGeminiError(err, "Interview question generation").userMessage,
      });
    }
  });

  // POST /interview/technical/generate-json — Student Dashboard & Inline AJAX Question Generation
  router.post("/technical/generate-json", async (req, res) => {
    try {
      const subject = typeof req.body.subject === "string" ? req.body.subject.trim() : "";
      const customSubject = typeof req.body.customSubject === "string" ? req.body.customSubject.trim() : "";
      const chosenSubject = subject === "Other" && customSubject ? customSubject : subject;
      const topic = typeof req.body.topic === "string" ? req.body.topic.trim() : "";
      const difficulty = ["Easy", "Medium", "Hard"].includes(req.body.difficulty) ? req.body.difficulty : "Medium";
      const count = Math.min(Math.max(Number.parseInt(req.body.count, 10) || 4, 1), 15);

      if (!chosenSubject || chosenSubject === "Other") {
        return res.status(400).json({
          success: false,
          code: "VALIDATION_ERROR",
          message: "Please select or enter a technical subject.",
        });
      }

      const { questions, model } = await interviewAi.generateTechnicalQuestions({
        subject: chosenSubject,
        topic,
        difficulty,
        count,
      });

      const savedSet = await InterviewQuestion.create({
        studentId: req.user._id,
        category: "technical",
        subject: chosenSubject,
        topic: topic || chosenSubject,
        difficulty,
        questions,
      });

      const prog = await getOrCreateProgress(req.user._id);
      prog.technicalSessionsCount += 1;
      prog.questionsPracticed += questions.length;
      prog.recommendedNext = `Try an interactive AI Mock Technical Interview focusing on ${chosenSubject}.`;
      await prog.save();

      return res.json({
        success: true,
        model,
        set: {
          _id: savedSet._id,
          subject: savedSet.subject,
          topic: savedSet.topic,
          difficulty: savedSet.difficulty,
          questions: savedSet.questions,
          createdAt: savedSet.createdAt,
        },
        progress: {
          questionsPracticed: prog.questionsPracticed,
          technicalSessionsCount: prog.technicalSessionsCount,
        },
      });
    } catch (err) {
      console.error("Dashboard technical question JSON error:", err.message);
      const classified = geminiService.classifyGeminiError(err, "Interview question generation");
      return res.status(502).json({
        success: false,
        code: classified.code,
        message: classified.userMessage,
      });
    }
  });

  // C. AI Mock Technical Interview
  router.get("/mock", async (req, res) => {
    try {
      const sessions = await InterviewSession.find({ studentId: req.user._id, sessionType: "mock_technical" })
        .sort({ createdAt: -1 })
        .limit(10)
        .lean();
      res.render("interview/mock", {
        roles: TARGET_ROLES,
        sessions,
        activeSession: null,
        draftAnswer: "",
        error: null,
      });
    } catch (err) {
      console.error("Mock interview load error:", err);
      res.status(500).render("error", { statusCode: 500, title: "Error", message: "Unable to load mock interviews." });
    }
  });

  router.post("/mock/start", async (req, res) => {
    try {
      const roleSelect = typeof req.body.targetRole === "string" ? req.body.targetRole.trim() : "";
      const customRole = typeof req.body.customRole === "string" ? req.body.customRole.trim() : "";
      const targetRole = roleSelect === "Other" && customRole ? customRole : roleSelect || "Software Development Engineer";
      const experienceLevel = typeof req.body.experienceLevel === "string" && req.body.experienceLevel.trim()
        ? req.body.experienceLevel.trim()
        : req.user.educationLevel || "Fresher";
      const difficulty = ["Easy", "Medium", "Hard"].includes(req.body.difficulty) ? req.body.difficulty : "Medium";
      const durationMinutes = Math.min(Math.max(Number.parseInt(req.body.durationMinutes, 10) || 20, 5), 60);
      const maxQuestions = durationMinutes >= 30 ? 5 : 3;

      const { question } = await interviewAi.generateFirstMockQuestion({ targetRole, experienceLevel, difficulty });
      const sessionDoc = await InterviewSession.create({
        studentId: req.user._id,
        sessionType: "mock_technical",
        targetRole,
        experienceLevel,
        difficulty,
        durationMinutes,
        maxQuestions,
        status: "in_progress",
        turns: [{ questionNumber: 1, question }],
      });

      return res.redirect(`/interview/mock/${sessionDoc._id}`);
    } catch (err) {
      console.error("Start mock interview error:", err.message);
      const sessions = await InterviewSession.find({ studentId: req.user._id, sessionType: "mock_technical" })
        .sort({ createdAt: -1 })
        .limit(10)
        .lean()
        .catch(() => []);
      return res.status(502).render("interview/mock", {
        roles: TARGET_ROLES,
        sessions,
        activeSession: null,
        draftAnswer: "",
        error: geminiService.classifyGeminiError(err, "Mock interview startup").userMessage,
      });
    }
  });

  router.get("/mock/:sessionId", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.sessionId)) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Mock interview session not found." });
      }
      const activeSession = await InterviewSession.findOne({
        _id: req.params.sessionId,
        studentId: req.user._id,
        sessionType: "mock_technical",
      }).lean();

      if (!activeSession) {
        return res.status(403).render("error", { statusCode: 403, title: "Access Denied", message: "You do not own this interview session." });
      }

      const sessions = await InterviewSession.find({ studentId: req.user._id, sessionType: "mock_technical" })
        .sort({ createdAt: -1 })
        .limit(10)
        .lean();

      res.render("interview/mock", {
        roles: TARGET_ROLES,
        sessions,
        activeSession,
        draftAnswer: "",
        error: null,
      });
    } catch (err) {
      console.error("View mock session error:", err);
      res.status(500).render("error", { statusCode: 500, title: "Error", message: "Unable to load mock interview session." });
    }
  });

  router.post("/mock/:sessionId/answer", async (req, res) => {
    const rawAnswer = typeof req.body.answer === "string" ? req.body.answer.trim() : "";
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.sessionId)) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Session not found." });
      }
      const sessionDoc = await InterviewSession.findOne({
        _id: req.params.sessionId,
        studentId: req.user._id,
        sessionType: "mock_technical",
      });
      if (!sessionDoc) {
        return res.status(403).render("error", { statusCode: 403, title: "Access Denied", message: "You do not own this interview session." });
      }
      if (sessionDoc.status === "completed") {
        return res.redirect(`/interview/mock/${sessionDoc._id}`);
      }

      if (!rawAnswer) {
        return res.redirect(`/interview/mock/${sessionDoc._id}`);
      }

      const currentTurn = sessionDoc.turns[sessionDoc.turns.length - 1];
      const isLastTurn = sessionDoc.turns.length >= sessionDoc.maxQuestions;

      const { evaluation, nextQuestion } = await interviewAi.evaluateMockTurnAndNext({
        targetRole: sessionDoc.targetRole,
        experienceLevel: sessionDoc.experienceLevel,
        difficulty: sessionDoc.difficulty || "Medium",
        turns: sessionDoc.turns,
        currentQuestion: currentTurn.question,
        candidateAnswer: rawAnswer,
        isLastTurn,
      });

      currentTurn.answer = rawAnswer;
      currentTurn.evaluation = evaluation;
      currentTurn.answeredAt = new Date();

      const prog = await getOrCreateProgress(req.user._id);
      prog.questionsPracticed += 1;

      if (isLastTurn || !nextQuestion) {
        const { report } = await interviewAi.generateMockFinalReport({
          targetRole: sessionDoc.targetRole,
          experienceLevel: sessionDoc.experienceLevel,
          difficulty: sessionDoc.difficulty || "Medium",
          turns: sessionDoc.turns,
        });
        sessionDoc.finalReport = report;
        sessionDoc.status = "completed";
        prog.mockInterviewsCompleted += 1;
        if (Array.isArray(report.weaknesses) && report.weaknesses.length > 0) {
          prog.weakAreas = [...new Set([...(prog.weakAreas || []), ...report.weaknesses])].slice(0, 6);
        }
      } else {
        sessionDoc.turns.push({
          questionNumber: sessionDoc.turns.length + 1,
          question: nextQuestion,
        });
      }

      await Promise.all([sessionDoc.save(), prog.save()]);
      return res.redirect(`/interview/mock/${sessionDoc._id}`);
    } catch (err) {
      console.error("Submit mock answer error:", err.message);
      const [activeSession, sessions] = await Promise.all([
        InterviewSession.findOne({ _id: req.params.sessionId, studentId: req.user._id, sessionType: "mock_technical" }).lean().catch(() => null),
        InterviewSession.find({ studentId: req.user._id, sessionType: "mock_technical" }).sort({ createdAt: -1 }).limit(10).lean().catch(() => []),
      ]);
      if (activeSession) {
        return res.status(502).render("interview/mock", {
          roles: TARGET_ROLES,
          sessions,
          activeSession,
          draftAnswer: rawAnswer,
          error: geminiService.classifyGeminiError(err, "Answer evaluation").userMessage,
        });
      }
      return res.status(502).render("error", {
        statusCode: 502,
        title: "Evaluation Error",
        message: geminiService.classifyGeminiError(err, "Answer evaluation").userMessage,
      });
    }
  });

  // D. HR Interview Preparation
  router.get("/hr", async (req, res) => {
    try {
      const hrSessions = await InterviewSession.find({ studentId: req.user._id, sessionType: "hr" })
        .sort({ createdAt: -1 })
        .limit(10)
        .lean();
      res.render("interview/hr", {
        hrCategories: HR_CATEGORIES,
        hrQuestions: HR_QUESTIONS,
        hrSessions,
        error: null,
      });
    } catch (err) {
      console.error("HR prep page error:", err);
      res.status(500).render("error", { statusCode: 500, title: "Error", message: "Unable to load HR preparation." });
    }
  });

  router.post("/hr/generate-question", async (req, res) => {
    try {
      const category = typeof req.body.category === "string" && req.body.category.trim() ? req.body.category.trim() : "Behavioral (STAR)";
      const targetRole = typeof req.body.targetRole === "string" && req.body.targetRole.trim() ? req.body.targetRole.trim() : "Campus Placement";
      const { questions, model } = await interviewAi.generateHrQuestions({ category, targetRole, count: 4 });
      return res.json({ success: true, model, questions });
    } catch (err) {
      console.error("HR question generation error:", err.message);
      const classified = geminiService.classifyGeminiError(err, "HR question generation");
      return res.status(502).json({ success: false, code: classified.code, message: classified.userMessage });
    }
  });

  router.post("/hr/evaluate", async (req, res) => {
    try {
      const selectedQ = typeof req.body.question === "string" ? req.body.question.trim() : "";
      const customQ = typeof req.body.customQuestion === "string" ? req.body.customQuestion.trim() : "";
      const question = selectedQ === "Custom" && customQ ? customQ : selectedQ;
      const answer = typeof req.body.answer === "string" ? req.body.answer.trim() : "";
      const targetRole = typeof req.body.targetRole === "string" && req.body.targetRole.trim()
        ? req.body.targetRole.trim()
        : "Campus Placement";

      if (!question || question === "Custom" || !answer) {
        const hrSessions = await InterviewSession.find({ studentId: req.user._id, sessionType: "hr" }).sort({ createdAt: -1 }).limit(10).lean();
        return res.status(400).render("interview/hr", {
          hrCategories: HR_CATEGORIES,
          hrQuestions: HR_QUESTIONS,
          hrSessions,
          error: "Please select or enter an HR question and write your answer.",
        });
      }

      const { evaluation } = await interviewAi.evaluateHrAnswer({ question, answer, targetRole });

      await InterviewSession.create({
        studentId: req.user._id,
        sessionType: "hr",
        targetRole,
        status: "completed",
        turns: [{ questionNumber: 1, question, answer, evaluation, answeredAt: new Date() }],
        finalReport: {
          overallScore: evaluation.score,
          strengths: evaluation.strengths,
          weaknesses: evaluation.improvements,
          summary: evaluation.feedback,
        },
      });

      const prog = await getOrCreateProgress(req.user._id);
      prog.hrSessionsCount += 1;
      prog.questionsPracticed += 1;
      await prog.save();

      return res.redirect("/interview/hr");
    } catch (err) {
      console.error("HR evaluation error:", err.message);
      const hrSessions = await InterviewSession.find({ studentId: req.user._id, sessionType: "hr" })
        .sort({ createdAt: -1 })
        .limit(10)
        .lean()
        .catch(() => []);
      return res.status(502).render("interview/hr", {
        hrCategories: HR_CATEGORIES,
        hrQuestions: HR_QUESTIONS,
        hrSessions,
        error: geminiService.classifyGeminiError(err, "HR answer evaluation").userMessage,
      });
    }
  });

  // E. Coding Interview Preparation (AI Problem Generator + Static Review — never executes untrusted code)
  router.get("/coding", async (req, res) => {
    try {
      const submissions = await CodingPracticeSubmission.find({ studentId: req.user._id })
        .sort({ createdAt: -1 })
        .limit(8)
        .lean();
      res.render("interview/coding", {
        topics: CODING_TOPICS,
        languages: ["Python", "JavaScript", "Java", "C++", "SQL"],
        submissions,
        error: null,
      });
    } catch (err) {
      console.error("Coding prep page error:", err);
      res.status(500).render("error", { statusCode: 500, title: "Error", message: "Unable to load coding preparation." });
    }
  });

  router.post("/coding/generate-problem", async (req, res) => {
    try {
      const topic = typeof req.body.topic === "string" && req.body.topic.trim() ? req.body.topic.trim() : "Arrays";
      const difficulty = ["Easy", "Medium", "Hard"].includes(req.body.difficulty) ? req.body.difficulty : "Medium";
      const { problem, model } = await interviewAi.generateCodingProblem({ topic, difficulty });
      return res.json({ success: true, model, problem });
    } catch (err) {
      console.error("Coding problem generation error:", err.message);
      const classified = geminiService.classifyGeminiError(err, "Coding problem generation");
      return res.status(502).json({ success: false, code: classified.code, message: classified.userMessage });
    }
  });

  router.post("/coding/review", async (req, res) => {
    try {
      const topic = typeof req.body.topic === "string" ? req.body.topic.trim() : "Arrays";
      const problemTitle = typeof req.body.problemTitle === "string" ? req.body.problemTitle.trim() : topic;
      const problemStatement = typeof req.body.problemStatement === "string" ? req.body.problemStatement.trim() : "";
      const language = typeof req.body.language === "string" ? req.body.language.trim() : "Python";
      const difficulty = ["Easy", "Medium", "Hard"].includes(req.body.difficulty) ? req.body.difficulty : "Medium";
      const code = typeof req.body.code === "string" ? req.body.code.trim() : "";

      if (!code || code.length < 10) {
        const submissions = await CodingPracticeSubmission.find({ studentId: req.user._id }).sort({ createdAt: -1 }).limit(8).lean();
        return res.status(400).render("interview/coding", {
          topics: CODING_TOPICS,
          languages: ["Python", "JavaScript", "Java", "C++", "SQL"],
          submissions,
          error: "Please enter a valid code solution (at least 10 characters) for AI review and complexity analysis.",
        });
      }

      const { review } = await interviewAi.reviewCodingSubmission({
        topic,
        problemTitle,
        problemStatement,
        language,
        code,
      });

      await CodingPracticeSubmission.create({
        studentId: req.user._id,
        topic,
        problemTitle,
        problemStatement,
        language,
        difficulty,
        code,
        executionMode: "ai_static_review",
        aiReview: review,
      });

      const prog = await getOrCreateProgress(req.user._id);
      prog.codingSessionsCount += 1;
      await prog.save();

      return res.redirect("/interview/coding");
    } catch (err) {
      console.error("Coding review error:", err.message);
      const submissions = await CodingPracticeSubmission.find({ studentId: req.user._id })
        .sort({ createdAt: -1 })
        .limit(8)
        .lean()
        .catch(() => []);
      return res.status(502).render("interview/coding", {
        topics: CODING_TOPICS,
        languages: ["Python", "JavaScript", "Java", "C++", "SQL"],
        submissions,
        error: geminiService.classifyGeminiError(err, "Coding static review").userMessage,
      });
    }
  });

  // F. Resume & Project-Based Interview Preparation (Private to Student)
  router.get("/resume", async (req, res) => {
    try {
      const [prog, sets] = await Promise.all([
        getOrCreateProgress(req.user._id),
        InterviewQuestion.find({ studentId: req.user._id, category: "resume" }).sort({ createdAt: -1 }).limit(5).lean(),
      ]);
      res.render("interview/resume", {
        roles: TARGET_ROLES,
        prog,
        sets,
        error: null,
      });
    } catch (err) {
      console.error("Resume prep page error:", err);
      res.status(500).render("error", { statusCode: 500, title: "Error", message: "Unable to load resume preparation." });
    }
  });

  router.post(
    "/resume/analyze",
    (req, res, next) => {
      documentService.uploadResume(req, res, (err) => {
        if (err) {
          req.uploadError = err.message;
          req.uploadStatus = err.status || 400;
        }
        return next();
      });
    },
    async (req, res) => {
      const wantsJson =
        (req.get("accept") || "").toLowerCase().includes("application/json") ||
        req.get("x-requested-with") === "XMLHttpRequest";

      try {
        if (req.uploadError) {
          throw Object.assign(new Error(req.uploadError), { status: req.uploadStatus || 400 });
        }

        const targetRole = typeof req.body.targetRole === "string" && req.body.targetRole.trim()
          ? req.body.targetRole.trim()
          : "Software Development Engineer";
        const projectNotes = typeof req.body.projectNotes === "string" ? req.body.projectNotes.trim() : "";

        let resumeText = "";
        let fileName = "";
        if (req.file) {
          fileName = req.file.originalname || "resume.pdf";
          resumeText = await documentService.extractTextFromUploadedFile(req.file);
        }

        if (!resumeText && (!projectNotes || projectNotes.length < 30)) {
          throw Object.assign(
            new Error("Please upload a PDF/DOCX resume or paste detailed project/internship descriptions (at least 30 characters)."),
            { status: 400 }
          );
        }

        const result = await interviewAi.analyzeResumeAndGenerateQuestions({
          resumeText,
          projectNotes,
          targetRole,
        });

        await InterviewQuestion.create({
          studentId: req.user._id,
          category: "resume",
          subject: targetRole,
          topic: fileName ? `Resume: ${fileName}` : "Project & Experience Review",
          questions: result.questions.map((q) => ({
            question: q.question,
            suggestedStructure: q.suggestedStructure,
            followUps: q.followUps,
          })),
        });

        const prog = await getOrCreateProgress(req.user._id);
        prog.questionsPracticed += result.questions.length;
        prog.resumeProfile = {
          fileName: fileName || "Manual Project Description",
          extractedSkills: result.extractedSkills,
          missingSkills: result.missingSkills,
          experienceHighlights: result.experienceHighlights,
          educationHighlights: result.educationHighlights,
          projectAnalysis: result.projectAnalysis,
          atsFeedback: result.atsFeedback,
          summaryText: (resumeText || projectNotes).slice(0, 600),
          targetRole,
          areasToImprove: result.areasToImprove,
          updatedAt: new Date(),
        };
        if (result.areasToImprove.length > 0) {
          prog.weakAreas = [...new Set([...(prog.weakAreas || []), ...result.areasToImprove])].slice(0, 6);
        }
        await prog.save();

        if (wantsJson) {
          return res.json({
            success: true,
            redirectUrl: "/interview/resume",
            resumeProfile: prog.resumeProfile,
            questionsCount: result.questions.length,
          });
        }
        return res.redirect("/interview/resume");
      } catch (err) {
        // Ensure temporary file is deleted on ANY error
        await documentService.cleanupUploadedFile(req.file);
        console.error("Resume analysis error:", err.message);
        const status = err.status || 502;
        const msg = err.status
          ? err.message
          : geminiService.classifyGeminiError(err, "Resume analysis").userMessage;

        if (wantsJson) {
          return res.status(status).json({
            success: false,
            code: err.code || "RESUME_ERROR",
            message: msg,
          });
        }

        const [prog, sets] = await Promise.all([
          getOrCreateProgress(req.user._id).catch(() => ({ resumeProfile: null })),
          InterviewQuestion.find({ studentId: req.user._id, category: "resume" }).sort({ createdAt: -1 }).limit(5).lean().catch(() => []),
        ]);
        return res.status(status).render("interview/resume", {
          roles: TARGET_ROLES,
          prog,
          sets,
          error: msg,
        });
      }
    }
  );

  // G. Personalized Placement Preparation Roadmap
  router.get("/roadmap", async (req, res) => {
    try {
      const [prog, roadmap] = await Promise.all([
        getOrCreateProgress(req.user._id),
        PlacementRoadmap.findOne({ studentId: req.user._id }).sort({ createdAt: -1 }).lean(),
      ]);
      res.render("interview/roadmap", {
        roles: TARGET_ROLES,
        prog,
        roadmap,
        error: null,
      });
    } catch (err) {
      console.error("Roadmap load error:", err);
      res.status(500).render("error", { statusCode: 500, title: "Error", message: "Unable to load placement roadmap." });
    }
  });

  router.post("/roadmap/generate", async (req, res) => {
    try {
      const targetRole = typeof req.body.targetRole === "string" && req.body.targetRole.trim()
        ? req.body.targetRole.trim()
        : "Software Development Engineer";
      const weeksCount = Math.min(Math.max(Number.parseInt(req.body.weeksCount, 10) || 4, 1), 8);
      const prog = await getOrCreateProgress(req.user._id);

      const { skillGaps, weeklyGoals, tasks } = await interviewAi.generatePlacementRoadmap({
        targetRole,
        experienceLevel: req.user.educationLevel || "Campus Placement",
        weeks: weeksCount,
        weakAreas: prog.weakAreas || [],
      });

      await PlacementRoadmap.create({
        studentId: req.user._id,
        targetRole,
        experienceLevel: req.user.educationLevel || "Campus Placement",
        weeksCount,
        skillGaps,
        weeklyGoals,
        tasks,
      });

      return res.redirect("/interview/roadmap");
    } catch (err) {
      console.error("Roadmap generation error:", err.message);
      const [prog, roadmap] = await Promise.all([
        getOrCreateProgress(req.user._id).catch(() => ({ weakAreas: [] })),
        PlacementRoadmap.findOne({ studentId: req.user._id }).sort({ createdAt: -1 }).lean().catch(() => null),
      ]);
      return res.status(502).render("interview/roadmap", {
        roles: TARGET_ROLES,
        prog,
        roadmap,
        error: geminiService.classifyGeminiError(err, "Roadmap generation").userMessage,
      });
    }
  });

  router.post("/roadmap/:roadmapId/toggle", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.roadmapId)) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Roadmap not found." });
      }
      const roadmap = await PlacementRoadmap.findOne({
        _id: req.params.roadmapId,
        studentId: req.user._id,
      });
      if (!roadmap) {
        return res.status(403).render("error", { statusCode: 403, title: "Access Denied", message: "You do not own this roadmap." });
      }
      const idx = Number.parseInt(req.body.taskIndex, 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < roadmap.tasks.length) {
        roadmap.tasks[idx].completed = !roadmap.tasks[idx].completed;
        await roadmap.save();
      }
      return res.redirect("/interview/roadmap");
    } catch (err) {
      console.error("Roadmap toggle error:", err);
      return res.redirect("/interview/roadmap");
    }
  });

  return router;
}

module.exports = buildInterviewRouter;
