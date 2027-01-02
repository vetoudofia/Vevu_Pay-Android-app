
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, useEffect, useRef, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowLeft,
  Copy,
  Loader2,
  Building2,
  CheckCircle,
  Eye,
  EyeOff,
  ShieldCheck,
  Volume2,
  VolumeX,
  Share2,
  AlertCircle,
} from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import {
  callEdgeFunction,
  EdgeFunctionError,
  supabase,
} from "@/lib/supabase";
import { fetchWalletBalance } from "@/lib/user-data";
import { RecentActivity } from "@/components/RecentActivity";

export const Route = createFileRoute("/_authenticated/fund-wallet")({
  head: () => ({
    meta: [{ title: "Fund wallet — VevuPay" }],
  }),
  component: FundWallet,
});

interface VirtualAccount {
  account_number: string;
  bank: string;
  account_name?: string;
}

interface FundProfile {
  phone: string | null;
  virtual_account_number: string | null;
  virtual_account_bank: string | null;
  virtual_account_name: string | null;
}

const SOUND_STORAGE_KEY = "vevupay_deposit_chime_enabled";
const CREDITED_BADGE_DURATION_MS = 4000;
const BALANCE_HIGHLIGHT_DURATION_MS = 1600;

const NGN_FORMATTER = new Intl.NumberFormat("en-NG", {
  style: "currency",
  currency: "NGN",
  minimumFractionDigits: 2,
});

function getDisplayBankName(bank?: string | null): string {
  const value = String(bank || "").trim();

  if (
    !value ||
    /9\s*psb/i.test(value) ||
    /9 payment service bank/i.test(value)
  ) {
    return "9 Payment Service Bank (9PSB)";
  }

  return value;
}

// Accepts:
// 09012345678
// +2349012345678
// 2349012345678
// Returns the normalized 11-digit Nigerian format.
function normalizeNigerianPhone(phone?: string | null): string {
  const digits = String(phone || "").replace(/\D/g, "");

  if (digits.startsWith("234") && digits.length === 13) {
    return `0${digits.slice(3)}`;
  }

  if (digits.length === 11 && digits.startsWith("0")) {
    return digits;
  }

  return digits;
}

function isValidNigerianPhone(phone?: string | null): boolean {
  const digits = String(phone || "").replace(/\D/g, "");

  return (
    /^0\d{10}$/.test(digits) ||
    /^234\d{10}$/.test(digits)
  );
}

function readStoredSoundPreference(): boolean {
  if (typeof window === "undefined") return true;

  try {
    const saved = window.localStorage.getItem(SOUND_STORAGE_KEY);
    if (saved === null) return true;
    return saved === "true";
  } catch {
    return true;
  }
}

function playDepositChime() {
  if (typeof window === "undefined") return;

  const AudioContextClass =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;

  if (!AudioContextClass) return;

  try {
    const ctx = new AudioContextClass();

    if (ctx.state === "suspended") {
      void ctx.resume();
    }

    const now = ctx.currentTime;

    const notes = [
      { freq: 1046.5, start: now, duration: 0.14 },
      { freq: 1567.98, start: now + 0.11, duration: 0.24 },
    ];

    notes.forEach(({ freq, start, duration }) => {
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();

      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(freq, start);

      gainNode.gain.setValueAtTime(0.0001, start);
      gainNode.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gainNode.gain.exponentialRampToValueAtTime(
        0.0001,
        start + duration,
      );

      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);

      oscillator.start(start);
      oscillator.stop(start + duration + 0.02);
    });

    window.setTimeout(() => {
      void ctx.close();
    }, 600);
  } catch {
    // Ignore autoplay/audio errors.
  }
}

