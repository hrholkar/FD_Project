const mongoose = require("mongoose");
const { Schema } = mongoose;

const attemptAnswerSchema = new Schema(
  {
    questionIndex: { type: Number, required: true },
    question: { type: String, required: true },
    selectedAnswer: { type: String, default: "" },
    correctAnswer: { type: String, required: true },
    isCorrect: { type: Boolean, required: true },
    marksAwarded: { type: Number, default: 0 },
    maxMarks: { type: Number, default: 1 },
    topic: { type: String, default: "General" },
    explanation: { type: String, default: "" },
  },
  { _id: false }
);

const quizAttemptSchema = new Schema(
  {
    quizId: { type: Schema.Types.ObjectId, ref: "Quiz", required: true, index: true },
    assignmentId: { type: Schema.Types.ObjectId, ref: "QuizAssignment", index: true },
    studentId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    assessmentType: {
      type: String,
      enum: ["institutional", "personal"],
      required: true,
      index: true,
    },
    attemptNumber: { type: Number, default: 1, min: 1 },
    status: {
      type: String,
      enum: ["in_progress", "submitted"],
      default: "in_progress",
      index: true,
    },
    startedAt: { type: Date, default: Date.now },
    submittedAt: { type: Date, default: null },
    deadlineAt: { type: Date, default: null },
    answers: { type: [attemptAnswerSchema], default: [] },
    marksObtained: { type: Number, default: 0 },
    totalMarks: { type: Number, default: 0 },
    percentage: { type: Number, default: 0 },
    passed: { type: Boolean, default: false },
  },
  { timestamps: true }
);

quizAttemptSchema.index({ studentId: 1, quizId: 1, assessmentType: 1 });
quizAttemptSchema.index({ assessmentType: 1, status: 1, submittedAt: -1 });

module.exports = mongoose.model("QuizAttempt", quizAttemptSchema);
