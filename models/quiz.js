const mongoose = require("mongoose");
const { Schema } = mongoose;

const questionSchema = new Schema(
  {
    question: { type: String, required: true, trim: true },
    options: {
      type: [String],
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length === 4,
        message: "Each question must have exactly 4 options.",
      },
    },
    answer: { type: String, required: true, trim: true },
    explanation: { type: String, default: "" },
    topic: { type: String, default: "General", trim: true },
    difficulty: { type: String, default: "Medium", trim: true },
    marks: { type: Number, default: 1, min: 0.5 },
    questionType: { type: String, default: "MCQ", trim: true },
  },
  { _id: false }
);

const quizSchema = new Schema(
  {
    assessmentType: {
      type: String,
      enum: ["institutional", "personal"],
      default: "institutional",
      required: true,
      index: true,
    },
    title: { type: String, required: true, trim: true },
    subject: { type: String, required: true, trim: true, index: true },
    description: { type: String, default: "", trim: true },
    instructions: { type: String, default: "", trim: true },
    educationLevel: { type: String, default: "General", trim: true, index: true },
    difficulty: { type: String, default: "Medium", trim: true },
    durationMinutes: { type: Number, default: 30, min: 1 },
    totalMarks: { type: Number, default: 0, min: 0 },
    maxAttempts: { type: Number, default: 1, min: 1 },
    passingPercentage: { type: Number, default: 40, min: 0, max: 100 },
    startDate: { type: Date, default: null },
    deadline: { type: Date, default: null },
    timeZone: { type: String, default: "Asia/Kolkata", trim: true },
    creationMethod: {
      type: String,
      enum: ["manual", "ai_topic", "syllabus_upload"],
      default: "manual",
    },
    status: {
      type: String,
      enum: ["draft", "published", "archived"],
      default: "draft",
      index: true,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    ownerId: { type: Schema.Types.ObjectId, ref: "User", index: true },
    assignedStudentIds: [{ type: Schema.Types.ObjectId, ref: "User" }],
    sourceTopics: { type: [String], default: [] },
    showFeedback: { type: Boolean, default: true },
    questions: { type: [questionSchema], default: [] },
  },
  { timestamps: true }
);

quizSchema.index({ assessmentType: 1, status: 1, createdAt: -1 });
quizSchema.index({ ownerId: 1, assessmentType: 1, createdAt: -1 });

module.exports = mongoose.model("Quiz", quizSchema);
