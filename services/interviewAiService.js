const geminiService = require("./geminiService.js");

async function generateTechnicalQuestions({ subject, topic, difficulty = "Medium", count = 5 }) {
  const safeCount = Math.min(Math.max(Number(count) || 5, 1), 15);
  const prompt = `Generate ${safeCount} technical interview preparation questions for subject "${subject}"${topic ? `, focusing on topic "${topic}"` : ""}, at "${difficulty}" difficulty.

Return ONLY valid JSON:
{
  "questions": [
    {
      "question": "Clear interview question",
      "expectedAnswer": "Concise, accurate model answer",
      "explanation": "Why interviewers ask this and key concepts involved",
      "followUps": ["Follow-up question 1", "Follow-up question 2"],
      "commonMistakes": ["Common mistake candidate makes"],
      "difficulty": "${difficulty}"
    }
  ]
}`;

  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.35, timeoutMs: 25000 });
  const list = Array.isArray(data?.questions) ? data.questions : Array.isArray(data) ? data : [];
  if (list.length === 0) throw new Error("AI generated no technical interview questions.");

  const questions = list
    .slice(0, safeCount)
    .map((q) => ({
      question: String(q.question || "").trim(),
      expectedAnswer: String(q.expectedAnswer || "").trim(),
      explanation: String(q.explanation || "").trim(),
      followUps: Array.isArray(q.followUps) ? q.followUps.map((f) => String(f).trim()).filter(Boolean) : [],
      commonMistakes: Array.isArray(q.commonMistakes) ? q.commonMistakes.map((m) => String(m).trim()).filter(Boolean) : [],
      difficulty: String(q.difficulty || difficulty).trim(),
    }))
    .filter((q) => q.question);

  if (questions.length === 0) throw new Error("Generated technical questions were invalid.");
  return { questions, model };
}

async function generateFirstMockQuestion({ targetRole, experienceLevel, difficulty = "Medium" }) {
  const prompt = `You are a technical interviewer for the role "${targetRole}" (${experienceLevel}, ${difficulty} difficulty).
Generate ONE strong opening technical interview question appropriate for this role and ${difficulty} difficulty.
Return ONLY valid JSON:
{
  "question": "Your interview question"
}`;
  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.4, timeoutMs: 20000 });
  const q = String(data?.question || "").trim();
  if (!q) throw new Error("AI could not generate opening mock interview question.");
  return { question: q, model };
}

async function evaluateMockTurnAndNext({
  targetRole,
  experienceLevel,
  difficulty = "Medium",
  turns,
  currentQuestion,
  candidateAnswer,
  isLastTurn,
}) {
  const historySummary = turns
    .slice(0, -1)
    .map((t, i) => `Q${i + 1}: ${t.question}\nA${i + 1}: ${t.answer}`)
    .join("\n\n");

  const prompt = `You are evaluating a candidate answering a ${difficulty}-difficulty technical interview question for "${targetRole}" (${experienceLevel}).
Base all ratings strictly on technical content, completeness, clarity, and problem-solving visible in their answer. Do NOT claim psychological or personality traits.

${historySummary ? `Previous Q&A:\n${historySummary}\n` : ""}
Current Question: ${currentQuestion}
Candidate Answer: ${candidateAnswer}

Return ONLY valid JSON:
{
  "score": 0 to 100 integer,
  "criteriaScores": {
    "technicalAccuracy": 0 to 10,
    "conceptualUnderstanding": 0 to 10,
    "problemSolving": 0 to 10,
    "communication": 0 to 10,
    "completeness": 0 to 10
  },
  "feedback": "Constructive evaluation of the answer quality",
  "strengths": ["What was answered well"],
  "improvements": ["What is missing or needs clarification"],
  "suggestedAnswer": "Strong model answer reference"${
    isLastTurn ? "" : ',\n  "nextQuestion": "Relevant technical follow-up or next core question for this role"'
  }
}`;

  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.35, timeoutMs: 25000 });
  return {
    evaluation: {
      score: Math.min(Math.max(Math.round(Number(data?.score) || 0), 0), 100),
      feedback: String(data?.feedback || "Answer evaluated.").trim(),
      strengths: Array.isArray(data?.strengths) ? data.strengths.map((s) => String(s).trim()).filter(Boolean) : [],
      improvements: Array.isArray(data?.improvements) ? data.improvements.map((s) => String(s).trim()).filter(Boolean) : [],
      suggestedAnswer: String(data?.suggestedAnswer || "").trim(),
      criteriaScores: {
        technicalAccuracy: Number(data?.criteriaScores?.technicalAccuracy) || 0,
        conceptualUnderstanding: Number(data?.criteriaScores?.conceptualUnderstanding) || 0,
        problemSolving: Number(data?.criteriaScores?.problemSolving) || 0,
        communication: Number(data?.criteriaScores?.communication) || 0,
        completeness: Number(data?.criteriaScores?.completeness) || 0,
      },
    },
    nextQuestion: String(data?.nextQuestion || "").trim(),
    model,
  };
}

