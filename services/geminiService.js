const { GoogleGenAI } = require("@google/genai");
require("dotenv").config();

/**
 * Modern Google Gemini models catalogue (@google/genai)
 * - gemini-3.8-flash: Primary candidate
 * - gemini-3.5-flash-lite: Secondary low-latency candidate
 */
const SUPPORTED_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
];

/**
 * Operational text/JSON model cascade for LearnSmart modules (Quiz, Syllabus, Interview AI)
 */
const DEFAULT_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
];

/**
 * Standard 5-Question MCQ JSON Schema for Gemini NextGen Interactions API
 */
const QUIZ_JSON_SCHEMA = {
  type: "array",
  description: "A 5-question multiple choice quiz",
  minItems: 5,
  maxItems: 5,
  items: {
    type: "object",
    properties: {
      question: {
        type: "string",
        description: "The quiz question text",
      },
      options: {
        type: "array",
        description: "Exactly four distinct answer choices",
        minItems: 4,
        maxItems: 4,
        items: {
          type: "string",
        },
      },
      answer: {
        type: "string",
        description: "The correct answer verbatim matching one of the options",
      },
      explanation: {
        type: "string",
        description: "Pedagogical explanation for why the answer is correct",
      },
    },
    required: ["question", "options", "answer", "explanation"],
  },
};

/**
 * Dynamic Gemini API key resolver (checks .env and environment on each call)
 */
