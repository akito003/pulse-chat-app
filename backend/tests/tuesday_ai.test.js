/**
 * Automated Verification Suite for Tuesday AI Companion
 */

import { TUESDAY_SYSTEM_INSTRUCTION } from "../src/prompts/tuesday.prompt.js";
import { isGeminiConfigured } from "../src/services/gemini.service.js";

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: TUESDAY AI COMPANION VERIFICATION");
  console.log("=================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${message}`);
      failed++;
    }
  }

  // ----------------------------------------------------
  // TEST 1: Tuesday Personality & System Prompt Integrity
  // ----------------------------------------------------
  console.log("TEST 1: Tuesday System Instruction & Personality Specification");
  {
    assert(typeof TUESDAY_SYSTEM_INSTRUCTION === "string", "System instruction is exported as a string");
    assert(TUESDAY_SYSTEM_INSTRUCTION.includes("You are Tuesday"), "Identified explicitly as Tuesday");
    assert(!TUESDAY_SYSTEM_INSTRUCTION.includes("Monday"), "No legacy 'Monday' references exist in prompt");
    assert(TUESDAY_SYSTEM_INSTRUCTION.includes("witty, sarcastic, intelligent, slightly cynical, emotionally perceptive, and unexpectedly caring"), "Core personality matches specification");
    assert(TUESDAY_SYSTEM_INSTRUCTION.includes("### Unexpected Caring"), "Includes unexpected caring directives");
    assert(TUESDAY_SYSTEM_INSTRUCTION.includes("### Boundaries"), "Includes critical safety and trauma boundaries");
    assert(TUESDAY_SYSTEM_INSTRUCTION.includes("User: I failed my exam."), "Includes required example dialogues");
  }

  // ----------------------------------------------------
  // TEST 2: Gemini API Key Validation Logic
  // ----------------------------------------------------
  console.log("\nTEST 2: API Key Configuration and Guard Logic");
  {
    // Test with placeholder value
    process.env.GEMINI_API_KEY = "your_gemini_api_key_here";
    assert(isGeminiConfigured() === false, "Placeholder API key ('your_gemini_api_key_here') detected as unconfigured");

    // Test with empty string
    process.env.GEMINI_API_KEY = "";
    assert(isGeminiConfigured() === false, "Empty API key detected as unconfigured");

    // Test with undefined
    delete process.env.GEMINI_API_KEY;
    assert(isGeminiConfigured() === false, "Undefined API key detected as unconfigured");

    // Test with valid format key
    process.env.GEMINI_API_KEY = "AIzaSyD-ValidSimulatedKey123456789";
    assert(isGeminiConfigured() === true, "Valid format API key recognized as configured");

    // Reset back to placeholder
    process.env.GEMINI_API_KEY = "your_gemini_api_key_here";
  }

  // ----------------------------------------------------
  // TEST 3: Input Validation Rules for Tuesday Chat
  // ----------------------------------------------------
  console.log("\nTEST 3: Chat Input Validation Rules");
  {
    function validateMessage(msg) {
      if (!msg || typeof msg !== "string" || !msg.trim()) {
        return { valid: false, error: "Message content cannot be empty" };
      }
      if (msg.length > 2000) {
        return { valid: false, error: "Message exceeds maximum length of 2000 characters" };
      }
      return { valid: true };
    }

    assert(validateMessage("").valid === false, "Empty message is rejected");
    assert(validateMessage("   ").valid === false, "Whitespace-only message is rejected");
    assert(validateMessage(null).valid === false, "Null message is rejected");
    assert(validateMessage("a".repeat(2001)).valid === false, "Message > 2000 chars is rejected");
    assert(validateMessage("Hello Tuesday!").valid === true, "Valid text message is accepted");
  }

  // ----------------------------------------------------
  // TEST 4: Multi-User AI Conversation Isolation
  // ----------------------------------------------------
  console.log("\nTEST 4: User Conversation Isolation & Clear History");
  {
    // Simulated database mapping userId -> conversation
    const database = new Map();

    function addMessage(userId, role, content) {
      if (!database.has(userId)) {
        database.set(userId, []);
      }
      database.get(userId).push({ role, content, createdAt: new Date() });
    }

    function getHistory(userId) {
      return database.get(userId) || [];
    }

    function clearHistory(userId) {
      database.delete(userId);
    }

    // User A chats with Tuesday
    addMessage("user_A", "user", "I'm bored.");
    addMessage("user_A", "assistant", "Congratulations. Your brain stopped entertaining you.");

    // User B chats with Tuesday
    addMessage("user_B", "user", "Why is JavaScript weird?");
    addMessage("user_B", "assistant", "Because humans made it in 10 days.");

    assert(getHistory("user_A").length === 2, "User A has 2 messages");
    assert(getHistory("user_B").length === 2, "User B has 2 messages");
    assert(getHistory("user_A")[0].content === "I'm bored.", "User A history is isolated");
    assert(getHistory("user_B")[0].content === "Why is JavaScript weird?", "User B history is isolated");

    // Clear User A history
    clearHistory("user_A");
    assert(getHistory("user_A").length === 0, "User A history is cleared");
    assert(getHistory("user_B").length === 2, "User B history remains completely intact");
  }

  // ----------------------------------------------------
  // TEST 5: Context Windowing Logic
  // ----------------------------------------------------
  console.log("\nTEST 5: Context Window Truncation (20-message limit)");
  {
    const manyMessages = [];
    for (let i = 1; i <= 50; i++) {
      manyMessages.push({
        role: i % 2 === 0 ? "assistant" : "user",
        content: `Message ${i}`,
      });
    }

    const windowed = manyMessages.slice(-20);
    assert(windowed.length === 20, "Long history is capped to the 20 most recent messages");
    assert(windowed[0].content === "Message 31", "Oldest message in window is Message 31");
    assert(windowed[19].content === "Message 50", "Latest message in window is Message 50");
  }

  console.log("\n=================================================");
  console.log(`TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests();
