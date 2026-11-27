const express = require("express");
const mongoose = require("mongoose");
const Quiz = require("../models/quiz.js");
const QuizAssignment = require("../models/quizAssignment.js");
const QuizAttempt = require("../models/quizAttempt.js");
const scheduleService = require("../services/scheduleService.js");

async function loadStudentAssignedQuizzesData(studentId) {
  const assignments = await QuizAssignment.find({
    studentId,
    assessmentType: "institutional",
  })
    .populate("quizId")
    .sort({ createdAt: -1 })
    .lean();

  // Only published institutional quizzes explicitly assigned to this student
  const validAssignments = assignments.filter(
    (a) =>
      a.quizId &&
      a.quizId.assessmentType === "institutional" &&
      a.quizId.status === "published" &&
      a.isAvailable !== false
  );

  const quizIds = validAssignments.map((a) => a.quizId._id);
  const attempts = await QuizAttempt.find({
    studentId,
    quizId: { $in: quizIds },
    assessmentType: "institutional",
  })
    .sort({ createdAt: -1 })
    .lean();

  const now = Date.now();
  const attemptsByQuiz = new Map();
  for (const att of attempts) {
    const key = String(att.quizId);
    if (!attemptsByQuiz.has(key)) attemptsByQuiz.set(key, []);
    attemptsByQuiz.get(key).push(att);
  }

  const cards = validAssignments.map((a) => {
    const q = a.quizId;
    const quizAttempts = attemptsByQuiz.get(String(q._id)) || [];
    const submittedAttempts = quizAttempts.filter((att) => att.status === "submitted");
    const activeAttempt = quizAttempts.find(
      (att) => att.status === "in_progress" && (!att.deadlineAt || new Date(att.deadlineAt).getTime() >= now)
    );

    const startDate = a.startDate || q.startDate;
    const deadline = a.deadline || q.deadline;
    const timeZone = scheduleService.normalizeTimeZone(a.timeZone || q.timeZone);
    const maxAttempts = a.maxAttempts || q.maxAttempts || 1;
    const durationMinutes = a.durationMinutes || q.durationMinutes || 30;
    const instructions = a.instructions || q.instructions || "";

    const computedStatus = scheduleService.computeStudentAssignmentStatus({
      quizStatus: q.status,
      startDate,
      deadline,
      maxAttempts,
      submittedCount: submittedAttempts.length,
      hasActiveAttempt: Boolean(activeAttempt),
      nowMs: now,
    });

    const bestAttempt = submittedAttempts.reduce((best, cur) => {
      if (!best || (cur.percentage || 0) > (best.percentage || 0)) return cur;
      return best;
    }, null);

    return {
      assignmentId: a._id,
      quizId: q._id,
      title: q.title,
      subject: q.subject,
      description: q.description,
      instructions,
      questionCount: Array.isArray(q.questions) ? q.questions.length : 0,
      totalMarks: q.totalMarks,
      durationMinutes,
      maxAttempts,
      attemptsUsed: submittedAttempts.length,
      startDate,
      deadline,
      timeZone,
      startFormatted: scheduleService.formatDateTimeForZone(startDate, timeZone),
      deadlineFormatted: scheduleService.formatDateTimeForZone(deadline, timeZone),
      difficulty: q.difficulty,
      status: computedStatus,
      canAttempt: computedStatus === "Available" || computedStatus === "In Progress",
      latestSubmitted: submittedAttempts[0] || null,
      bestAttempt,
      submittedAttempts,
    };
  });

  return { cards, allSubmittedAttempts: attempts.filter((att) => att.status === "submitted") };
}

