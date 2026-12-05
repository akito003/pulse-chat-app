/**
 * Focused Verification Suite for Clerk Login & Client Trust (`needs_client_trust`)
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  handleSignInOutcome,
  isExpiredSignInError,
  resendClientTrustCode,
  submitClientTrustCode,
} from "../src/lib/clerkLoginFlow.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE: LOGIN & CLIENT TRUST VERIFICATION");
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

  // TEST 1: Ordinary Clerk login (complete)
  console.log("TEST 1: Ordinary Clerk password login completes session");
  {
    let activatedSession = null;
    const outcome = await handleSignInOutcome({
      result: { status: "complete", createdSessionId: "sess_ordinary_1" },
      signIn: {},
      setActive: async ({ session }) => {
        activatedSession = session;
      },
      fallbackEmail: "user@pulse.chat",
    });
    assert(outcome.status === "complete", "Returns complete status");
    assert(activatedSession === "sess_ordinary_1", "Calls setActive with createdSessionId");
  }

  // TEST 2: needs_client_trust triggers prepareSecondFactor with email_code
  console.log("\nTEST 2: needs_client_trust triggers email_code preparation");
  {
    let preparedParams = null;
    let activated = false;
    const outcome = await handleSignInOutcome({
      result: {
        status: "needs_client_trust",
        supportedSecondFactors: [
          {
            strategy: "email_code",
            emailAddressId: "idn_email_123",
            safeIdentifier: "u***@pulse.chat",
          },
        ],
      },
      signIn: {
        prepareSecondFactor: async (params) => {
          preparedParams = params;
        },
      },
      setActive: async () => {
        activated = true;
      },
      fallbackEmail: "user@pulse.chat",
    });

    assert(outcome.status === "needs_email_verification", "Transitions to needs_email_verification");
    assert(preparedParams?.strategy === "email_code", "Calls prepareSecondFactor with strategy='email_code'");
    assert(preparedParams?.emailAddressId === "idn_email_123", "Passes emailAddressId from supportedSecondFactors");
    assert(outcome.safeIdentifier === "u***@pulse.chat", "Preserves masked safeIdentifier for UI prompt");
    assert(!activated, "Does not activate session before code verification");
  }

  // TEST 3: needs_client_trust without email_code factor handled safely
  console.log("\nTEST 3: needs_client_trust without email_code factor");
  {
    let activated = false;
    const outcome = await handleSignInOutcome({
      result: {
        status: "needs_client_trust",
        supportedSecondFactors: [{ strategy: "totp" }],
      },
      signIn: {},
      setActive: async () => {
        activated = true;
      },
    });
    assert(outcome.status === "unsupported_second_factor", "Reports unsupported_second_factor cleanly");
    assert(!activated, "Does not activate session");
  }

  // TEST 4: Submitting valid Client Trust code completes sign-in and activates session
  console.log("\nTEST 4: Valid verification code completes sign-in");
  {
    let attemptParams = null;
    let activatedSession = null;
    const outcome = await submitClientTrustCode({
      code: " 654321 ",
      signIn: {
        attemptSecondFactor: async (params) => {
          attemptParams = params;
          return { status: "complete", createdSessionId: "sess_verified_2" };
        },
      },
      setActive: async ({ session }) => {
        activatedSession = session;
      },
    });
    assert(attemptParams?.strategy === "email_code" && attemptParams?.code === "654321", "Calls attemptSecondFactor with trimmed code");
    assert(outcome.status === "complete", "Returns complete status");
    assert(activatedSession === "sess_verified_2", "Activates verified session");
  }

  // TEST 5: Empty code & invalid code error handling
  console.log("\nTEST 5: Empty code & invalid code error handling");
  {
    let attempted = false;
    const emptyRes = await submitClientTrustCode({
      code: "   ",
      signIn: {
        attemptSecondFactor: async () => {
          attempted = true;
        },
      },
      setActive: async () => {},
    });
    assert(emptyRes.status === "validation_error" && !attempted, "Empty code rejected before calling Clerk");

    let activated = false;
    let caught = null;
    try {
      await submitClientTrustCode({
        code: "000000",
        signIn: {
          attemptSecondFactor: async () => {
            const err = new Error("Incorrect code");
            err.errors = [{ code: "form_code_incorrect", message: "Incorrect code" }];
            throw err;
          },
        },
        setActive: async () => {
          activated = true;
        },
      });
    } catch (e) {
      caught = e;
    }
    assert(Boolean(caught) && !activated, "Invalid code propagates error without activating session");
  }

  // TEST 6: Resend code calls prepareSecondFactor
  console.log("\nTEST 6: Resend code");
  {
    let resentParams = null;
    await resendClientTrustCode({
      signIn: {
        prepareSecondFactor: async (params) => {
          resentParams = params;
        },
      },
      emailAddressId: "idn_email_123",
    });
    assert(
      resentParams?.strategy === "email_code" && resentParams?.emailAddressId === "idn_email_123",
      "Resend calls prepareSecondFactor with email_code and emailAddressId"
    );
  }

  // TEST 7: LoginPage preserves Google OAuth, legacy migration, and cancel flow
  console.log("\nTEST 7: LoginPage preserves Google OAuth, legacy migration & cancel");
  {
    const loginSrc = fs.readFileSync(
      path.resolve(__dirname, "../src/pages/LoginPage.jsx"),
      "utf8"
    );
    assert(loginSrc.includes('strategy: "oauth_google"'), "Google OAuth preserved");
    assert(loginSrc.includes("/auth/migrate-login"), "Legacy migration fallback preserved");
    assert(loginSrc.includes("handleCancelVerification"), "Cancellation handler present");
    assert(loginSrc.includes("handleResendCode"), "Resend handler present");
    assert(loginSrc.includes("isExpiredSignInError"), "Expired sign-in reset handling wired in LoginPage");
    assert(loginSrc.includes("disabled={isLoading || isResending}"), "Cancel and Resend buttons disabled while in-flight");
  }

  // TEST 8: Missing createdSessionId guard & expired sign-in detection
  console.log("\nTEST 8: Session ID guard & expired sign-in error detection");
  {
    let setActiveCalled = false;
    const missingSessOutcome = await handleSignInOutcome({
      result: { status: "complete", createdSessionId: null },
      signIn: {},
      setActive: async () => {
        setActiveCalled = true;
      },
    });
    assert(missingSessOutcome.status === "error" && !setActiveCalled, "Does not call setActive when createdSessionId is missing");

    assert(isExpiredSignInError({ errors: [{ code: "sign_in_expired" }] }), "Detects sign_in_expired");
    assert(isExpiredSignInError({ errors: [{ code: "resource_not_found" }] }), "Detects resource_not_found");
    assert(isExpiredSignInError({ status: 410 }), "Detects HTTP 410");
    assert(!isExpiredSignInError({ errors: [{ code: "form_code_incorrect" }], status: 422 }), "Does not treat wrong OTP code as expired sign-in");
  }

  console.log("\n=================================================");
  console.log(`TOTAL TESTS: ${passed + failed}`);
  console.log(`PASSED:      ${passed}`);
  console.log(`FAILED:      ${failed}`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Test suite error:", err);
  process.exit(1);
});