function getActiveApiKey() {
  try {
    require("dotenv").config();
  } catch (_) {}
  const candidateKeys = [
    process.env.api_Key,
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GEMINI_KEY,
    process.env.API_KEY,
  ];
  for (const raw of candidateKeys) {
    if (typeof raw === "string") {
      const clean = raw.trim().replace(/^["']|["']$/g, "");
      if (clean && clean !== "your_gemini_api_key_here") {
        return clean;
      }
    }
  }
  return "";
}

function getApiKey() {
  return getActiveApiKey();
}

function getCandidateModels() {
  const configured = typeof process.env.GEMINI_MODEL === "string" ? process.env.GEMINI_MODEL.trim() : "";
  const list = configured ? [configured, ...DEFAULT_FALLBACK_MODELS] : [...DEFAULT_FALLBACK_MODELS];
  return [...new Set(list.filter(Boolean))];
}

/**
 * Classifies Gemini errors into actionable categories (supports both Interactions API and App UX handlers)
 */
function classifyGeminiError(err, actionLabel = "AI generation") {
  const status =
    (err && (err.status || err.statusCode || err.code || (err.cause && (err.cause.status || err.cause.statusCode)))) ||
    0;
  const errorName = (err && err.name) || "";
  const errorMessage = (err && err.message) || "";

  if (
    status === 401 ||
    status === 403 ||
    errorName === "AuthenticationError" ||
    errorName === "PermissionDeniedError" ||
    /GEMINI_API_KEY|API key not valid|invalid.*api.?key|api.?key.*invalid|unauthorized|permission denied/i.test(errorMessage)
  ) {
    return {
      type: "AUTH_ERROR",
      status: Number(status) || 401,
      isFatal: true,
      code: "CONFIG_ERROR",
      userMessage: "AI service authentication failed or API key is missing. Please contact the administrator.",
    };
  }

  if (
    status === 429 ||
    errorName === "RateLimitError" ||
    /quota|rate limit|too many requests|resource_exhausted|resource exhausted/i.test(errorMessage)
  ) {
    return {
      type: "RATE_LIMIT",
      status: 429,
      isFatal: false,
      code: "QUOTA_EXCEEDED",
      userMessage: "AI service quota or rate limit was reached. Please wait a minute and click Retry.",
    };
  }

  if (
    status === 408 ||
    status === 504 ||
    errorName === "TimeoutError" ||
    errorName === "APIConnectionTimeoutError" ||
    errorName === "ContinuationTimeoutError" ||
    errorName === "ContinuationInterruptedError" ||
    /timeout|timed? ?out|deadline exceeded|aborted/i.test(errorMessage)
  ) {
    return {
      type: "TIMEOUT",
      status: Number(status) || 408,
      isFatal: false,
      code: "TIMEOUT",
      userMessage: `${actionLabel} timed out due to high AI load. Please try again.`,
    };
  }

  if (
    status === 404 ||
    status === 503 ||
    status === 500 ||
    status === 502 ||
    errorName === "NotFoundError" ||
    errorName === "InternalServerError" ||
    /model.*not found|not supported for generateContent|service unavailable|overloaded/i.test(errorMessage)
  ) {
    return {
      type: "UNAVAILABLE",
      status: Number(status) || 503,
      isFatal: false,
      code: "MODEL_UNAVAILABLE",
      userMessage: "No configured Gemini model was available for this request. Please contact the administrator.",
    };
  }

  if (errorName === "APIConnectionError" || /connection|fetch failed/i.test(errorMessage)) {
    return {
      type: "CONNECTION_ERROR",
      status,
      isFatal: false,
      code: "CONNECTION_ERROR",
      userMessage: `${actionLabel} could not reach the AI service. Please try again shortly.`,
    };
  }

  if (/malformed JSON|no quiz questions|valid unique questions|empty response/i.test(errorMessage)) {
    return {
      type: "INVALID_RESPONSE",
      status,
      isFatal: false,
      code: "INVALID_RESPONSE",
      userMessage: `${actionLabel} received an incomplete response from AI. Please click Retry or refine your topic.`,
    };
  }

  return {
    type: "UNKNOWN_ERROR",
    status,
    isFatal: false,
    code: "GENERATION_FAILED",
    userMessage: `${actionLabel} failed right now. Please try another topic or try again in a moment.`,
  };
}

/**
 * Generate AI Response with multi-model fallback across supported Gemini models
 * using the modern ai.interactions.create API.
 */
async function runGemini(promptMsg, options = 60000) {
  const currentKey = getActiveApiKey();
  if (!currentKey) {
    return null;
  }

  const timeoutMs = typeof options === "number" ? options : (options?.timeoutMs || 60000);
  const schema = typeof options === "object" && options !== null ? options.schema : null;

  const ai = new GoogleGenAI({ apiKey: currentKey });

  for (const modelName of SUPPORTED_MODELS) {
    try {
      const responseFormat = {
        type: "text",
        mime_type: "application/json",
      };
      if (schema) {
        responseFormat.schema = schema;
      }

      const createPromise = ai.interactions.create(
        {
          model: modelName,
          input: promptMsg,
          response_format: responseFormat,
        },
        {
          timeout_ms: timeoutMs,
        }
      );

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs)
      );

      const interaction = await Promise.race([createPromise, timeoutPromise]);

      if (interaction && interaction.status === "completed") {
        const text = interaction.output_text;
        if (text && text.trim().length > 0) {
          console.log(`[Gemini AI] Content generated successfully using model: ${modelName}`);
          return text;
        } else {
          console.warn(`[Gemini AI] Model ${modelName} completed with empty output_text.`);
        }
      } else {
        console.warn(
          `[Gemini AI] Model ${modelName} interaction status '${interaction?.status || "unknown"}'. Errors:`,
          interaction?.errors || []
        );
      }
    } catch (err) {
      const classification = classifyGeminiError(err);

      if (classification.isFatal) {
        console.error(
          `[Gemini AI] Fatal authentication error (${classification.status}): ${err.message}. Halting model fallback loop.`
        );
        return null;
      }

      if (classification.type === "RATE_LIMIT") {
        console.warn(`[Gemini AI] Model ${modelName} rate limited (429). Attempting fallback candidate model...`);
      } else if (classification.type === "TIMEOUT") {
        console.warn(`[Gemini AI] Model ${modelName} timed out (${timeoutMs}ms). Attempting fallback candidate model...`);
      } else if (classification.type === "UNAVAILABLE") {
        console.warn(`[Gemini AI] Model ${modelName} unavailable (${classification.status || err.message}). Attempting fallback candidate model...`);
      } else {
        console.warn(`[Gemini AI] Model ${modelName} error (${err.name || "Error"}): ${err.message}. Attempting fallback candidate model...`);
      }
    }
  }

  return null;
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
  { temperature = 0.4, timeoutMs = 22000, parseResponse = null } = {}
) {
  const apiKey = getActiveApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const ai = new GoogleGenAI({ apiKey });
  const candidates = getCandidateModels();
  let lastError = null;

  for (let i = 0; i < candidates.length; i++) {
    const modelName = candidates[i];
    const maxAttempts = i === 0 ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const result = await withTimeout(
          ai.models.generateContent({
            model: modelName,
            contents: promptMsg,
            config: { temperature },
          }),
          timeoutMs,
          `Gemini(${modelName})`
        );
        const text = typeof result?.text === "string" ? result.text : "";

        if (!text.trim()) {
          throw new Error(`Model ${modelName} returned empty response.`);
        }

        const trimmed = text.trim();
        const parsed = parseResponse ? parseResponse(trimmed) : undefined;
        return { text: trimmed, parsed, model: modelName };
      } catch (err) {
        lastError = err;
        const status = err?.status || err?.statusCode || 0;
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

/**
 * Safely parse JSON from LLM text responses (returns null on failure)
 */
function extractJson(rawText) {
  if (!rawText || typeof rawText !== "string") return null;
  let clean = rawText.trim();
  clean = clean.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();

  try {
    return JSON.parse(clean);
  } catch (_) {}

  const arrStart = clean.indexOf("[");
  const arrEnd = clean.lastIndexOf("]");
  if (arrStart !== -1 && arrEnd !== -1 && arrEnd > arrStart) {
    try {
      return JSON.parse(clean.substring(arrStart, arrEnd + 1));
    } catch (_) {}
  }

  const objStart = clean.indexOf("{");
  const objEnd = clean.lastIndexOf("}");
  if (objStart !== -1 && objEnd !== -1 && objEnd > objStart) {
    try {
      return JSON.parse(clean.substring(objStart, objEnd + 1));
    } catch (_) {}
  }

  return null;
}

function parseJsonPayload(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    throw new Error("Empty response from AI.");
  }

  const cleaned = rawText
    .replace(/```json\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim();

  try {
    return tryParseJsonCandidate(cleaned);
  } catch (_) {}

  const arrStart = cleaned.indexOf("[");
  const arrEnd = cleaned.lastIndexOf("]");
  const objStart = cleaned.indexOf("{");
  const objEnd = cleaned.lastIndexOf("}");

  const candidates = [];
  if (arrStart !== -1 && arrEnd > arrStart && (objStart === -1 || arrStart <= objStart)) {
    candidates.push(cleaned.slice(arrStart, arrEnd + 1));
  }
  if (objStart !== -1 && objEnd > objStart) {
    candidates.push(cleaned.slice(objStart, objEnd + 1));
  }
  if (arrStart !== -1 && arrEnd > arrStart && objStart !== -1 && arrStart > objStart) {
    candidates.push(cleaned.slice(arrStart, arrEnd + 1));
  }

  for (const snippet of candidates) {
    try {
      return tryParseJsonCandidate(snippet);
    } catch (_) {}
  }

  throw new Error("AI returned malformed JSON.");
}

function validateQuizQuestion(q) {
  if (!q || typeof q !== "object") return null;

  if (typeof q.question !== "string" || !q.question.trim()) {
    return null;
  }
  const question = q.question.trim();

  if (!Array.isArray(q.options) || q.options.length !== 4) {
    return null;
  }
  const cleanedOptions = [];
  for (const opt of q.options) {
    if (typeof opt !== "string" && typeof opt !== "number") return null;
    const strOpt = String(opt).trim();
    if (!strOpt) return null;
    cleanedOptions.push(strOpt);
  }

  const lowerSet = new Set(cleanedOptions.map((o) => o.toLowerCase()));
  if (lowerSet.size !== 4) {
    return null;
  }

  if (typeof q.explanation !== "string" || !q.explanation.trim()) {
    return null;
  }
  const explanation = q.explanation.trim();

  if (q.answer === undefined || q.answer === null) return null;
  const rawAnswer = String(q.answer).trim();
  if (!rawAnswer) return null;

  let matchedOption = cleanedOptions.find((opt) => opt.toLowerCase() === rawAnswer.toLowerCase());

  if (!matchedOption) {
    const letterMatch = rawAnswer.match(/^(?:option\s+)?([A-D])$/i);
    if (letterMatch) {
      const idx = letterMatch[1].toUpperCase().charCodeAt(0) - 65;
      if (idx >= 0 && idx < cleanedOptions.length) {
        matchedOption = cleanedOptions[idx];
      }
    }
  }

  if (!matchedOption) {
    return null;
  }

  return {
    question,
    options: cleanedOptions,
    answer: matchedOption,
    explanation,
  };
}

function validateAndNormalizeQuestions(
  rawItems,
  { expectedCount = null, defaultMarks = 1, defaultTopic = "General", defaultDifficulty = "medium" } = {}
) {
  const items = Array.isArray(rawItems)
    ? rawItems
    : Array.isArray(rawItems?.questions)
      ? rawItems.questions
      : [];

  if (items.length === 0) {
    throw new Error("AI returned no quiz questions.");
  }

  const normalized = [];
  const seenQuestions = new Set();

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const questionText = typeof item.question === "string" ? item.question.trim() : "";
    if (!questionText) continue;

    const dedupeKey = questionText.toLowerCase().replace(/\s+/g, " ");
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

    const explanation =
      typeof item.explanation === "string" && item.explanation.trim()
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
    temperature,
    timeoutMs,
  });
  return { text, model };
}

async function generateJsonContent(promptMsg, { temperature = 0.35, timeoutMs = 25000 } = {}) {
  const { parsed, model } = await generateWithFallback(promptMsg, {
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
  getActiveApiKey,
  getApiKey,
  runGemini,
  extractJson,
  validateQuizQuestion,
  SUPPORTED_MODELS,
  QUIZ_JSON_SCHEMA,
  classifyGeminiError,
  generateQuizQuestions,
  generateTextContent,
  generateJsonContent,
  extractSyllabusTopics,
  generateSyllabusQuiz,
  parseJsonPayload,
  validateAndNormalizeQuestions,
  getCandidateModels,
};
