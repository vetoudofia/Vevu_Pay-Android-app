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
  validateSearch: (search: Record<string, unknown>) => ({
    ref: typeof search.ref === 'string' ? search.ref : undefined,
    reason: typeof search.reason === 'string' ? search.reason : undefined,
    email: typeof search.email === 'string' ? search.email : undefined,
  }),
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
  | 'forgot-password'
  | 'otp-verify'
  | 'reset-password';

interface LoginRateLimitResponse {
  success: boolean;
  code?: string;
  error?: string;
  email?: string;
  activeSessionId?: string;
  session?: {
    access_token: string;
    refresh_token: string;
  };
}

const ACTIVE_SESSION_STORAGE_KEY = 'vevupay_active_session_id';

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
  const searchParams = Route.useSearch();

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

  const clearSensitiveFields = () => {
    setPassword('');
    setNewPassword('');
    setSignupOtp('');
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
    if (searchParams.ref) {
      setReferralCode(searchParams.ref.trim().toUpperCase());
      setMode('signup');
    }

    if (searchParams.reason === 'new-device') {
      setNewDeviceWarning(true);
      setMode('signin');
      if (searchParams.email) {
        const normalized = searchParams.email.trim().toLowerCase();
        setEmail(normalized);
        setForgotEmail(normalized);
      }
    }
  }, [searchParams.ref, searchParams.reason, searchParams.email]);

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

  const signInWithServerRateLimit = async (
    loginEmail: string,
    loginPassword: string
  ) => {
    const res = await callPublicEdgeFunction<LoginRateLimitResponse>(
      'login-with-rate-limit',
      { identifier: loginEmail, password: loginPassword }
    );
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

    return { user: sessionData.user };
  };

  const finalizeVerifiedSignIn = async (
    loginEmail: string,
    loginPassword: string,
    options?: {
      onPostVerifySuccess?: (userId: string) => Promise<void> | void;
      fallbackSignInMessage?: string;
    }
  ): Promise<boolean> => {
    const loginResult = await signInWithServerRateLimit(
      loginEmail,
      loginPassword
    );
    const signedInUser = loginResult.user;

    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .select('is_verified, is_frozen')
      .eq('id', signedInUser.id)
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
      return false;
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
      return false;
    }

    if (options?.onPostVerifySuccess) {
      await options.onPostVerifySuccess(signedInUser.id);
    }
    clearSensitiveFields();
    return true;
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
          const loggedIn = await finalizeVerifiedSignIn(
            normalizedEmail,
            password,
            {
              onPostVerifySuccess: async () => {
                await sendWelcomeNotification();
              },
            }
          );
          if (loggedIn) {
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
      toast.success('Password reset successful! Please sign in.');
      setMode('signin');
      setNewDeviceWarning(false);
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
        if (/expired|disabled|unrecognized|invalid/i.test(res.error || '')) {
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
      setNewDeviceWarning(false);
