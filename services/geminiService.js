const { GoogleGenAI } = require("@google/genai");
require("dotenv").config();

/**
 * Modern Google Gemini models catalogue (Source: Google AI Studio / ai.google.dev / @google/genai v3.6.1)
 * - gemini-3.8-flash: Primary candidate - Flagship 3.x production model
 * - gemini-3.5-flash-lite: Secondary candidate - Low-latency, cost-effective fallback
 * Note: Retired legacy models and previous 2.5 models have been superseded in the modern configuration.
 */
const SUPPORTED_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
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

/**
 * Classifies Gemini errors into actionable categories to control bounded fallback flow
 */
function classifyGeminiError(err) {
  const status =
    err.status ||
    err.statusCode ||
    (err.cause && (err.cause.status || err.cause.statusCode));
  const errorName = err.name || "";
  const errorMessage = err.message || "";

  // 1. Authentication or Permissions (401, 403) -> Fatal: stop fallback immediately
  if (
    status === 401 ||
    status === 403 ||
    errorName === "AuthenticationError" ||
    errorName === "PermissionDeniedError" ||
    /invalid.*api.?key|api.?key.*invalid|unauthorized|permission denied/i.test(errorMessage)
  ) {
    return { type: "AUTH_ERROR", status: status || 401, isFatal: true };
  }

  // 2. Rate Limits (429) -> Attempt next candidate model in cascade
  if (
    status === 429 ||
    errorName === "RateLimitError" ||
    /quota|rate limit|too many requests|resource_exhausted/i.test(errorMessage)
  ) {
    return { type: "RATE_LIMIT", status: 429, isFatal: false };
  }

  // 3. Timeouts (408, 504, client connection timeouts) -> Attempt next candidate model
  if (
    status === 408 ||
    status === 504 ||
    errorName === "APIConnectionTimeoutError" ||
    errorName === "ContinuationTimeoutError" ||
    errorName === "ContinuationInterruptedError" ||
    /timeout|timed out|deadline exceeded/i.test(errorMessage)
  ) {
    return { type: "TIMEOUT", status: status || 408, isFatal: false };
  }

  // 4. Model Unavailability (404, 503, 500, 502) -> Attempt next candidate model
  if (
    status === 404 ||
    status === 503 ||
    status === 500 ||
    status === 502 ||
    errorName === "NotFoundError" ||
    errorName === "InternalServerError" ||
    /model.*not found|service unavailable|overloaded/i.test(errorMessage)
  ) {
    return { type: "UNAVAILABLE", status: status || 503, isFatal: false };
  }

  // 5. Connection / Network errors
  if (errorName === "APIConnectionError" || /connection|fetch failed/i.test(errorMessage)) {
    return { type: "CONNECTION_ERROR", status, isFatal: false };
  }

  return { type: "UNKNOWN_ERROR", status, isFatal: false };
}

/**
 * Generate AI Response with multi-model fallback across supported Gemini models
 * using the modern ai.interactions.create API.
 * Supports:
 * - runGemini(promptMsg)
 * - runGemini(promptMsg, timeoutMs)
 * - runGemini(promptMsg, { timeoutMs, schema })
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

      // Native Interactions API call with automatic continuation and bounded deadline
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

      // Client-side Promise.race protection guard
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

      // Early exit if invalid credentials or unauthorized: NEVER hide auth failure by endlessly looping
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

/**
 * Safely parse JSON from LLM text responses, handling codeblocks and markdown
 */
function extractJson(rawText) {
  if (!rawText || typeof rawText !== "string") return null;
  let clean = rawText.trim();
  clean = clean.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();

  try {
    return JSON.parse(clean);
  } catch (_) {}

  // Attempt array extraction
  const arrStart = clean.indexOf("[");
  const arrEnd = clean.lastIndexOf("]");
  if (arrStart !== -1 && arrEnd !== -1 && arrEnd > arrStart) {
    try {
      return JSON.parse(clean.substring(arrStart, arrEnd + 1));
    } catch (_) {}
  }

  // Attempt object extraction
  const objStart = clean.indexOf("{");
  const objEnd = clean.lastIndexOf("}");
  if (objStart !== -1 && objEnd !== -1 && objEnd > objStart) {
    try {
      return JSON.parse(clean.substring(objStart, objEnd + 1));
    } catch (_) {}
  }

  return null;
}

/**
 * Strict AI question validator and answer-key resolver.
 * Rejects questions with:
 * - Empty/missing text
 * - Option count != 4 (no padding, no slicing)
 * - Duplicate options
 * - Empty options
 * - Answer not matching any option (unambiguous letter mapping allowed)
 * - Missing/empty explanation
 * NEVER assigns options[0] as fallback for invalid answers.
 */
function validateQuizQuestion(q) {
  if (!q || typeof q !== "object") return null;

  // 1. Non-empty question text
  if (typeof q.question !== "string" || !q.question.trim()) {
    return null;
  }
  const question = q.question.trim();

  // 2. Exactly 4 options required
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

  // 3. Reject duplicate options (case-insensitive check)
  const lowerSet = new Set(cleanedOptions.map((o) => o.toLowerCase()));
  if (lowerSet.size !== 4) {
    return null;
  }

  // 4. Non-empty explanation required
  if (typeof q.explanation !== "string" || !q.explanation.trim()) {
    return null;
  }
  const explanation = q.explanation.trim();

  // 5. Answer matching an allowed option
  if (q.answer === undefined || q.answer === null) return null;
  const rawAnswer = String(q.answer).trim();
  if (!rawAnswer) return null;

  // Exact match (case-insensitive)
  let matchedOption = cleanedOptions.find((opt) => opt.toLowerCase() === rawAnswer.toLowerCase());

  // Unambiguous letter match (A, B, C, D or Option A/B/C/D)
  if (!matchedOption) {
    const letterMatch = rawAnswer.match(/^(?:option\s+)?([A-D])$/i);
    if (letterMatch) {
      const idx = letterMatch[1].toUpperCase().charCodeAt(0) - 65;
      if (idx >= 0 && idx < cleanedOptions.length) {
        matchedOption = cleanedOptions[idx];
      }
    }
  }

  // If answer does not match any option, strictly reject the question (NEVER default to options[0])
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

module.exports = {
  getActiveApiKey,
  runGemini,
  extractJson,
  validateQuizQuestion,
  SUPPORTED_MODELS,
  QUIZ_JSON_SCHEMA,
  classifyGeminiError,
};