async function generateMockFinalReport({ targetRole, experienceLevel, difficulty = "Medium", turns }) {
  const transcript = turns
    .map((t, i) => `Q${i + 1}: ${t.question}\nCandidate Answer: ${t.answer || "(No answer)"}\nTurn Score: ${t.evaluation?.score || 0}%`)
    .join("\n\n");

  const prompt = `Summarize this completed ${difficulty}-difficulty mock technical interview for "${targetRole}" (${experienceLevel}) based strictly on answer quality.
Transcript:
${transcript}

Return ONLY valid JSON:
{
  "overallScore": 0 to 100 integer,
  "summary": "2-3 sentence objective assessment of technical readiness",
  "strengths": ["Key strength 1", "Key strength 2"],
  "weaknesses": ["Technical gap 1", "Technical gap 2"],
  "recommendations": ["Specific action item 1", "Specific action item 2"]
}`;

  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.3, timeoutMs: 25000 });
  return {
    report: {
      overallScore: Math.min(Math.max(Math.round(Number(data?.overallScore) || 0), 0), 100),
      summary: String(data?.summary || "Mock interview completed.").trim(),
      strengths: Array.isArray(data?.strengths) ? data.strengths.map((s) => String(s).trim()).filter(Boolean) : [],
      weaknesses: Array.isArray(data?.weaknesses) ? data.weaknesses.map((s) => String(s).trim()).filter(Boolean) : [],
      recommendations: Array.isArray(data?.recommendations) ? data.recommendations.map((s) => String(s).trim()).filter(Boolean) : [],
    },
    model,
  };
}

async function generateHrQuestions({ category = "Behavioral (STAR)", targetRole = "Campus Placement", count = 4 }) {
  const safeCount = Math.min(Math.max(Number(count) || 4, 1), 8);
  const prompt = `Generate ${safeCount} realistic HR & behavioral interview questions in the category "${category}" for a candidate applying to "${targetRole}".

Return ONLY valid JSON:
{
  "questions": [
    {
      "question": "Clear HR question",
      "suggestedStructure": "How to structure answer with STAR framework",
      "followUps": ["Follow-up probe 1"]
    }
  ]
}`;
  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.4, timeoutMs: 20000 });
  const list = (Array.isArray(data?.questions) ? data.questions : [])
    .map((q) => ({
      question: String(q.question || "").trim(),
      suggestedStructure: String(q.suggestedStructure || "").trim(),
      followUps: Array.isArray(q.followUps) ? q.followUps.map((f) => String(f).trim()).filter(Boolean) : [],
    }))
    .filter((q) => q.question);

  if (list.length === 0) throw new Error("AI generated no HR questions.");
  return { questions: list, model };
}

async function evaluateHrAnswer({ question, answer, targetRole }) {
  const prompt = `Evaluate this candidate's HR interview answer for role "${targetRole || "Campus Placement"}".
Evaluate strictly on answer structure, relevance, clarity, professional communication, concrete examples, and completeness. Do NOT make psychological or personality diagnosis claims.

HR Question: ${question}
Candidate Answer: ${answer}

Return ONLY valid JSON:
{
  "score": 0 to 100 integer,
  "feedback": "Specific actionable review covering relevance, clarity, structure (e.g. STAR method), communication, examples, and completeness",
  "strengths": ["Strong point 1"],
  "improvements": ["Improvement point 1"],
  "suggestedAnswer": "Example well-structured professional response",
  "followUps": ["Relevant HR follow-up question 1", "Relevant HR follow-up question 2"]
}`;

  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.35, timeoutMs: 25000 });
  return {
    evaluation: {
      score: Math.min(Math.max(Math.round(Number(data?.score) || 0), 0), 100),
      feedback: String(data?.feedback || "").trim(),
      strengths: Array.isArray(data?.strengths) ? data.strengths.map((s) => String(s).trim()).filter(Boolean) : [],
      improvements: Array.isArray(data?.improvements) ? data.improvements.map((s) => String(s).trim()).filter(Boolean) : [],
      suggestedAnswer: String(data?.suggestedAnswer || "").trim(),
      followUps: Array.isArray(data?.followUps) ? data.followUps.map((f) => String(f).trim()).filter(Boolean) : [],
    },
    model,
  };
}

