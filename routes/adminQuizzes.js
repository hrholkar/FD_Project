const express = require("express");
const mongoose = require("mongoose");
const Quiz = require("../models/quiz.js");
const QuizAssignment = require("../models/quizAssignment.js");
const QuizAttempt = require("../models/quizAttempt.js");
const User = require("../models/profile.js");
const geminiService = require("../services/geminiService.js");
const documentService = require("../services/documentService.js");
const scheduleService = require("../services/scheduleService.js");

function parseQuestionsPayload(rawQuestions) {
  let list = [];
  if (typeof rawQuestions === "string") {
    list = JSON.parse(rawQuestions);
  } else if (Array.isArray(rawQuestions)) {
    list = rawQuestions;
  }
  return geminiService.validateAndNormalizeQuestions(list, {
    expectedCount: null,
    defaultMarks: 1,
    defaultTopic: "General",
    defaultDifficulty: "Medium",
  });
}

function parseScheduleInputs(body) {
  const timeZone = scheduleService.normalizeTimeZone(body?.timeZone);
  const startDate = scheduleService.zonedWallClockToUtcDate({
    dateStr: body?.startDatePart,
    timeStr: body?.startTimePart,
    combinedStr: body?.startDate,
    timeZone,
  });
  const deadline = scheduleService.zonedWallClockToUtcDate({
    dateStr: body?.deadlineDatePart,
    timeStr: body?.deadlineTimePart,
    combinedStr: body?.deadline,
    timeZone,
  });
  return { timeZone, startDate, deadline };
}

function decorateQuizForForm(quiz) {
  if (!quiz) return null;
  const tz = scheduleService.normalizeTimeZone(quiz.timeZone);
  return {
    ...quiz,
    timeZone: tz,
    startFormatted: scheduleService.formatDateTimeForZone(quiz.startDate, tz),
    deadlineFormatted: scheduleService.formatDateTimeForZone(quiz.deadline, tz),
  };
}

async function syncAssignmentsAndAttemptsSchedule(quiz) {
  await QuizAssignment.updateMany(
    { quizId: quiz._id, assessmentType: "institutional" },
    {
      $set: {
        startDate: quiz.startDate || null,
        deadline: quiz.deadline || null,
        timeZone: quiz.timeZone || scheduleService.DEFAULT_TIME_ZONE,
        durationMinutes: quiz.durationMinutes,
        maxAttempts: quiz.maxAttempts,
        instructions: quiz.instructions || "",
      },
    }
  );

  // Rescheduling policy for already-started in_progress attempts:
  // Recompute deadlineAt = min(startedAt + durationMinutes, quiz.deadline) for still-running attempts.
  const activeAttempts = await QuizAttempt.find({
    quizId: quiz._id,
    assessmentType: "institutional",
    status: "in_progress",
  });
  const quizDeadlineMs = quiz.deadline ? new Date(quiz.deadline).getTime() : null;
  const now = Date.now();
  for (const att of activeAttempts) {
    const startMs = att.startedAt ? new Date(att.startedAt).getTime() : now;
    let newCap = startMs + (Number(quiz.durationMinutes) || 30) * 60 * 1000;
    if (quizDeadlineMs && quizDeadlineMs < newCap) {
      newCap = quizDeadlineMs;
    }
    if (newCap > now) {
      att.deadlineAt = new Date(newCap);
      await att.save();
    }
  }
}

