import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useSignIn } from "@clerk/react/legacy";
import { axiosInstance } from "../lib/axios.js";
import {
  handleSignInOutcome,
  isExpiredSignInError,
  resendClientTrustCode,
  submitClientTrustCode,
} from "../lib/clerkLoginFlow.js";
import AuthImagePanel from "../components/AuthImagePanel.jsx";
import { Eye, EyeOff, KeyRound, Loader2, Lock, Mail, Zap } from "lucide-react";
import toast from "react-hot-toast";

const GoogleIcon = () => (
  <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
    <path
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
      fill="#4285F4"
    />
    <path
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      fill="#34A853"
    />
    <path
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      fill="#FBBC05"
    />
    <path
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      fill="#EA4335"
    />
  </svg>
);

const LoginPage = () => {
  const [showPassword, setShowPassword] = useState(false);
  const [formData, setFormData] = useState({
    email: "",
    password: "",
  });
  const [pendingVerification, setPendingVerification] = useState(false);
  const [verificationCode, setVerificationCode] = useState("");
  const [verificationTarget, setVerificationTarget] = useState("");
  const [emailAddressId, setEmailAddressId] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const { isLoaded, signIn, setActive } = useSignIn();
  const navigate = useNavigate();

  const applyOutcome = (outcome) => {
    if (outcome.status === "complete") {
      toast.success("Welcome back!");
      navigate("/");
      return;
    }

    if (outcome.status === "needs_email_verification") {
      setEmailAddressId(outcome.emailAddressId);
      setVerificationTarget(outcome.safeIdentifier);
      setVerificationCode("");
      setPendingVerification(true);
      toast.success("Verification code sent to your email!");
      return;
    }

    toast.error(outcome.message || "Unable to complete sign in");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!formData.email.trim() || !formData.password) {
      toast.error("Please fill in all fields");
      return;
    }

    if (!isLoaded) {
      toast.error("Authentication service is loading. Please wait a moment.");
      return;
    }

    setIsLoading(true);
    const normalizedEmail = formData.email.trim().toLowerCase();
    const password = formData.password;

    try {
      const result = await signIn.create({
        identifier: normalizedEmail,
        password,
      });

      const outcome = await handleSignInOutcome({
        result,
        signIn,
        setActive,
        fallbackEmail: normalizedEmail,
      });
      applyOutcome(outcome);
    } catch (err) {
      const clerkErrorCode = err?.errors?.[0]?.code;
      const isMigrationEligible =
        clerkErrorCode === "form_identifier_not_found" ||
        clerkErrorCode === "strategy_for_user_invalid";

      if (isMigrationEligible) {
        try {
          const migrateRes = await axiosInstance.post("/auth/migrate-login", {
            email: normalizedEmail,
            password,
          });
          const ticket = migrateRes.data?.ticket;
          if (!ticket) {
            toast.error("Invalid email or password");
            return;
          }

          const ticketResult = await signIn.create({
            strategy: "ticket",
            ticket,
          });

          const outcome = await handleSignInOutcome({
            result: ticketResult,
            signIn,
            setActive,
            fallbackEmail: normalizedEmail,
          });
          applyOutcome(outcome);
          return;
        } catch (migrateErr) {
          const migrateMessage =
            migrateErr?.response?.data?.message ||
            migrateErr?.errors?.[0]?.longMessage ||
            migrateErr?.errors?.[0]?.message ||
            "Invalid email or password";
          toast.error(migrateMessage);
          return;
        }
      }

      console.error(
        "Clerk sign-in error:",
        err?.errors?.[0]?.code || err?.message
      );
      const message =
        err?.errors?.[0]?.longMessage ||
        err?.errors?.[0]?.message ||
        err?.message ||
        "Invalid email or password";
      toast.error(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCancelVerification = () => {
    setPendingVerification(false);
    setVerificationCode("");
    setVerificationTarget("");
    setEmailAddressId(null);
    setIsResending(false);
  };

  const handleVerifyCode = async (e) => {
    e.preventDefault();
    if (!verificationCode.trim()) {
      toast.error("Please enter the verification code");
      return;
    }

    if (!isLoaded) {
      toast.error("Authentication service is loading. Please wait a moment.");
      return;
    }

    setIsLoading(true);
    try {
      const outcome = await submitClientTrustCode({
        code: verificationCode,
        signIn,
        setActive,
      });

      if (outcome.status === "complete") {
        toast.success("Welcome back!");
        navigate("/");
      } else {
        toast.error(outcome.message || "Verification incomplete");
      }
    } catch (err) {
      console.error(
        "Clerk verification error:",
        err?.errors?.[0]?.code || err?.message
      );
      if (isExpiredSignInError(err)) {
        handleCancelVerification();
        toast.error("Your sign-in attempt expired. Please sign in again.");
        return;
      }
      const message =
        err?.errors?.[0]?.longMessage ||
        err?.errors?.[0]?.message ||
        err?.message ||
        "Invalid verification code";
      toast.error(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleResendCode = async () => {
    if (!isLoaded || isResending || isLoading) return;

    setIsResending(true);
    try {
      await resendClientTrustCode({ signIn, emailAddressId });
      toast.success("Verification code resent!");
    } catch (err) {
      console.error(
        "Clerk resend error:",
        err?.errors?.[0]?.code || err?.message
      );
      if (isExpiredSignInError(err)) {
        handleCancelVerification();
        toast.error("Your sign-in attempt expired. Please sign in again.");
        return;
      }
      const message =
        err?.errors?.[0]?.longMessage ||
        err?.errors?.[0]?.message ||
        err?.message ||
        "Failed to resend verification code";
      toast.error(message);
    } finally {
      setIsResending(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (!isLoaded) {
      toast.error("Authentication service is loading. Please wait a moment.");
      return;
    }

    setIsGoogleLoading(true);
    try {
      await signIn.authenticateWithRedirect({
        strategy: "oauth_google",
        redirectUrl: "/sso-callback",
        redirectUrlComplete: "/",
      });
    } catch (err) {
      console.error("Google sign-in error:", err);
      const message =
        err?.errors?.[0]?.longMessage ||
        err?.errors?.[0]?.message ||
        err?.message ||
        "Google sign-in failed. Please try again.";
      toast.error(message);
      setIsGoogleLoading(false);
    }
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-2 pt-16">
      {/* Left Form */}
      <div className="flex flex-col justify-center items-center p-6 sm:p-12">
        <div className="w-full max-w-md space-y-8">
          {/* Logo */}
          <div className="text-center mb-8">
            <div className="flex flex-col items-center gap-2 group">
              <div className="w-12 h-12 rounded-2xl bg-indigo-600/15 border border-indigo-500/20 flex items-center justify-center group-hover:scale-105 transition-transform">
                <Zap className="w-6 h-6 text-indigo-500 fill-indigo-500/20" />
              </div>
              <h1 className="text-2xl font-bold text-zinc-100 tracking-tight mt-2">
                {pendingVerification ? "Verify Sign-In" : "Welcome back"}
              </h1>
              <p className="text-zinc-400 text-sm">
                {pendingVerification
                  ? `Enter the verification code sent to ${verificationTarget}`
                  : "Sign in to your Pulse account"}
              </p>
            </div>
          </div>

          {pendingVerification ? (
            <form onSubmit={handleVerifyCode} className="space-y-5">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  Verification Code
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                    <KeyRound className="w-4 h-4 text-zinc-500" />
                  </div>
                  <input
                    type="text"
                    className="w-full pl-10 pr-4 py-2.5 bg-zinc-900 border border-zinc-800 rounded-xl text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-indigo-500 transition-colors"
                    placeholder="123456"
                    value={verificationCode}
                    onChange={(e) => setVerificationCode(e.target.value)}
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-sm rounded-xl shadow-lg shadow-indigo-600/20 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-2"
                disabled={isLoading || isResending}
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Verifying...</span>
                  </>
                ) : (
                  "Verify & Sign in"
                )}
              </button>

              <div className="flex items-center justify-between pt-2 text-xs">
                <button
                  type="button"
                  onClick={handleResendCode}
                  disabled={isLoading || isResending}
                  className="text-indigo-400 hover:text-indigo-300 disabled:opacity-50 transition-colors"
                >
                  {isResending ? "Resending..." : "Resend code"}
                </button>
                <button
                  type="button"
                  onClick={handleCancelVerification}
                  disabled={isLoading || isResending}
                  className="text-zinc-400 hover:text-zinc-200 disabled:opacity-50 transition-colors"
                >
                  Back to Sign In
                </button>
              </div>
            </form>
          ) : (
            <>
              {/* Google OAuth Button */}
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={isGoogleLoading || !isLoaded}
                className="w-full py-2.5 px-4 bg-zinc-900 hover:bg-zinc-800 text-zinc-100 font-medium text-sm rounded-xl border border-zinc-800 hover:border-zinc-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-3"
              >
                {isGoogleLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Connecting to Google...</span>
                  </>
                ) : (
                  <>
                    <GoogleIcon />
                    <span>Continue with Google</span>
                  </>
                )}
              </button>

              {/* Divider */}
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-zinc-800" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-zinc-950 px-3 text-zinc-500">or</span>
                </div>
              </div>

              {/* Form */}
              <form onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Email Address
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                      <Mail className="w-4 h-4 text-zinc-500" />
                    </div>
                    <input
                      type="email"
                      className="w-full pl-10 pr-4 py-2.5 bg-zinc-900 border border-zinc-800 rounded-xl text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-indigo-500 transition-colors"
                      placeholder="you@example.com"
                      value={formData.email}
                      onChange={(e) =>
                        setFormData({ ...formData, email: e.target.value })
                      }
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                      <Lock className="w-4 h-4 text-zinc-500" />
                    </div>
                    <input
                      type={showPassword ? "text" : "password"}
                      className="w-full pl-10 pr-10 py-2.5 bg-zinc-900 border border-zinc-800 rounded-xl text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-indigo-500 transition-colors"
                      placeholder="••••••••"
                      value={formData.password}
                      onChange={(e) =>
                        setFormData({ ...formData, password: e.target.value })
                      }
                      required
                    />
                    <button
                      type="button"
                      className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-zinc-500 hover:text-zinc-300"
                      onClick={() => setShowPassword(!showPassword)}
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-sm rounded-xl shadow-lg shadow-indigo-600/20 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-2"
                  disabled={isLoading}
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Signing in...</span>
                    </>
                  ) : (
                    "Sign in"
                  )}
                </button>
              </form>
            </>
          )}

          {/* Footer */}
          <div className="text-center pt-2">
            <p className="text-xs text-zinc-400">
              Don&apos;t have an account?{" "}
              <Link
                to="/signup"
                className="text-indigo-400 hover:text-indigo-300 font-medium transition-colors"
              >
                Create an account
              </Link>
            </p>
          </div>
        </div>
      </div>

      {/* Right Decorative Panel */}
      <AuthImagePanel
        title="Real-time messaging, reimagined."
        subtitle="Experience fluid, instant communication with a sleek, distraction-free interface."
      />
    </div>
  );
};

export default LoginPage;