async function generateCodingProblem({ topic = "Arrays", difficulty = "Medium" }) {
  const prompt = `Generate ONE clear, placement-ready coding interview problem on topic "${topic}" at "${difficulty}" difficulty.

Return ONLY valid JSON:
{
  "title": "Concise Problem Title",
  "statement": "Detailed problem description",
  "examples": [
    { "input": "nums = [2,7,11,15], target = 9", "output": "[0,1]", "explanation": "Brief explanation" }
  ],
  "constraints": ["1 <= n <= 10^5", "Expected O(n) or O(n log n) approach"],
  "hints": ["Approach hint without spoiling code"]
}`;

  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.4, timeoutMs: 22000 });
  const title = String(data?.title || "").trim();
  const statement = String(data?.statement || "").trim();
  if (!title || !statement) throw new Error("AI generated an incomplete coding problem.");

  return {
    problem: {
      title,
      statement,
      difficulty,
      topic,
      examples: Array.isArray(data?.examples)
        ? data.examples.map((ex) => ({
            input: String(ex.input || "").trim(),
            output: String(ex.output || "").trim(),
            explanation: String(ex.explanation || "").trim(),
          }))
        : [],
      constraints: Array.isArray(data?.constraints) ? data.constraints.map((c) => String(c).trim()).filter(Boolean) : [],
      hints: Array.isArray(data?.hints) ? data.hints.map((h) => String(h).trim()).filter(Boolean) : [],
    },
    model,
  };
}

async function reviewCodingSubmission({ topic, problemTitle, problemStatement, language, code }) {
  const prompt = `Perform an educational code review and complexity analysis for a student practicing coding interviews.
Note: Do NOT claim you executed the code at runtime. Provide static code review, correctness walkthrough, hints, edge-case checks, and Big-O complexity analysis.

Topic: ${topic}
Problem: ${problemTitle}
Statement: ${problemStatement || problemTitle}
Language: ${language}
Submitted Code:
\`\`\`
${code.slice(0, 8000)}
\`\`\`

Return ONLY valid JSON:
{
  "verdict": "Short static review status e.g. Logically Sound / Edge Case Needed / Needs Correction",
  "explanation": "Step-by-step walkthrough of how this code behaves and edge cases",
  "hints": ["Hint 1", "Hint 2"],
  "timeComplexity": "O(...) with reason",
  "spaceComplexity": "O(...) with reason",
  "improvements": ["Optimization or clean-code suggestion"]
}`;

  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.25, timeoutMs: 25000 });
  return {
    review: {
      verdict: String(data?.verdict || "Reviewed").trim(),
      explanation: String(data?.explanation || "").trim(),
      hints: Array.isArray(data?.hints) ? data.hints.map((h) => String(h).trim()).filter(Boolean) : [],
      timeComplexity: String(data?.timeComplexity || "Not determined").trim(),
      spaceComplexity: String(data?.spaceComplexity || "Not determined").trim(),
      improvements: Array.isArray(data?.improvements) ? data.improvements.map((i) => String(i).trim()).filter(Boolean) : [],
    },
    model,
  };
}

