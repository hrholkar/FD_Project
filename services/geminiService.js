const { GoogleGenerativeAI } = require("@google/generative-ai");

const DEFAULT_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
];

function getApiKey() {
  return (process.env.GEMINI_API_KEY || process.env.api_Key || "").trim();
}

function getCandidateModels() {
  const configured = typeof process.env.GEMINI_MODEL === "string" ? process.env.GEMINI_MODEL.trim() : "";
  const list = configured ? [configured, ...DEFAULT_FALLBACK_MODELS] : [...DEFAULT_FALLBACK_MODELS];
  return [...new Set(list.filter(Boolean))];
}

function classifyGeminiError(err, actionLabel = "AI generation") {
  const msg = String(err?.message || "");
  const status = err?.status || err?.code || 0;
  if (msg.includes("GEMINI_API_KEY") || msg.includes("API key not valid") || status === 401 || status === 403) {
    return {
      code: "CONFIG_ERROR",
      userMessage: "AI service authentication failed or API key is missing. Please contact the administrator.",
    };
  }
  if (status === 429 || /quota|rate limit|resource exhausted/i.test(msg)) {
    return {
      code: "QUOTA_EXCEEDED",
      userMessage: "AI service quota or rate limit was reached. Please wait a minute and click Retry.",
    };
  }
  if (err?.name === "TimeoutError" || /timed? ?out|aborted/i.test(msg)) {
    return {
      code: "TIMEOUT",
      userMessage: `${actionLabel} timed out due to high AI load. Please try again.`,
    };
  }
  if (status === 404 || /model.*not found|not supported for generateContent/i.test(msg)) {
    return {
      code: "MODEL_UNAVAILABLE",
      userMessage: "No configured Gemini model was available for this request. Please contact the administrator.",
    };
  }
  if (/malformed JSON|no quiz questions|valid unique questions|empty response/i.test(msg)) {
    return {
      code: "INVALID_RESPONSE",
      userMessage: `${actionLabel} received an incomplete response from AI. Please click Retry or refine your topic.`,
    };
  }
  return {
    code: "GENERATION_FAILED",
    userMessage: `${actionLabel} failed right now. Please try another topic or try again in a moment.`,
  };
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${ms}ms`);
      err.name = "TimeoutError";
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateWithFallback(
  promptMsg,
  { expectJson = false, temperature = 0.4, timeoutMs = 22000, parseResponse = null } = {}
) {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const candidates = getCandidateModels();
  let lastError = null;

  for (let i = 0; i < candidates.length; i++) {
    const modelName = candidates[i];
    const maxAttempts = i === 0 ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const generationConfig = { temperature };
        const model = genAI.getGenerativeModel({ model: modelName, generationConfig });
        const result = await withTimeout(model.generateContent(promptMsg), timeoutMs, `Gemini(${modelName})`);
        const text = await result.response.text();

        if (typeof text !== "string" || !text.trim()) {
          throw new Error(`Model ${modelName} returned empty response.`);
        }

        const trimmed = text.trim();
        const parsed = parseResponse ? parseResponse(trimmed) : undefined;
        return { text: trimmed, parsed, model: modelName };
      } catch (err) {
        lastError = err;
        const status = err?.status || 0;
        const msg = String(err?.message || "");
        if (status === 401 || status === 403 || msg.includes("API key not valid")) {
          throw lastError;
        }
        const isTransient = status === 503 || status === 500 || err?.name === "TimeoutError";
        if (attempt < maxAttempts && isTransient) {
          await sleep(600);
          continue;
        }
        console.warn(`[Gemini] Model ${modelName} failed (${status || err.name || "error"}). Trying fallback if available.`);
      }
    }
  }

  throw lastError || new Error("All configured Gemini models failed.");
}

function tryParseJsonCandidate(candidate) {
  try {
    return JSON.parse(candidate);
  } catch (_) {
    const withoutTrailingCommas = candidate.replace(/,\s*([}\]])/g, "$1");
    return JSON.parse(withoutTrailingCommas);
  }
}

function parseJsonPayload(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("AI response was empty.");
  }
  let cleaned = rawText.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  try {
    return tryParseJsonCandidate(cleaned);
  } catch (_) {
    const firstBracket = cleaned.indexOf("[");
    const lastBracket = cleaned.lastIndexOf("]");
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");

    if (firstBracket !== -1 && lastBracket > firstBracket && (firstBrace === -1 || firstBracket < firstBrace)) {
      return tryParseJsonCandidate(cleaned.slice(firstBracket, lastBracket + 1));
    }
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return tryParseJsonCandidate(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw new Error("AI returned malformed JSON that could not be parsed.");
  }
}

function validateAndNormalizeQuestions(rawItems, { expectedCount = null, defaultMarks = 1, defaultTopic = "General", defaultDifficulty = "medium" } = {}) {
  const list = Array.isArray(rawItems)
    ? rawItems
    : Array.isArray(rawItems?.questions)
    ? rawItems.questions
    : null;

  if (!Array.isArray(list) || list.length === 0) {
    throw new Error("AI returned no quiz questions.");
  }

  const normalized = [];
  const seenQuestions = new Set();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const questionText = typeof item.question === "string" ? item.question.trim() : "";
    if (!questionText) continue;

    const dedupeKey = questionText.toLowerCase();
    if (seenQuestions.has(dedupeKey)) continue;

    const rawOptions = Array.isArray(item.options) ? item.options : [];
    const options = [];
    const seenOpts = new Set();
    for (const opt of rawOptions) {
      const cleanedOpt = String(opt ?? "").trim();
      if (cleanedOpt && !seenOpts.has(cleanedOpt.toLowerCase())) {
        seenOpts.add(cleanedOpt.toLowerCase());
        options.push(cleanedOpt);
      }
    }
    if (options.length !== 4) continue;

    let answer = String(item.answer ?? item.correctAnswer ?? "").trim();
    if (/^[A-D]$/i.test(answer)) {
      const letterIdx = answer.toUpperCase().charCodeAt(0) - 65;
      answer = options[letterIdx] || "";
    } else if (!options.includes(answer)) {
      const matchedOpt = options.find((o) => o.toLowerCase() === answer.toLowerCase());
      answer = matchedOpt || "";
    }
    if (!answer) continue;

    const explanation = typeof item.explanation === "string" && item.explanation.trim()
      ? item.explanation.trim()
      : "Review this concept carefully.";
    const parsedMarks = Number(item.marks);
    const marks = Number.isFinite(parsedMarks) && parsedMarks > 0 ? parsedMarks : defaultMarks;

    seenQuestions.add(dedupeKey);
    normalized.push({
      question: questionText,
      options,
      answer,
      explanation,
      topic: typeof item.topic === "string" && item.topic.trim() ? item.topic.trim() : defaultTopic,
      difficulty: typeof item.difficulty === "string" && item.difficulty.trim() ? item.difficulty.trim() : defaultDifficulty,
      marks,
    });
  }

  if (expectedCount && normalized.length < expectedCount) {
    throw new Error(`AI generated ${normalized.length} valid unique questions, expected ${expectedCount}.`);
  }

  return expectedCount ? normalized.slice(0, expectedCount) : normalized;
}

async function generateQuizQuestions({
  topic,
  educationLevel = "General",
  difficulty = "general",
  count = 5,
  questionType = "MCQ",
  marksPerQuestion = 1,
  instructions = "",
  syllabusContext = "",
}) {
  const safeCount = Math.min(Math.max(Number(count) || 5, 1), 25);
  const contextSection = syllabusContext
    ? `\nStrictly ground all questions in this syllabus content only (avoid unrelated topics):\n---\n${syllabusContext.slice(0, 14000)}\n---\n`
    : "";
  const extraNotes = instructions ? `\nAdditional instructions: ${instructions}\n` : "";

  const prompt = `Create exactly ${safeCount} unique ${questionType} multiple-choice questions on the topic "${topic}" tailored for "${educationLevel}" at "${difficulty}" difficulty.${contextSection}${extraNotes}
Requirements:
- Return ONLY a valid JSON array of exactly ${safeCount} objects (no markdown prose outside JSON).
- Each object MUST have:
  - "question": clear question text
  - "options": array of exactly 4 distinct answer choices (strings)
  - "answer": exact string matching ONE of the 4 elements in "options"
  - "explanation": concise explanation of why the answer is correct
  - "topic": specific subtopic name
  - "difficulty": "${difficulty}"
  - "marks": ${Number(marksPerQuestion) || 1}
- Avoid duplicate or trivial questions.`;

  const { parsed: questions, model } = await generateWithFallback(prompt, {
    expectJson: true,
    temperature: 0.35,
    timeoutMs: 25000,
    parseResponse: (raw) =>
      validateAndNormalizeQuestions(parseJsonPayload(raw), {
        expectedCount: safeCount,
        defaultMarks: Number(marksPerQuestion) || 1,
        defaultTopic: topic,
        defaultDifficulty: difficulty,
      }),
  });

  return { questions, model };
}

async function generateTextContent(promptMsg, { temperature = 0.5, timeoutMs = 25000 } = {}) {
  const { text, model } = await generateWithFallback(promptMsg, {
    expectJson: false,
    temperature,
    timeoutMs,
  });
  return { text, model };
}

async function generateJsonContent(promptMsg, { temperature = 0.35, timeoutMs = 25000 } = {}) {
  const { parsed, model } = await generateWithFallback(promptMsg, {
    expectJson: true,
    temperature,
    timeoutMs,
    parseResponse: parseJsonPayload,
  });
  return { data: parsed, model };
}

async function extractSyllabusTopics({ subject, textChunks }) {
  const chunks = Array.isArray(textChunks) && textChunks.length > 0 ? textChunks : [String(textChunks || "")];
  const mergedUnits = [];
  const seenUnits = new Set();

  for (let idx = 0; idx < Math.min(chunks.length, 4); idx++) {
    const prompt = `Analyze this syllabus excerpt for the subject "${subject}" (chunk ${idx + 1} of ${Math.min(chunks.length, 4)}).
Extract structured syllabus units, chapters, key topics, and concise learning objectives found strictly in the text.

Return ONLY valid JSON matching:
{
  "units": [
    {
      "unitName": "Unit / Chapter Title",
      "topics": ["Topic 1", "Topic 2"],
      "objectives": ["Learning objective 1"]
    }
  ]
}

Syllabus excerpt:
---
${chunks[idx]}
---`;

    const { data } = await generateJsonContent(prompt, { temperature: 0.25, timeoutMs: 25000 });
    const units = Array.isArray(data?.units) ? data.units : [];
    for (const u of units) {
      const unitName = typeof u?.unitName === "string" ? u.unitName.trim() : "";
      if (!unitName) continue;
      const key = unitName.toLowerCase();
      if (seenUnits.has(key)) continue;
      seenUnits.add(key);
      mergedUnits.push({
        unitName,
        topics: Array.isArray(u.topics) ? u.topics.map((t) => String(t).trim()).filter(Boolean) : [],
        objectives: Array.isArray(u.objectives) ? u.objectives.map((o) => String(o).trim()).filter(Boolean) : [],
      });
    }
  }

  if (mergedUnits.length === 0) {
    throw new Error("Could not extract structured units/topics from the uploaded syllabus.");
  }

  return mergedUnits;
}

async function generateSyllabusQuiz({
  subject,
  educationLevel = "General",
  difficulty = "Medium",
  selectedTopics = [],
  count = 5,
  marksPerQuestion = 1,
  questionType = "MCQ",
  distributionNote = "",
  syllabusExcerpt = "",
}) {
  const safeCount = Math.min(Math.max(Number(count) || 5, 1), 25);
  const topicsText = selectedTopics.length > 0 ? selectedTopics.join(", ") : subject;

  const prompt = `Create exactly ${safeCount} unique ${questionType} questions for subject "${subject}" (${educationLevel}, ${difficulty} difficulty).
Cover these selected syllabus topics/units fairly: ${topicsText}.
${distributionNote ? `Distribution preference: ${distributionNote}` : ""}
Strictly base questions ONLY on the provided syllabus content and selected topics. Do NOT include unrelated topics or duplicate questions.

Syllabus content:
---
${syllabusExcerpt.slice(0, 14000)}
---

Return ONLY a valid JSON array of ${safeCount} question objects:
[
  {
    "question": "Question text?",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "answer": "Exact matching option string",
    "explanation": "Concise explanation grounded in syllabus concepts",
    "topic": "Specific unit/topic from selected topics",
    "difficulty": "${difficulty}",
    "marks": ${Number(marksPerQuestion) || 1}
  }
]`;

  const { parsed: questions, model } = await generateWithFallback(prompt, {
    expectJson: true,
    temperature: 0.3,
    timeoutMs: 25000,
    parseResponse: (raw) =>
      validateAndNormalizeQuestions(parseJsonPayload(raw), {
        expectedCount: safeCount,
        defaultMarks: Number(marksPerQuestion) || 1,
        defaultTopic: selectedTopics[0] || subject,
        defaultDifficulty: difficulty,
      }),
  });

  return { questions, model };
}

module.exports = {
  generateQuizQuestions,
  generateTextContent,
  generateJsonContent,
  extractSyllabusTopics,
  generateSyllabusQuiz,
  parseJsonPayload,
  validateAndNormalizeQuestions,
  classifyGeminiError,
  getCandidateModels,
};
