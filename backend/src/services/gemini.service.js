import { GoogleGenAI } from "@google/genai";
import { TUESDAY_SYSTEM_INSTRUCTION } from "../prompts/tuesday.prompt.js";

/**
 * Checks if a valid, non-placeholder Gemini API key is configured.
 */
export function isGeminiConfigured() {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(
    key &&
    key.trim() !== "" &&
    key !== "your_gemini_api_key_here" &&
    !key.startsWith("your_")
  );
}

/**
 * Determines whether an error is due to HTTP 429 / RESOURCE_EXHAUSTED / quota or rate limits.
 *
 * @param {any} error
 * @returns {boolean}
 */
export function isQuotaOrRateLimitError(error) {
  if (!error) return false;
  if (error.status === 429 || error.code === 429) return true;
  const msg = String(error.message || "").toLowerCase();
  const statusStr = String(error.status || "").toLowerCase();
  const nameStr = String(error.name || "").toLowerCase();

  return (
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit") ||
    msg.includes("rate_limit") ||
    msg.includes("quota exceeded") ||
    msg.includes("quota_exceeded") ||
    statusStr.includes("resource_exhausted") ||
    nameStr.includes("resourceexhausted")
  );
}

/**
 * Handles non-quota API errors without triggering fallback.
 *
 * @param {any} error
 */
function handleNonQuotaError(error) {
  const message = error.message || "";
  const status = error.status;

  if (
    status === 401 ||
    status === 403 ||
    message.includes("API_KEY_INVALID") ||
    message.includes("API key not valid") ||
    message.includes("PERMISSION_DENIED")
  ) {
    throw new Error(
      "Invalid Gemini API key. Please check the GEMINI_API_KEY in your backend/.env file."
    );
  }

  if (status === 400 || message.includes("INVALID_ARGUMENT")) {
    throw new Error(`Malformed request to Gemini API: ${message}`);
  }

  throw new Error(
    error.message || "Failed to get a response from Tuesday. Please try again in a moment."
  );
}

/**
 * Generates an AI response from Tuesday using Google Gemini with automatic fallback on 429/quota exhaustion.
 *
 * Primary Model: gemini-3.8-flash (thinkingLevel: LOW)
 * Fallback Model: gemini-3.6-flash (thinkingLevel: LOW)
 *
 * @param {Array<{role: string, content: string}>} history - Previous messages
 * @param {string} userMessage - Latest user message
 * @param {object} [options] - Optional overrides for testing/injection
 * @returns {Promise<{reply: string, modelUsed: string, text: string, toString: () => string}>}
 */
export async function generateTuesdayReply(history = [], userMessage, options = {}) {
  if (!isGeminiConfigured() && !options.aiClient) {
    throw new Error(
      "Gemini API key is not configured. Please add a valid GEMINI_API_KEY in backend/.env to chat with Tuesday."
    );
  }

  const primaryModel =
    options.primaryModel ||
    process.env.GEMINI_PRIMARY_MODEL?.trim() ||
    process.env.GEMINI_MODEL?.trim() ||
    "gemini-3.8-flash";

  const fallbackModel =
    options.fallbackModel ||
    process.env.GEMINI_FALLBACK_MODEL?.trim() ||
    "gemini-3.6-flash";

  const thinkingLevel =
    options.thinkingLevel ||
    process.env.GEMINI_THINKING_LEVEL?.trim() ||
    "LOW";

  const apiKey = process.env.GEMINI_API_KEY?.trim() || "";
  const ai = options.aiClient || new GoogleGenAI({ apiKey });

  // Context window: take the last 20 messages for conversational context
  const recentHistory = history.slice(-20);

  // Convert internal roles ("user", "assistant") to Gemini API format ("user", "model")
  const contents = [];

  for (const msg of recentHistory) {
    if (msg.content && msg.content.trim()) {
      contents.push({
        role: msg.role === "assistant" ? "model" : "user",
        parts: [{ text: msg.content.trim() }],
      });
    }
  }

  // Append the current user prompt
  contents.push({
    role: "user",
    parts: [{ text: userMessage.trim() }],
  });

  const generateConfig = {
    systemInstruction: TUESDAY_SYSTEM_INSTRUCTION,
    thinkingConfig: {
      thinkingLevel,
    },
  };

  let response;
  let modelUsed = primaryModel;

  // 1. Try Primary Model first
  try {
    response = await ai.models.generateContent({
      model: primaryModel,
      contents,
      config: generateConfig,
    });

    console.log(`[Tuesday AI] Successfully generated response using primary model: ${primaryModel}`);
  } catch (primaryError) {
    // 2. Check if primary error is due to HTTP 429 / RESOURCE_EXHAUSTED / quota limit
    if (isQuotaOrRateLimitError(primaryError)) {
      console.warn(
        `[Tuesday AI] Primary model (${primaryModel}) hit rate limit / 429 quota exhaustion. Retrying with fallback model: ${fallbackModel}...`
      );

      try {
        response = await ai.models.generateContent({
          model: fallbackModel,
          contents,
          config: generateConfig,
        });

        modelUsed = fallbackModel;
        console.log(`[Tuesday AI] Successfully generated response using fallback model: ${fallbackModel}`);
      } catch (fallbackError) {
        console.error(
          `[Tuesday AI] Fallback model (${fallbackModel}) also failed:`,
          fallbackError.message || fallbackError
        );

        if (isQuotaOrRateLimitError(fallbackError)) {
          throw new Error(
            "Tuesday is currently overwhelmed by high demand across all models (Rate limit reached). Please give it a minute."
          );
        }

        throw new Error(
          fallbackError.message || "Failed to get a response from Tuesday fallback model."
        );
      }
    } else {
      // 3. Do not trigger fallback for invalid API keys, malformed requests, authentication errors, or server errors
      console.error(
        `[Tuesday AI] Primary model (${primaryModel}) failed with non-quota error:`,
        primaryError.message || primaryError
      );
      handleNonQuotaError(primaryError);
    }
  }

  const replyText =
    response?.text && response.text.trim()
      ? response.text.trim()
      : "I thought of a comeback so good that the universe censored it. Ask me again.";

  return {
    reply: replyText,
    modelUsed,
    text: replyText,
    toString() {
      return replyText;
    },
  };
}
