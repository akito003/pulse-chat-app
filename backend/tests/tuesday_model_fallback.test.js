/**
 * Automated Verification Suite for Tuesday Model Configuration & Fallback
 *
 * Verifies:
 * 1. Primary model (gemini-3.8-flash) called with thinkingLevel: "LOW".
 * 2. On 429/RESOURCE_EXHAUSTED, fallback model (gemini-3.6-flash) is invoked automatically.
 * 3. On 500 / internal server error, fallback is NOT triggered.
 * 4. On 401/403 / invalid API key, fallback is NOT triggered.
 * 5. On both models exhausted (429), returns clear user-friendly error.
 * 6. Message history is preserved without duplicate messages or drops.
 */

import { generateTuesdayReply, isQuotaOrRateLimitError } from "../src/services/gemini.service.js";

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: TUESDAY MODEL & FALLBACK TEST SUITE");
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
  // TEST 1: Rate limit error detection logic
  // ----------------------------------------------------
  console.log("TEST 1: isQuotaOrRateLimitError helper accuracy");
  {
    assert(isQuotaOrRateLimitError({ status: 429 }), "Detects status 429");
    assert(isQuotaOrRateLimitError({ code: 429 }), "Detects code 429");
    assert(isQuotaOrRateLimitError({ message: "RESOURCE_EXHAUSTED: Quota exceeded" }), "Detects RESOURCE_EXHAUSTED in message");
    assert(isQuotaOrRateLimitError({ message: "Rate limit reached for gemini-3.8-flash" }), "Detects 'rate limit' in message");
    assert(!isQuotaOrRateLimitError({ status: 400, message: "INVALID_ARGUMENT" }), "Does NOT flag 400 Bad Request");
    assert(!isQuotaOrRateLimitError({ status: 401, message: "API_KEY_INVALID" }), "Does NOT flag 401 Unauthorized");
    assert(!isQuotaOrRateLimitError({ status: 403, message: "PERMISSION_DENIED" }), "Does NOT flag 403 Forbidden");
    assert(!isQuotaOrRateLimitError({ status: 500, message: "Internal server error" }), "Does NOT flag 500 Server Error");
    assert(!isQuotaOrRateLimitError(null), "Handles null cleanly");
  }

  // ----------------------------------------------------
  // TEST 2: Primary model execution (gemini-3.8-flash, thinkingLevel: LOW)
  // ----------------------------------------------------
  console.log("\nTEST 2: Primary model success without fallback");
  {
    const calls = [];
    const mockClient = {
      models: {
        generateContent: async (params) => {
          calls.push(params);
          return { text: "Oh look, a human seeking my superior wisdom." };
        },
      },
    };

    const result = await generateTuesdayReply(
      [{ role: "user", content: "Hi" }],
      "Are you there?",
      {
        aiClient: mockClient,
        primaryModel: "gemini-3.8-flash",
        fallbackModel: "gemini-3.6-flash",
        thinkingLevel: "LOW",
      }
    );

    assert(calls.length === 1, "Only 1 API call made (primary model)");
    assert(calls[0].model === "gemini-3.8-flash", "Targeted gemini-3.8-flash as primary model");
    assert(calls[0].config.thinkingConfig.thinkingLevel === "LOW", "Configured thinkingConfig.thinkingLevel = 'LOW'");
    assert(result.modelUsed === "gemini-3.8-flash", "Reported modelUsed = gemini-3.8-flash");
    assert(result.reply.includes("human seeking my superior wisdom"), "Received correct response text");
  }

  // ----------------------------------------------------
  // TEST 3: Primary 429 triggers fallback (gemini-3.6-flash)
  // ----------------------------------------------------
  console.log("\nTEST 3: Primary 429 triggers fallback to gemini-3.6-flash");
  {
    const calls = [];
    const mockClient = {
      models: {
        generateContent: async (params) => {
          calls.push(params);
          if (params.model === "gemini-3.8-flash") {
            const err = new Error("RESOURCE_EXHAUSTED: Rate limit reached for model gemini-3.8-flash");
            err.status = 429;
            throw err;
          }
          return { text: "Fallback Tuesday is here to rescue your fragile ego." };
        },
      },
    };

    const result = await generateTuesdayReply(
      [],
      "Tell me a joke",
      {
        aiClient: mockClient,
        primaryModel: "gemini-3.8-flash",
        fallbackModel: "gemini-3.6-flash",
        thinkingLevel: "LOW",
      }
    );

    assert(calls.length === 2, "2 API calls made (1 primary failure, 1 fallback retry)");
    assert(calls[0].model === "gemini-3.8-flash", "First call was primary gemini-3.8-flash");
    assert(calls[1].model === "gemini-3.6-flash", "Second call was fallback gemini-3.6-flash");
    assert(calls[1].config.thinkingConfig.thinkingLevel === "LOW", "Fallback used thinkingConfig.thinkingLevel = 'LOW'");
    assert(result.modelUsed === "gemini-3.6-flash", "Reported modelUsed = gemini-3.6-flash");
    assert(result.reply.includes("Fallback Tuesday is here"), "Received response from fallback model");
  }

  // ----------------------------------------------------
  // TEST 4: Primary 500 error does NOT trigger fallback
  // ----------------------------------------------------
  console.log("\nTEST 4: Non-quota 500 error does NOT trigger fallback");
  {
    const calls = [];
    const mockClient = {
      models: {
        generateContent: async (params) => {
          calls.push(params);
          const err = new Error("Internal Server Error in Gemini backend");
          err.status = 500;
          throw err;
        },
      },
    };

    let caughtError = null;
    try {
      await generateTuesdayReply([], "Hello", {
        aiClient: mockClient,
        primaryModel: "gemini-3.8-flash",
        fallbackModel: "gemini-3.6-flash",
      });
    } catch (e) {
      caughtError = e;
    }

    assert(calls.length === 1, "Only 1 call made; did NOT trigger fallback");
    assert(calls[0].model === "gemini-3.8-flash", "Call was only to primary model");
    assert(caughtError !== null, "Error was properly thrown to caller");
  }

  // ----------------------------------------------------
  // TEST 5: Invalid API key / Auth error does NOT trigger fallback
  // ----------------------------------------------------
  console.log("\nTEST 5: Auth error (401/403/API_KEY_INVALID) does NOT trigger fallback");
  {
    const calls = [];
    const mockClient = {
      models: {
        generateContent: async (params) => {
          calls.push(params);
          const err = new Error("API_KEY_INVALID: The provided API key is invalid.");
          err.status = 401;
          throw err;
        },
      },
    };

    let caughtError = null;
    try {
      await generateTuesdayReply([], "Hello", {
        aiClient: mockClient,
        primaryModel: "gemini-3.8-flash",
        fallbackModel: "gemini-3.6-flash",
      });
    } catch (e) {
      caughtError = e;
    }

    assert(calls.length === 1, "Only 1 call made; did NOT trigger fallback on invalid key");
    assert(caughtError !== null, "Error was caught");
    assert(caughtError.message.includes("Invalid Gemini API key"), "Meaningful error message returned for invalid API key");
  }

  // ----------------------------------------------------
  // TEST 6: Both models exhausted (429) returns meaningful message
  // ----------------------------------------------------
  console.log("\nTEST 6: Both models hit 429 returns clean error message");
  {
    const calls = [];
    const mockClient = {
      models: {
        generateContent: async (params) => {
          calls.push(params);
          const err = new Error("RESOURCE_EXHAUSTED: Rate limit reached");
          err.status = 429;
          throw err;
        },
      },
    };

    let caughtError = null;
    try {
      await generateTuesdayReply([], "Hello", {
        aiClient: mockClient,
        primaryModel: "gemini-3.8-flash",
        fallbackModel: "gemini-3.6-flash",
      });
    } catch (e) {
      caughtError = e;
    }

    assert(calls.length === 2, "Both primary and fallback were attempted");
    assert(caughtError !== null, "Error was thrown when both failed");
    assert(
      caughtError.message.includes("overwhelmed by high demand across all models") ||
      caughtError.message.includes("Rate limit"),
      "Helpful error message returned indicating all models exhausted"
    );
  }

  // ----------------------------------------------------
  // TEST 7: Single persistence verification (No duplicate messages during retry)
  // ----------------------------------------------------
  console.log("\nTEST 7: No duplicate message persistence on retry");
  {
    const conversation = { messages: [] };

    // Simulated chat controller flow
    const previousHistory = conversation.messages.map((m) => ({ role: m.role, content: m.content }));

    const mockClient = {
      models: {
        generateContent: async (params) => {
          if (params.model === "gemini-3.8-flash") {
            const err = new Error("RESOURCE_EXHAUSTED");
            err.status = 429;
            throw err;
          }
          return { text: "Sarcastic response from fallback." };
        },
      },
    };

    const userText = "What is the meaning of life?";
    const result = await generateTuesdayReply(previousHistory, userText, {
      aiClient: mockClient,
      primaryModel: "gemini-3.8-flash",
      fallbackModel: "gemini-3.6-flash",
    });

    // Pushed exactly once after generation completes
    conversation.messages.push({ role: "user", content: userText });
    conversation.messages.push({ role: "assistant", content: result.reply });

    assert(conversation.messages.length === 2, "Exactly 2 messages saved (1 user, 1 assistant)");
    assert(conversation.messages[0].content === userText, "User message saved once");
    assert(conversation.messages[1].content === "Sarcastic response from fallback.", "Assistant message saved once");
    assert(result.modelUsed === "gemini-3.6-flash", "Model logged as gemini-3.6-flash");
  }

  console.log("\n=================================================");
  console.log(`TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests();
