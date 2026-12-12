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
  getDeviceId,
  enrollTransactionBiometricKey,
  signTransactionMessage,
  hasTransactionBiometricKey,
} from "@/lib/device-biometrics";
import {
  hasStoredBiometricCredential,
  storeBiometricCredential,
  clearBiometricCredential,
  getDeviceName,
  authenticateWithBiometrics,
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
type PinFieldKey = "current" | "new" | "confirm";
type PinOTPPurpose = "pin_change" | "pin_reset";
type SecurityOTPPurpose =
  | "password_change"
  | "password_reset"
  | "pin_change"
  | "pin_reset"
  | "biometric_settings_change";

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

function PinDots({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex justify-center gap-2" aria-label={label}>
      {[...Array(6)].map((_, i) => (
        <div
          key={i}
          className={`flex h-11 w-9 items-center justify-center rounded-xl border-2 text-lg font-bold transition-all duration-150 ${
            value.length === i
              ? "border-primary bg-primary/5 shadow-[0_0_0_3px_hsl(var(--primary)/0.12)]"
              : value.length > i
                ? "border-primary/50 bg-primary/10 text-primary"
                : "border-border bg-secondary text-foreground"
          }`}
        >
          {value.length > i ? "•" : ""}
        </div>
      ))}
    </div>
  );
}

function PinKeypad({
  disabled,
  value,
  onChange,
  label,
}: {
  disabled: boolean;
  value: string;
  onChange: (next: string) => void;
  label: string;
}) {
  return (
    <div
      className="mx-auto mt-2.5 grid max-w-[260px] grid-cols-3 gap-1.5 select-none"
      role="group"
      aria-label={label}
    >
      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => (
        <button
          key={digit}
          type="button"
          disabled={disabled || value.length >= 6}
          onClick={() => onChange(value.length < 6 ? `${value}${digit}` : value)}
          className="h-10 rounded-xl border border-border bg-secondary/80 text-base font-bold text-foreground transition hover:bg-secondary active:scale-[0.98] disabled:opacity-50"
        >
          {digit}
        </button>
      ))}

      <button
        type="button"
        disabled={disabled || value.length === 0}
        onClick={() => onChange("")}
        className="h-10 rounded-xl border border-border bg-secondary/40 text-xs font-semibold text-muted-foreground transition hover:bg-secondary hover:text-foreground active:scale-[0.98] disabled:opacity-40"
      >
        Clear
      </button>

      <button
        type="button"
        disabled={disabled || value.length >= 6}
        onClick={() => onChange(value.length < 6 ? `${value}0` : value)}
        className="h-10 rounded-xl border border-border bg-secondary/80 text-base font-bold text-foreground transition hover:bg-secondary active:scale-[0.98] disabled:opacity-50"
      >
        0
      </button>

      <button
        type="button"
        disabled={disabled || value.length === 0}
        aria-label={`Delete digit from ${label}`}
        onClick={() => onChange(value.slice(0, -1))}
        className="h-10 rounded-xl border border-border bg-secondary/40 text-xs font-semibold text-foreground transition hover:bg-secondary active:scale-[0.98] disabled:opacity-40"
      >
        ⌫
      </button>
    </div>
  );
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
  const [activePinField, setActivePinField] = useState<PinFieldKey>("new");

  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [pinOtpCode, setPinOtpCode] = useState("");
  const [pinResendSeconds, setPinResendSeconds] = useState(0);

  const [securityLoadError, setSecurityLoadError] = useState("");

  // TRANSACTION BIOMETRICS STATES

  const [bioFetching, setBioFetching] = useState(true);
  const [bioEnabled, setBioEnabled] = useState(false);
  const [bioDeviceHasKey, setBioDeviceHasKey] = useState(false);
  const [bioAttestationVerified, setBioAttestationVerified] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  const [bioModal, setBioModal] = useState<"none" | "password" | "otp" | "signing">("none");
  const [bioPassword, setBioPassword] = useState("");
  const [bioOtpCode, setBioOtpCode] = useState("");
  const [bioPendingAction, setBioPendingAction] = useState<"enable" | "disable" | null>(null);
  const [bioOtpResendSecs, setBioOtpResendSecs] = useState(0);
  const [bioError, setBioError] = useState<string | null>(null);

  // SIGN-IN BIOMETRICS STATES

  const [loginBioFetching, setLoginBioFetching] = useState(true);
  const [loginBioEnabled, setLoginBioEnabled] = useState(false);
  const [loginBioBusy, setLoginBioBusy] = useState(false);
  const [loginBioModal, setLoginBioModal] = useState<"none" | "password">("none");
  const [loginBioPassword, setLoginBioPassword] = useState("");
  const [loginBioPendingAction, setLoginBioPendingAction] = useState<"enable" | "disable" | null>(null);
  const [loginBioError, setLoginBioError] = useState<string | null>(null);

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

  useEffect(() => {
    if (bioOtpResendSecs <= 0) return;
    const t = window.setInterval(() => setBioOtpResendSecs((v) => Math.max(0, v - 1)), 1000);
    return () => window.clearInterval(t);
  }, [bioOtpResendSecs > 0]);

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
        setActivePinField(pinStatus.hasPin ? "current" : "new");

        if (!pinStatus.hasPin && setupPin === "1") {
          setShowChangePin(true);
          setPinStep("initial");
          setActivePinField("new");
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

  // FETCH TRANSACTION BIOMETRIC SETTINGS (WITH AUTO-HEAL)

  useEffect(() => {
    if (!user) {
      setBioFetching(false);
      return;
    }

    let cancelled = false;

    (async () => {
      setBioFetching(true);
      try {
        const deviceId = getDeviceId();
        const res = await callEdgeFunction("device-management", {
          action: "get_biometric_settings",
          device_id: deviceId,
        });

        if (cancelled) return;

        const s = res?.settings;
        const serverEnabled = s?.transaction_biometrics_enabled === true;
        const keyExists = await hasTransactionBiometricKey();

        setBioDeviceHasKey(s?.device_has_key === true);
        setBioAttestationVerified(s?.device_attestation_verified === true);

        if (serverEnabled && !keyExists) {
          // Auto-heal: Server thinks it's enabled, but Android KeyStore wiped the key.
          try {
            await callEdgeFunction("device-management", {
              action: "revoke_device",
              device_id: deviceId,
            });
            setBioEnabled(false);
            setBioDeviceHasKey(false);
            toast.info("Device biometric key was reset by your phone's security settings. Please enable again.");
          } catch (err) {
            console.warn("Failed to auto-revoke stale biometrics:", err);
            setBioEnabled(false);
          }
        } else {
          setBioEnabled(serverEnabled);
        }
      } catch (err) {
        console.warn("[BIOMETRIC] Could not fetch settings:", err);
      } finally {
        if (!cancelled) setBioFetching(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  // FETCH SIGN-IN BIOMETRIC STATUS (from Keychain)

  useEffect(() => {
    if (!user) {
      setLoginBioFetching(false);
      return;
    }
    let cancelled = false;
    (async () => {
      setLoginBioFetching(true);
      try {
        const stored = await hasStoredBiometricCredential();
        if (!cancelled) setLoginBioEnabled(stored);
      } finally {
        if (!cancelled) setLoginBioFetching(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  // SHARED OTP VERIFICATION STEP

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
        setActivePinField("current");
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
      setActivePinField("current");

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
    setActivePinField("new");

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
    setActivePinField(hasPin ? "current" : "new");

    setCurrentPin("");
    setNewPin("");
    setConfirmPin("");
    setPinOtpCode("");
    setPinResendSeconds(0);
  };

  const activePinValue =
    activePinField === "current"
      ? currentPin
      : activePinField === "new"
        ? newPin
        : confirmPin;

  const setActivePinValue = (next: string) => {
    if (activePinField === "current") {
      setCurrentPin(next);
      if (next.length === 6) setActivePinField("new");
    } else if (activePinField === "new") {
      setNewPin(next);
      if (next.length === 6) setActivePinField("confirm");
    } else {
      setConfirmPin(next);
    }
  };

  const activePinLabel =
    activePinField === "current"
      ? "Current PIN"
      : activePinField === "new"
        ? "New PIN"
        : "Confirm PIN";

  // TRANSACTION BIOMETRICS HANDLERS (OTP REQUIRED)

  const startBioFlow = (action: "enable" | "disable") => {
    setBioPendingAction(action);
    setBioModal("password");
    setBioPassword("");
    setBioOtpCode("");
    setBioError(null);
    setBioOtpResendSecs(0);
  };

  const closeBioModal = () => {
    if (bioBusy) return;
    setBioModal("none");
    setBioPassword("");
    setBioOtpCode("");
    setBioPendingAction(null);
    setBioError(null);
  };

  const handleBioPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bioPendingAction || bioBusy) return;
    setBioError(null);
    setBioBusy(true);

    try {
      const keyExists = await hasTransactionBiometricKey();

      // Force enrollment if enabling AND (server has no key OR local key missing)
      if (bioPendingAction === "enable" && (!bioDeviceHasKey || !keyExists)) {
        await enrollTransactionBiometricKey(bioPassword);
        setBioDeviceHasKey(true);
        setBioAttestationVerified(true);
      }

      // FIX: Always register device before challenge to prevent 404 errors
      await callEdgeFunction("device-management", {
        action: "register_device",
        device_id: getDeviceId(),
        device_name: getDeviceName(),
        platform: "android",
      });

      const otpRes = await callEdgeFunction("send-otp", {
        purpose: "biometric_settings_change",
      });

      if (otpRes?.success !== true) {
        throw new Error(otpRes?.error || "Could not send verification code.");
      }

      setBioModal("otp");
      setBioOtpCode("");
      setBioOtpResendSecs(60);
    } catch (err: any) {
      setBioError(err?.message || "Could not proceed.");
    } finally {
      setBioBusy(false);
    }
  };

  const handleBioOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bioPendingAction || bioOtpCode.length !== 6 || bioBusy) return;
    setBioError(null);
    setBioBusy(true);

    try {
      const verRes = await callEdgeFunction("verify-otp", {
        email: user?.email || "",
        otpCode: bioOtpCode,
        purpose: "biometric_settings_change",
      });

      if (verRes?.success !== true) {
        throw new Error(verRes?.error || "Invalid or expired code.");
      }

      let otpId: string | null = verRes?.otp_id || verRes?.id || null;

      if (!otpId) {
        const { data: row } = await supabase
          .from("email_otps")
          .select("id")
          .eq("user_id", user!.id)
          .eq("purpose", "biometric_settings_change")
          .not("verified_at", "is", null)
          .is("consumed_at", null)
          .gt("expires_at", new Date().toISOString())
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        otpId = row?.id || null;
      }

      if (!otpId) throw new Error("Could not resolve OTP reference.");

      const settingAction =
        bioPendingAction === "enable"
          ? "biometric_transactions_enable"
          : "biometric_transactions_disable";

      // FIX: Always register device before challenge to prevent 404 errors
      await callEdgeFunction("device-management", {
        action: "register_device",
        device_id: getDeviceId(),
        device_name: getDeviceName(),
        platform: "android",
      });

      const chRes = await callEdgeFunction("device-management", {
        action: "issue_biometric_setting_challenge",
        device_id: getDeviceId(),
        setting_action: settingAction,
        otp_id: otpId,
      });

      if (!chRes?.challenge_id || !chRes?.signed_message) {
        throw new Error("Could not create verification challenge.");
      }

      setBioModal("signing");

      let signature = "";
      try {
        signature = await signTransactionMessage(chRes.signed_message);
      } catch (signErr: any) {
        if (bioPendingAction === "disable" && signErr.message.includes("No biometric key")) {
          // Auto-heal: If the key is missing during disable, wipe the server state anyway.
          await callEdgeFunction("device-management", {
            action: "revoke_device",
            device_id: getDeviceId(),
          });
          setBioEnabled(false);
          setBioDeviceHasKey(false);
          setBioModal("none");
          toast.success("Biometric settings reset due to missing device key.");
          return;
        }
        throw signErr;
      }

      const vRes = await callEdgeFunction("device-management", {
        action: "verify_biometric_setting_change",
        device_id: getDeviceId(),
        setting_action: settingAction,
        otp_id: otpId,
        challenge_id: chRes.challenge_id,
        challenge: chRes.challenge,
        signature,
      });

      if (vRes?.success !== true) {
        throw new Error(vRes?.error || "Could not update biometric settings.");
      }

      setBioEnabled(bioPendingAction === "enable");
      setBioModal("none");
      setBioPassword("");
      setBioOtpCode("");
      setBioPendingAction(null);

      toast.success(
        bioPendingAction === "enable"
          ? "Transaction biometrics enabled."
          : "Transaction biometrics disabled.",
      );
    } catch (err: any) {
      setBioError(err?.message || "Could not update biometrics.");
      setBioModal("otp");
    } finally {
      setBioBusy(false);
    }
  };

  // SIGN-IN BIOMETRICS HANDLERS (PASSWORD ONLY, NO OTP)

  const startLoginBioFlow = (action: "enable" | "disable") => {
    setLoginBioPendingAction(action);
    setLoginBioModal("password");
    setLoginBioPassword("");
    setLoginBioError(null);
  };

  const closeLoginBioModal = () => {
    if (loginBioBusy) return;
    setLoginBioModal("none");
    setLoginBioPassword("");
    setLoginBioPendingAction(null);
    setLoginBioError(null);
  };

  const handleLoginBioSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginBioPendingAction || !loginBioPassword || loginBioBusy) return;
    setLoginBioError(null);
    setLoginBioBusy(true);

    try {
      const { error: reauthErr } = await supabase.auth.signInWithPassword({
        email: user!.email!,
        password: loginBioPassword,
      });
      if (reauthErr) {
        throw new Error("Incorrect password. Please try again.");
      }

      const deviceId = getDeviceId();
      const deviceName = getDeviceName();

      if (loginBioPendingAction === "enable") {
        await authenticateWithBiometrics("Enable biometric sign-in for VevuPay");

        const { data, error } = await supabase.functions.invoke(
          "register-biometric-login",
          {
            body: {
              action: "register",
              device_id: deviceId,
              device_name: deviceName,
            },
          },
        );
        if (error || !data?.success || !data?.credential_token) {
          throw new Error(data?.error || "Could not register this device.");
        }
        await storeBiometricCredential(deviceId, data.credential_token);
        setLoginBioEnabled(true);
        toast.success("Biometric sign-in enabled for this device.");
      } else {
        await supabase.functions.invoke("register-biometric-login", {
          body: { action: "disable", device_id: deviceId },
        });
        await clearBiometricCredential();
        setLoginBioEnabled(false);
        toast.success("Biometric sign-in disabled for this device.");
      }

      setLoginBioModal("none");
      setLoginBioPassword("");
      setLoginBioPendingAction(null);
    } catch (err: any) {
      setLoginBioError(err?.message || "Could not update biometric sign-in.");
    } finally {
      setLoginBioBusy(false);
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
                    onPaste={(e) => {
                      e.preventDefault();
                      const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
                      setPasswordOtpCode(pasted);
                    }}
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
                const nextOp = hasPin ? "change" : "setup";
                setPinOperation(nextOp);
                setActivePinField(nextOp === "change" ? "current" : "new");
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
                  <button
                    type="button"
                    onClick={() => setActivePinField("current")}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      activePinField === "current"
                        ? "border-primary bg-primary/5"
                        : "border-border bg-secondary/40 hover:border-primary/40"
                    }`}
                  >
                    <span className="mb-2 block text-center text-xs font-medium text-muted-foreground">
                      Current PIN ({currentPin.length}/6)
                    </span>
                    <PinDots value={currentPin} label="Current PIN digits" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setActivePinField("new")}
                  className={`w-full rounded-xl border p-3 text-left transition ${
                    activePinField === "new"
                      ? "border-primary bg-primary/5"
                      : "border-border bg-secondary/40 hover:border-primary/40"
                  }`}
                >
                  <span className="mb-2 block text-center text-xs font-medium text-muted-foreground">
                    New PIN ({newPin.length}/6)
                  </span>
                  <PinDots value={newPin} label="New PIN digits" />
                </button>

                <button
                  type="button"
                  onClick={() => setActivePinField("confirm")}
                  className={`w-full rounded-xl border p-3 text-left transition ${
                    activePinField === "confirm"
                      ? "border-primary bg-primary/5"
                      : "border-border bg-secondary/40 hover:border-primary/40"
                  }`}
                >
                  <span className="mb-2 block text-center text-xs font-medium text-muted-foreground">
                    Confirm PIN ({confirmPin.length}/6)
                  </span>
                  <PinDots value={confirmPin} label="Confirm PIN digits" />
                </button>

                <div className="rounded-xl border border-border bg-card p-3">
                  <p className="text-center text-xs font-semibold text-muted-foreground">
                    Entering: <span className="text-foreground">{activePinLabel}</span>
                  </p>
                  <PinKeypad
                    disabled={loadingPin}
                    value={activePinValue}
                    onChange={setActivePinValue}
                    label={`${activePinLabel} numeric keypad`}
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
                  onPaste={(e) => {
                    e.preventDefault();
                    const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
                    setPinOtpCode(pasted);
                  }}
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

      {/* TRANSACTION BIOMETRICS SECTION (OTP REQUIRED) */}

      <div className="surface mb-4 p-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Fingerprint className="h-5 w-5 text-primary" />
            <div>
              <h2 className="text-lg font-semibold">Transaction Biometrics</h2>
              <p className="text-sm text-muted-foreground">
                {bioFetching
                  ? "Loading biometric status..."
                  : bioEnabled
                    ? "Enabled — authorize purchases with fingerprint"
                    : "Use fingerprint instead of PIN for purchases"}
              </p>
            </div>
          </div>
          {!bioFetching && (
            <button
              type="button"
              onClick={() => startBioFlow(bioEnabled ? "disable" : "enable")}
              disabled={bioBusy}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition disabled:opacity-50 ${
                bioEnabled
                  ? "bg-secondary text-foreground hover:bg-secondary/80"
                  : "bg-primary text-primary-foreground hover:opacity-90"
              }`}
            >
              {bioBusy ? "Please wait..." : bioEnabled ? "Disable" : "Enable"}
            </button>
          )}
        </div>
        {!bioFetching && !bioAttestationVerified && !bioEnabled && (
          <p className="mt-3 text-xs text-muted-foreground">
            Device hardware attestation is not verified. Biometric purchase requires a device that supports secure hardware (Android only).
          </p>
        )}
        {bioEnabled && (
          <p className="mt-3 text-xs text-muted-foreground">
            You'll be prompted for your fingerprint each time you make a purchase. You can always fall back to PIN in the purchase screen.
          </p>
        )}
        {!bioEnabled && bioAttestationVerified && (
          <p className="mt-3 text-xs text-muted-foreground">
            Requires password and email verification code to enable.
          </p>
        )}
      </div>

      {/* SIGN-IN BIOMETRICS SECTION (PASSWORD ONLY) */}

      <div className="surface mb-4 p-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Fingerprint className="h-5 w-5 text-primary" />
            <div>
              <h2 className="text-lg font-semibold">Sign-In Biometrics</h2>
              <p className="text-sm text-muted-foreground">
                {loginBioFetching
                  ? "Loading status..."
                  : loginBioEnabled
                    ? "Enabled — sign in with fingerprint"
                    : "Skip typing your password on this device"}
              </p>
            </div>
          </div>
          {!loginBioFetching && (
            <button
              type="button"
              onClick={() => startLoginBioFlow(loginBioEnabled ? "disable" : "enable")}
              disabled={loginBioBusy}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition disabled:opacity-50 ${
                loginBioEnabled
                  ? "bg-secondary text-foreground hover:bg-secondary/80"
                  : "bg-primary text-primary-foreground hover:opacity-90"
              }`}
            >
              {loginBioBusy ? "Please wait..." : loginBioEnabled ? "Disable" : "Enable"}
            </button>
          )}
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Independent from transaction biometrics. Only requires your password to set up — no email verification code needed.
        </p>
      </div>

      {/* TRANSACTION BIOMETRICS FLOW MODAL */}

      {bioModal !== "none" && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => (bioModal === "password" || bioModal === "otp") ? closeBioModal() : null}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {bioModal === "password" && (
              <form onSubmit={handleBioPasswordSubmit} className="space-y-4">
                <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
                  <Lock className="h-6 w-6" />
                </div>
                <h3 className="text-center text-lg font-bold">Confirm your identity</h3>
                <p className="text-center text-sm text-muted-foreground">
                  Enter your password to {bioPendingAction === "enable" ? "enable" : "disable"} transaction biometrics.
                </p>
                <input
                  type="password"
                  autoFocus
                  autoComplete="current-password"
                  value={bioPassword}
                  onChange={(e) => setBioPassword(e.target.value)}
                  placeholder="Current password"
                  className="input-field"
                  disabled={bioBusy}
                />
                {bioError && (
                  <p className="text-xs text-destructive">{bioError}</p>
                )}
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={closeBioModal}
                    disabled={bioBusy}
                    className="flex-1 rounded-xl bg-secondary py-3 text-sm font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={bioBusy || !bioPassword}
                    className="flex-1 rounded-xl bg-primary py-3 text-sm font-bold text-primary-foreground disabled:opacity-50"
                  >
                    {bioBusy ? "Please wait..." : "Continue"}
                  </button>
                </div>
              </form>
            )}

            {bioModal === "otp" && (
              <form onSubmit={handleBioOtpSubmit} className="space-y-4">
                <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
                  <Mail className="h-6 w-6" />
                </div>
                <h3 className="text-center text-lg font-bold">Verify your email</h3>
                <p className="text-center text-sm text-muted-foreground">
                  We sent a 6-digit code to your email. Enter it below.
                </p>
                
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  autoFocus
                  value={bioOtpCode}
                  onChange={(e) => setBioOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  onPaste={(e) => {
                    e.preventDefault();
                    const pastedData = e.clipboardData.getData("text");
                    const cleaned = pastedData.replace(/\D/g, "").slice(0, 6);
                    setBioOtpCode(cleaned);
                  }}
                  placeholder="000000"
                  className="input-field text-center font-mono text-2xl tracking-[0.7em]"
                  disabled={bioBusy}
                />

                {bioError && (
                  <p className="text-xs text-destructive">{bioError}</p>
                )}
                <div className="text-center text-xs text-muted-foreground">
                  {bioOtpResendSecs > 0 ? (
                    <span>Resend in {bioOtpResendSecs}s</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        handleBioPasswordSubmit(new Event("submit") as any);
                      }}
                      className="font-semibold text-primary hover:underline"
                    >
                      Resend code
                    </button>
                  )}
                </div>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={closeBioModal}
                    disabled={bioBusy}
                    className="flex-1 rounded-xl bg-secondary py-3 text-sm font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={bioBusy || bioOtpCode.length !== 6}
                    className="flex-1 rounded-xl bg-primary py-3 text-sm font-bold text-primary-foreground disabled:opacity-50"
                  >
                    {bioBusy ? "Verifying..." : "Confirm"}
                  </button>
                </div>
              </form>
            )}

            {bioModal === "signing" && (
              <div className="space-y-4 text-center py-6">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15">
                  <Fingerprint className="h-6 w-6 text-primary animate-pulse" />
                </div>
                <h3 className="text-lg font-bold">Confirm with biometrics</h3>
                <p className="text-sm text-muted-foreground">
                  Use your fingerprint to authorize this change.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SIGN-IN BIOMETRICS PASSWORD MODAL */}

      {loginBioModal !== "none" && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={loginBioBusy ? undefined : closeLoginBioModal}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <form onSubmit={handleLoginBioSubmit} className="space-y-4">
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
                <Lock className="h-6 w-6" />
              </div>
              <h3 className="text-center text-lg font-bold">Confirm your identity</h3>
              <p className="text-center text-sm text-muted-foreground">
                Enter your password to {loginBioPendingAction === "enable" ? "enable" : "disable"} biometric sign-in.
              </p>
              <input
                type="password"
                autoFocus
                autoComplete="current-password"
                value={loginBioPassword}
                onChange={(e) => setLoginBioPassword(e.target.value)}
                placeholder="Current password"
                className="input-field"
                disabled={loginBioBusy}
              />
              {loginBioError && (
                <p className="text-xs text-destructive">{loginBioError}</p>
              )}
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={closeLoginBioModal}
                  disabled={loginBioBusy}
                  className="flex-1 rounded-xl bg-secondary py-3 text-sm font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loginBioBusy || !loginBioPassword}
                  className="flex-1 rounded-xl bg-primary py-3 text-sm font-bold text-primary-foreground disabled:opacity-50"
                >
                  {loginBioBusy ? "Please wait..." : "Continue"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