function buildStudentAssessmentsRouter({ isStudent }) {
  const router = express.Router();
  router.use(isStudent);

  // GET /assigned-quizzes — Dedicated Assigned Institutional Quizzes Page
  router.get("/", async (req, res) => {
    try {
      const { cards, allSubmittedAttempts } = await loadStudentAssignedQuizzesData(req.user._id);
      const pendingCards = cards.filter((c) => ["Available", "In Progress", "Scheduled"].includes(c.status));
      const completedCards = cards.filter((c) => c.status === "Submitted");
      const overdueCards = cards.filter((c) => c.status === "Overdue");

      res.render("student/assigned-quizzes", {
        cards,
        pendingCards,
        completedCards,
        overdueCards,
        allSubmittedAttempts,
        flashErr: req.query.err || null,
      });
    } catch (err) {
      console.error("Assigned quizzes page error:", err);
      res.status(500).render("error", {
        statusCode: 500,
        title: "Assigned Quizzes Error",
        message: "Unable to load your assigned institutional quizzes right now.",
      });
    }
  });

  // POST /assigned-quizzes/:assignmentId/start — Start or Resume Timed Server-Tracked Attempt
  router.post("/:assignmentId/start", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.assignmentId)) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Quiz assignment not found." });
      }

      const assignment = await QuizAssignment.findOne({
        _id: req.params.assignmentId,
        studentId: req.user._id,
        assessmentType: "institutional",
      }).populate("quizId");

      if (!assignment || !assignment.quizId) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Access Denied",
          message: "You are not assigned to this assessment.",
        });
      }

      const quiz = assignment.quizId;
      if (quiz.assessmentType !== "institutional" || quiz.status !== "published" || assignment.isAvailable === false) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Quiz Unavailable",
          message: "This assessment is not currently published or available.",
        });
      }

      const now = Date.now();
      const startDate = assignment.startDate || quiz.startDate;
      const deadline = assignment.deadline || quiz.deadline;
      const durationMinutes = assignment.durationMinutes || quiz.durationMinutes || 30;
      const maxAttempts = assignment.maxAttempts || quiz.maxAttempts || 1;
      const tz = scheduleService.normalizeTimeZone(assignment.timeZone || quiz.timeZone);

      if (startDate && now < new Date(startDate).getTime()) {
        const startFmt = scheduleService.formatDateTimeForZone(startDate, tz);
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Quiz Scheduled — Not Open Yet",
          message: `This assessment opens on ${startFmt ? startFmt.display : "its scheduled start time"}.`,
        });
      }
      if (deadline && now > new Date(deadline).getTime()) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Deadline Passed",
          message: "The deadline for this assessment has expired.",
        });
      }

      const existingAttempts = await QuizAttempt.find({
        quizId: quiz._id,
        studentId: req.user._id,
        assessmentType: "institutional",
      }).sort({ attemptNumber: -1 });

      const activeAttempt = existingAttempts.find(
        (att) => att.status === "in_progress" && (!att.deadlineAt || new Date(att.deadlineAt).getTime() >= now)
      );

      if (activeAttempt) {
        return res.redirect(`/assigned-quizzes/${assignment._id}/attempt/${activeAttempt._id}`);
      }

      const submittedCount = existingAttempts.filter((att) => att.status === "submitted").length;
      if (submittedCount >= maxAttempts) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Attempt Limit Reached",
          message: `You have already completed the maximum allowed attempt(s) (${maxAttempts}) for this assessment.`,
        });
      }

      const startedAt = new Date();
      let deadlineAt = new Date(startedAt.getTime() + durationMinutes * 60 * 1000);
      if (deadline && new Date(deadline).getTime() < deadlineAt.getTime()) {
        deadlineAt = new Date(deadline);
      }

      const nextNum = (existingAttempts[0]?.attemptNumber || 0) + 1;
      const newAttempt = await QuizAttempt.create({
        quizId: quiz._id,
        assignmentId: assignment._id,
        studentId: req.user._id,
        assessmentType: "institutional",
        attemptNumber: nextNum,
        status: "in_progress",
        startedAt,
        deadlineAt,
        totalMarks: quiz.totalMarks,
      });

      return res.redirect(`/assigned-quizzes/${assignment._id}/attempt/${newAttempt._id}`);
    } catch (err) {
      console.error("Start institutional quiz error:", err);
      return res.status(500).render("error", {
        statusCode: 500,
        title: "Attempt Error",
        message: "Unable to start your assessment right now.",
      });
    }
  });

  // GET /assigned-quizzes/:assignmentId/attempt/:attemptId — Render Questions WITHOUT Answers
  router.get("/:assignmentId/attempt/:attemptId", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.assignmentId) || !mongoose.Types.ObjectId.isValid(req.params.attemptId)) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Quiz attempt not found." });
      }

      const [assignment, attempt] = await Promise.all([
        QuizAssignment.findOne({
          _id: req.params.assignmentId,
          studentId: req.user._id,
          assessmentType: "institutional",
        }).populate("quizId"),
        QuizAttempt.findOne({
          _id: req.params.attemptId,
          assignmentId: req.params.assignmentId,
          studentId: req.user._id,
          assessmentType: "institutional",
        }),
      ]);

      if (!assignment || !attempt || !assignment.quizId) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Access Denied",
          message: "You do not have permission to access this assessment attempt.",
        });
      }

      if (attempt.status === "submitted") {
        return res.redirect(`/assigned-quizzes/attempts/${attempt._id}`);
      }

      const quiz = assignment.quizId;
      if (quiz.status !== "published" || assignment.isAvailable === false) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Quiz Unavailable",
          message: "This assessment is no longer available.",
        });
      }

      const now = Date.now();
      if (attempt.deadlineAt && now > new Date(attempt.deadlineAt).getTime()) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Time Expired",
          message: "Your attempt timer has expired.",
        });
      }

      const safeQuestions = (quiz.questions || []).map((q, idx) => ({
        index: idx,
        question: q.question,
        options: q.options,
        topic: q.topic || quiz.subject,
        marks: q.marks || 1,
      }));

      res.render("student/assigned-attempt", {
        assignment,
        attempt,
        quizTitle: quiz.title,
        quizSubject: quiz.subject,
        instructions: assignment.instructions || quiz.instructions || "",
        totalMarks: quiz.totalMarks,
        durationMinutes: assignment.durationMinutes || quiz.durationMinutes || 30,
        deadlineIso: attempt.deadlineAt ? new Date(attempt.deadlineAt).toISOString() : "",
        questions: safeQuestions,
      });
    } catch (err) {
      console.error("Load institutional attempt error:", err);
      res.status(500).render("error", { statusCode: 500, title: "Attempt Error", message: "Unable to load questions." });
    }
  });

  // POST /assigned-quizzes/:assignmentId/submit — Server-Side Grading & Ownership Enforcement
  router.post("/:assignmentId/submit", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.assignmentId) || !mongoose.Types.ObjectId.isValid(req.body.attemptId)) {
        return res.status(400).render("error", { statusCode: 400, title: "Invalid Submission", message: "Invalid assessment reference." });
      }

      const [assignment, attempt] = await Promise.all([
        QuizAssignment.findOne({
          _id: req.params.assignmentId,
          studentId: req.user._id,
          assessmentType: "institutional",
        }).populate("quizId"),
        QuizAttempt.findOne({
          _id: req.body.attemptId,
          assignmentId: req.params.assignmentId,
          studentId: req.user._id,
          assessmentType: "institutional",
        }),
      ]);

      if (!assignment || !attempt || !assignment.quizId) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Access Denied",
          message: "You cannot submit an assessment that does not belong to you.",
        });
      }

      if (attempt.status === "submitted") {
        return res.redirect(`/assigned-quizzes/attempts/${attempt._id}`);
      }

      const quiz = assignment.quizId;
      if (quiz.status !== "published" || quiz.assessmentType !== "institutional") {
        return res.status(403).render("error", { statusCode: 403, title: "Quiz Unavailable", message: "Quiz is not published." });
      }

      const now = Date.now();
      if (attempt.deadlineAt && now > new Date(attempt.deadlineAt).getTime() + 15000) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Submission Rejected — Time Expired",
          message: "The allowed duration or deadline for this assessment elapsed before submission.",
        });
      }
      const overallDeadline = assignment.deadline || quiz.deadline;
      if (overallDeadline && now > new Date(overallDeadline).getTime() + 15000) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Deadline Passed",
          message: "The institutional assessment deadline has already passed.",
        });
      }

      let marksObtained = 0;
      let totalMarks = 0;
      const gradedAnswers = (quiz.questions || []).map((q, idx) => {
        const selectedAnswer = typeof req.body[`q${idx}`] === "string" ? req.body[`q${idx}`].trim() : "";
        const maxMarks = Number(q.marks) || 1;
        totalMarks += maxMarks;
        const isCorrect = selectedAnswer === q.answer;
        const marksAwarded = isCorrect ? maxMarks : 0;
        marksObtained += marksAwarded;

        return {
          questionIndex: idx,
          question: q.question,
          selectedAnswer,
          correctAnswer: q.answer,
          isCorrect,
          marksAwarded,
          maxMarks,
          topic: q.topic || quiz.subject,
          explanation: q.explanation || "",
        };
      });

      const percentage = totalMarks > 0 ? Math.round((marksObtained / totalMarks) * 100) : 0;
      const passed = percentage >= (Number(quiz.passingPercentage) || 40);

      attempt.answers = gradedAnswers;
      attempt.marksObtained = marksObtained;
      attempt.totalMarks = totalMarks;
      attempt.percentage = percentage;
      attempt.passed = passed;
      attempt.status = "submitted";
      attempt.submittedAt = new Date();
      await attempt.save();

      return res.redirect(`/assigned-quizzes/attempts/${attempt._id}`);
    } catch (err) {
      console.error("Submit institutional quiz error:", err);
      return res.status(500).render("error", {
        statusCode: 500,
        title: "Submission Error",
        message: "Unable to grade and save your submission right now.",
      });
    }
  });

  // GET /assigned-quizzes/attempts/:attemptId — View Own Submitted Attempt Result
  router.get("/attempts/:attemptId", async (req, res) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.attemptId)) {
        return res.status(404).render("error", { statusCode: 404, title: "Not Found", message: "Result not found." });
      }

      const attempt = await QuizAttempt.findOne({
        _id: req.params.attemptId,
        studentId: req.user._id,
        assessmentType: "institutional",
      })
        .populate("quizId")
        .lean();

      if (!attempt || !attempt.quizId) {
        return res.status(403).render("error", {
          statusCode: 403,
          title: "Access Denied",
          message: "You do not have permission to view this assessment result.",
        });
      }

      if (attempt.status !== "submitted") {
        return res.redirect(`/assigned-quizzes/${attempt.assignmentId}/attempt/${attempt._id}`);
      }

      const quiz = attempt.quizId;
      const topicBreakdownMap = new Map();
      for (const ans of attempt.answers || []) {
        const t = ans.topic || quiz.subject;
        if (!topicBreakdownMap.has(t)) topicBreakdownMap.set(t, { topic: t, earned: 0, total: 0, correct: 0, count: 0 });
        const row = topicBreakdownMap.get(t);
        row.earned += Number(ans.marksAwarded) || 0;
        row.total += Number(ans.maxMarks) || 1;
        row.count += 1;
        if (ans.isCorrect) row.correct += 1;
      }

      const topicBreakdown = Array.from(topicBreakdownMap.values()).map((r) => ({
        ...r,
        pct: r.total > 0 ? Math.round((r.earned / r.total) * 100) : 0,
      }));

      res.render("student/assigned-result", {
        attempt,
        quiz,
        showFeedback: quiz.showFeedback !== false,
        topicBreakdown,
        submittedDisplay: attempt.submittedAt
          ? scheduleService.formatDateTimeForZone(attempt.submittedAt, quiz.timeZone || scheduleService.DEFAULT_TIME_ZONE)?.display
          : "",
      });
    } catch (err) {
      console.error("Load institutional result error:", err);
      res.status(500).render("error", {
        statusCode: 500,
        title: "Result Error",
        message: "Unable to load assessment result.",
      });
    }
  });

  return router;
}

module.exports = { buildStudentAssessmentsRouter, loadStudentAssignedQuizzesData };