async function analyzeResumeAndGenerateQuestions({ resumeText, projectNotes, targetRole }) {
  const combined = [
    resumeText ? `Resume Text:\n${resumeText.slice(0, 10000)}` : "",
    projectNotes ? `Project Notes:\n${projectNotes.slice(0, 4000)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const prompt = `Analyze this student's private resume and project details for target role "${targetRole}".
Extract key technical skills, identify missing skills for "${targetRole}", summarize experience & education highlights, analyze projects, provide ATS optimization feedback, and generate tailored resume & project-defense interview questions.

${combined}

Return ONLY valid JSON:
{
  "extractedSkills": ["Skill 1", "Skill 2"],
  "missingSkills": ["Important missing skill for ${targetRole}"],
  "experienceHighlights": ["Internship or work experience highlight"],
  "educationHighlights": ["Degree / academic highlight"],
  "projectAnalysis": ["Strength or gap in listed projects"],
  "atsFeedback": ["Specific ATS keyword or formatting improvement"],
  "areasToImprove": ["Role-specific improvement suggestion 1"],
  "questions": [
    {
      "question": "Specific resume or project question",
      "suggestedStructure": "How to structure a clear answer (context, architecture decisions, metrics, tradeoffs)",
      "followUps": ["Technical follow-up question"]
    }
  ]
}`;

  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.35, timeoutMs: 28000 });
  const questions = (Array.isArray(data?.questions) ? data.questions : [])
    .map((q) => ({
      question: String(q.question || "").trim(),
      suggestedStructure: String(q.suggestedStructure || "").trim(),
      followUps: Array.isArray(q.followUps) ? q.followUps.map((f) => String(f).trim()).filter(Boolean) : [],
    }))
    .filter((q) => q.question);

  if (questions.length === 0) throw new Error("Could not generate resume-based questions.");
  const toList = (val) => (Array.isArray(val) ? val.map((s) => String(s).trim()).filter(Boolean) : []);

  return {
    extractedSkills: toList(data?.extractedSkills),
    missingSkills: toList(data?.missingSkills),
    experienceHighlights: toList(data?.experienceHighlights),
    educationHighlights: toList(data?.educationHighlights),
    projectAnalysis: toList(data?.projectAnalysis),
    atsFeedback: toList(data?.atsFeedback),
    areasToImprove: toList(data?.areasToImprove),
    questions,
    model,
  };
}

async function generatePlacementRoadmap({ targetRole, experienceLevel, weeks = 4, weakAreas = [] }) {
  const safeWeeks = Math.min(Math.max(Number(weeks) || 4, 1), 8);
  const prompt = `Create a structured ${safeWeeks}-week placement preparation roadmap for target role "${targetRole}" (${experienceLevel}).
${weakAreas.length > 0 ? `Student's current areas needing attention: ${weakAreas.join(", ")}.` : ""}

Return ONLY valid JSON:
{
  "skillGaps": ["Core gap 1 to close for ${targetRole}", "Core gap 2"],
  "weeklyGoals": [
    {
      "weekNumber": 1,
      "goalTitle": "Week 1 milestone",
      "focusAreas": ["Topic 1", "Topic 2"]
    }
  ],
  "tasks": [
    {
      "weekNumber": 1,
      "dayLabel": "Day 1",
      "category": "Technical | Coding | HR | Mock Interview",
      "title": "Specific concrete study or practice task"
    }
  ]
}`;

  const { data, model } = await geminiService.generateJsonContent(prompt, { temperature: 0.35, timeoutMs: 25000 });
  const allowedCats = new Set(["Technical", "Coding", "HR", "Mock Interview"]);
  const tasks = (Array.isArray(data?.tasks) ? data.tasks : [])
    .map((t) => ({
      weekNumber: Math.max(Number.parseInt(t.weekNumber, 10) || 1, 1),
      dayLabel: String(t.dayLabel || "Day 1").trim(),
      category: allowedCats.has(t.category) ? t.category : "Technical",
      title: String(t.title || "").trim(),
      completed: false,
    }))
    .filter((t) => t.title);

  const weeklyGoals = (Array.isArray(data?.weeklyGoals) ? data.weeklyGoals : []).map((w) => ({
    weekNumber: Math.max(Number.parseInt(w.weekNumber, 10) || 1, 1),
    goalTitle: String(w.goalTitle || "Weekly Goal").trim(),
    focusAreas: Array.isArray(w.focusAreas) ? w.focusAreas.map((f) => String(f).trim()).filter(Boolean) : [],
  }));

  const skillGaps = Array.isArray(data?.skillGaps) ? data.skillGaps.map((s) => String(s).trim()).filter(Boolean) : [];

  if (tasks.length === 0) throw new Error("AI generated an empty roadmap.");
  return { skillGaps, weeklyGoals, tasks, model };
}

module.exports = {
  generateTechnicalQuestions,
  generateFirstMockQuestion,
  evaluateMockTurnAndNext,
  generateMockFinalReport,
  generateHrQuestions,
  evaluateHrAnswer,
  generateCodingProblem,
  reviewCodingSubmission,
  analyzeResumeAndGenerateQuestions,
  generatePlacementRoadmap,
};
