const mongoose = require("mongoose");
const { Schema } = mongoose;

const quizAssignmentSchema = new Schema(
  {
    quizId: { type: Schema.Types.ObjectId, ref: "Quiz", required: true, index: true },
    studentId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    assignedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    assessmentType: {
      type: String,
      enum: ["institutional"],
      default: "institutional",
      required: true,
    },
    startDate: { type: Date, default: null },
    deadline: { type: Date, default: null },
    timeZone: { type: String, default: "Asia/Kolkata", trim: true },
    durationMinutes: { type: Number, default: 30, min: 1 },
    maxAttempts: { type: Number, default: 1, min: 1 },
    instructions: { type: String, default: "" },
    isAvailable: { type: Boolean, default: true },
  },
  { timestamps: true }
);

quizAssignmentSchema.index({ quizId: 1, studentId: 1 }, { unique: true });
quizAssignmentSchema.index({ studentId: 1, isAvailable: 1, deadline: 1 });

module.exports = mongoose.model("QuizAssignment", quizAssignmentSchema);