function buildAdminQuizzesRouter({ isAdmin }) {
  const router = express.Router();

  // All routes enforce Admin RBAC
  router.use(isAdmin);

  // GET /admin/quizzes — Institutional Quiz Management Dashboard
  router.get("/", async (req, res) => {
    try {
      // Strictly query institutional quizzes only; NEVER student personal practice quizzes
      const quizzes = await Quiz.find({ assessmentType: "institutional" })
        .sort({ createdAt: -1 })
        .lean();

      const quizIds = quizzes.map((q) => q._id);
      const [assignments, submittedAttempts] = await Promise.all([
        QuizAssignment.find({ quizId: { $in: quizIds }, assessmentType: "institutional" })
          .select("quizId studentId")
          .lean(),
        QuizAttempt.find({
          quizId: { $in: quizIds },
          assessmentType: "institutional",
          status: "submitted",
        })
          .select("quizId studentId percentage")
          .lean(),
      ]);

      const assignCountMap = new Map();
      for (const a of assignments) {
        const key = String(a.quizId);
        assignCountMap.set(key, (assignCountMap.get(key) || 0) + 1);
      }

      const subStatsMap = new Map();
      for (const s of submittedAttempts) {
        const key = String(s.quizId);
        if (!subStatsMap.has(key)) subStatsMap.set(key, { count: 0, totalPct: 0, studentIds: new Set() });
        const cur = subStatsMap.get(key);
        cur.count += 1;
        cur.totalPct += Number(s.percentage) || 0;
        if (s.studentId) cur.studentIds.add(String(s.studentId));
      }

      const nowMs = Date.now();
      const enriched = quizzes.map((q) => {
        const key = String(q._id);
        const assignedCount = assignCountMap.get(key) || 0;
        const subStats = subStatsMap.get(key) || { count: 0, totalPct: 0, studentIds: new Set() };
        const tz = scheduleService.normalizeTimeZone(q.timeZone);
        const lifecycle = scheduleService.computeAdminQuizStatus(q, {
          assignedCount,
          uniqueSubmittedStudents: subStats.studentIds.size,
          nowMs,
        });
        return {
          ...q,
          timeZone: tz,
          lifecycle,
          startFormatted: scheduleService.formatDateTimeForZone(q.startDate, tz),
          deadlineFormatted: scheduleService.formatDateTimeForZone(q.deadline, tz),
          createdFormatted: scheduleService.formatDateTimeForZone(q.createdAt, tz),
          questionCount: Array.isArray(q.questions) ? q.questions.length : 0,
          assignedCount,
          submissionCount: subStats.count,
          avgPct: subStats.count > 0 ? Math.round(subStats.totalPct / subStats.count) : 0,
        };
      });

      const totalQuizzes = enriched.length;
      const publishedQuizzes = enriched.filter((q) => q.status === "published").length;
      const draftQuizzes = enriched.filter((q) => q.status === "draft").length;
      const overdueQuizzes = enriched.filter((q) => q.lifecycle.key === "overdue").length;
      const totalAssignments = assignments.length;
      const totalSubmissions = submittedAttempts.length;
      const avgInstitutionalScore =
        totalSubmissions > 0
          ? Math.round(submittedAttempts.reduce((acc, s) => acc + (Number(s.percentage) || 0), 0) / totalSubmissions)
          : 0;

      res.render("admin/quizzes", {
        quizzes: enriched,
        summary: {
          totalQuizzes,
          publishedQuizzes,
          draftQuizzes,
          overdueQuizzes,
          totalAssignments,
          totalSubmissions,
          avgInstitutionalScore,
        },
        flashMsg: req.query.msg || null,
        flashErr: req.query.err || null,
      });
    } catch (err) {
      console.error("Admin quizzes dashboard error:", err);
      res.status(500).render("error", {
        statusCode: 500,
        title: "Quiz Management Error",
        message: "Unable to load institutional quizzes right now.",
      });
    }
  });

  // GET /admin/quizzes/create — 3-mode Quiz Creation Studio
  router.get("/create", (_req, res) => {
    res.render("admin/quiz-form", {
      mode: "create",
      quiz: null,
      timeZones: scheduleService.SUPPORTED_TIME_ZONES,
      defaultTimeZone: scheduleService.DEFAULT_TIME_ZONE,
      error: null,
    });
  });

  // POST /admin/quizzes/ai-generate — Method B: AI Topic Generation Preview (never auto-publishes)
  router.post("/ai-generate", async (req, res) => {
    try {
      const subject = typeof req.body.subject === "string" ? req.body.subject.trim() : "";
      const topic = typeof req.body.topic === "string" ? req.body.topic.trim() : "";
      const educationLevel = typeof req.body.educationLevel === "string" ? req.body.educationLevel.trim() : "General";
      const difficulty = typeof req.body.difficulty === "string" ? req.body.difficulty.trim() : "Medium";
      const count = Math.min(Math.max(Number.parseInt(req.body.count, 10) || 5, 1), 25);
      const questionType = typeof req.body.questionType === "string" ? req.body.questionType.trim() : "MCQ";
      const marksPerQuestion = Math.max(Number(req.body.marksPerQuestion) || 1, 0.5);
      const instructions = typeof req.body.instructions === "string" ? req.body.instructions.trim() : "";

      if (!subject || !topic) {
        return res.status(400).json({ success: false, message: "Subject and topic are required." });
      }

      const { questions, model } = await geminiService.generateQuizQuestions({
        topic: `${subject}: ${topic}`,
        educationLevel,
        difficulty,
        count,
        questionType,
        marksPerQuestion,
        instructions,
      });

      return res.json({ success: true, questions, model });
    } catch (err) {
      console.error("Admin AI topic quiz generation error:", err.message);
      const { code, userMessage } = geminiService.classifyGeminiError(err, "AI quiz generation");
      return res.status(502).json({ success: false, code, message: userMessage });
    }
  });

  // POST /admin/quizzes/syllabus-extract — Method C Step 1-4: Extract syllabus text & topics
  router.post(
    "/syllabus-extract",
    (req, res, next) => {
      documentService.uploadSyllabus(req, res, (err) => {
        if (err) {
          return res.status(err.status || 400).json({ success: false, message: err.message });
        }
        return next();
      });
    },
    async (req, res) => {
      try {
        const subject = typeof req.body.subject === "string" ? req.body.subject.trim() : "";
        if (!subject) {
          await documentService.cleanupUploadedFile(req.file);
          return res.status(400).json({ success: false, message: "Please select or enter a subject before uploading the syllabus." });
        }

        const extractedText = await documentService.extractTextFromUploadedFile(req.file);
        const chunks = documentService.chunkText(extractedText, 9000);
        const units = await geminiService.extractSyllabusTopics({ subject, textChunks: chunks });

        req.session.syllabusDraft = {
          subject,
          excerpt: extractedText.slice(0, 24000),
          units,
          createdAt: Date.now(),
        };

        return res.json({
          success: true,
          subject,
          extractedChars: extractedText.length,
          chunkCount: chunks.length,
          units,
        });
      } catch (err) {
        await documentService.cleanupUploadedFile(req.file);
        console.error("Syllabus extraction error:", err.message);
        const status = err.status || 502;
        const msg = err.status
          ? err.message
          : geminiService.classifyGeminiError(err, "Syllabus extraction").userMessage;
        return res.status(status).json({ success: false, message: msg, code: err.code || "SYLLABUS_ERROR" });
      }
    }
  );

  // POST /admin/quizzes/syllabus-generate — Method C Step 5-10: Generate grounded editable quiz preview
  router.post("/syllabus-generate", async (req, res) => {
    try {
      const draft = req.session?.syllabusDraft;
      if (!draft || !draft.excerpt) {
        return res.status(400).json({
          success: false,
          message: "No uploaded syllabus text found in session. Please upload your syllabus first.",
        });
      }

      const selectedTopics = Array.isArray(req.body.selectedTopics)
        ? req.body.selectedTopics.map((t) => String(t).trim()).filter(Boolean)
        : [];
      if (selectedTopics.length === 0) {
        return res.status(400).json({ success: false, message: "Please select at least one extracted unit or topic." });
      }

      const difficulty = typeof req.body.difficulty === "string" ? req.body.difficulty.trim() : "Medium";
      const educationLevel = typeof req.body.educationLevel === "string" ? req.body.educationLevel.trim() : "General";
      const count = Math.min(Math.max(Number.parseInt(req.body.count, 10) || 5, 1), 25);
      const marksPerQuestion = Math.max(Number(req.body.marksPerQuestion) || 1, 0.5);
      const distributionNote = typeof req.body.distributionNote === "string" ? req.body.distributionNote.trim() : "";

      const { questions, model } = await geminiService.generateSyllabusQuiz({
        subject: draft.subject,
        educationLevel,
        difficulty,
        selectedTopics,
        count,
        marksPerQuestion,
        distributionNote,
        syllabusExcerpt: draft.excerpt,
      });

      return res.json({ success: true, questions, model, selectedTopics });
    } catch (err) {
      console.error("Syllabus quiz generation error:", err.message);
      const { code, userMessage } = geminiService.classifyGeminiError(err, "Syllabus quiz generation");
      return res.status(502).json({ success: false, code, message: userMessage });
    }
  });

  // POST /admin/quizzes — Save Draft or Publish Institutional Quiz
  router.post("/", async (req, res) => {
    try {
      const title = typeof req.body.title === "string" ? req.body.title.trim() : "";
      const subject = typeof req.body.subject === "string" ? req.body.subject.trim() : "";
      const description = typeof req.body.description === "string" ? req.body.description.trim() : "";
      const instructions = typeof req.body.instructions === "string" ? req.body.instructions.trim() : "";
      const educationLevel = typeof req.body.educationLevel === "string" ? req.body.educationLevel.trim() : "General";
      const difficulty = typeof req.body.difficulty === "string" ? req.body.difficulty.trim() : "Medium";
      const durationMinutes = Number.parseInt(req.body.durationMinutes, 10);
      const maxAttempts = Number.parseInt(req.body.maxAttempts, 10);
      const passingPercentage = Math.min(Math.max(Number(req.body.passingPercentage) || 40, 0), 100);
      const creationMethod = ["manual", "ai_topic", "syllabus_upload"].includes(req.body.creationMethod)
        ? req.body.creationMethod
        : "manual";
      const requestedStatus = req.body.action === "publish" ? "published" : "draft";
      const showFeedback = req.body.showFeedback !== "off";

      if (!title || !subject) {
        return res.status(400).render("admin/quiz-form", {
          mode: "create",
          quiz: null,
          timeZones: scheduleService.SUPPORTED_TIME_ZONES,
          defaultTimeZone: scheduleService.DEFAULT_TIME_ZONE,
          error: "Quiz title and subject are required.",
        });
      }

      if (!Number.isInteger(durationMinutes) || durationMinutes < 1) {
        return res.status(400).render("admin/quiz-form", {
          mode: "create",
          quiz: null,
          timeZones: scheduleService.SUPPORTED_TIME_ZONES,
          defaultTimeZone: scheduleService.DEFAULT_TIME_ZONES,
          error: "Duration must be at least 1 minute.",
        });
      }

      if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
        return res.status(400).render("admin/quiz-form", {
          mode: "create",
          quiz: null,
          timeZones: scheduleService.SUPPORTED_TIME_ZONES,
          defaultTimeZone: scheduleService.DEFAULT_TIME_ZONES,
          error: "Maximum attempts must be at least 1.",
        });
      }

      const { timeZone, startDate, deadline } = parseScheduleInputs(req.body);
      if (startDate && deadline && deadline.getTime() <= startDate.getTime()) {
        return res.status(400).render("admin/quiz-form", {
          mode: "create",
          quiz: null,
          timeZones: scheduleService.SUPPORTED_TIME_ZONES,
          defaultTimeZone: scheduleService.DEFAULT_TIME_ZONES,
          error: "End date & time must be later than Start date & time.",
        });
      }

      const questions = parseQuestionsPayload(req.body.questionsJson);
      const totalMarks = questions.reduce((sum, q) => sum + (Number(q.marks) || 1), 0);

      const newQuiz = await Quiz.create({
        assessmentType: "institutional",
        title,
        subject,
        description,
        instructions,
        educationLevel,
        difficulty,
        durationMinutes,
        totalMarks,
        maxAttempts,
        passingPercentage,
        startDate,
        deadline,
        timeZone,
        creationMethod,
        status: requestedStatus,
        createdBy: req.user._id,
        ownerId: req.user._id,
        sourceTopics: [...new Set(questions.map((q) => q.topic).filter(Boolean))],
        showFeedback,
        questions,
      });

      return res.redirect(`/admin/quizzes/${newQuiz._id}?msg=${encodeURIComponent("Institutional quiz saved cleanly.")}`);
    } catch (err) {
      console.error("Create institutional quiz error:", err.message);
      return res.status(400).render("admin/quiz-form", {
        mode: "create",
        quiz: null,
        timeZones: scheduleService.SUPPORTED_TIME_ZONES,
        defaultTimeZone: scheduleService.DEFAULT_TIME_ZONES,
        error: err.message || "Unable to save quiz. Ensure every question has 4 options and a valid answer.",
      });
    }
  });

  // GET /admin/quizzes/:id — View quiz details, quick schedule/reschedule & student assignment
  router.get("/:id", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.status(404).render("error", {
          statusCode: 404,
          title: "Quiz Not Found",
          message: "The requested institutional quiz does not exist.",
        });
      }

      const quizDoc = await Quiz.findOne({ _id: req.params.id, assessmentType: "institutional" }).lean();
      if (!quizDoc) {
        return res.status(404).render("error", {
          statusCode: 404,
          title: "Quiz Not Found",
          message: "Institutional quiz could not be found.",
        });
      }

      const [students, assignments, attempts] = await Promise.all([
        User.find({ isAdmin: { $ne: true } }, "username email educationLevel").sort({ username: 1 }).lean(),
        QuizAssignment.find({ quizId: quizDoc._id, assessmentType: "institutional" })
          .populate("studentId", "username email educationLevel")
          .lean(),
        QuizAttempt.find({ quizId: quizDoc._id, assessmentType: "institutional", status: "submitted" })
          .select("studentId marksObtained totalMarks percentage passed submittedAt")
          .populate("studentId", "username email")
          .sort({ submittedAt: -1 })
          .lean(),
      ]);

      const quiz = decorateQuizForForm(quizDoc);
      const uniqueSubmitted = new Set(attempts.map((a) => String(a.studentId?._id || a.studentId))).size;
      quiz.lifecycle = scheduleService.computeAdminQuizStatus(quizDoc, {
        assignedCount: assignments.length,
        uniqueSubmittedStudents: uniqueSubmitted,
      });

      const assignedIdSet = new Set(
        assignments.map((a) => String(a.studentId?._id || a.studentId))
      );
      const educationLevels = [...new Set(students.map((s) => s.educationLevel).filter(Boolean))].sort();

      res.render("admin/quiz-detail", {
        quiz,
        students,
        educationLevels,
        assignments,
        assignedIdSet,
        attempts,
        timeZones: scheduleService.SUPPORTED_TIME_ZONES,
        flashMsg: req.query.msg || null,
        flashErr: req.query.err || null,
      });
    } catch (err) {
      console.error("View admin quiz error:", err);
      res.status(500).render("error", {
        statusCode: 500,
        title: "Quiz View Error",
        message: "Unable to load institutional quiz details.",
      });
    }
  });

  // GET /admin/quizzes/:id/edit — Edit institutional quiz
  router.get("/:id/edit", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Quiz not found." });
      }
      const quizDoc = await Quiz.findOne({ _id: req.params.id, assessmentType: "institutional" }).lean();
      if (!quizDoc) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Quiz not found." });
      }
      return res.render("admin/quiz-form", {
        mode: "edit",
        quiz: decorateQuizForForm(quizDoc),
        timeZones: scheduleService.SUPPORTED_TIME_ZONES,
        defaultTimeZone: scheduleService.DEFAULT_TIME_ZONE,
        error: null,
      });
    } catch (err) {
      console.error("Edit quiz load error:", err);
      return res.status(500).render("error", { statusCode: 500, title: "Server Error", message: "Unable to load quiz editor." });
    }
  });

  // POST /admin/quizzes/:id/update — Update institutional quiz metadata, schedule & questions + sync assignments
  router.post("/:id/update", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Quiz not found." });
      }
      const quiz = await Quiz.findOne({ _id: req.params.id, assessmentType: "institutional" });
      if (!quiz) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Quiz not found." });
      }

      const title = typeof req.body.title === "string" ? req.body.title.trim() : "";
      const subject = typeof req.body.subject === "string" ? req.body.subject.trim() : "";
      const durationMinutes = Number.parseInt(req.body.durationMinutes, 10);
      const maxAttempts = Number.parseInt(req.body.maxAttempts, 10);

      if (!title || !subject) {
        return res.status(400).render("admin/quiz-form", {
          mode: "edit",
          quiz: decorateQuizForForm(quiz.toObject()),
          timeZones: scheduleService.SUPPORTED_TIME_ZONES,
          defaultTimeZone: scheduleService.DEFAULT_TIME_ZONE,
          error: "Quiz title and subject are required.",
        });
      }

      if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || !Number.isInteger(maxAttempts) || maxAttempts < 1) {
        return res.status(400).render("admin/quiz-form", {
          mode: "edit",
          quiz: decorateQuizForForm(quiz.toObject()),
          timeZones: scheduleService.SUPPORTED_TIME_ZONES,
          defaultTimeZone: scheduleService.DEFAULT_TIME_ZONES,
          error: "Duration and maximum attempts must be at least 1.",
        });
      }

      const { timeZone, startDate, deadline } = parseScheduleInputs(req.body);
      if (startDate && deadline && deadline.getTime() <= startDate.getTime()) {
        return res.status(400).render("admin/quiz-form", {
          mode: "edit",
          quiz: decorateQuizForForm(quiz.toObject()),
          timeZones: scheduleService.SUPPORTED_TIME_ZONES,
          defaultTimeZone: scheduleService.DEFAULT_TIME_ZONES,
          error: "End date & time must be later than Start date & time.",
        });
      }

      const questions = parseQuestionsPayload(req.body.questionsJson);
      quiz.title = title;
      quiz.subject = subject;
      quiz.description = typeof req.body.description === "string" ? req.body.description.trim() : "";
      quiz.instructions = typeof req.body.instructions === "string" ? req.body.instructions.trim() : "";
      quiz.educationLevel = typeof req.body.educationLevel === "string" ? req.body.educationLevel.trim() : "General";
      quiz.difficulty = typeof req.body.difficulty === "string" ? req.body.difficulty.trim() : "Medium";
      quiz.durationMinutes = durationMinutes;
      quiz.maxAttempts = maxAttempts;
      quiz.passingPercentage = Math.min(Math.max(Number(req.body.passingPercentage) || 40, 0), 100);
      quiz.startDate = startDate;
      quiz.deadline = deadline;
      quiz.timeZone = timeZone;
      quiz.showFeedback = req.body.showFeedback !== "off";
      quiz.questions = questions;
      quiz.totalMarks = questions.reduce((sum, q) => sum + (Number(q.marks) || 1), 0);
      quiz.sourceTopics = [...new Set(questions.map((q) => q.topic).filter(Boolean))];
      if (req.body.action === "publish") {
        quiz.status = "published";
      } else if (req.body.action === "draft" && quiz.status === "archived") {
        quiz.status = "draft";
      }

      await quiz.save();
      await syncAssignmentsAndAttemptsSchedule(quiz);

      return res.redirect(
        `/admin/quizzes/${quiz._id}?msg=${encodeURIComponent("Quiz and all assigned student schedules updated successfully.")}`
      );
    } catch (err) {
      console.error("Update quiz error:", err.message);
      const fallbackQuiz = await Quiz.findOne({ _id: req.params.id, assessmentType: "institutional" }).lean().catch(() => null);
      return res.status(400).render("admin/quiz-form", {
        mode: "edit",
        quiz: decorateQuizForForm(fallbackQuiz),
        timeZones: scheduleService.SUPPORTED_TIME_ZONES,
        defaultTimeZone: scheduleService.DEFAULT_TIME_ZONE,
        error: err.message || "Failed to update quiz.",
      });
    }
  });

  // POST /admin/quizzes/:id/schedule — Dedicated Fast Schedule / Deadline Rescheduler
  router.post("/:id/schedule", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.redirect("/admin/quizzes?err=" + encodeURIComponent("Invalid quiz identifier."));
      }
      const quiz = await Quiz.findOne({ _id: req.params.id, assessmentType: "institutional" });
      if (!quiz) {
        return res.redirect("/admin/quizzes?err=" + encodeURIComponent("Institutional quiz not found."));
      }

      const durationMinutes = Number.parseInt(req.body.durationMinutes, 10) || quiz.durationMinutes || 30;
      const maxAttempts = Number.parseInt(req.body.maxAttempts, 10) || quiz.maxAttempts || 1;
      if (durationMinutes < 1 || maxAttempts < 1) {
        return res.redirect(`/admin/quizzes/${quiz._id}?err=${encodeURIComponent("Duration and max attempts must be at least 1.")}`);
      }

      const { timeZone, startDate, deadline } = parseScheduleInputs(req.body);
      if (startDate && deadline && deadline.getTime() <= startDate.getTime()) {
        return res.redirect(`/admin/quizzes/${quiz._id}?err=${encodeURIComponent("Deadline must be later than start date & time.")}`);
      }

      quiz.startDate = startDate;
      quiz.deadline = deadline;
      quiz.timeZone = timeZone;
      quiz.durationMinutes = durationMinutes;
      quiz.maxAttempts = maxAttempts;
      if (typeof req.body.instructions === "string") {
        quiz.instructions = req.body.instructions.trim();
      }
      if (["draft", "published", "archived"].includes(req.body.status)) {
        if (req.body.status === "published" && (!Array.isArray(quiz.questions) || quiz.questions.length === 0)) {
          return res.redirect(`/admin/quizzes/${quiz._id}?err=${encodeURIComponent("Add at least one question before publishing.")}`);
        }
        quiz.status = req.body.status;
      }

      await quiz.save();
      await syncAssignmentsAndAttemptsSchedule(quiz);

      return res.redirect(
        `/admin/quizzes/${quiz._id}?msg=${encodeURIComponent("Schedule updated and synced across all assigned students.")}`
      );
    } catch (err) {
      console.error("Update schedule error:", err.message);
      return res.redirect(`/admin/quizzes/${req.params.id}?err=${encodeURIComponent(err.message || "Failed to update schedule.")}`);
    }
  });

  // POST /admin/quizzes/:id/publish — Publish institutional quiz
  router.post("/:id/publish", async (req, res) => {
    try {
      const quiz = await Quiz.findOne({ _id: req.params.id, assessmentType: "institutional" });
      if (!quiz) return res.redirect("/admin/quizzes?err=" + encodeURIComponent("Quiz not found."));
      if (!Array.isArray(quiz.questions) || quiz.questions.length === 0) {
        return res.redirect(`/admin/quizzes/${quiz._id}?err=${encodeURIComponent("Add at least one valid question before publishing.")}`);
      }
      quiz.status = "published";
      await quiz.save();
      return res.redirect(`/admin/quizzes/${quiz._id}?msg=${encodeURIComponent("Quiz published and ready for assigned students.")}`);
    } catch (err) {
      console.error("Publish quiz error:", err);
      return res.redirect("/admin/quizzes?err=" + encodeURIComponent("Unable to publish quiz."));
    }
  });

  // POST /admin/quizzes/:id/archive — Archive institutional quiz
  router.post("/:id/archive", async (req, res) => {
    try {
      const quiz = await Quiz.findOneAndUpdate(
        { _id: req.params.id, assessmentType: "institutional" },
        { status: "archived" },
        { new: true }
      );
      if (!quiz) return res.redirect("/admin/quizzes?err=" + encodeURIComponent("Quiz not found."));
      return res.redirect(`/admin/quizzes/${quiz._id}?msg=${encodeURIComponent("Quiz archived.")}`);
    } catch (err) {
      console.error("Archive quiz error:", err);
      return res.redirect("/admin/quizzes?err=" + encodeURIComponent("Unable to archive quiz."));
    }
  });

  // POST /admin/quizzes/:id/assign — Assign quiz to All / Selected Students / Education Level
  router.post("/:id/assign", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.redirect("/admin/quizzes?err=" + encodeURIComponent("Invalid quiz identifier."));
      }
      const quiz = await Quiz.findOne({ _id: req.params.id, assessmentType: "institutional" });
      if (!quiz) {
        return res.redirect("/admin/quizzes?err=" + encodeURIComponent("Institutional quiz not found."));
      }

      const targetMode = req.body.targetMode || "selected";
      let targetStudents = [];

      if (targetMode === "all") {
        targetStudents = await User.find({ isAdmin: { $ne: true } }, "_id").lean();
      } else if (targetMode === "educationLevel") {
        const level = typeof req.body.targetEducationLevel === "string" ? req.body.targetEducationLevel.trim() : "";
        if (!level) {
          return res.redirect(`/admin/quizzes/${quiz._id}?err=${encodeURIComponent("Select an education level to assign.")}`);
        }
        targetStudents = await User.find({ isAdmin: { $ne: true }, educationLevel: level }, "_id").lean();
      } else {
        const rawIds = req.body.studentIds;
        const idList = Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [];
        const validIds = idList.filter((id) => mongoose.Types.ObjectId.isValid(id));
        if (validIds.length === 0) {
          return res.redirect(`/admin/quizzes/${quiz._id}?err=${encodeURIComponent("Select at least one student.")}`);
        }
        targetStudents = await User.find({ _id: { $in: validIds }, isAdmin: { $ne: true } }, "_id").lean();
      }

      if (targetStudents.length === 0) {
        return res.redirect(`/admin/quizzes/${quiz._id}?err=${encodeURIComponent("No eligible student accounts matched your selection.")}`);
      }

      const parsedSched = parseScheduleInputs(req.body);
      const timeZone = parsedSched.timeZone || quiz.timeZone || scheduleService.DEFAULT_TIME_ZONE;
      const startDate = parsedSched.startDate !== null ? parsedSched.startDate : quiz.startDate;
      const deadline = parsedSched.deadline !== null ? parsedSched.deadline : quiz.deadline;
      if (startDate && deadline && new Date(deadline).getTime() <= new Date(startDate).getTime()) {
        return res.redirect(`/admin/quizzes/${quiz._id}?err=${encodeURIComponent("Assignment deadline must be later than start date & time.")}`);
      }

      const durationMinutes = Math.max(Number.parseInt(req.body.durationMinutes, 10) || quiz.durationMinutes || 30, 1);
      const maxAttempts = Math.max(Number.parseInt(req.body.maxAttempts, 10) || quiz.maxAttempts || 1, 1);
      const instructions = typeof req.body.instructions === "string" && req.body.instructions.trim()
        ? req.body.instructions.trim()
        : quiz.instructions;
      const isAvailable = req.body.isAvailable !== "off";

      let assignedCount = 0;
      const targetIds = [];
      for (const st of targetStudents) {
        targetIds.push(st._id);
        const existing = await QuizAssignment.findOne({ quizId: quiz._id, studentId: st._id });
        if (!existing) {
          await QuizAssignment.create({
            quizId: quiz._id,
            studentId: st._id,
            assignedBy: req.user._id,
            assessmentType: "institutional",
            startDate,
            deadline,
            timeZone,
            durationMinutes,
            maxAttempts,
            instructions,
            isAvailable,
          });
          assignedCount += 1;
        } else {
          existing.startDate = startDate;
          existing.deadline = deadline;
          existing.timeZone = timeZone;
          existing.durationMinutes = durationMinutes;
          existing.maxAttempts = maxAttempts;
          existing.instructions = instructions;
          existing.isAvailable = isAvailable;
          await existing.save();
        }
      }

      const combinedSet = new Set([
        ...(quiz.assignedStudentIds || []).map((id) => String(id)),
        ...targetIds.map((id) => String(id)),
      ]);
      quiz.assignedStudentIds = Array.from(combinedSet);
      await quiz.save();

      return res.redirect(
        `/admin/quizzes/${quiz._id}?msg=${encodeURIComponent(`Assigned to ${targetStudents.length} student(s) (${assignedCount} new assignment(s)).`)}`
      );
    } catch (err) {
      console.error("Assign quiz error:", err);
      return res.redirect(`/admin/quizzes/${req.params.id}?err=${encodeURIComponent(err.message || "Failed to assign quiz.")}`);
    }
  });

  // GET /admin/quizzes/:id/analytics — Institutional Quiz Analytics (Zero Personal Data)
  router.get("/:id/analytics", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Quiz not found." });
      }
      const quiz = await Quiz.findOne({ _id: req.params.id, assessmentType: "institutional" }).lean();
      if (!quiz) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Quiz not found." });
      }

      const [assignments, attempts] = await Promise.all([
        QuizAssignment.find({ quizId: quiz._id, assessmentType: "institutional" })
          .populate("studentId", "username email educationLevel")
          .lean(),
        QuizAttempt.find({ quizId: quiz._id, assessmentType: "institutional" })
          .populate("studentId", "username email educationLevel")
          .sort({ submittedAt: -1 })
          .lean(),
      ]);

      const submitted = attempts.filter((a) => a.status === "submitted");
      const submittedStudentIds = new Set(submitted.map((a) => String(a.studentId?._id || a.studentId)));
      const assignedCount = assignments.length;
      const completedSubmissions = submitted.length;
      const pendingStudents = assignments.filter((a) => !submittedStudentIds.has(String(a.studentId?._id || a.studentId))).length;
      const percentages = submitted.map((a) => Number(a.percentage) || 0);
      const avgScore = completedSubmissions > 0 ? Math.round(percentages.reduce((s, v) => s + v, 0) / completedSubmissions) : 0;
      const highestScore = completedSubmissions > 0 ? Math.max(...percentages) : 0;
      const lowestScore = completedSubmissions > 0 ? Math.min(...percentages) : 0;
      const passCount = submitted.filter((a) => a.passed).length;
      const passRate = completedSubmissions > 0 ? Math.round((passCount / completedSubmissions) * 100) : 0;
      const completionRate = assignedCount > 0 ? Math.round((submittedStudentIds.size / assignedCount) * 100) : 0;

      const questionMissMap = (quiz.questions || []).map((q, idx) => ({
        index: idx + 1,
        question: q.question,
        topic: q.topic || quiz.subject,
        attempts: 0,
        incorrect: 0,
      }));
      for (const att of submitted) {
        for (const ans of att.answers || []) {
          const item = questionMissMap[ans.questionIndex];
          if (item) {
            item.attempts += 1;
            if (!ans.isCorrect) item.incorrect += 1;
          }
        }
      }
      const weakQuestions = questionMissMap
        .map((q) => ({ ...q, errorRate: q.attempts > 0 ? Math.round((q.incorrect / q.attempts) * 100) : 0 }))
        .sort((a, b) => b.errorRate - a.errorRate);

      res.render("admin/quiz-analytics", {
        quiz,
        metrics: {
          assignedCount,
          attemptsCount: attempts.length,
          completedSubmissions,
          pendingStudents,
          avgScore,
          highestScore,
          lowestScore,
          passRate,
          completionRate,
        },
        submitted,
        assignments,
        submittedStudentIds,
        weakQuestions,
      });
    } catch (err) {
      console.error("Institutional quiz analytics error:", err);
      res.status(500).render("error", {
        statusCode: 500,
        title: "Analytics Error",
        message: "Unable to load quiz analytics right now.",
      });
    }
  });

  return router;
}

module.exports = buildAdminQuizzesRouter;
