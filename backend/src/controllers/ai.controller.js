import AiConversation from "../models/aiConversation.model.js";
import { generateTuesdayReply, isGeminiConfigured } from "../services/gemini.service.js";

/**
 * Send a message to Tuesday and generate an AI response.
 */
export const chatWithAi = async (req, res) => {
  try {
    const userId = req.user._id;
    const { message } = req.body;

    if (!message || typeof message !== "string" || !message.trim()) {
      return res.status(400).json({ message: "Message content cannot be empty" });
    }

    if (message.length > 2000) {
      return res.status(400).json({ message: "Message exceeds maximum length of 2000 characters" });
    }

    if (!isGeminiConfigured()) {
      return res.status(503).json({
        message: "Gemini API key is not configured. Please add a valid GEMINI_API_KEY in backend/.env to talk with Tuesday.",
        isConfigured: false,
      });
    }

    // Retrieve or initialize conversation for this user
    let conversation = await AiConversation.findOne({ userId });
    if (!conversation) {
      conversation = new AiConversation({ userId, messages: [] });
    }

    const previousHistory = conversation.messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    // Generate reply via Gemini service with automatic fallback
    const result = await generateTuesdayReply(previousHistory, message.trim());
    const replyText = typeof result === "string" ? result : result.reply;
    const modelUsed = typeof result === "object" ? result.modelUsed : "gemini-3.8-flash";

    console.log(`[Tuesday AI] Persisting reply for user ${userId} generated via model: ${modelUsed}`);

    // Persist both user prompt and assistant response in a single operation
    conversation.messages.push({
      role: "user",
      content: message.trim(),
      createdAt: new Date(),
    });

    conversation.messages.push({
      role: "assistant",
      content: replyText,
      createdAt: new Date(),
    });

    await conversation.save();

    const userMsg = conversation.messages[conversation.messages.length - 2];
    const assistantMsg = conversation.messages[conversation.messages.length - 1];

    res.status(200).json({
      userMessage: userMsg,
      assistantMessage: assistantMsg,
      modelUsed,
    });
  } catch (error) {
    console.error("Error in chatWithAi controller:", error.message);
    res.status(500).json({
      message: error.message || "An unexpected error occurred while communicating with Tuesday.",
    });
  }
};

/**
 * Fetch authenticated user's private Tuesday conversation history.
 */
export const getAiHistory = async (req, res) => {
  try {
    const userId = req.user._id;
    const conversation = await AiConversation.findOne({ userId });

    if (!conversation) {
      return res.status(200).json([]);
    }

    res.status(200).json(conversation.messages);
  } catch (error) {
    console.error("Error in getAiHistory controller:", error.message);
    res.status(500).json({ message: "Failed to retrieve conversation history" });
  }
};

/**
 * Clear the authenticated user's private Tuesday conversation history.
 */
export const clearAiHistory = async (req, res) => {
  try {
    const userId = req.user._id;
    await AiConversation.deleteOne({ userId });

    res.status(200).json({ message: "Conversation history cleared successfully" });
  } catch (error) {
    console.error("Error in clearAiHistory controller:", error.message);
    res.status(500).json({ message: "Failed to clear conversation history" });
  }
};

/**
 * Check if Gemini is configured on the backend, returning current model architecture.
 */
export const getAiStatus = (req, res) => {
  const primaryModel =
    process.env.GEMINI_PRIMARY_MODEL?.trim() ||
    process.env.GEMINI_MODEL?.trim() ||
    "gemini-3.8-flash";
  const fallbackModel =
    process.env.GEMINI_FALLBACK_MODEL?.trim() ||
    "gemini-3.6-flash";
  const thinkingLevel =
    process.env.GEMINI_THINKING_LEVEL?.trim() ||
    "LOW";

  res.status(200).json({
    isConfigured: isGeminiConfigured(),
    primaryModel,
    fallbackModel,
    thinkingLevel,
    model: primaryModel,
  });
};
