import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  Loader2,
  Eye,
  EyeOff,
  Mail,
  KeyRound,
  Lock,
  ShieldAlert,
  LifeBuoy,
  X,
  Fingerprint,
} from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { Logo } from '@/components/Logo';
import { LegalModal } from '@/components/LegalModal';
import {
  supabase,
  callPublicEdgeFunction,
  clearSupabaseClientStorage,
} from '@/lib/supabase';
import {
  isBiometricAvailable,
  authenticateWithBiometrics,
  retrieveBiometricCredential,
  clearBiometricCredential,
  hasStoredBiometricCredential,
} from '@/lib/biometrics';

export const Route = createFileRoute('/auth')({
  ssr: false,
  head: () => ({
    meta: [
      {
        title: 'Sign in to Vevu Pay (VevuPay) — Bills, Airtime, Data & Exam Pins',
      },
      {
        name: 'description',
        content:
          'Sign in to Vevu Pay (VevuPay) to pay electricity and cable bills, buy airtime and data bundles, get exam pins, and manage your wallet.',
      },
    ],
  }),
  component: AuthPage,
});

type Mode =
  | 'signin'
  | 'signup'
  | 'signup-unverified'
  | 'signup-otp'
  | 'new-device-otp'
  | 'forgot-password'
  | 'otp-verify'
  | 'reset-password';

interface LoginRateLimitResponse {
  success: boolean;
  code?: string;
  error?: string;
  email?: string;
  deviceTrusted?: boolean;
  activeSessionId?: string;
  session?: {
    access_token: string;
    refresh_token: string;
  };
}

type SignInAttemptResult =
  | { status: 'signed_in'; userId: string }
  | { status: 'new_device_otp'; email: string; deviceId: string };

const ACTIVE_SESSION_STORAGE_KEY = 'vevupay_active_session_id';
const DEVICE_ID_STORAGE_KEY = 'vevupay_device_id';

function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && existing.trim().length >= 16) {
      return existing.trim();
    }
    const created = crypto.randomUUID();
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

function getDeviceLabel(): string | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'Android Device';
  if (/iphone|ipad|ipod/i.test(ua)) return 'iOS Device';
  return navigator.platform || 'Web Browser';
}

function setLocalActiveSessionId(sessionId: string) {
  try {
    localStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, sessionId);
  } catch {
    // Ignore storage errors.
  }
}

function readPendingSignup(): {
  email: string;
  expiry: number;
  referralCode?: string;
} | null {
  try {
    const saved = localStorage.getItem('vevupay_pending_signup');
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (
      parsed?.email &&
      typeof parsed?.expiry === 'number' &&
      parsed.expiry > Date.now()
    ) {
      return {
        email: String(parsed.email).trim().toLowerCase(),
        expiry: parsed.expiry,
        referralCode:
          typeof parsed.referralCode === 'string'
            ? parsed.referralCode.trim().toUpperCase()
            : '',
      };
    }
    localStorage.removeItem('vevupay_pending_signup');
  } catch {
    // Ignore malformed storage.
  }
  return null;
}

function clearAuthFlowStorage() {
  try {
    localStorage.removeItem('vevupay_pending_signup');
    localStorage.removeItem('vevupay_resend_cooldown');
  } catch {
    // Ignore storage errors.
  }
}

function getSafeAuthError(err: any, fallback: string): string {
  const raw =
    typeof err === 'string'
      ? err
      : err?.body?.error || err?.data?.error || err?.message;
  if (!raw || typeof raw !== 'string') return fallback;
  return raw.trim() || fallback;
}