function FundWallet() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const handleBack = useCallback(() => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      window.history.back();
      return;
    }

    void navigate({ to: "/dashboard" });
  }, [navigate]);

  const [showBalance, setShowBalance] = useState(() => {
    if (typeof window === "undefined") return true;

    const saved = localStorage.getItem("vevupay_show_balance");
    return saved !== null ? saved === "true" : true;
  });

  useEffect(() => {
    localStorage.setItem("vevupay_show_balance", String(showBalance));
  }, [showBalance]);

  const [chimeEnabled, setChimeEnabled] = useState<boolean>(() =>
    readStoredSoundPreference(),
  );

  const [recentCredit, setRecentCredit] = useState<{
    id: number;
    label: string;
  } | null>(null);

  const [badgeEntered, setBadgeEntered] = useState(false);
  const [balanceHighlighted, setBalanceHighlighted] = useState(false);

  const creditedBadgeTimeoutRef = useRef<number | undefined>(undefined);
  const balanceHighlightTimeoutRef = useRef<number | undefined>(undefined);
  const badgeEnterRafRef = useRef<number | undefined>(undefined);
  const creditCounterRef = useRef(0);
  const previousBalanceRef = useRef<number | null>(null);
  const hasInitializedBalanceRef = useRef(false);

  const clearCreditFeedbackTimers = useCallback(() => {
    if (creditedBadgeTimeoutRef.current !== undefined) {
      window.clearTimeout(creditedBadgeTimeoutRef.current);
      creditedBadgeTimeoutRef.current = undefined;
    }

    if (balanceHighlightTimeoutRef.current !== undefined) {
      window.clearTimeout(balanceHighlightTimeoutRef.current);
      balanceHighlightTimeoutRef.current = undefined;
    }

    if (
      badgeEnterRafRef.current !== undefined &&
      typeof window !== "undefined"
    ) {
      window.cancelAnimationFrame(badgeEnterRafRef.current);
      badgeEnterRafRef.current = undefined;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearCreditFeedbackTimers();
    };
  }, [clearCreditFeedbackTimers]);

  useEffect(() => {
    previousBalanceRef.current = null;
    hasInitializedBalanceRef.current = false;

    setRecentCredit(null);
    setBadgeEntered(false);
    setBalanceHighlighted(false);

    clearCreditFeedbackTimers();
  }, [user?.id, clearCreditFeedbackTimers]);

  const handleToggleChime = () => {
    setChimeEnabled((prev) => {
      const next = !prev;

      try {
        window.localStorage.setItem(SOUND_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors.
      }

      if (next) {
        playDepositChime();
      }

      return next;
    });
  };

  const { data: wallet, isLoading: isWalletLoading } = useQuery({
    queryKey: ["wallet", user?.id],
    enabled: !!user,
    staleTime: 10_000,
    refetchOnWindowFocus: true,
    queryFn: () => fetchWalletBalance(user!.id),
  });

  useEffect(() => {
    if (!user?.id) return;

    const channel = supabase
      .channel(`fund-wallet-balance-${user.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "wallets",
          filter: `user_id=eq.${user.id}`,
        },
        () => {
          void queryClient.invalidateQueries({
            queryKey: ["wallet", user.id],
          });

          void queryClient.invalidateQueries({
            queryKey: ["recent-tx", user.id],
          });

          void queryClient.invalidateQueries({
            queryKey: ["transactions", user.id],
          });
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [user?.id, queryClient]);

  const balance = Number(wallet?.balance ?? 0);

  useEffect(() => {
    if (!user?.id || isWalletLoading || wallet === undefined) return;

    if (!hasInitializedBalanceRef.current) {
      hasInitializedBalanceRef.current = true;
      previousBalanceRef.current = balance;
      return;
    }

    const previousBalance = previousBalanceRef.current ?? balance;
    const delta = Number((balance - previousBalance).toFixed(2));

    if (delta > 0) {
      const formattedCredit = NGN_FORMATTER.format(delta);
      const formattedNewBalance = NGN_FORMATTER.format(balance);

      clearCreditFeedbackTimers();

      creditCounterRef.current += 1;

      setBadgeEntered(false);
      setBalanceHighlighted(true);

      setRecentCredit({
        id: creditCounterRef.current,
        label: `+${formattedCredit} Just Credited`,
      });

      if (typeof window !== "undefined") {
        badgeEnterRafRef.current = window.requestAnimationFrame(() => {
          setBadgeEntered(true);
        });
      } else {
        setBadgeEntered(true);
      }

      balanceHighlightTimeoutRef.current = window.setTimeout(() => {
        setBalanceHighlighted(false);
      }, BALANCE_HIGHLIGHT_DURATION_MS);

      creditedBadgeTimeoutRef.current = window.setTimeout(() => {
        setRecentCredit(null);
        setBadgeEntered(false);
      }, CREDITED_BADGE_DURATION_MS);

      toast.success(`Wallet funded with ${formattedCredit}`, {
        description: `New balance: ${formattedNewBalance}`,
      });

      if (chimeEnabled) {
        playDepositChime();
      }

      void queryClient.invalidateQueries({
        queryKey: ["recent-tx", user.id],
      });

      void queryClient.invalidateQueries({
        queryKey: ["transactions", user.id],
      });
    }

    previousBalanceRef.current = balance;
  }, [
    balance,
    wallet,
    isWalletLoading,
    user?.id,
    chimeEnabled,
    queryClient,
    clearCreditFeedbackTimers,
  ]);

  const formattedBalance = balance.toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const displayBalance = showBalance
    ? `₦${formattedBalance}`
    : "₦••••••••";

  const {
    data: profile,
    isLoading: isProfileLoading,
    refetch: refetchProfile,
  } = useQuery<FundProfile | null>({
    queryKey: ["fund-profile", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select(`
          phone,
          virtual_account_number,
          virtual_account_bank,
          virtual_account_name
        `)
        .eq("id", user!.id)
        .maybeSingle();

      if (error) {
        throw error;
      }

      return data as FundProfile | null;
    },
  });

  const [createdAccount, setCreatedAccount] =
    useState<VirtualAccount | null>(null);

  const virtualAccount: VirtualAccount | null =
    profile?.virtual_account_number
      ? {
          account_number: profile.virtual_account_number,
          bank: getDisplayBankName(profile.virtual_account_bank),
          account_name: profile.virtual_account_name || undefined,
        }
      : createdAccount;

  const hasReservedAccount = !!virtualAccount?.account_number;

  const [submitting, setSubmitting] = useState(false);
  const [accountError, setAccountError] = useState("");
  const [accountDiagnostics, setAccountDiagnostics] =
    useState<EdgeFunctionError | null>(null);

  // Phone prompt is displayed automatically for users
  // who do not already have a virtual account.
  const [showPhonePrompt, setShowPhonePrompt] = useState(false);
  const [phoneInput, setPhoneInput] = useState("");

  useEffect(() => {
    if (!isProfileLoading && !hasReservedAccount) {
      setShowPhonePrompt(true);
    }

    if (hasReservedAccount) {
      setShowPhonePrompt(false);
    }
  }, [isProfileLoading, hasReservedAccount]);

  // --------------------------------------------------
  // CREATE PERMANENT 9PSB VIRTUAL ACCOUNT
  // --------------------------------------------------

  const handleCreateAccount = async (submittedPhone: string) => {
    if (!user) {
      toast.error("Please sign in to continue.");
      return;
    }

    if (submitting || hasReservedAccount) return;

    if (!isValidNigerianPhone(submittedPhone)) {
      setAccountError("Please enter a valid Nigerian phone number.");
      return;
    }

    const normalizedPhone = normalizeNigerianPhone(submittedPhone);

    setSubmitting(true);
    setAccountError("");
    setAccountDiagnostics(null);

    try {
      const res = await callEdgeFunction<{
        success?: boolean;
        needsPhone?: boolean;
        message?: string;
        error?: string;
        accountNumber?: string;
        bankName?: string;
        accountName?: string;
      }>("create-silpay-virtual-account", {
        phone: normalizedPhone,
      });

      if (res?.needsPhone) {
        setShowPhonePrompt(true);
        setAccountError(
          res.message ||
            "Please enter a valid Nigerian phone number.",
        );
        return;
      }

      if (!res?.success || !res.accountNumber) {
        throw new Error(
          res?.message ||
            res?.error ||
            "Unable to create your virtual account.",
        );
      }

      setShowPhonePrompt(false);
      setPhoneInput("");

      setCreatedAccount({
        account_number: res.accountNumber,
        bank: getDisplayBankName(res.bankName),
        account_name: res.accountName,
      });

      await refetchProfile();

      toast.success("Your 9PSB account number is ready!");
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : "Unable to create your account number. Please try again.";

      setAccountError(message);

      if (err instanceof EdgeFunctionError) {
        setAccountDiagnostics(err);

        console.error("VevuPay virtual account creation failed:", {
          message: err.message,
          status: err.status,
          code: err.code,
          step: err.step,
          details: err.details,
          hint: err.hint,
          responseData: err.responseData,
        });
      } else {
        console.error("VevuPay virtual account creation error:", err);
      }

      // Keep the phone prompt open so the user can retry.
      setShowPhonePrompt(true);

      toast.error(message);

      await refetchProfile();
    } finally {
      setSubmitting(false);
    }
  };

  // --------------------------------------------------
  // COPY AND SHARE ACCOUNT DETAILS
  // --------------------------------------------------

  const [copied, setCopied] = useState(false);
  const [isSharingAccount, setIsSharingAccount] = useState(false);

  const copyToClipboard = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);

      setCopied(true);
      toast.success("Account number copied!");

      window.setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      toast.error("Unable to copy account number.");
    }
  };

  const shareVirtualAccount = async (account: VirtualAccount) => {
    if (isSharingAccount) return;

    const lines = [
      "VevuPay Funding Details",
      `Bank Name: ${getDisplayBankName(account.bank)}`,
      `Account Number: ${account.account_number}`,
    ];

    if (account.account_name) {
      lines.push(`Account Name: ${account.account_name}`);
    }

    const summary = lines.join("\n");

    setIsSharingAccount(true);

    try {
      if (
        typeof navigator !== "undefined" &&
        typeof navigator.share === "function"
      ) {
        try {
          await navigator.share({
            title: "VevuPay Account Details",
            text: summary,
          });

          return;
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") {
            return;
          }
        }
      }

      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(summary);
        toast.success("Account details copied to share!");
      } else {
        toast.error("Sharing is not supported on this device.");
      }
    } catch {
      toast.error("Unable to share account details.");
    } finally {
      setIsSharingAccount(false);
    }
  };

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleBack}
              aria-label="Go back"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-secondary/60 text-foreground transition hover:border-primary hover:bg-secondary"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>

            <div>
              <h1 className="text-2xl font-bold">Fund Wallet</h1>
              <p className="text-sm text-muted-foreground">
                Add money to your VevuPay wallet
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-gray-100 bg-card px-4 py-2 text-right shadow-sm dark:border-gray-700">
            <div className="flex items-center justify-end gap-2">
              <p className="text-xs text-muted-foreground">Balance</p>

              <button
                type="button"
                onClick={handleToggleChime}
                aria-pressed={chimeEnabled}
                aria-label={
                  chimeEnabled
                    ? "Mute deposit chime"
                    : "Unmute deposit chime"
                }
                title={
                  chimeEnabled
                    ? "Deposit chime on (click to mute)"
                    : "Deposit chime muted (click to unmute)"
                }
                className="rounded p-0.5 text-muted-foreground hover:bg-secondary/80"
              >
                {chimeEnabled ? (
                  <Volume2 className="h-3.5 w-3.5" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowBalance(!showBalance)}
                aria-label={
                  showBalance
                    ? "Hide wallet balance"
                    : "Show wallet balance"
                }
                className="rounded p-0.5 hover:bg-secondary/80"
              >
                {showBalance ? (
                  <EyeOff className="h-3.5 w-3.5 text-muted-foreground" />
                ) : (
                  <Eye className="h-3.5 w-3.5 text-muted-foreground" />
                )}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <p
                className={`text-xl font-bold transition-colors duration-300 ${
                  balanceHighlighted && showBalance
                    ? "text-emerald-600 dark:text-emerald-400"
                    : ""
                }`}
              >
                {displayBalance}
              </p>

              {recentCredit && (
                <span
                  key={recentCredit.id}
                  role="status"
                  aria-live="polite"
                  className={`inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-500/30 transition-all duration-300 ease-out motion-reduce:transition-none dark:text-emerald-400 ${
                    badgeEntered
                      ? "translate-y-0 scale-100 opacity-100"
                      : "translate-y-1 scale-95 opacity-0"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 animate-ping rounded-full bg-emerald-500 motion-reduce:animate-none"
                  />
                  <span>{recentCredit.label}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        {hasReservedAccount && virtualAccount && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card/80 px-3.5 py-2.5 shadow-sm">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Building2 className="h-3.5 w-3.5 shrink-0 text-primary" />

                <span className="truncate">
                  Bank Name: {getDisplayBankName(virtualAccount.bank)}
                </span>

                {virtualAccount.account_name && (
                  <span className="truncate">
                    • {virtualAccount.account_name}
                  </span>
                )}
              </div>

              <p className="mt-0.5 font-mono text-sm font-bold tracking-wider text-foreground">
                {virtualAccount.account_number}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  void copyToClipboard(virtualAccount.account_number)
                }
                className="inline-flex items-center gap-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs font-medium transition hover:bg-secondary/70"
              >
                {copied ? (
                  <>
                    <CheckCircle className="h-3.5 w-3.5 text-emerald-500" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  void shareVirtualAccount(virtualAccount)
                }
                disabled={isSharingAccount}
                className="inline-flex items-center gap-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs font-medium transition hover:bg-secondary/70 disabled:opacity-50"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span>
                  {isSharingAccount ? "Sharing..." : "Share"}
                </span>
              </button>
            </div>
          </div>
        )}
      </header>

      <div className="card-elevated space-y-4 p-5">
        <div className="flex items-center gap-2">
          <Building2 className="h-5 w-5 text-primary" />
          <h2 className="font-semibold">Bank Transfer</h2>
        </div>

        {isProfileLoading && !profile && (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading your account details...
          </div>
        )}

        {hasReservedAccount && virtualAccount && (
          <div className="rounded-xl bg-secondary/50 p-4">
            <p className="text-xs uppercase tracking-wider text-muted-foreground">
              Bank Name: {getDisplayBankName(virtualAccount.bank)}
            </p>

            <p className="mt-1 font-mono text-2xl font-bold tracking-wider">
              {virtualAccount.account_number}
            </p>

            {virtualAccount.account_name && (
              <p className="mt-1 text-sm text-muted-foreground">
                {virtualAccount.account_name}
              </p>
            )}

            <div className="mt-3 flex items-center justify-between">
              <div className="flex items-center gap-2 rounded-lg bg-success/10 p-2 text-xs text-success">
                <CheckCircle className="h-3.5 w-3.5" />
                <span>Credited automatically</span>
              </div>

              <button
                type="button"
                onClick={() =>
                  void copyToClipboard(virtualAccount.account_number)
                }
                className="rounded-lg p-2 hover:bg-secondary"
              >
                {copied ? (
                  <CheckCircle className="h-4 w-4 text-success" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </button>
            </div>

            <p className="mt-3 text-xs text-muted-foreground">
              Transfer from any supported Nigerian bank to this
              account number. Your VevuPay wallet will be credited
              automatically after the payment provider confirms the
              deposit.
            </p>
          </div>
        )}

        {!isProfileLoading && !hasReservedAccount && (
          <div className="py-6 text-center">
            <div className="mb-3 inline-flex rounded-full bg-primary/10 p-3">
              <Building2 className="h-6 w-6 text-primary" />
            </div>

            <p className="text-sm font-semibold">
              Create your VevuPay account number
            </p>

            <p className="mx-auto mt-1 mb-4 max-w-sm text-xs text-muted-foreground">
              Get your dedicated 9PSB virtual account. You can use
              it to fund your VevuPay wallet through bank transfers.
            </p>

            {accountError && (
              <div className="mb-4 space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-left">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />

                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-destructive">
                      Virtual Account Creation Failed
                    </h3>

                    <p className="mt-1 break-words text-sm text-foreground">
                      {accountError}
                    </p>
                  </div>
                </div>

                {accountDiagnostics && (
                  <div className="space-y-2 rounded-lg border border-border bg-background p-3">
                    <p className="text-xs font-bold uppercase tracking-wider">
                      Technical Diagnostics
                    </p>

                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div>
                        <p className="text-muted-foreground">HTTP Status</p>
                        <p className="font-semibold">
                          {accountDiagnostics.status ?? "Not available"}
                        </p>
                      </div>

                      <div>
                        <p className="text-muted-foreground">Error Code</p>
                        <p className="break-all font-semibold">
                          {accountDiagnostics.code || "Not supplied"}
                        </p>
                      </div>

                      <div className="col-span-2">
                        <p className="text-muted-foreground">Failure Stage</p>
                        <p className="break-words font-semibold">
                          {accountDiagnostics.step ||
                            "Not supplied by backend"}
                        </p>
                      </div>
                    </div>

                    {accountDiagnostics.details && (
                      <div>
                        <p className="text-xs text-muted-foreground">
                          Details
                        </p>
                        <p className="break-words text-xs">
                          {accountDiagnostics.details}
                        </p>
                      </div>
                    )}

                    {accountDiagnostics.hint && (
                      <div>
                        <p className="text-xs text-muted-foreground">Hint</p>
                        <p className="break-words text-xs">
                          {accountDiagnostics.hint}
                        </p>
                      </div>
                    )}

                    {accountDiagnostics.responseData !== undefined && (
                      <details className="text-xs">
                        <summary className="cursor-pointer font-semibold">
                          View Full Server Response
                        </summary>

                        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-secondary p-3 font-mono text-[11px]">
                          {JSON.stringify(
                            accountDiagnostics.responseData,
                            null,
                            2,
                          )}
                        </pre>
                      </details>
                    )}
                  </div>
                )}

                {!accountDiagnostics && (
                  <p className="text-xs text-muted-foreground">
                    No structured server diagnostics were returned.
                    Check the browser console for additional information.
                  </p>
                )}
              </div>
            )}

            {showPhonePrompt && (
              <div className="mb-4 space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-4 text-left">
                <div>
                  <h3 className="text-sm font-semibold">
                    Enter Your Phone Number
                  </h3>

                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Enter your Nigerian phone number to create your
                    dedicated 9PSB virtual account. This number will
                    be used for your SilPay customer registration.
                  </p>
                </div>

                <label
                  htmlFor="virtual-account-phone"
                  className="block text-xs font-medium"
                >
                  Nigerian Phone Number
                </label>

                <input
                  id="virtual-account-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="09012345678"
                  value={phoneInput}
                  onChange={(e) => {
                    setPhoneInput(e.target.value);
                    setAccountError("");
                    setAccountDiagnostics(null);
                  }}
                  disabled={submitting}
                  className="w-full rounded-lg border border-border bg-background px-3 py-3 text-sm outline-none focus:border-primary"
                />

                <p className="text-[11px] text-muted-foreground">
                  Accepted formats: 09012345678, +2349012345678
                  or 2349012345678.
                </p>

                <button
                  type="button"
                  disabled={
                    submitting || !isValidNigerianPhone(phoneInput)
                  }
                  onClick={() =>
                    void handleCreateAccount(
                      normalizeNigerianPhone(phoneInput),
                    )
                  }
                  className="btn-primary inline-flex w-full items-center justify-center gap-2 px-4 py-3 disabled:opacity-50"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Creating Account...
                    </>
                  ) : (
                    "Continue and Create Account"
                  )}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <RecentActivity userId={user?.id} limit={5} />

      <div className="space-y-2">
        <div className="rounded-lg bg-secondary/30 p-3 text-center text-xs text-muted-foreground">
          Deposits are credited after payment confirmation.
        </div>

        <div className="flex items-center justify-center gap-1.5 py-1 text-xs text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-primary/70" />

          <span>
            Wallet funding securely processed through SilPay
          </span>
        </div>
      </div>
    </div>
  );
}
