const mongoose = require("mongoose");
const { Schema } = mongoose;

const interviewQuestionSetSchema = new Schema(
  {
    studentId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    category: { type: String, enum: ["technical", "hr", "resume"], default: "technical" },
    subject: { type: String, required: true, trim: true },
    topic: { type: String, default: "", trim: true },
    difficulty: { type: String, default: "Medium", trim: true },
    questions: [
      {
        question: { type: String, required: true },
        expectedAnswer: { type: String, default: "" },
        explanation: { type: String, default: "" },
        followUps: { type: [String], default: [] },
        commonMistakes: { type: [String], default: [] },
        suggestedStructure: { type: String, default: "" },
        difficulty: { type: String, default: "Medium" },
      },
    ],
  },
  { timestamps: true }
);

interviewQuestionSetSchema.index({ studentId: 1, category: 1, createdAt: -1 });

const interviewSessionSchema = new Schema(
  {
    studentId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    sessionType: {
      type: String,
      enum: ["mock_technical", "hr"],
      default: "mock_technical",
      index: true,
    },
    targetRole: { type: String, required: true, trim: true },
    experienceLevel: { type: String, default: "Fresher / Campus Placement" },
    difficulty: { type: String, default: "Medium" },
    durationMinutes: { type: Number, default: 20 },
    maxQuestions: { type: Number, default: 4 },
    status: { type: String, enum: ["in_progress", "completed"], default: "in_progress" },
    turns: [
      {
        questionNumber: Number,
        question: String,
        answer: { type: String, default: "" },
        evaluation: {
          score: { type: Number, default: 0 },
          feedback: { type: String, default: "" },
          strengths: { type: [String], default: [] },
          improvements: { type: [String], default: [] },
          suggestedAnswer: { type: String, default: "" },
          followUps: { type: [String], default: [] },
          criteriaScores: {
            technicalAccuracy: Number,
            conceptualUnderstanding: Number,
            problemSolving: Number,
            communication: Number,
            completeness: Number,
          },
        },
        answeredAt: Date,
      },
    ],
    finalReport: {
      overallScore: Number,
      strengths: { type: [String], default: [] },
      weaknesses: { type: [String], default: [] },
      recommendations: { type: [String], default: [] },
      summary: String,
    },
  },
  { timestamps: true }
);

interviewSessionSchema.index({ studentId: 1, sessionType: 1, createdAt: -1 });

const interviewProgressSchema = new Schema(
  {
    studentId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true, index: true },
    technicalSessionsCount: { type: Number, default: 0 },
    hrSessionsCount: { type: Number, default: 0 },
    codingSessionsCount: { type: Number, default: 0 },
    mockInterviewsCompleted: { type: Number, default: 0 },
    questionsPracticed: { type: Number, default: 0 },
    weakAreas: { type: [String], default: [] },
    recommendedNext: { type: String, default: "Start with a Technical Question Set in Data Structures & Algorithms or DBMS." },
    resumeProfile: {
      fileName: String,
      extractedSkills: { type: [String], default: [] },
      missingSkills: { type: [String], default: [] },
      experienceHighlights: { type: [String], default: [] },
      educationHighlights: { type: [String], default: [] },
      projectAnalysis: { type: [String], default: [] },
      atsFeedback: { type: [String], default: [] },
      summaryText: String,
      targetRole: String,
      areasToImprove: { type: [String], default: [] },
      updatedAt: Date,
    },
  },
  { timestamps: true }
);

const codingPracticeSubmissionSchema = new Schema(
  {
    studentId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    topic: { type: String, required: true, trim: true },
    problemTitle: { type: String, required: true, trim: true },
    problemStatement: { type: String, default: "" },
    language: { type: String, required: true, trim: true },
    difficulty: { type: String, default: "Medium" },
    code: { type: String, required: true },
    executionMode: { type: String, default: "ai_static_review" },
    aiReview: {
      verdict: { type: String, default: "" },
      explanation: { type: String, default: "" },
      hints: { type: [String], default: [] },
      timeComplexity: { type: String, default: "" },
      spaceComplexity: { type: String, default: "" },
      improvements: { type: [String], default: [] },
    },
  },
  { timestamps: true }
);

codingPracticeSubmissionSchema.index({ studentId: 1, createdAt: -1 });

const placementRoadmapSchema = new Schema(
  {
    studentId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    targetRole: { type: String, required: true, trim: true },
    experienceLevel: { type: String, default: "Campus Placement" },
    weeksCount: { type: Number, default: 4 },
    skillGaps: { type: [String], default: [] },
    tasks: [
      {
        weekNumber: { type: Number, default: 1 },
        dayLabel: { type: String, default: "Day 1" },
        category: { type: String, enum: ["Technical", "Coding", "HR", "Mock Interview"], default: "Technical" },
        title: { type: String, required: true },
        completed: { type: Boolean, default: false },
      },
    ],
    weeklyGoals: [
      {
        weekNumber: Number,
        goalTitle: String,
        focusAreas: [String],
      },
    ],
  },
  { timestamps: true }
);

placementRoadmapSchema.index({ studentId: 1, createdAt: -1 });

module.exports = {
  InterviewQuestion: mongoose.model("InterviewQuestion", interviewQuestionSetSchema),
  InterviewSession: mongoose.model("InterviewSession", interviewSessionSchema),
  InterviewProgress: mongoose.model("InterviewProgress", interviewProgressSchema),
  CodingPracticeSubmission: mongoose.model("CodingPracticeSubmission", codingPracticeSubmissionSchema),
  PlacementRoadmap: mongoose.model("PlacementRoadmap", placementRoadmapSchema),
};