function AuthPage() {
  const { signUp, user, isLoading } = useAuth();
  const navigate = useNavigate();

  const initialPendingSignup = readPendingSignup();

  const [mode, setMode] = useState<Mode>(() =>
    initialPendingSignup ? 'signup-otp' : 'signin'
  );

  const [email, setEmail] = useState(
    () => initialPendingSignup?.email || ''
  );

  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);

  const [firstName, setFirstName] = useState('');
  const [middleName, setMiddleName] = useState('');
  const [lastName, setLastName] = useState('');

  const [referralCode, setReferralCode] = useState(
    () => initialPendingSignup?.referralCode || ''
  );

  const [signupOtp, setSignupOtp] = useState('');
  const [newDeviceOtp, setNewDeviceOtp] = useState('');
  const [pendingDeviceId, setPendingDeviceId] = useState('');

  const [forgotEmail, setForgotEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPw, setShowNewPw] = useState(false);

  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [newDeviceWarning, setNewDeviceWarning] = useState(false);

  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [legalSlug, setLegalSlug] = useState<
    'terms' | 'privacy-policy' | null
  >(null);

  const [resendSeconds, setResendSeconds] = useState(0);

  // BIOMETRIC LOGIN STATES
  const [biometricReady, setBiometricReady] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);

  // Unauth Support Modal States
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [supportEmail, setSupportEmail] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [supportSubmitting, setSupportSubmitting] = useState(false);
  const [supportSubmitted, setSupportSubmitted] = useState(false);

  const clearSensitiveFields = (keepPassword = false) => {
    if (!keepPassword) {
      setPassword('');
    }
    setNewPassword('');
    setSignupOtp('');
    setNewDeviceOtp('');
    setOtpCode('');
  };

  useEffect(() => {
    const savedCooldown = localStorage.getItem('vevupay_resend_cooldown');
    if (savedCooldown) {
      const expiresAt = Number(savedCooldown);
      const remaining = Math.ceil((expiresAt - Date.now()) / 1000);
      if (remaining > 0) {
        setResendSeconds(remaining);
      } else {
        localStorage.removeItem('vevupay_resend_cooldown');
      }
    }
  }, []);

  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setResendSeconds((current) => {
        if (current <= 1) {
          localStorage.removeItem('vevupay_resend_cooldown');
          return 0;
        }
        return current - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendSeconds > 0]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const available = await isBiometricAvailable();
      if (cancelled) return;
      if (!available) {
        setBiometricReady(false);
        return;
      }
      const stored = await hasStoredBiometricCredential();
      if (cancelled) return;
      setBiometricReady(stored);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const startResendCountdown = () => {
    const seconds = 60;
    const expiresAt = Date.now() + seconds * 1000;
    localStorage.setItem('vevupay_resend_cooldown', expiresAt.toString());
    setResendSeconds(seconds);
  };

  const formatCountdown = () => {
    const minutes = Math.floor(resendSeconds / 60);
    const seconds = resendSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  };

  useEffect(() => {
    let active = true;
    if (!isLoading && user) {
      supabase
        .from('profiles')
        .select('is_verified, is_frozen')
        .eq('id', user.id)
        .maybeSingle()
        .then(async ({ data, error }) => {
          if (!active) return;
          if (error) return;

          if (data?.is_frozen) {
            await supabase.auth.signOut({ scope: 'local' });
            clearSupabaseClientStorage({ includeAccountKeys: true });
            clearAuthFlowStorage();
            clearSensitiveFields();
            toast.error(
              'This account is currently frozen. Please contact support at vevupaysecurity@gmail.com to unfreeze it.'
            );
            return;
          }

          if (data?.is_verified) {
            clearSensitiveFields();
            navigate({ to: '/dashboard', replace: true });
          } else {
            if (!readPendingSignup()) {
              await supabase.auth.signOut({ scope: 'local' });
              clearSupabaseClientStorage({ includeAccountKeys: false });
            }
          }
        });
    }
    return () => {
      active = false;
    };
  }, [user, isLoading, navigate]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ref = params.get('ref');
    const reason = params.get('reason');
    const paramEmail = params.get('email');

    if (ref) {
      setReferralCode(ref.trim().toUpperCase());
      setMode('signup');
    }

    if (reason === 'new-device') {
      setNewDeviceWarning(true);
      setMode('signin');
      if (paramEmail) {
        const normalized = paramEmail.trim().toLowerCase();
        setEmail(normalized);
        setForgotEmail(normalized);
      }
    }
  }, []);

  const validatePassword = (
    pw: string
  ): { valid: boolean; message: string } => {
    if (pw.length < 8)
      return { valid: false, message: 'Password must be at least 8 characters' };
    if (pw.length > 128)
      return { valid: false, message: 'Password must be at most 128 characters' };
    if (!/[A-Z]/.test(pw))
      return { valid: false, message: 'Password must contain at least one uppercase letter' };
    if (!/[a-z]/.test(pw))
      return { valid: false, message: 'Password must contain at least one lowercase letter' };
    if (!/[0-9]/.test(pw))
      return { valid: false, message: 'Password must contain at least one number' };
    if (!/[!@#$%^&*(),.?":{}|<>]/.test(pw))
      return { valid: false, message: 'Password must contain at least one special character' };
    return { valid: true, message: '' };
  };

  const validateReferralCode = async (
    code: string
  ): Promise<{ valid: boolean; message: string }> => {
    if (!code) return { valid: true, message: '' };
    try {
      const { data, error } = await supabase.rpc('check_referral_code', {
        code: code.trim().toUpperCase(),
      });
      if (error) {
        return { valid: false, message: 'Error validating referral code' };
      }
      if (data === true) return { valid: true, message: '' };
      return {
        valid: false,
        message: `Invalid referral code: "${code}". Please check and try again.`,
      };
    } catch {
      return {
        valid: false,
        message: 'Error validating referral code. Please try again.',
      };
    }
  };

  const sendWelcomeNotification = async () => {
    try {
      const { data, error } = await supabase.functions.invoke(
        'manage-user-notification',
        { body: { action: 'welcome' } }
      );
      if (error || !data?.success) return false;
      return true;
    } catch {
      return false;
    }
  };

  const triggerNewDeviceOtp = async (
    targetEmail: string,
    deviceId: string
  ) => {
    const normalizedEmail = targetEmail.trim().toLowerCase();
    const otpRes = await callPublicEdgeFunction<{
      success: boolean;
      error?: string;
    }>('send-otp', {
      email: normalizedEmail,
      purpose: 'new_device_verification',
      deviceId,
    });

    if (!otpRes?.success) {
      throw new Error(
        otpRes?.error || 'Failed to send new device verification code.'
      );
    }

    setEmail(normalizedEmail);
    setPendingDeviceId(deviceId);
    setNewDeviceOtp('');
    setNewDeviceWarning(false);
    setErrorMessage(null);
    startResendCountdown();
    setMode('new-device-otp');
    toast.info(
      'New device detected. A 6-digit verification code has been sent to your email.'
    );
  };

  const signInWithServerRateLimit = async (
    loginEmail: string,
    loginPassword: string
  ): Promise<SignInAttemptResult> => {
    const deviceId = getOrCreateDeviceId();

    const res = await callPublicEdgeFunction<LoginRateLimitResponse>(
      'login-with-rate-limit',
      {
        identifier: loginEmail,
        password: loginPassword,
        deviceId,
      }
    );

    if (res?.code === 'NEW_DEVICE_VERIFICATION_REQUIRED') {
      await triggerNewDeviceOtp(
        (res.email || loginEmail).trim().toLowerCase(),
        deviceId
      );
      return {
        status: 'new_device_otp',
        email: (res.email || loginEmail).trim().toLowerCase(),
        deviceId,
      };
    }

    if (
      !res?.success ||
      !res?.session?.access_token ||
      !res?.session?.refresh_token
    ) {
      throw new Error(res?.error || 'Invalid login credentials.');
    }

    const sessionId = res.activeSessionId || crypto.randomUUID();
    setLocalActiveSessionId(sessionId);

    const { data: sessionData, error: sessionError } =
      await supabase.auth.setSession({
        access_token: res.session.access_token,
        refresh_token: res.session.refresh_token,
      });
    if (sessionError || !sessionData.user) {
      throw new Error(
        sessionError?.message || 'Unable to establish your session.'
      );
    }

    if (!res.activeSessionId) {
      await supabase
        .from('profiles')
        .update({ active_session_id: sessionId })
        .eq('id', sessionData.user.id);
    }

    return { status: 'signed_in', userId: sessionData.user.id };
  };

  const finalizeVerifiedSignIn = async (
    loginEmail: string,
    loginPassword: string,
    options?: {
      onPostVerifySuccess?: (userId: string) => Promise<void> | void;
      fallbackSignInMessage?: string;
    }
  ): Promise<'signed_in' | 'new_device_otp' | 'blocked'> => {
    const attempt = await signInWithServerRateLimit(
      loginEmail,
      loginPassword
    );

    if (attempt.status === 'new_device_otp') {
      return 'new_device_otp';
    }

    const signedInUserId = attempt.userId;

    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .select('is_verified, is_frozen')
      .eq('id', signedInUserId)
      .maybeSingle();

    if (profile?.is_frozen) {
      await supabase.auth.signOut({ scope: 'local' });
      clearSupabaseClientStorage({ includeAccountKeys: true });
      clearAuthFlowStorage();
      setMode('signin');
      clearSensitiveFields();
      setErrorMessage(
        'This account is currently frozen. Please contact support at vevupaysecurity@gmail.com to unfreeze it.'
      );
      return 'blocked';
    }

    if (profileErr || profile?.is_verified === false) {
      await supabase.auth.signOut({ scope: 'local' });
      clearSupabaseClientStorage({ includeAccountKeys: false });
      setEmail(loginEmail);
      clearSensitiveFields();
      setMode('signup-unverified');
      setErrorMessage(
        options?.fallbackSignInMessage ||
          'Please verify your email address to continue.'
      );
      return 'blocked';
    }

    if (options?.onPostVerifySuccess) {
      await options.onPostVerifySuccess(signedInUserId);
    }
    clearSensitiveFields();
    return 'signed_in';
  };

  const handleVerifyNewDeviceOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMessage(null);

    if (newDeviceOtp.length !== 6) {
      setErrorMessage('Enter the complete 6-digit verification code.');
      return;
    }

    const deviceToTrust = pendingDeviceId || getOrCreateDeviceId();
    const normalizedEmail = email.trim().toLowerCase();

    setBusy(true);
    try {
      const verification = await callPublicEdgeFunction<{
        success: boolean;
        error?: string;
      }>('verify-otp', {
        email: normalizedEmail,
        otpCode: newDeviceOtp.trim(),
        purpose: 'new_device_verification',
        deviceId: deviceToTrust,
        deviceLabel: getDeviceLabel(),
      });

      if (!verification?.success) {
        throw new Error(verification?.error || 'Invalid or expired code.');
      }

      setNewDeviceOtp('');
      setPendingDeviceId('');
      setResendSeconds(0);

      if (!password) {
        setMode('signin');
        toast.success(
          'Device verified and trusted! Please sign in with your password.'
        );
        return;
      }

      const outcome = await finalizeVerifiedSignIn(
        normalizedEmail,
        password
      );

      if (outcome === 'signed_in') {
        toast.success('Device trusted! Welcome to VevuPay.');
        navigate({ to: '/dashboard', replace: true });
      }
    } catch (err: any) {
      setNewDeviceOtp('');
      setErrorMessage(
        getSafeAuthError(err, 'Device verification failed. Please try again.')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleResendNewDeviceOTP = async () => {
    if (busy || resendSeconds > 0) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      await triggerNewDeviceOtp(
        email.trim().toLowerCase(),
        pendingDeviceId || getOrCreateDeviceId()
      );
    } catch (err: any) {
      setErrorMessage(
        getSafeAuthError(err, 'Could not resend device verification code')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerSignupOTP = async (signupEmail: string) => {
    const normalizedEmail = signupEmail.trim().toLowerCase();
    const normalizedReferralCode = referralCode.trim().toUpperCase();
    const res = await callPublicEdgeFunction<{
      success: boolean;
      error?: string;
    }>('send-otp', {
      email: normalizedEmail,
      purpose: 'signup_verification',
    });
    if (!res.success) {
      throw new Error(res.error || 'Failed to send verification code');
    }
    localStorage.setItem(
      'vevupay_pending_signup',
      JSON.stringify({
        email: normalizedEmail,
        expiry: Date.now() + 10 * 60 * 1000,
        referralCode: normalizedReferralCode,
      })
    );
    setSignupOtp('');
    setErrorMessage(null);
    startResendCountdown();
    setMode('signup-otp');
    toast.success('Verification code sent to your email!');
  };

  const handleVerifySignupOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMessage(null);
    if (signupOtp.length !== 6) {
      setErrorMessage('Enter the complete 6-digit verification code.');
      return;
    }
    setBusy(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const codeToVerify = signupOtp.trim();
      const verification = await callPublicEdgeFunction<{
        success: boolean;
        error?: string;
      }>('verify-otp', {
        email: normalizedEmail,
        otpCode: codeToVerify,
        purpose: 'signup_verification',
        deviceId: getOrCreateDeviceId(),
        deviceLabel: getDeviceLabel(),
      });
      const alreadyUsedMsg =
        typeof verification?.error === 'string' &&
        verification.error.toLowerCase().includes('already') &&
        verification.error.toLowerCase().includes('used');
      if (!verification?.success && !alreadyUsedMsg) {
        throw new Error(verification?.error || 'Invalid or expired code');
      }
      clearAuthFlowStorage();
      setSignupOtp('');
      setResendSeconds(0);
      if (password) {
        try {
          const outcome = await finalizeVerifiedSignIn(
            normalizedEmail,
            password,
            {
              onPostVerifySuccess: async () => {
                await sendWelcomeNotification();
              },
            }
          );
          if (outcome === 'signed_in') {
            toast.success('Email verified! Your VevuPay account is ready.');
            navigate({ to: '/dashboard', replace: true });
          }
          return;
        } catch (postVerifyErr: any) {
          setMode('signin');
          clearSensitiveFields();
          toast.success('Email verified! Please sign in to continue.');
          setErrorMessage(
            getSafeAuthError(
              postVerifyErr,
              'Email verified. Please sign in with your password.'
            )
          );
          return;
        }
      }
      setMode('signin');
      clearSensitiveFields();
      toast.success('Email verified! Please sign in with your password.');
    } catch (err: any) {
      setSignupOtp('');
      setErrorMessage(
        getSafeAuthError(err, 'Verification failed. Please try again.')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleResendSignupOTP = async () => {
    if (busy || resendSeconds > 0) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      await handleTriggerSignupOTP(email.trim().toLowerCase());
    } catch (err: any) {
      setErrorMessage(
        getSafeAuthError(err, 'Could not resend verification code')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSendOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      const normalizedEmail = forgotEmail.trim().toLowerCase();
      const res = await callPublicEdgeFunction<{
        success: boolean;
        error?: string;
      }>('send-otp', {
        email: normalizedEmail,
        purpose: 'password_reset',
      });
      if (!res.success) {
        throw new Error(res.error || 'Unable to process request right now.');
      }
      setForgotEmail(normalizedEmail);
      setOtpCode('');
      setErrorMessage(null);
      startResendCountdown();
      toast.success(
        'If an account matches that email, a verification code has been sent.'
      );
      setMode('otp-verify');
    } catch (err: any) {
      setErrorMessage(
        getSafeAuthError(
          err,
          'If an account matches that email, a verification code has been sent.'
        )
      );
    } finally {
      setBusy(false);
    }
  };

  const handleResendPasswordOTP = async () => {
    if (busy || resendSeconds > 0) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      const res = await callPublicEdgeFunction<{
        success: boolean;
        error?: string;
      }>('send-otp', {
        email: forgotEmail.trim().toLowerCase(),
        purpose: 'password_reset',
      });
      if (!res.success) {
        throw new Error(res.error || 'Could not resend verification code');
      }
      setOtpCode('');
      startResendCountdown();
      toast.success(
        'If an account matches that email, a new verification code has been sent.'
      );
    } catch (err: any) {
      setErrorMessage(
        getSafeAuthError(err, 'Could not resend verification code')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      const res = await callPublicEdgeFunction<{
        success: boolean;
        error?: string;
      }>('verify-otp', {
        email: forgotEmail.trim().toLowerCase(),
        otpCode: otpCode.trim(),
        purpose: 'password_reset',
      });
      if (!res.success) {
        throw new Error(res.error || 'Invalid code');
      }
      toast.success('Code verified! Please set a new password.');
      setMode('reset-password');
    } catch (err: any) {
      setOtpCode('');
      setErrorMessage(getSafeAuthError(err, 'Invalid or expired code'));
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      const pwValidation = validatePassword(newPassword);
      if (!pwValidation.valid) {
        setErrorMessage(pwValidation.message);
        return;
      }
      const res = await callPublicEdgeFunction<{
        success: boolean;
        error?: string;
      }>('reset-password-with-otp', {
        email: forgotEmail.trim().toLowerCase(),
        newPassword,
        otpCode: otpCode.trim(),
      });
      if (!res.success) {
        throw new Error(res.error || 'Failed to reset password');
      }
      try {
        localStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      toast.success('Password reset successful! Please sign in.');
      setMode('signin');
      clearSensitiveFields();
      setForgotEmail('');
      setResendSeconds(0);
      clearAuthFlowStorage();
    } catch (err: any) {
      setErrorMessage(getSafeAuthError(err, 'Failed to reset password'));
    } finally {
      setBusy(false);
    }
  };

  const handleBiometricSignIn = async () => {
    if (biometricBusy) return;
    setBiometricBusy(true);
    setErrorMessage(null);
    try {
      await authenticateWithBiometrics('Sign in to VevuPay');
      const creds = await retrieveBiometricCredential();
      if (!creds) {
        await clearBiometricCredential();
        setBiometricReady(false);
        throw new Error(
          'Biometric credentials are missing. Please sign in with your password.'
        );
      }
      const res = await callPublicEdgeFunction<{
        success: boolean;
        token_hash?: string;
        email?: string;
        error?: string;
      }>('login-with-biometric', {
        device_id: creds.deviceId,
        credential_token: creds.credentialToken,
      });
      if (!res.success || !res.token_hash) {
        if (
          /expired|disabled|unrecognized|invalid|revoked|not enabled/i.test(
            res.error || ''
          )
        ) {
          await clearBiometricCredential();
          setBiometricReady(false);
        }
        throw new Error(res.error || 'Biometric sign-in failed.');
      }
      const { data: sessionData, error: sessionError } =
        await supabase.auth.verifyOtp({
          type: 'magiclink',
          token_hash: res.token_hash,
        });
      if (sessionError || !sessionData.user) {
        throw new Error(
          sessionError?.message || 'Could not establish session.'
        );
      }
      const newSessionId = crypto.randomUUID();
      setLocalActiveSessionId(newSessionId);
      await supabase
        .from('profiles')
        .update({ active_session_id: newSessionId })
        .eq('id', sessionData.user.id);
      toast.success('Welcome back!');
      navigate({ to: '/dashboard', replace: true });
    } catch (err: any) {
      const msg = String(err?.message || 'Biometric sign-in failed.');
      if (!/cancel/i.test(msg)) setErrorMessage(msg);
    } finally {
      setBiometricBusy(false);
    }
  };

  const handleSignInOrSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMessage(null);
    setBusy(true);
    try {
      if (mode === 'signup') {
        if (!agreedToTerms) {
          setErrorMessage('You must agree to the Terms.');
          return;
        }
        if (!firstName.trim() || !lastName.trim()) {
          setErrorMessage('First name and last name are required');
          return;
        }
        const normalizedEmail = email.trim().toLowerCase();
        if (!normalizedEmail) {
          setErrorMessage('Enter a valid email address.');
          return;
        }
        const pwValidation = validatePassword(password);
        if (!pwValidation.valid) {
          setErrorMessage(pwValidation.message);
          return;
        }
        const normalizedReferralCode = referralCode.trim().toUpperCase();
        if (normalizedReferralCode) {
          const validation = await validateReferralCode(normalizedReferralCode);
          if (!validation.valid) {
            setErrorMessage(validation.message);
            return;
          }
        }
        const result = await signUp(
          normalizedEmail,
          password,
          firstName.trim(),
          middleName.trim(),
          lastName.trim(),
          '',
          undefined,
          normalizedReferralCode || undefined
        );
        if (result.error) throw result.error;
        if (!result.user) {
          throw new Error('Account creation failed. Please try again.');
        }
        await supabase.auth.signOut({ scope: 'local' });
        clearSupabaseClientStorage({ includeAccountKeys: false });
        setEmail(normalizedEmail);
        setReferralCode(normalizedReferralCode);
        setMode('signup-unverified');
      } else {
        if (!email || !password) {
          setErrorMessage('Email and password required');
          return;
        }
        const normalizedEmail = email.trim().toLowerCase();
        const outcome = await finalizeVerifiedSignIn(
          normalizedEmail,
          password,
          {
            fallbackSignInMessage:
              'Please verify your email address to continue.',
          }
        );
        if (outcome !== 'signed_in') return;
        toast.success('Welcome back!');
        navigate({ to: '/dashboard', replace: true });
      }
    } catch (err: any) {
      setPassword('');
      setErrorMessage(getSafeAuthError(err, 'Authentication failed'));
    } finally {
      setBusy(false);
    }
  };

  const handleUnauthSupportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !supportEmail ||
      !supportEmail.includes('@') ||
      !supportMessage.trim()
    ) {
      toast.error(
        'Please enter a valid email address and describe your issue.'
      );
      return;
    }
    setSupportSubmitting(true);
    try {
      const res = await callPublicEdgeFunction<{
        success: boolean;
        error?: string;
      }>('unauth-support', {
        email: supportEmail.trim().toLowerCase(),
        message: supportMessage.trim(),
        type: mode,
      });
      if (!res.success) {
        throw new Error(res.error || 'Failed to submit report');
      }
      setSupportMessage('');
      setSupportSubmitted(true);
      toast.success('Support report sent successfully!');
    } catch (err: any) {
      toast.error(getSafeAuthError(err, 'Failed to submit report'));
    } finally {
      setSupportSubmitting(false);
    }
  };

  const SpamNotice = () => (
    <div className="rounded-lg border border-primary/20 bg-primary/10 p-3 text-center">
      <p className="text-sm font-bold text-foreground">
        Didn't receive it? Check Your Spam folder.
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        Sometimes verification emails are filtered into Spam or Junk.
      </p>
    </div>
  );

  const ResendButton = ({
    onClick,
    label = 'Resend email',
  }: {
    onClick: () => void;
    label?: string;
  }) => (
    <button
      type="button"
      onClick={onClick}
      disabled={busy || resendSeconds > 0}
      className="w-full rounded-lg py-2 text-sm font-semibold text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-60"
    >
      {busy ? (
        <span className="inline-flex items-center justify-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          Sending email...
        </span>
      ) : resendSeconds > 0 ? (
        `Resend email in ${formatCountdown()}`
      ) : (
        label
      )}
    </button>
  );

  return (
    <div className="min-h-screen w-full bg-background text-foreground">
      <div className="mx-auto grid min-h-screen max-w-6xl grid-cols-1 lg:grid-cols-[1.05fr_1fr]">
        <div className="relative hidden overflow-hidden bg-brand-gradient p-10 lg:flex lg:flex-col lg:justify-between">
          <div className="relative">
            <Logo size={44} withWordmark />
          </div>
          <div className="relative z-10 space-y-3 text-primary-foreground">
            <h2 className="text-4xl font-bold leading-tight">
              Vevu Pay — The everyday wallet for bills, airtime, data &amp;
              rewards.
            </h2>
            <p className="text-sm text-primary-foreground/85">
              Pay electricity and cable TV bills, buy mobile data and airtime,
              get exam pins, and manage your VevuPay wallet in one place.
            </p>
          </div>
        </div>

        <div className="flex flex-col px-4 py-12 sm:px-8">
          <div className="flex flex-1 items-center justify-center">
            <div className="w-full max-w-md">
              <div className="mb-8 flex items-center gap-3 lg:hidden">
                <Logo size={40} withWordmark />
              </div>

              <div className="surface p-6 sm:p-8">
                <h1 className="text-2xl font-bold tracking-tight">
                  {mode === 'signin'
                    ? 'Sign in to Vevu Pay'
                    : mode === 'signup'
                      ? 'Create Vevu Pay account'
                      : mode === 'signup-unverified'
                        ? 'Account Not Verified'
                        : mode === 'signup-otp'
                          ? 'Verify your email'
                          : mode === 'new-device-otp'
                            ? 'Verify new device'
                            : mode === 'forgot-password'
                              ? 'Reset Password'
                              : mode === 'otp-verify'
                                ? 'Verify your email'
                                : 'Create new password'}
                </h1>

                {(mode === 'signin' || mode === 'signup') && (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {mode === 'signin'
                      ? 'Sign in to your VevuPay wallet to buy airtime, data, bills, and exam pins.'
                      : 'Join Vevu Pay to pay bills, top up airtime & data, and earn rewards.'}
                  </p>
                )}

                {newDeviceWarning && mode === 'signin' && (
                  <div
                    role="alert"
                    className="mt-4 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-left"
                  >
                    <div className="flex items-start gap-2.5">
                      <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
                      <div className="space-y-2 text-xs">
                        <p className="font-bold text-amber-300">
                          Logged out: New device login detected
                        </p>
                        <p className="leading-relaxed text-muted-foreground">
                          Your account was signed in on another device. If that
                          wasn&apos;t you, someone may know your password—reset
                          it now to lock them out.
                        </p>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              setForgotEmail(email.trim().toLowerCase());
                              setNewDeviceWarning(false);
                              setErrorMessage(null);
                              clearSensitiveFields();
                              setMode('forgot-password');
                            }}
                            className="rounded-lg bg-amber-500 px-3 py-1.5 font-bold text-slate-950 transition hover:bg-amber-400"
                          >
                            Reset Password Now
                          </button>
                          <button
                            type="button"
                            onClick={() => setNewDeviceWarning(false)}
                            className="rounded-lg px-2.5 py-1.5 font-medium text-muted-foreground hover:text-foreground"
                          >
                            It was me
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {errorMessage && (
                  <div
                    role="alert"
                    className="mt-4 rounded-lg border border-destructive/20 bg-destructive/15 p-3 text-sm text-destructive"
                  >
                    {errorMessage}
                  </div>
                )}

                {(mode === 'signin' || mode === 'signup') && (
                  <>
                    <div className="mt-5 grid grid-cols-2 gap-1 rounded-full bg-secondary/60 p-1">
                      <button
                        type="button"
                        onClick={() => {
                          setMode('signin');
                          clearSensitiveFields();
                          setErrorMessage(null);
                        }}
                        className={`rounded-full py-2 text-xs font-semibold transition ${
                          mode === 'signin'
                            ? 'bg-card text-foreground shadow'
                            : 'text-muted-foreground'
                        }`}
                      >
                        Sign in
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMode('signup');
                          clearSensitiveFields();
                          setErrorMessage(null);
                        }}
                        className={`rounded-full py-2 text-xs font-semibold transition ${
                          mode === 'signup'
                            ? 'bg-card text-foreground shadow'
                            : 'text-muted-foreground'
                        }`}
                      >
                        Sign up
                      </button>
                    </div>

                    <form
                      onSubmit={handleSignInOrSignUp}
                      autoComplete="off"
                      className="mt-5 space-y-3.5"
                    >
                      {mode === 'signup' && (
                        <>
                          <input
                            required
                            type="text"
                            autoComplete="off"
                            value={firstName}
                            onChange={(e) => setFirstName(e.target.value)}
                            className="input-field"
                            placeholder="First Name"
                          />
                          <input
                            type="text"
                            autoComplete="off"
                            value={middleName}
                            onChange={(e) => setMiddleName(e.target.value)}
                            className="input-field"
                            placeholder="Middle Name (optional)"
                          />
                          <input
                            required
                            type="text"
                            autoComplete="off"
                            value={lastName}
                            onChange={(e) => setLastName(e.target.value)}
                            className="input-field"
                            placeholder="Last Name"
                          />
                          <input
                            type="text"
                            autoComplete="off"
                            value={referralCode}
                            onChange={(e) =>
                              setReferralCode(e.target.value.toUpperCase())
                            }
                            className="input-field"
                            placeholder="Referral code (optional)"
                          />
                        </>
                      )}

                      <input
                        required
                        type="email"
                        autoComplete="off"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="input-field"
                        placeholder="Email address"
                      />

                      <div className="relative">
                        <input
                          required
                          type={showPw ? 'text' : 'password'}
                          autoComplete={mode === 'signup' ? 'new-password' : 'off'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className="input-field pr-10"
                          placeholder="Password"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPw(!showPw)}
                          aria-label={showPw ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                        >
                          {showPw ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>

                      {mode === 'signin' && (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              setSupportEmail(email || '');
                              setShowSupportModal(true);
                            }}
                            className="flex items-center gap-1 font-medium text-muted-foreground transition-colors hover:text-primary"
                          >
                            <LifeBuoy className="h-3.5 w-3.5" />
                            Having trouble signing in?
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setMode('forgot-password');
                              clearSensitiveFields();
                              setErrorMessage(null);
                            }}
                            className="font-semibold text-primary hover:underline"
                          >
                            Forgot password?
                          </button>
                        </div>
                      )}

                      {mode === 'signup' && (
                        <>
                          <div className="flex items-start gap-2.5 py-1">
                            <input
                              type="checkbox"
                              id="terms"
                              checked={agreedToTerms}
                              onChange={(e) =>
                                setAgreedToTerms(e.target.checked)
                              }
                              style={{ accentColor: 'hsl(var(--primary))' }}
                              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                            />
                            <div className="text-xs leading-relaxed text-muted-foreground">
                              I agree to the{' '}
                              <button
                                type="button"
                                onClick={() => setLegalSlug('terms')}
                                className="font-semibold text-primary underline-offset-4 hover:underline"
                              >
                                Terms &amp; Conditions
                              </button>{' '}
                              and{' '}
                              <button
                                type="button"
                                onClick={() => setLegalSlug('privacy-policy')}
                                className="font-semibold text-primary underline-offset-4 hover:underline"
                              >
                                Privacy Policy
                              </button>
                              .
                            </div>
                          </div>
                          <div className="pt-1 text-center">
                            <button
                              type="button"
                              onClick={() => {
                                setSupportEmail('');
                                setShowSupportModal(true);
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-primary"
                            >
                              <LifeBuoy className="h-3.5 w-3.5" />
                              Having trouble signing up? Contact support
                            </button>
                          </div>
                        </>
                      )}

                      {mode === 'signin' && biometricReady && (
                        <>
                          <button
                            type="button"
                            onClick={handleBiometricSignIn}
                            disabled={biometricBusy || busy}
                            className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-primary/40 bg-primary/10 py-3 font-semibold text-primary transition hover:bg-primary/15 disabled:opacity-50"
                          >
                            {biometricBusy ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                Verifying...
                              </>
                            ) : (
                              <>
                                <Fingerprint className="h-5 w-5" />
                                Sign in with Biometrics
                              </>
                            )}
                          </button>
                          <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
                            <div className="flex-1 border-t border-border" />
                            <span>or use password</span>
                            <div className="flex-1 border-t border-border" />
                          </div>
                        </>
                      )}

                      <button
                        type="submit"
                        disabled={busy}
                        className="btn-primary mt-2 w-full py-3 disabled:opacity-50"
                      >
                        {busy ? (
                          <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                        ) : mode === 'signin' ? (
                          'Sign In'
                        ) : (
                          'Create Account'
                        )}
                      </button>
                    </form>
                  </>
                )}

                {mode === 'new-device-otp' && (
                  <form
                    onSubmit={handleVerifyNewDeviceOTP}
                    autoComplete="off"
                    className="mt-5 space-y-4"
                  >
                    <p className="text-sm text-muted-foreground">
                      We sent a 6-digit verification code to{' '}
                      <strong>{email}</strong> because this device hasn&apos;t
                      been registered yet. Once verified, you won&apos;t need to
                      verify this device again even if your network or IP changes.
                    </p>
                    <SpamNotice />
                    <div className="relative">
                      <KeyRound className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <input
                        required
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={newDeviceOtp}
                        onChange={(e) =>
                          setNewDeviceOtp(e.target.value.replace(/\D/g, ''))
                        }
                        className="input-field pl-10 text-center text-lg tracking-widest"
                        placeholder="000000"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy || newDeviceOtp.length !== 6}
                      className="btn-primary w-full py-3 disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                      ) : (
                        'Trust Device & Sign In'
                      )}
                    </button>
                    <ResendButton onClick={handleResendNewDeviceOTP} />
                    <button
                      type="button"
                      onClick={() => {
                        setMode('signin');
                        setNewDeviceOtp('');
                        setPendingDeviceId('');
                        setErrorMessage(null);
                      }}
                      className="w-full text-sm text-muted-foreground hover:text-foreground"
                    >
                      Back to Sign In
                    </button>
                  </form>
                )}

                {mode === 'signup-unverified' && (
                  <div className="mt-5 space-y-4 text-center">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/10 text-amber-500">
                      <ShieldAlert className="h-6 w-6" />
                    </div>
                    <p className="text-sm text-muted-foreground">
                      You haven&apos;t verified your account yet. Please verify
                      your email address (<strong>{email}</strong>) to access
                      your wallet and features.
                    </p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        if (busy) return;
                        setBusy(true);
                        try {
                          await handleTriggerSignupOTP(
                            email.trim().toLowerCase()
                          );
                        } catch (err: any) {
                          setErrorMessage(
                            getSafeAuthError(
                              err,
                              'Failed to send verification code'
                            )
                          );
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="btn-primary w-full py-3 disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                      ) : (
                        'Verify First (Send Code)'
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('signin');
                        clearSensitiveFields();
                        setErrorMessage(null);
                      }}
                      className="w-full text-sm text-muted-foreground hover:text-foreground"
                    >
                      Back to Sign In
                    </button>
                  </div>
                )}

                {mode === 'signup-otp' && (
                  <form
                    onSubmit={handleVerifySignupOTP}
                    autoComplete="off"
                    className="mt-5 space-y-4"
                  >
                    <p className="text-sm text-muted-foreground">
                      We sent a 6-digit verification code to{' '}
                      <strong>{email}</strong>. Enter the code below to activate
                      your VevuPay account.
                    </p>
                    <SpamNotice />
                    <div className="relative">
                      <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <input
                        required
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={signupOtp}
                        onChange={(e) =>
                          setSignupOtp(e.target.value.replace(/\D/g, ''))
                        }
                        className="input-field pl-10 text-center text-lg tracking-widest"
                        placeholder="000000"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy || signupOtp.length !== 6}
                      className="btn-primary w-full py-3 disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                      ) : (
                        'Verify Email & Continue'
                      )}
                    </button>
                    <ResendButton onClick={handleResendSignupOTP} />
                    <button
                      type="button"
                      onClick={() => {
                        clearAuthFlowStorage();
                        setMode('signup');
                        clearSensitiveFields();
                        setErrorMessage(null);
                        setResendSeconds(0);
                      }}
                      className="w-full text-sm text-muted-foreground hover:text-foreground"
                    >
                      Back to Sign Up
                    </button>
                  </form>
                )}

                {mode === 'forgot-password' && (
                  <form
                    onSubmit={handleSendOTP}
                    autoComplete="off"
                    className="mt-5 space-y-4"
                  >
                    <p className="text-sm text-muted-foreground">
                      Enter your email address and we&apos;ll send you a 6-digit
                      verification code if an account matches.
                    </p>
                    <div className="relative">
                      <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <input
                        required
                        type="email"
                        autoComplete="off"
                        value={forgotEmail}
                        onChange={(e) => setForgotEmail(e.target.value)}
                        className="input-field pl-10"
                        placeholder="you@example.com"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="btn-primary w-full py-3 disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                      ) : (
                        'Send Verification Code'
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('signin');
                        clearSensitiveFields();
                        setErrorMessage(null);
                      }}
                      className="w-full text-sm text-muted-foreground hover:text-foreground"
                    >
                      Back to Sign In
                    </button>
                  </form>
                )}

                {mode === 'otp-verify' && (
                  <form
                    onSubmit={handleVerifyOTP}
                    autoComplete="off"
                    className="mt-5 space-y-4"
                  >
                    <p className="text-sm text-muted-foreground">
                      If an account matches <strong>{forgotEmail}</strong>, a
                      6-digit code was sent. Enter it below.
                    </p>
                    <SpamNotice />
                    <div className="relative">
                      <KeyRound className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <input
                        required
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={otpCode}
                        onChange={(e) =>
                          setOtpCode(e.target.value.replace(/\D/g, ''))
                        }
                        className="input-field pl-10 text-center text-lg tracking-widest"
                        placeholder="000000"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy || otpCode.length !== 6}
                      className="btn-primary w-full py-3 disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                      ) : (
                        'Verify Code'
                      )}
                    </button>
                    <ResendButton onClick={handleResendPasswordOTP} />
                    <button
                      type="button"
                      onClick={() => {
                        setMode('forgot-password');
                        setOtpCode('');
                        setResendSeconds(0);
                        clearAuthFlowStorage();
                        setErrorMessage(null);
                      }}
                      className="w-full text-sm text-muted-foreground hover:text-foreground"
                    >
                      Change email address
                    </button>
                  </form>
                )}

                {mode === 'reset-password' && (
                  <form
                    onSubmit={handleResetPassword}
                    autoComplete="off"
                    className="mt-5 space-y-4"
                  >
                    <p className="text-sm text-muted-foreground">
                      Code verified! Please enter your new password.
                    </p>
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <input
                        required
                        type={showNewPw ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className="input-field pl-10 pr-10"
                        placeholder="New Password"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPw(!showNewPw)}
                        aria-label={
                          showNewPw ? 'Hide new password' : 'Show new password'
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
                    <button
                      type="submit"
                      disabled={busy}
                      className="btn-primary w-full py-3 disabled:opacity-50"
                    >
                      {busy ? (
                        <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                      ) : (
                        'Update Password'
                      )}
                    </button>
                  </form>
                )}
              </div>
            </div>
          </div>

          <p className="mt-8 text-center text-[11px] text-muted-foreground">
            Developed and owned by{' '}
            <span className="font-semibold text-foreground/70">
              Vevu Technologies
            </span>
          </p>
        </div>
      </div>

      {showSupportModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Report login or signup issue"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-in fade-in"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-bold text-foreground">
                Report Login / Signup Issue
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowSupportModal(false);
                  setSupportSubmitted(false);
                }}
                aria-label="Close support modal"
                className="rounded-lg p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {supportSubmitted ? (
              <div className="space-y-3 py-6 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-green-500/10 text-xl font-bold text-green-500">
                  ✓
                </div>
                <h4 className="font-bold text-foreground">Report Received</h4>
                <p className="text-sm text-muted-foreground">
                  We've received your message and sent a confirmation email to
                  your inbox. We'll get back to you soon.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setShowSupportModal(false);
                    setSupportSubmitted(false);
                  }}
                  className="mt-4 w-full rounded-xl bg-primary py-2.5 font-semibold text-primary-foreground shadow-md"
                >
                  Close
                </button>
              </div>
            ) : (
              <form onSubmit={handleUnauthSupportSubmit} className="space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Your Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={supportEmail}
                    onChange={(e) => setSupportEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full rounded-xl border border-border bg-secondary p-3 text-sm text-foreground outline-none focus:border-primary"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Describe Your Issue
                  </label>
                  <textarea
                    required
                    rows={4}
                    value={supportMessage}
                    onChange={(e) => setSupportMessage(e.target.value)}
                    placeholder="Tell us what happened when trying to sign in or create an account..."
                    className="w-full rounded-xl border border-border bg-secondary p-3 text-sm text-foreground outline-none focus:border-primary"
                  />
                </div>
                <button
                  type="submit"
                  disabled={supportSubmitting}
                  className="w-full rounded-xl bg-primary py-3 font-semibold text-primary-foreground shadow-md transition hover:opacity-95 disabled:opacity-50"
                >
                  {supportSubmitting ? (
                    <Loader2 className="mx-auto h-4 w-4 animate-spin" />
                  ) : (
                    'Send Support Report'
                  )}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {legalSlug && (
        <LegalModal
          slug={legalSlug}
          onClose={() => setLegalSlug(null)}
        />
      )}
    </div>
  );
}
