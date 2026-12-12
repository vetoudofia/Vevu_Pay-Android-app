import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Loader2,
  ArrowLeft,
  Lock,
  Eye,
  EyeOff,
  Mail,
  ShieldCheck,
  KeyRound,
  Key,
  ShieldAlert,
  Fingerprint,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";
import { callEdgeFunction } from "@/lib/edge-function";
import {
  isBiometricAvailable,
  authenticateWithBiometrics,
  storeBiometricCredential,
  clearBiometricCredential,
  getDeviceId,
  getDeviceName,
  hasStoredBiometricCredential,
} from "@/lib/biometrics";

export const Route = createFileRoute("/_authenticated/security")({
  validateSearch: (search: Record<string, unknown>) => ({
    setupPin:
      search.setupPin === "1" || search.setupPin === true ? "1" : undefined,
  }),
  head: () => ({
    meta: [{ title: "Security Settings — VevuPay" }],
  }),
  component: SecurityPage,
});

type PasswordMode = "change" | "reset";
type PasswordStep = "initial" | "otp";
type PinOperation = "setup" | "change" | "reset";
type PinStep = "initial" | "otp";
type PinOTPPurpose = "pin_change" | "pin_reset";
type SecurityOTPPurpose =
  | "password_change"
  | "password_reset"
  | "pin_change"
  | "pin_reset";

function sanitizeErrorMessage(raw: unknown, fallback: string): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed && trimmed.length <= 180) {
      return trimmed;
    }
  }
  return fallback;
}

async function getEdgeErrorMessage(
  error: any,
  fallback = "Something went wrong. Please try again.",
): Promise<string> {
  if (!error) return fallback;

  const context = error.context;

  if (context instanceof Response) {
    try {
      const response = context.clone();
      const contentType = response.headers.get("content-type") || "";

      if (contentType.includes("application/json")) {
        const body = await response.json();

        if (body?.error) return sanitizeErrorMessage(body.error, fallback);
        if (body?.message) return sanitizeErrorMessage(body.message, fallback);
        if (body?.details) return sanitizeErrorMessage(body.details, fallback);
      } else {
        const responseText = await response.text();

        if (responseText) {
          try {
            const body = JSON.parse(responseText);

            if (body?.error) return sanitizeErrorMessage(body.error, fallback);
            if (body?.message) return sanitizeErrorMessage(body.message, fallback);
          } catch {
            return sanitizeErrorMessage(responseText, fallback);
          }
        }
      }
    } catch {
      // Continue to other error sources.
    }
  }

  if (typeof error.message === "string") {
    try {
      const parsed = JSON.parse(error.message);

      if (parsed?.error) return sanitizeErrorMessage(parsed.error, fallback);
      if (parsed?.message) return sanitizeErrorMessage(parsed.message, fallback);
    } catch {
      // Ordinary text message.
    }

    if (error.message.trim()) {
      return sanitizeErrorMessage(error.message, fallback);
    }
  }

  if (typeof error.error === "string") {
    return sanitizeErrorMessage(error.error, fallback);
  }

  return fallback;
}

async function invokeEdgeFunction(
  functionName: string,
  body: Record<string, any>,
): Promise<any> {
  const { data, error } = await supabase.functions.invoke(functionName, {
    body,
  });

  if (error) {
    const message = await getEdgeErrorMessage(
      error,
      `Unable to complete ${functionName.replace(/-/g, " ")}.`,
    );

    throw new Error(message);
  }

  return data;
}

function requireSuccess(data: any, fallback: string) {
  if (!data || typeof data !== "object") {
    throw new Error(fallback);
  }

  const status = String(data.status || "").toLowerCase();

  if (
    data.success === false ||
    data.status === false ||
    status === "error" ||
    status === "failed"
  ) {
    throw new Error(sanitizeErrorMessage(data.error || data.message, fallback));
  }

  if (
    data.success !== true &&
    status !== "success" &&
    status !== "ok"
  ) {
    throw new Error(sanitizeErrorMessage(data.error || data.message, fallback));
  }

  return data;
}

function SecurityPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { setupPin } = Route.useSearch();

  // PASSWORD STATES

  const [loadingPassword, setLoadingPassword] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [passwordMode, setPasswordMode] = useState<PasswordMode>("change");
  const [passwordStep, setPasswordStep] = useState<PasswordStep>("initial");

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordOtpCode, setPasswordOtpCode] = useState("");

  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [passwordResendSeconds, setPasswordResendSeconds] = useState(0);

  // TRANSACTION PIN STATES

  const [fetchingPin, setFetchingPin] = useState(true);
  const [hasPin, setHasPin] = useState(false);
  const [loadingPin, setLoadingPin] = useState(false);
  const [showChangePin, setShowChangePin] = useState(false);

  const [pinOperation, setPinOperation] = useState<PinOperation>("setup");
  const [pinStep, setPinStep] = useState<PinStep>("initial");

  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pinOtpCode, setPinOtpCode] = useState("");
  const [pinResendSeconds, setPinResendSeconds] = useState(0);

  const [securityLoadError, setSecurityLoadError] = useState("");

  // BIOMETRIC LOGIN STATES

  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [loadingBiometric, setLoadingBiometric] = useState(false);

  // BIOMETRIC RE-AUTH MODAL STATES

  const [reauthModalOpen, setReauthModalOpen] = useState(false);
  const [reauthPassword, setReauthPassword] = useState("");
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [pendingBiometricAction, setPendingBiometricAction] = useState<
    "enable" | "disable" | null
  >(null);
  const [reauthSubmitting, setReauthSubmitting] = useState(false);

  // COUNTDOWN TIMERS

  useEffect(() => {
    if (passwordResendSeconds <= 0) return;

    const timer = window.setInterval(() => {
      setPasswordResendSeconds((value) => Math.max(0, value - 1));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [passwordResendSeconds > 0]);

  useEffect(() => {
    if (pinResendSeconds <= 0) return;

    const timer = window.setInterval(() => {
      setPinResendSeconds((value) => Math.max(0, value - 1));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [pinResendSeconds > 0]);

  const formatCountdown = (seconds: number) => {
    const minutes = Math.floor(seconds / 60);
    const secs = seconds % 60;

    return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  };

  // FETCH SECURITY SETTINGS

  useEffect(() => {
    let cancelled = false;

    const fetchSecuritySettings = async () => {
      if (!user) {
        setFetchingPin(false);
        return;
      }

      setFetchingPin(true);
      setSecurityLoadError("");

      try {
        const pinStatus = await invokeEdgeFunction(
          "get-transaction-pin-status",
          {},
        );

        requireSuccess(
          pinStatus,
          "Unable to retrieve transaction PIN status.",
        );

        if (typeof pinStatus.hasPin !== "boolean") {
          throw new Error("Invalid transaction PIN status response.");
        }

        if (cancelled) return;

        setHasPin(pinStatus.hasPin);
        setPinOperation(pinStatus.hasPin ? "change" : "setup");

        if (!pinStatus.hasPin && setupPin === "1") {
          setShowChangePin(true);
          setPinStep("initial");
        }
      } catch (error: any) {
        if (cancelled) return;

        const message = await getEdgeErrorMessage(
          error,
          "Unable to load your security settings.",
        );

        setSecurityLoadError(message);
        toast.error(message);
      } finally {
        if (!cancelled) {
          setFetchingPin(false);
        }
      }
    };

    void fetchSecuritySettings();

    return () => {
      cancelled = true;
    };
  }, [user?.id, setupPin]);

  // CHECK BIOMETRIC AVAILABILITY
  // Authoritative check: ask the Keychain whether a credential is stored.
  // This survives logout because the credential lives in the Keychain,
  // not in localStorage that clearSupabaseClientStorage wipes.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      const available = await isBiometricAvailable();
      if (cancelled) return;

      setBiometricAvailable(available);

      if (!available) {
        setBiometricEnabled(false);
        return;
      }

      const stored = await hasStoredBiometricCredential();
      if (cancelled) return;
      setBiometricEnabled(stored);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // SHARED OTP VERIFICATION STEP (SETS verified_at ON email_otps)

  const verifyEmailOtp = async (
    emailAddress: string,
    otpCode: string,
    purpose: SecurityOTPPurpose,
  ) => {
    const result = await callEdgeFunction("verify-otp", {
      email: emailAddress.trim().toLowerCase(),
      otpCode: otpCode.trim(),
      purpose,
    });

    return requireSuccess(
      result,
      "The verification code is invalid, expired, or already used.",
    );
  };

  // PASSWORD VALIDATION

  const validateNewPassword = () => {
    if (newPassword.length < 8) {
      toast.error("New password must be at least 8 characters.");
      return false;
    }

    if (newPassword.length > 128) {
      toast.error("New password is too long.");
      return false;
    }

    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match.");
      return false;
    }

    if (
      passwordMode === "change" &&
      currentPassword === newPassword
    ) {
      toast.error(
        "New password must be different from your current password.",
      );
      return false;
    }

    return true;
  };

  // SEND PASSWORD OTP

  const sendPasswordOTP = async () => {
    if (!user?.email) {
      toast.error("Unable to identify your registered email.");
      return;
    }

    if (loadingPassword || passwordResendSeconds > 0) return;

    if (!validateNewPassword()) return;

    if (passwordMode === "change" && !currentPassword) {
      toast.error("Please enter your current password.");
      return;
    }

    setLoadingPassword(true);

    try {
      const purpose =
        passwordMode === "change"
          ? "password_change"
          : "password_reset";

      const data = await invokeEdgeFunction("send-otp", {
        purpose,
        ...(passwordMode === "reset" ? { email: user.email } : {}),
      });

      requireSuccess(data, "Could not send verification code.");

      setPasswordStep("otp");
      setPasswordOtpCode("");
      setPasswordResendSeconds(60);

      toast.success(
        sanitizeErrorMessage(
          data.message,
          passwordMode === "change"
            ? "Password change verification code sent."
            : "Password reset verification code sent.",
        ),
      );
    } catch (error: any) {
      const message = await getEdgeErrorMessage(
        error,
        "Failed to send verification code.",
      );

      toast.error(message);
    } finally {
      setLoadingPassword(false);
    }
  };

  // CHANGE OR RESET PASSWORD WITH OTP

  const handleVerifyAndChangePassword = async (
    e: React.FormEvent,
  ) => {
    e.preventDefault();

    const trimmedCode = passwordOtpCode.trim();

    if (!/^\d{6}$/.test(trimmedCode)) {
      toast.error("Enter the six-digit verification code.");
      return;
    }

    if (!validateNewPassword()) return;
    if (loadingPassword) return;

    if (!user?.email) {
      toast.error("Unable to identify your registered account.");
      return;
    }

    setLoadingPassword(true);

    try {
      const normalizedEmail = user.email.trim().toLowerCase();
      const purpose =
        passwordMode === "change"
          ? "password_change"
          : "password_reset";

      await verifyEmailOtp(normalizedEmail, trimmedCode, purpose);

      if (passwordMode === "change") {
        const changeData = await invokeEdgeFunction(
          "secure-password-change",
          {
            email: normalizedEmail,
            currentPassword,
            newPassword,
            otpCode: trimmedCode,
          },
        );

        requireSuccess(changeData, "Password change failed.");

        toast.success(
          sanitizeErrorMessage(
            changeData.message,
            "Password changed successfully!",
          ),
        );

        if (changeData.securityWarning) {
          toast.warning(
            sanitizeErrorMessage(
              changeData.securityWarning,
              "Please sign in again on other devices.",
            ),
          );
        }
      } else {
        const resetData = await invokeEdgeFunction(
          "reset-password-with-otp",
          {
            email: normalizedEmail,
            otpCode: trimmedCode,
            newPassword,
          },
        );

        requireSuccess(resetData, "Password reset failed.");

        toast.success(
          sanitizeErrorMessage(
            resetData.message,
            "Your password has been reset successfully!",
          ),
        );

        if (resetData.securityWarning) {
          toast.warning(
            sanitizeErrorMessage(
              resetData.securityWarning,
              "Please sign in again on other devices.",
            ),
          );
        }
      }

      resetPasswordChange();
    } catch (error: any) {
      const message = await getEdgeErrorMessage(
        error,
        "Failed to update password.",
      );

      setPasswordOtpCode("");
      toast.error(message);
    } finally {
      setLoadingPassword(false);
    }
  };

  const resetPasswordChange = () => {
    setShowChangePassword(false);
    setPasswordMode("change");
    setPasswordStep("initial");

    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPasswordOtpCode("");

    setShowCurrentPw(false);
    setShowNewPw(false);
    setShowConfirmPw(false);

    setPasswordResendSeconds(0);
  };

  const handleForgotPassword = () => {
    setPasswordMode("reset");
    setPasswordStep("initial");

    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPasswordOtpCode("");

    setShowCurrentPw(false);
    setShowNewPw(false);
    setShowConfirmPw(false);

    setPasswordResendSeconds(0);
  };

  const handleReturnToChangePassword = () => {
    setPasswordMode("change");
    setPasswordStep("initial");

    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPasswordOtpCode("");

    setPasswordResendSeconds(0);
  };

  // TRANSACTION PIN VALIDATION & SAVE

  const validateNewPin = () => {
    if (!/^\d{6}$/.test(newPin)) {
      toast.error("New PIN must contain exactly 6 digits.");
      return false;
    }

    if (newPin !== confirmPin) {
      toast.error("PINs do not match.");
      return false;
    }

    if (pinOperation === "change") {
      if (!/^\d{6}$/.test(currentPin)) {
        toast.error("Enter your current six-digit PIN.");
        return false;
      }

      if (currentPin === newPin) {
        toast.error("Your new PIN must be different.");
        return false;
      }
    }

    return true;
  };

  const verifyCurrentPin = async () => {
    if (!/^\d{6}$/.test(currentPin)) {
      throw new Error(
        "Enter your current six-digit transaction PIN.",
      );
    }

    const result = await callEdgeFunction("set-transaction-pin", {
      operation: "verify_current",
      current_pin: currentPin,
    });

    return requireSuccess(
      result,
      "Incorrect current transaction PIN.",
    );
  };

  const saveTransactionPin = async (
    verifiedOtpCode?: string,
  ) => {
    const requestBody: {
      operation: PinOperation;
      new_pin: string;
      current_pin?: string;
      otpCode?: string;
    } = {
      operation: pinOperation,
      new_pin: newPin,
    };

    if (pinOperation === "change") {
      requestBody.current_pin = currentPin;
    }

    if (verifiedOtpCode) {
      requestBody.otpCode = verifiedOtpCode;
    }

    const result = await callEdgeFunction(
      "set-transaction-pin",
      requestBody,
    );

    return requireSuccess(result, "Failed to save transaction PIN.");
  };

  const sendPinOTP = async () => {
    if (!user) {
      toast.error("Please sign in again.");
      return;
    }

    if (loadingPin || pinResendSeconds > 0) return;
    if (!validateNewPin()) return;

    setLoadingPin(true);

    try {
      if (pinOperation === "change") {
        await verifyCurrentPin();
      }

      const purpose: PinOTPPurpose =
        pinOperation === "reset" ? "pin_reset" : "pin_change";

      const result = await callEdgeFunction("send-otp", {
        purpose,
      });

      requireSuccess(result, "Unable to send verification code.");

      setPinStep("otp");
      setPinOtpCode("");
      setPinResendSeconds(60);

      toast.success(
        sanitizeErrorMessage(
          result.message,
          "Verification code sent to your registered email.",
        ),
      );
    } catch (error: any) {
      const message = await getEdgeErrorMessage(
        error,
        "Could not send verification code.",
      );

      toast.error(message);
    } finally {
      setLoadingPin(false);
    }
  };

  const handlePinContinue = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!user) {
      toast.error("Please sign in again.");
      return;
    }

    if (pinOperation === "setup") {
      if (loadingPin) return;
      if (!validateNewPin()) return;

      setLoadingPin(true);

      try {
        const data = await saveTransactionPin();

        toast.success(
          sanitizeErrorMessage(
            data.message,
            "Transaction PIN created successfully.",
          ),
        );

        setHasPin(true);
        setPinOperation("change");
        setShowChangePin(false);
        setPinStep("initial");
        setCurrentPin("");
        setNewPin("");
        setConfirmPin("");
        setPinOtpCode("");
        setPinResendSeconds(0);
      } catch (error: any) {
        const message = await getEdgeErrorMessage(
          error,
          "Unable to create transaction PIN.",
        );

        setNewPin("");
        setConfirmPin("");
        toast.error(message);
      } finally {
        setLoadingPin(false);
      }

      return;
    }

    await sendPinOTP();
  };

  const handleVerifyAndSavePin = async (
    e: React.FormEvent,
  ) => {
    e.preventDefault();

    const trimmedCode = pinOtpCode.trim();

    if (!/^\d{6}$/.test(trimmedCode)) {
      toast.error("Enter the six-digit verification code.");
      return;
    }

    if (loadingPin) return;

    if (!user?.email) {
      toast.error(
        "Your account email could not be found. Please sign in again.",
      );
      return;
    }

    setLoadingPin(true);

    try {
      const operationBeingSaved = pinOperation;
      const purpose: PinOTPPurpose =
        operationBeingSaved === "reset" ? "pin_reset" : "pin_change";

      await verifyEmailOtp(user.email, trimmedCode, purpose);

      const data = await saveTransactionPin(trimmedCode);

      toast.success(
        sanitizeErrorMessage(
          data.message,
          operationBeingSaved === "reset"
            ? "Transaction PIN reset successfully."
            : "Transaction PIN changed successfully.",
        ),
      );

      setHasPin(true);
      setPinOperation("change");

      setShowChangePin(false);
      setPinStep("initial");

      setCurrentPin("");
      setNewPin("");
      setConfirmPin("");
      setPinOtpCode("");
      setPinResendSeconds(0);
    } catch (error: any) {
      const message = await getEdgeErrorMessage(
        error,
        "Unable to save transaction PIN.",
      );

      setPinOtpCode("");
      toast.error(message);
    } finally {
      setLoadingPin(false);
    }
  };

  const handleForgotPin = () => {
    setPinOperation("reset");

    setCurrentPin("");
    setNewPin("");
    setConfirmPin("");
    setPinOtpCode("");

    setPinStep("initial");
    setPinResendSeconds(0);
  };

  const resetPinChange = () => {
    setShowChangePin(false);

    setPinOperation(hasPin ? "change" : "setup");
    setPinStep("initial");

    setCurrentPin("");
    setNewPin("");
    setConfirmPin("");
    setPinOtpCode("");
    setPinResendSeconds(0);
  };

  // BIOMETRIC LOGIN HANDLERS

  const openReauthModal = (action: "enable" | "disable") => {
    setPendingBiometricAction(action);
    setReauthPassword("");
    setReauthError(null);
    setReauthModalOpen(true);
  };

  const closeReauthModal = () => {
    if (reauthSubmitting) return;
    setReauthModalOpen(false);
    setReauthPassword("");
    setReauthError(null);
    setPendingBiometricAction(null);
  };

  const handleEnableBiometricLogin = async () => {
    if (loadingBiometric) return;
    setLoadingBiometric(true);

    try {
      await authenticateWithBiometrics(
        "Confirm it's you to enable biometric login",
      );
      openReauthModal("enable");
    } catch (err: any) {
      const msg = err?.message || "Could not verify your identity.";
      if (!/cancel/i.test(msg)) toast.error(msg);
    } finally {
      setLoadingBiometric(false);
    }
  };

  const handleDisableBiometricLogin = () => {
    if (loadingBiometric) return;
    openReauthModal("disable");
  };

  const handleConfirmBiometricChange = async (
    e?: React.FormEvent,
  ) => {
    e?.preventDefault();

    if (!pendingBiometricAction) return;
    if (!reauthPassword) {
      setReauthError("Please enter your password.");
      return;
    }
    if (!user?.email) {
      setReauthError("Unable to identify your account email.");
      return;
    }
    if (reauthSubmitting || loadingBiometric) return;

    setReauthSubmitting(true);
    setReauthError(null);

    try {
      // Fresh password re-auth: produces a new JWT with last_sign_in_at = now,
      // which the register-biometric-login edge function checks (60s window).
      const { error: reauthErr } = await supabase.auth.signInWithPassword({
        email: user.email,
        password: reauthPassword,
      });

      if (reauthErr) {
        throw new Error("Incorrect password. Please try again.");
      }

      const deviceId = getDeviceId();
      const deviceName = getDeviceName();

      const { data, error } = await supabase.functions.invoke(
        "register-biometric-login",
        {
          body: {
            action:
              pendingBiometricAction === "disable" ? "disable" : "register",
            device_id: deviceId,
            device_name: deviceName,
          },
        },
      );

      if (error || !data?.success) {
        throw new Error(
          data?.error || "Could not update biometric settings.",
        );
      }

      if (pendingBiometricAction === "enable") {
        if (!data.credential_token) {
          throw new Error("Server did not return a credential token.");
        }
        await storeBiometricCredential(deviceId, data.credential_token);
        setBiometricEnabled(true);
        toast.success("Biometric login enabled for this device.");
      } else {
        await clearBiometricCredential();
        setBiometricEnabled(false);
        toast.success("Biometric login disabled for this device.");
      }

      setReauthModalOpen(false);
      setReauthPassword("");
      setPendingBiometricAction(null);
    } catch (err: any) {
      setReauthError(
        err?.message || "Could not update biometric settings.",
      );
    } finally {
      setReauthSubmitting(false);
    }
  };

  // PAGE UI

  return (
    <>
      <button
        type="button"
        onClick={() => navigate({ to: "/settings" })}
        className="mb-6 flex items-center gap-2 text-sm text-muted-foreground transition hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Settings
      </button>

      <h1 className="mb-6 text-2xl font-bold">
        🔒 Security Settings
      </h1>

      {securityLoadError && (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 p-4"
        >
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />

            <div className="flex-1">
              <p className="text-sm font-semibold">
                Security settings could not be loaded.
              </p>

              <p className="mt-1 text-sm text-muted-foreground">
                {securityLoadError}
              </p>

              <button
                type="button"
                onClick={() => window.location.reload()}
                className="mt-3 text-sm font-semibold text-primary hover:underline"
              >
                Try again
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PASSWORD SECTION */}

      <div className="surface mb-4 p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Lock className="h-5 w-5 text-red-500" />

            <div>
              <h2 className="text-lg font-semibold">
                Change Password
              </h2>

              <p className="text-sm text-muted-foreground">
                Update your account password securely
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              if (showChangePassword) {
                resetPasswordChange();
              } else {
                setShowChangePassword(true);
              }
            }}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
          >
            {showChangePassword ? "Cancel" : "Change"}
          </button>
        </div>

        {showChangePassword && (
          <div className="mt-5 space-y-4">
            {passwordStep === "initial" ? (
              <>
                {passwordMode === "change" && (
                  <div className="relative">
                    <input
                      type={showCurrentPw ? "text" : "password"}
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="Current password"
                      className="input-field pr-10"
                      autoComplete="current-password"
                    />

                    <button
                      type="button"
                      onClick={() => setShowCurrentPw(!showCurrentPw)}
                      aria-label={
                        showCurrentPw
                          ? "Hide current password"
                          : "Show current password"
                      }
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                    >
                      {showCurrentPw ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                )}

                <div className="relative">
                  <input
                    type={showNewPw ? "text" : "password"}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="New password (minimum 8 characters)"
                    className="input-field pr-10"
                    autoComplete="new-password"
                  />

                  <button
                    type="button"
                    onClick={() => setShowNewPw(!showNewPw)}
                    aria-label={
                      showNewPw ? "Hide new password" : "Show new password"
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                  >
                    {showNewPw ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>

                <div className="relative">
                  <input
                    type={showConfirmPw ? "text" : "password"}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Confirm new password"
                    className="input-field pr-10"
                    autoComplete="new-password"
                  />

                  <button
                    type="button"
                    onClick={() => setShowConfirmPw(!showConfirmPw)}
                    aria-label={
                      showConfirmPw
                        ? "Hide confirm password"
                        : "Show confirm password"
                    }
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                  >
                    {showConfirmPw ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>

                <div className="rounded-lg border border-primary/20 bg-primary/10 p-3">
                  <div className="flex items-start gap-2">
                    <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" />

                    <p className="text-xs text-muted-foreground">
                      {passwordMode === "change"
                        ? "We'll send an email verification code and verify your current password before changing your password."
                        : "We'll send a password reset code to your registered email. You won't need your current password."}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 pt-2">
                  <button
                    type="button"
                    onClick={sendPasswordOTP}
                    disabled={loadingPassword}
                    className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    {loadingPassword && (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    )}

                    {loadingPassword
                      ? "Processing..."
                      : passwordMode === "change"
                        ? "Verify & Continue"
                        : "Send Reset Code"}
                  </button>

                  <button
                    type="button"
                    onClick={resetPasswordChange}
                    disabled={loadingPassword}
                    className="rounded-lg bg-secondary px-4 py-2 text-sm font-medium text-secondary-foreground hover:opacity-90"
                  >
                    Cancel
                  </button>
                </div>

                {passwordMode === "change" ? (
                  <button
                    type="button"
                    onClick={handleForgotPassword}
                    disabled={loadingPassword}
                    className="w-full pt-2 text-sm font-semibold text-primary hover:underline disabled:opacity-50"
                  >
                    Forgot Password?
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleReturnToChangePassword}
                    disabled={loadingPassword}
                    className="w-full pt-2 text-sm font-semibold text-muted-foreground hover:text-foreground"
                  >
                    I remember my current password
                  </button>
                )}
              </>
            ) : (
              <>
                <div className="rounded-lg border border-primary/20 bg-primary/10 p-4">
                  <div className="mb-2 flex items-center gap-2">
                    {passwordMode === "reset" ? (
                      <KeyRound className="h-5 w-5 text-primary" />
                    ) : (
                      <Mail className="h-5 w-5 text-primary" />
                    )}

                    <p className="text-sm font-medium">
                      {passwordMode === "reset"
                        ? "Reset your password"
                        : "Verify your email address"}
                    </p>
                  </div>

                  <p className="text-xs text-muted-foreground">
                    Enter the six-digit code sent to your registered email
                    address.
                  </p>
                </div>

                <div className="space-y-1.5 rounded-xl border border-primary/20 bg-primary/5 p-3.5 text-center">
                  <p className="text-xs font-semibold text-foreground">
                    Didn't see it?{" "}
                    <span className="font-bold text-primary">
                      Check your Spam folder.
                    </span>
                  </p>

                  <div className="text-xs text-muted-foreground">
                    {passwordResendSeconds > 0 ? (
                      <span>
                        Resend available in{" "}
                        <strong className="font-mono text-foreground">
                          {formatCountdown(passwordResendSeconds)}
                        </strong>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={sendPasswordOTP}
                        disabled={loadingPassword}
                        className="font-semibold text-primary hover:underline disabled:opacity-50"
                      >
                        Resend code
                      </button>
                    )}
                  </div>
                </div>

                <form
                  onSubmit={handleVerifyAndChangePassword}
                  className="space-y-4"
                >
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={passwordOtpCode}
                    onChange={(e) =>
                      setPasswordOtpCode(
                        e.target.value.replace(/\D/g, "").slice(0, 6),
                      )
                    }
                    placeholder="000000"
                    maxLength={6}
                    className="input-field text-center font-mono text-2xl tracking-[0.7em]"
                    required
                    autoFocus
                  />

                  <button
                    type="submit"
                    disabled={
                      loadingPassword || passwordOtpCode.length !== 6
                    }
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    {loadingPassword && (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    )}

                    {loadingPassword
                      ? "Verifying..."
                      : "Verify & Save"}
                  </button>
                </form>
              </>
            )}
          </div>
        )}
      </div>

      {/* TRANSACTION PIN SECTION */}

      <div className="surface mb-4 p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Key className="h-5 w-5 text-primary" />

            <div>
              <h2 className="text-lg font-semibold">
                Transaction PIN
              </h2>

              <p className="text-sm text-muted-foreground">
                {fetchingPin
                  ? "Loading PIN status..."
                  : hasPin
                    ? "Manage your 6-digit transaction authorization PIN"
                    : "Set up a 6-digit PIN"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              if (showChangePin) {
                resetPinChange();
              } else {
                setShowChangePin(true);
                setPinOperation(hasPin ? "change" : "setup");
                setPinStep("initial");
              }
            }}
            disabled={fetchingPin}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {showChangePin
              ? "Cancel"
              : hasPin
                ? "Change"
                : "Set PIN"}
          </button>
        </div>

        {showChangePin && (
          <div className="mt-5 space-y-4 border-t border-border pt-4">
            {fetchingPin ? (
              <div className="flex justify-center py-4">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : pinStep === "initial" ? (
              <form
                onSubmit={handlePinContinue}
                className="space-y-4"
              >
                {pinOperation === "change" && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                      Current PIN
                    </label>

                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      value={currentPin}
                      onChange={(e) =>
                        setCurrentPin(
                          e.target.value.replace(/\D/g, "").slice(0, 6),
                        )
                      }
                      className="input-field text-center font-mono text-2xl tracking-[0.5em]"
                      placeholder="••••••"
                      required
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                    New PIN
                  </label>

                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={newPin}
                    onChange={(e) =>
                      setNewPin(
                        e.target.value.replace(/\D/g, "").slice(0, 6),
                      )
                    }
                    className="input-field text-center font-mono text-2xl tracking-[0.5em]"
                    placeholder="••••••"
                    required
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                    Confirm PIN
                  </label>

                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={confirmPin}
                    onChange={(e) =>
                      setConfirmPin(
                        e.target.value.replace(/\D/g, "").slice(0, 6),
                      )
                    }
                    className="input-field text-center font-mono text-2xl tracking-[0.5em]"
                    placeholder="••••••"
                    required
                  />
                </div>

                <div className="rounded-lg border border-primary/20 bg-primary/10 p-3">
                  <div className="flex items-start gap-2">
                    <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" />

                    <p className="text-xs text-muted-foreground">
                      {pinOperation === "setup"
                        ? "Create your 6-digit transaction PIN now. No email verification code is required for initial PIN setup."
                        : pinOperation === "reset"
                          ? "We'll send a verification code to your registered email before resetting your transaction PIN."
                          : "Your current PIN will be verified first. We'll then send an email verification code before changing your transaction PIN."}
                    </p>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loadingPin}
                  className="btn-primary flex w-full items-center justify-center py-3 disabled:opacity-50"
                >
                  {loadingPin && (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  )}

                  {loadingPin
                    ? pinOperation === "setup"
                      ? "Creating PIN..."
                      : "Sending verification code..."
                    : pinOperation === "setup"
                      ? "Create PIN"
                      : pinOperation === "reset"
                        ? "Send Reset Code"
                        : "Verify & Continue"}
                </button>

                {pinOperation === "change" && hasPin && (
                  <button
                    type="button"
                    onClick={handleForgotPin}
                    disabled={loadingPin}
                    className="w-full text-sm font-semibold text-primary hover:underline"
                  >
                    Forgot PIN?
                  </button>
                )}
              </form>
            ) : (
              <form
                onSubmit={handleVerifyAndSavePin}
                className="space-y-4"
              >
                <div>
                  <h3 className="mb-1 text-lg font-bold">
                    Verify your email
                  </h3>

                  <p className="text-xs text-muted-foreground">
                    {pinOperation === "reset"
                      ? "Enter the six-digit code sent to your registered email to reset your transaction PIN."
                      : "Enter the six-digit code sent to your registered email to change your transaction PIN."}
                  </p>
                </div>

                <div className="space-y-1.5 rounded-xl border border-primary/20 bg-primary/5 p-3.5 text-center">
                  <p className="text-xs font-semibold text-foreground">
                    Didn't see it?{" "}
                    <span className="font-bold text-primary">
                      Check your Spam folder.
                    </span>
                  </p>

                  <div className="text-xs text-muted-foreground">
                    {pinResendSeconds > 0 ? (
                      <span>
                        Resend available in{" "}
                        <strong className="font-mono text-foreground">
                          {formatCountdown(pinResendSeconds)}
                        </strong>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={sendPinOTP}
                        disabled={loadingPin}
                        className="font-semibold text-primary hover:underline disabled:opacity-50"
                      >
                        Resend code
                      </button>
                    )}
                  </div>
                </div>

                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={pinOtpCode}
                  onChange={(e) =>
                    setPinOtpCode(
                      e.target.value.replace(/\D/g, "").slice(0, 6),
                    )
                  }
                  className="input-field text-center font-mono text-2xl tracking-[0.7em]"
                  placeholder="000000"
                  required
                  autoFocus
                />

                <button
                  type="submit"
                  disabled={loadingPin || pinOtpCode.length !== 6}
                  className="btn-primary flex w-full items-center justify-center py-3 disabled:opacity-50"
                >
                  {loadingPin && (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  )}

                  {loadingPin
                    ? "Verifying..."
                    : pinOperation === "reset"
                      ? "Verify & Reset PIN"
                      : "Verify & Change PIN"}
                </button>
              </form>
            )}
          </div>
        )}
      </div>

      {/* BIOMETRIC LOGIN SECTION */}

      <div className="surface mb-4 p-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Fingerprint className="h-5 w-5 text-primary" />

            <div>
              <h2 className="text-lg font-semibold">Biometric Login</h2>
              <p className="text-sm text-muted-foreground">
                {!biometricAvailable
                  ? "Not available on this device"
                  : biometricEnabled
                    ? "Enabled — sign in with Face ID / fingerprint"
                    : "Sign in faster without typing your password"}
              </p>
            </div>
          </div>

          {biometricAvailable && (
            <button
              type="button"
              onClick={
                biometricEnabled
                  ? handleDisableBiometricLogin
                  : handleEnableBiometricLogin
              }
              disabled={loadingBiometric}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition disabled:opacity-50 ${
                biometricEnabled
                  ? "bg-secondary text-foreground hover:bg-secondary/80"
                  : "bg-primary text-primary-foreground hover:opacity-90"
              }`}
            >
              {loadingBiometric
                ? "Please wait..."
                : biometricEnabled
                  ? "Disable"
                  : "Enable"}
            </button>
          )}
        </div>

        {!biometricAvailable && (
          <p className="mt-3 text-xs text-muted-foreground">
            Biometric login requires a device with Face ID, Touch ID, or fingerprint support running in the VevuPay mobile app.
          </p>
        )}

        {biometricAvailable && (
          <p className="mt-3 text-xs text-muted-foreground">
            For your security, we'll ask you to re-enter your password each time you enable or disable biometric login.
          </p>
        )}
      </div>

      {/* BIOMETRIC RE-AUTH MODAL */}

      {reauthModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm your identity"
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={closeReauthModal}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
              <ShieldCheck className="h-6 w-6" />
            </div>

            <h3 className="text-center text-lg font-bold text-foreground">
              Confirm your identity
            </h3>

            <p className="mt-1.5 text-center text-sm text-muted-foreground">
              {pendingBiometricAction === "enable"
                ? "Enter your password to enable biometric login on this device."
                : "Enter your password to disable biometric login on this device."}
            </p>

            <form
              onSubmit={handleConfirmBiometricChange}
              className="mt-5 space-y-3"
            >
              <div className="relative">
                <input
                  type="password"
                  autoFocus
                  autoComplete="current-password"
                  value={reauthPassword}
                  onChange={(e) => {
                    setReauthPassword(e.target.value);
                    setReauthError(null);
                  }}
                  placeholder="Current password"
                  className="input-field pr-10"
                  disabled={reauthSubmitting}
                />

                <Lock className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              </div>

              {reauthError && (
                <div
                  role="alert"
                  className="rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive"
                >
                  {reauthError}
                </div>
              )}

              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  onClick={closeReauthModal}
                  disabled={reauthSubmitting}
                  className="flex-1 rounded-xl bg-secondary py-3 text-sm font-semibold text-foreground hover:bg-secondary/80 disabled:opacity-50"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={reauthSubmitting || !reauthPassword}
                  className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-bold text-primary-foreground shadow-md hover:opacity-95 disabled:opacity-50"
                >
                  {reauthSubmitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Verifying...
                    </>
                  ) : (
                    "Confirm"
                  )}
                </button>
              </div>
            </form>

            <p className="mt-4 text-center text-[11px] text-muted-foreground">
              This extra step protects your account if your device is ever
              left unlocked or your session is compromised.
            </p>
          </div>
        </div>
      )}
    </>
  );
}
