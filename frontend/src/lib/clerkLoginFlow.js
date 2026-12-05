/**
 * Orchestrates Clerk sign-in, legacy bcrypt migration fallback,
 * and Clerk Client Trust / Second Factor email_code verification
 * using @clerk/react/legacy SignInResource APIs.
 */

const EXPIRED_SIGN_IN_CODES = new Set([
  "resource_not_found",
  "sign_in_expired",
  "client_state_invalid",
]);

export function isExpiredSignInError(err) {
  const code = err?.errors?.[0]?.code;
  if (code && EXPIRED_SIGN_IN_CODES.has(code)) {
    return true;
  }
  const status = err?.status;
  return status === 404 || status === 410;
}

export async function handleSignInOutcome({
  result,
  signIn,
  setActive,
  fallbackEmail = "",
}) {
  if (!result) {
    return { status: "error", message: "Sign in failed. Please try again." };
  }

  if (result.status === "complete") {
    if (!result.createdSessionId) {
      return {
        status: "error",
        message: "Sign in completed without an active session. Please try again.",
      };
    }
    await setActive({ session: result.createdSessionId });
    return { status: "complete" };
  }

  if (
    result.status === "needs_client_trust" ||
    result.status === "needs_second_factor"
  ) {
    const factors =
      result.supportedSecondFactors || signIn.supportedSecondFactors || [];
    const emailCodeFactor = factors.find((f) => f.strategy === "email_code");

    if (!emailCodeFactor) {
      return {
        status: "unsupported_second_factor",
        message:
          "Additional verification is required, but email code verification is not available for this account.",
      };
    }

    await signIn.prepareSecondFactor({
      strategy: "email_code",
      ...(emailCodeFactor.emailAddressId
        ? { emailAddressId: emailCodeFactor.emailAddressId }
        : {}),
    });

    return {
      status: "needs_email_verification",
      emailAddressId: emailCodeFactor.emailAddressId || null,
      safeIdentifier: emailCodeFactor.safeIdentifier || fallbackEmail,
    };
  }

  return {
    status: "incomplete",
    message: `Sign in status: ${result.status}`,
  };
}

export async function submitClientTrustCode({
  code,
  signIn,
  setActive,
}) {
  const trimmedCode = typeof code === "string" ? code.trim() : "";
  if (!trimmedCode) {
    return { status: "validation_error", message: "Please enter the verification code" };
  }

  const verifyResult = await signIn.attemptSecondFactor({
    strategy: "email_code",
    code: trimmedCode,
  });

  if (verifyResult.status === "complete") {
    if (!verifyResult.createdSessionId) {
      return {
        status: "error",
        message: "Verification completed without an active session. Please sign in again.",
      };
    }
    await setActive({ session: verifyResult.createdSessionId });
    return { status: "complete" };
  }

  return {
    status: "incomplete",
    message: `Verification status: ${verifyResult.status}`,
  };
}

export async function resendClientTrustCode({
  signIn,
  emailAddressId,
}) {
  await signIn.prepareSecondFactor({
    strategy: "email_code",
    ...(emailAddressId ? { emailAddressId } : {}),
  });
}
