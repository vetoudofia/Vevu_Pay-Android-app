import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  CheckCircle2,
  Plus,
  Search,
  ShieldCheck,
  ShieldAlert,
  Wallet,
  ArrowUpRight,
  Lock,
  KeyRound,
  X,
  Loader2,
  AlertCircle,
  Clock,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { SuccessScreen } from "@/components/SuccessScreen";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/_authenticated/withdraw")({
  head: () => ({ meta: [{ title: "Withdraw — VevuPay" }] }),
  component: WithdrawPage,
});

interface PaystackBank {
  code: string;
  name: string;
  slug?: string;
}

interface BeneficiaryRow {
  id: string;
  bank_code: string;
  bank_name: string;
  account_number: string;
  account_name: string;
  last_used_at: string | null;
  created_at: string;
}

interface WithdrawalRow {
  id: string;
  reference: string;
  amount: number;
  fee: number;
  total_debit: number;
  bank_name: string;
  account_number: string;
  account_name: string;
  status: "pending" | "processing" | "completed" | "failed" | "reversed";
  failure_reason: string | null;
  created_at: string;
}

interface WithdrawalSuccessReceipt {
  amount: number;
  reference?: string;
  status?: string;
  accountLabel?: string;
}

const ACTIVE_SESSION_STORAGE_KEY = "vevupay_active_session_id";
const MIN_WITHDRAWAL = 50;
const MAX_WITHDRAWAL = 100_000;
const MAX_DAILY_WITHDRAWAL = 300_000;
const FEE_FETCH_TIMEOUT_MS = 8_000;

async function withTimeout<T>(
  promiseLike: PromiseLike<T>,
  ms: number,
  timeoutMessage = "Request timed out due to a slow network connection.",
): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => reject(new Error(timeoutMessage)), ms);
  });

  try {
    return await Promise.race([Promise.resolve(promiseLike), timeoutPromise]);
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
  }
}

async function getEdgeErrorMessage(
  error: any,
  data: any,
  fallback = "Request failed. Please try again.",
): Promise<string> {
  if (typeof data?.error === "string" && data.error.trim()) {
    return data.error.trim();
  }

  const ctx = error?.context;
  if (ctx) {
    try {
      const clone = typeof ctx.clone === "function" ? ctx.clone() : ctx;
      if (typeof clone.json === "function") {
        const parsed = await clone.json();
        if (typeof parsed?.error === "string" && parsed.error.trim()) {
          return parsed.error.trim();
        }
        if (typeof parsed?.message === "string" && parsed.message.trim()) {
          return parsed.message.trim();
        }
      }
    } catch {
      // Fall back to text parsing below
    }

    try {
      const clone = typeof ctx.clone === "function" ? ctx.clone() : ctx;
      if (typeof clone.text === "function") {
        const rawText = await clone.text();
        if (rawText) {
          try {
            const parsed = JSON.parse(rawText);
            if (typeof parsed?.error === "string" && parsed.error.trim()) {
              return parsed.error.trim();
            }
          } catch {
            const trimmed = rawText.trim();
            if (trimmed && !trimmed.startsWith("<")) {
              return trimmed;
            }
          }
        }
      }
    } catch {
      // Ignore response stream errors
    }
  }

  if (typeof error?.message === "string" && error.message.trim()) {
    return error.message.trim();
  }

  return fallback;
}

export function getLagosCalendarDate(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function getPaystackTransferFee(amount: number): number {
  if (amount <= 5000) return 10;
  if (amount <= 50000) return 25;
  return 50;
}

export function getVevuPayServiceFee(amount: number): number {
  const raw = Math.round(amount * 0.005 * 100) / 100;
  return Math.min(200, Math.max(10, raw));
}

export function getStampDuty(amount: number): number {
  return amount >= 10000 ? 50 : 0;
}

export function calculateWithdrawalBreakdown(params: {
  amount: number;
  hasUsedDailyFreeSlotToday: boolean;
}) {
  const amount = Math.max(0, Math.round(params.amount * 100) / 100);
  if (amount <= 0) {
    return {
      amount: 0,
      isFreeWithdrawal: false,
      vevupayFee: 0,
      paystackFee: 0,
      absorbedPaystackFee: 0,
      stampDuty: 0,
      totalFees: 0,
      totalDebit: 0,
      bankReceives: 0,
    };
  }

  const providerTransferCost = getPaystackTransferFee(amount);
  const qualifiesForFree =
    !params.hasUsedDailyFreeSlotToday && amount >= 50 && amount < 2001;

  if (qualifiesForFree) {
    return {
      amount,
      isFreeWithdrawal: true,
      vevupayFee: 0,
      paystackFee: 0,
      absorbedPaystackFee: providerTransferCost,
      stampDuty: 0,
      totalFees: 0,
      totalDebit: amount,
      bankReceives: amount,
    };
  }

  const vevupayFee = getVevuPayServiceFee(amount);
  const paystackFee = providerTransferCost;
  const stampDuty = getStampDuty(amount);
  const totalFees =
    Math.round((vevupayFee + paystackFee + stampDuty) * 100) / 100;
  const totalDebit = Math.round((amount + totalFees) * 100) / 100;

  return {
    amount,
    isFreeWithdrawal: false,
    vevupayFee,
    paystackFee,
    absorbedPaystackFee: 0,
    stampDuty,
    totalFees,
    totalDebit,
    bankReceives: amount,
  };
}

function formatNgn(value: number): string {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(value) ? value : 0);
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d);
}

function getLocalActiveSessionId(): string | undefined {
  try {
    return localStorage.getItem(ACTIVE_SESSION_STORAGE_KEY)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function WithdrawPage() {
  const navigate = useNavigate();
  const { user } = useAuth();

  const [walletBalance, setWalletBalance] = useState<number>(0);
  const [loadingBalance, setLoadingBalance] = useState(true);

  const [lockedAccountName, setLockedAccountName] = useState<string | null>(
    null,
  );
  const [loadingProfileLock, setLoadingProfileLock] = useState(true);

  const [hasPin, setHasPin] = useState<boolean | null>(null);
  const [checkingPinStatus, setCheckingPinStatus] = useState(false);
  const [pinSetupPromptOpen, setPinSetupPromptOpen] = useState(false);

  const [beneficiaries, setBeneficiaries] = useState<BeneficiaryRow[]>([]);
  const [loadingBeneficiaries, setLoadingBeneficiaries] = useState(true);
  const [selectedBeneficiaryId, setSelectedBeneficiaryId] = useState<string>("");

  const [hasUsedDailyFreeSlotToday, setHasUsedDailyFreeSlotToday] =
    useState<boolean>(false);
  const [withdrawnTodayAmount, setWithdrawnTodayAmount] = useState<number>(0);
  const [loadingFeeStatus, setLoadingFeeStatus] = useState<boolean>(true);
  const [feeStatusError, setFeeStatusError] = useState<string | null>(null);

  // Add / Verify Bank Account states
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [banks, setBanks] = useState<PaystackBank[]>([]);
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [bankSearch, setBankSearch] = useState("");
  const [selectedBankCode, setSelectedBankCode] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [resolvingAccount, setResolvingAccount] = useState(false);
  const [savingBeneficiary, setSavingBeneficiary] = useState(false);
  const [acknowledgedNameLock, setAcknowledgedNameLock] = useState(false);
  const [resolvedPreview, setResolvedPreview] = useState<{
    isFirstTimeLock: boolean;
    bankCode: string;
    bankName: string;
    accountNumber: string;
    accountName: string;
  } | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);

  // Withdrawal Amount + 6-Digit PIN Modal + Success Screen states
  const [amountInput, setAmountInput] = useState("");
  const [showPinModal, setShowPinModal] = useState(false);
  const [pin, setPin] = useState("");
  const [submittingWithdrawal, setSubmittingWithdrawal] = useState(false);
  const [withdrawalError, setWithdrawalError] = useState<string | null>(null);
  const [successReceipt, setSuccessReceipt] =
    useState<WithdrawalSuccessReceipt | null>(null);
  const pinInputRef = useRef<HTMLInputElement>(null);

  // Withdrawal History
  const [withdrawals, setWithdrawals] = useState<WithdrawalRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);

  const numericAmount = useMemo(() => {
    const cleaned = amountInput.replace(/,/g, "").trim();
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }, [amountInput]);

  const remainingDailyLimit = useMemo(
    () => Math.max(0, MAX_DAILY_WITHDRAWAL - withdrawnTodayAmount),
    [withdrawnTodayAmount],
  );

  const exceedsDailyLimit =
    numericAmount > 0 && numericAmount > remainingDailyLimit;

  const breakdown = useMemo(
    () =>
      calculateWithdrawalBreakdown({
        amount:
          numericAmount >= MIN_WITHDRAWAL && numericAmount <= MAX_WITHDRAWAL
            ? numericAmount
            : 0,
        hasUsedDailyFreeSlotToday,
      }),
    [numericAmount, hasUsedDailyFreeSlotToday],
  );

  const estimatedTotalDebit = breakdown.totalDebit;

  const selectedBeneficiary = useMemo(
    () => beneficiaries.find((b) => b.id === selectedBeneficiaryId) || null,
    [beneficiaries, selectedBeneficiaryId],
  );

  const filteredBanks = useMemo(() => {
    const q = bankSearch.trim().toLowerCase();
    if (!q) return banks;
    return banks.filter(
      (b) => b.name.toLowerCase().includes(q) || b.code.toLowerCase().includes(q),
    );
  }, [banks, bankSearch]);

  const dismissKeyboard = useCallback(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && typeof active.blur === "function") {
      active.blur();
    }
    pinInputRef.current?.blur();
  }, []);

  const checkUserHasPin = useCallback(async (): Promise<boolean | null> => {
    if (!user) return null;
    setCheckingPinStatus(true);
    try {
      const { data, error } = await withTimeout(
        supabase.functions.invoke("get-transaction-pin-status", { body: {} }),
        FEE_FETCH_TIMEOUT_MS,
        "Checking PIN status timed out due to a slow connection.",
      );
      if (!error && typeof data?.hasPin === "boolean") {
        setHasPin(data.hasPin);
        return data.hasPin;
      }
      return hasPin;
    } catch {
      return hasPin;
    } finally {
      setCheckingPinStatus(false);
    }
  }, [user, hasPin]);

  const loadLockedProfileName = useCallback(async () => {
    if (!user) return;
    setLoadingProfileLock(true);
    try {
      const { data, error } = await supabase
        .from("profiles")
        .select("verified_withdrawal_account_name")
        .eq("id", user.id)
        .maybeSingle();

      if (error) throw error;
      const locked =
        typeof data?.verified_withdrawal_account_name === "string" &&
        data.verified_withdrawal_account_name.trim()
          ? data.verified_withdrawal_account_name.trim()
          : null;
      setLockedAccountName(locked);
    } catch (err: any) {
      console.error("Failed to load withdrawal name lock:", err?.message);
    } finally {
      setLoadingProfileLock(false);
    }
  }, [user]);

  const loadWalletBalance = useCallback(async () => {
    if (!user) return;
    setLoadingBalance(true);
    try {
      const { data, error } = await supabase
        .from("wallets")
        .select("balance")
        .eq("user_id", user.id)
        .maybeSingle();

      if (error) throw error;
      setWalletBalance(Number(data?.balance ?? 0));
    } catch (err: any) {
      toast.error(err?.message || "Failed to load wallet balance.");
    } finally {
      setLoadingBalance(false);
    }
  }, [user]);

  const loadBeneficiaries = useCallback(async () => {
    if (!user) return;
    setLoadingBeneficiaries(true);
    try {
      const { data, error } = await supabase
        .from("withdrawal_beneficiaries")
        .select(
          "id, bank_code, bank_name, account_number, account_name, last_used_at, created_at",
        )
        .eq("user_id", user.id)
        .order("last_used_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false });

      if (error) throw error;
      const rows = (data ?? []) as BeneficiaryRow[];
      setBeneficiaries(rows);

      if (rows.length > 0) {
        setSelectedBeneficiaryId((prev) =>
          rows.some((r) => r.id === prev) ? prev : rows[0].id,
        );
        setShowAddAccount(false);
      } else {
        setShowAddAccount(true);
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to load saved bank accounts.");
    } finally {
      setLoadingBeneficiaries(false);
    }
  }, [user]);

  const loadWithdrawalHistory = useCallback(async () => {
    if (!user) return;
    setLoadingHistory(true);
    setLoadingFeeStatus(true);
    setFeeStatusError(null);

    try {
      const { data, error } = await withTimeout(
        supabase
          .from("withdrawals")
          .select(
            "id, reference, amount, fee, total_debit, bank_name, account_number, account_name, status, failure_reason, created_at",
          )
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(50),
        FEE_FETCH_TIMEOUT_MS,
        "Timed out while checking withdrawal charges and daily limits. Please check your network connection.",
      );

      if (error) {
        throw new Error(
          error.message ||
            "Failed to load withdrawal charges due to a network issue.",
        );
      }

      const rows = (data ?? []) as WithdrawalRow[];
      setWithdrawals(rows);

      const lagosToday = getLagosCalendarDate();
      const todayActiveRows = rows.filter((row) => {
        if (
          !["completed", "processing", "pending", "reversed"].includes(row.status)
        ) {
          return false;
        }
        return getLagosCalendarDate(new Date(row.created_at)) === lagosToday;
      });

      const usedTodayFreeSlot = todayActiveRows.some(
        (row) => Number(row.amount || 0) < 2001,
      );
      const spentToday = todayActiveRows.reduce(
        (sum, row) => sum + Number(row.amount || 0),
        0,
      );

      setHasUsedDailyFreeSlotToday(usedTodayFreeSlot);
      setWithdrawnTodayAmount(spentToday);
      setFeeStatusError(null);
    } catch (err: any) {
      const isOffline =
        typeof navigator !== "undefined" && navigator.onLine === false;
      setFeeStatusError(
        isOffline
          ? "No internet connection. Unable to fetch withdrawal charges or daily limits."
          : err?.message ||
              "Failed to get withdrawal charges due to a slow or unstable network.",
      );
    } finally {
      setLoadingHistory(false);
      setLoadingFeeStatus(false);
    }
  }, [user]);

  const loadBanks = useCallback(async () => {
    if (banks.length > 0 || loadingBanks) return;
    setLoadingBanks(true);
    try {
      const res = await fetch(
        "https://api.paystack.co/bank?currency=NGN&perPage=100",
      );
      const json = await res.json();
      if (!res.ok || !Array.isArray(json?.data)) {
        throw new Error("Could not load Nigerian banks list.");
      }

      const deduped = new Map<string, PaystackBank>();
      for (const item of json.data) {
        if (item?.active === false) continue;
        const code = String(item?.code || "").trim();
        const name = String(item?.name || "").trim();
        if (code && name && !deduped.has(code)) {
          deduped.set(code, { code, name, slug: item?.slug });
        }
      }

      const list = Array.from(deduped.values()).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      setBanks(list);
    } catch (err: any) {
      toast.error(err?.message || "Unable to fetch bank list.");
    } finally {
      setLoadingBanks(false);
    }
  }, [banks.length, loadingBanks]);

  useEffect(() => {
    if (!user) return;
    void checkUserHasPin();
    void loadLockedProfileName();
    void loadWalletBalance();
    void loadBeneficiaries();
    void loadWithdrawalHistory();
  }, [
    user,
    checkUserHasPin,
    loadLockedProfileName,
    loadWalletBalance,
    loadBeneficiaries,
    loadWithdrawalHistory,
  ]);

  useEffect(() => {
    if (showAddAccount) {
      void loadBanks();
    }
  }, [showAddAccount, loadBanks]);

  const handleResolveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountError(null);
    setResolvedPreview(null);
    setAcknowledgedNameLock(false);

    const bankObj = banks.find((b) => b.code === selectedBankCode);
    const cleanAccount = accountNumber.replace(/\D/g, "").trim();

    if (!selectedBankCode || !bankObj) {
      setAccountError("Please select your bank.");
      return;
    }
    if (!/^\d{10}$/.test(cleanAccount)) {
      setAccountError("Enter a valid 10-digit account number.");
      return;
    }

    setResolvingAccount(true);
    try {
      const { data, error } = await supabase.functions.invoke(
        "resolve-withdrawal-account",
        {
          body: {
            action: "resolve",
            bankCode: bankObj.code,
            bankName: bankObj.name,
            accountNumber: cleanAccount,
          },
        },
      );

      if (error || !data?.success || !data?.accountName) {
        const msg = await getEdgeErrorMessage(
          error,
          data,
          "Could not verify account details.",
        );
        throw new Error(msg);
      }

      setResolvedPreview({
        isFirstTimeLock: Boolean(data.isFirstTimeLock),
        bankCode: bankObj.code,
        bankName: bankObj.name,
        accountNumber: cleanAccount,
        accountName: String(data.accountName).trim(),
      });
    } catch (err: any) {
      setAccountError(err?.message || "Account verification failed.");
    } finally {
      setResolvingAccount(false);
    }
  };

  const handleConfirmAndSaveBeneficiary = async () => {
    if (!resolvedPreview || savingBeneficiary) return;
    if (resolvedPreview.isFirstTimeLock && !acknowledgedNameLock) {
      setAccountError(
        "Please tick the confirmation box to lock this account name as your permanent withdrawal identity.",
      );
      return;
    }

    setAccountError(null);
    setSavingBeneficiary(true);

    try {
      const { data, error } = await supabase.functions.invoke(
        "resolve-withdrawal-account",
        {
          body: {
            action: "confirm_and_save",
            bankCode: resolvedPreview.bankCode,
            bankName: resolvedPreview.bankName,
            accountNumber: resolvedPreview.accountNumber,
            acknowledgedNameLock: resolvedPreview.isFirstTimeLock
              ? acknowledgedNameLock
              : true,
          },
        },
      );

      if (error || !data?.success || !data?.beneficiary) {
        const msg = await getEdgeErrorMessage(
          error,
          data,
          "Unable to save verified bank account.",
        );
        throw new Error(msg);
      }

      if (data.lockedAccountName) {
        setLockedAccountName(String(data.lockedAccountName));
      }

      toast.success(
        resolvedPreview.isFirstTimeLock
          ? `Withdrawal identity locked to ${resolvedPreview.accountName}!`
          : "Bank account verified and saved!",
      );
      await loadBeneficiaries();
      setSelectedBeneficiaryId(data.beneficiary.id);
      setResolvedPreview(null);
      setAcknowledgedNameLock(false);
      setAccountNumber("");
      setSelectedBankCode("");
      setShowAddAccount(false);
    } catch (err: any) {
      setAccountError(err?.message || "Failed to save bank account.");
    } finally {
      setSavingBeneficiary(false);
    }
  };

  const handleOpenPinModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setWithdrawalError(null);

    if (loadingFeeStatus) {
      setWithdrawalError(
        "Still fetching withdrawal charges and daily limit status. Please wait a moment.",
      );
      return;
    }

    if (!selectedBeneficiary) {
      setWithdrawalError("Select or add a verified bank account first.");
      return;
    }
    if (numericAmount < MIN_WITHDRAWAL || numericAmount > MAX_WITHDRAWAL) {
      setWithdrawalError(
        `Enter an amount between ${formatNgn(MIN_WITHDRAWAL)} and ${formatNgn(MAX_WITHDRAWAL)} per withdrawal.`,
      );
      return;
    }
    if (exceedsDailyLimit) {
      setWithdrawalError(
        `Daily withdrawal limit is ${formatNgn(MAX_DAILY_WITHDRAWAL)}. Remaining today: ${formatNgn(remainingDailyLimit)}.`,
      );
      return;
    }
    if (estimatedTotalDebit > walletBalance) {
      setWithdrawalError(
        `Insufficient balance. You need ${formatNgn(estimatedTotalDebit)} (including fee).`,
      );
      return;
    }

    const pinExists = await checkUserHasPin();
    if (pinExists === false) {
      setPinSetupPromptOpen(true);
      return;
    }

    setPin("");
    setShowPinModal(true);
  };

  const handleConfirmWithdrawalWithPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBeneficiary || submittingWithdrawal) return;

    if (!/^\d{6}$/.test(pin.trim())) {
      setWithdrawalError("PIN must be exactly 6 digits.");
      return;
    }

    dismissKeyboard();
    setWithdrawalError(null);
    setSubmittingWithdrawal(true);

    try {
      const { data, error } = await withTimeout(
        supabase.functions.invoke("initiate-withdrawal", {
          body: {
            beneficiaryId: selectedBeneficiary.id,
            amount: numericAmount,
            pin: pin.trim(),
            activeSessionId: getLocalActiveSessionId(),
          },
        }),
        15_000,
        "Withdrawal request timed out due to a slow network connection. Check Recent Withdrawals before retrying.",
      );

      if (error || !data?.success) {
        const msg = await getEdgeErrorMessage(
          error,
          data,
          "Withdrawal could not be completed.",
        );
        if (
          msg.toLowerCase().includes("set up your") &&
          msg.toLowerCase().includes("pin")
        ) {
          setShowPinModal(false);
          setPin("");
          setHasPin(false);
          setPinSetupPromptOpen(true);
          return;
        }
        throw new Error(msg);
      }

      const confirmedAmount = Number(data.amount ?? numericAmount);
      const nextStatus =
        typeof data.status === "string" ? data.status : "processing";
      const reference =
        typeof data.reference === "string" ? data.reference : undefined;
      const accountLabel = `${selectedBeneficiary.bank_name} · ${selectedBeneficiary.account_number} (${selectedBeneficiary.account_name})`;

      if (typeof data.balanceAfter === "number") {
        setWalletBalance(Number(data.balanceAfter));
      } else if (typeof data.totalDebit === "number") {
        setWalletBalance((prev) => Math.max(0, prev - Number(data.totalDebit)));
      }

      setWithdrawnTodayAmount((prev) => prev + confirmedAmount);
      if (data.isFreeWithdrawal || confirmedAmount < 2001) {
        setHasUsedDailyFreeSlotToday(true);
      }

      setShowPinModal(false);
      setPin("");
      setAmountInput("");
      setSuccessReceipt({
        amount: confirmedAmount,
        reference,
        status: nextStatus,
        accountLabel,
      });

      await Promise.all([
        loadWalletBalance(),
        loadBeneficiaries(),
        loadWithdrawalHistory(),
      ]);
    } catch (err: any) {
      setPin("");
      setWithdrawalError(err?.message || "Withdrawal failed.");
    } finally {
      dismissKeyboard();
      setSubmittingWithdrawal(false);
    }
  };

  const renderStatusBadge = (status: WithdrawalRow["status"]) => {
    switch (status) {
      case "completed":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Completed
          </span>
        );
      case "processing":
      case "pending":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-400">
            <Clock className="h-3.5 w-3.5" />
            {status === "processing" ? "Processing" : "Pending"}
          </span>
        );
      case "failed":
      case "reversed":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-destructive/15 px-2.5 py-0.5 text-xs font-semibold text-destructive">
            <AlertCircle className="h-3.5 w-3.5" />
            {status === "reversed" ? "Reversed & Refunded" : "Failed & Refunded"}
          </span>
        );
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 py-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Withdraw Funds</h1>
          <p className="text-xs text-muted-foreground">
            Min ₦50 · Max ₦100,000 per withdrawal · Max ₦300,000 per day.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            void loadWalletBalance();
            void loadWithdrawalHistory();
          }}
          className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-secondary/60 px-3 py-2 text-xs font-medium hover:border-primary transition"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {/* UNMISSABLE FIRST-TIME WITHDRAWAL POLICY BANNER */}
      {!loadingProfileLock && !lockedAccountName && (
        <div
          role="region"
          aria-label="Important first-time withdrawal rule"
          className="rounded-2xl border-2 border-amber-500 bg-amber-500/15 p-4 shadow-md"
        >
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-amber-500 p-2 text-slate-950 shrink-0">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-extrabold uppercase tracking-wide text-amber-300">
                Important — Read Before Your First Withdrawal
              </p>
              <p className="text-xs leading-relaxed text-foreground">
                The <strong>Account Name</strong> on the first bank account you
                verify will be permanently saved as your{" "}
                <strong>Verified Withdrawal Identity</strong> on VevuPay.
              </p>
              <p className="text-xs leading-relaxed text-foreground">
                Every future withdrawal—and any new bank account you add later—
                <strong>must belong to that exact same Account Name</strong>.
                Use a bank account registered in your own real name.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* LOCKED VERIFIED WITHDRAWAL IDENTITY BADGE (ONCE SET) */}
      {!loadingProfileLock && lockedAccountName && (
        <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-3.5">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-400" />
            <div className="min-w-0 flex-1 text-xs">
              <p className="font-semibold text-emerald-300">
                Locked Verified Withdrawal Name
              </p>
              <p className="truncate text-sm font-bold text-foreground">
                {lockedAccountName}
              </p>
              <p className="text-[11px] text-muted-foreground">
                All withdrawal accounts must match this verified account name.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Wallet Balance Banner */}
      <div className="surface flex items-center justify-between p-4">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-primary/15 p-2.5 text-primary">
            <Wallet className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs text-muted-foreground">
              Available Wallet Balance
            </p>
            <p className="text-xl font-bold">
              {loadingBalance ? "..." : formatNgn(walletBalance)}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => navigate({ to: "/fund-wallet" })}
          className="text-xs font-semibold text-primary hover:underline"
        >
          Fund Wallet
        </button>
      </div>

      {/* Step 1: Saved Beneficiaries / Add Verified Bank Account */}
      <div className="surface space-y-4 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <Building2 className="h-4 w-4 text-primary" />
            Destination Bank Account
          </h2>
          {beneficiaries.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setAccountError(null);
                setResolvedPreview(null);
                setAcknowledgedNameLock(false);
                setShowAddAccount((prev) => !prev);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20 transition"
            >
              <Plus className="h-3.5 w-3.5" />
              {showAddAccount ? "Use Saved Account" : "Add Another Bank"}
            </button>
          )}
        </div>

        {!showAddAccount && (
          <>
            {loadingBeneficiaries ? (
              <div className="flex justify-center py-6">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : beneficiaries.length === 0 ? (
              <p className="rounded-xl border border-border bg-secondary/40 p-3.5 text-xs text-muted-foreground">
                No verified bank accounts yet. Add your personal bank account
                below to get started.
              </p>
            ) : (
              <div className="space-y-2.5">
                {beneficiaries.map((ben) => {
                  const active = ben.id === selectedBeneficiaryId;
                  return (
                    <button
                      key={ben.id}
                      type="button"
                      onClick={() => setSelectedBeneficiaryId(ben.id)}
                      className={`w-full rounded-xl border p-3.5 text-left transition ${
                        active
                          ? "border-primary bg-primary/10"
                          : "border-border bg-secondary/30 hover:border-primary/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold">
                          {ben.account_name}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                          <ShieldCheck className="h-3 w-3" />
                          Verified
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {ben.bank_name} ·{" "}
                        <span className="font-mono">{ben.account_number}</span>
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}

        {showAddAccount && (
          <div className="space-y-3.5 rounded-xl border border-border bg-secondary/30 p-4">
            <form onSubmit={handleResolveAccount} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                  Search &amp; Select Bank
                </label>
                <div className="relative mb-2">
                  <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={bankSearch}
                    onChange={(e) => setBankSearch(e.target.value)}
                    placeholder="Filter banks (e.g. Access, GTBank, Kuda, OPay)..."
                    className="input-field pl-9 py-2 text-xs"
                  />
                </div>
                <select
                  value={selectedBankCode}
                  onChange={(e) => {
                    setSelectedBankCode(e.target.value);
                    setResolvedPreview(null);
                    setAcknowledgedNameLock(false);
                  }}
                  disabled={loadingBanks}
                  className="input-field text-sm"
                >
                  <option value="">
                    {loadingBanks ? "Loading banks..." : "Choose a bank"}
                  </option>
                  {filteredBanks.map((bank) => (
                    <option key={bank.code} value={bank.code}>
                      {bank.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                  10-Digit Account Number
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  value={accountNumber}
                  onChange={(e) => {
                    setAccountNumber(e.target.value.replace(/\D/g, ""));
                    setResolvedPreview(null);
                    setAcknowledgedNameLock(false);
                  }}
                  placeholder="0123456789"
                  className="input-field font-mono text-sm tracking-wider"
                />
              </div>

              <button
                type="submit"
                disabled={
                  resolvingAccount ||
                  !selectedBankCode ||
                  accountNumber.length !== 10
                }
                className="btn-primary w-full py-2.5 text-sm disabled:opacity-50"
              >
                {resolvingAccount ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Verifying account name...
                  </span>
                ) : (
                  "Verify Account Name"
                )}
              </button>
            </form>

            {accountError && (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
              >
                {accountError}
              </div>
            )}

            {resolvedPreview && (
              <div className="space-y-3.5 rounded-xl border-2 border-emerald-500/50 bg-emerald-500/10 p-4">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                    Paystack Verified Account Name
                  </p>
                  <p className="mt-0.5 text-base font-extrabold text-foreground">
                    {resolvedPreview.accountName}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {resolvedPreview.bankName} ·{" "}
                    <span className="font-mono">
                      {resolvedPreview.accountNumber}
                    </span>
                  </p>
                </div>

                {resolvedPreview.isFirstTimeLock && (
                  <div className="space-y-2.5 rounded-xl border border-amber-500/60 bg-amber-500/15 p-3">
                    <p className="text-xs font-bold text-amber-300">
                      Permanent Withdrawal Name Lock Notice
                    </p>
                    <p className="text-xs leading-relaxed text-foreground">
                      Confirming this account permanently locks{" "}
                      <strong>{resolvedPreview.accountName}</strong> as your
                      verified withdrawal name. All future withdrawals and new
                      beneficiaries must match this exact name.
                    </p>
                    <label className="flex cursor-pointer items-start gap-2.5 pt-1 text-xs font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={acknowledgedNameLock}
                        onChange={(e) =>
                          setAcknowledgedNameLock(e.target.checked)
                        }
                        style={{ accentColor: "hsl(var(--primary))" }}
                        className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded"
                      />
                      <span>
                        I confirm that{" "}
                        <strong>{resolvedPreview.accountName}</strong> is my
                        account name and understand all future withdrawals must
                        go to this same account name.
                      </span>
                    </label>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleConfirmAndSaveBeneficiary}
                  disabled={
                    savingBeneficiary ||
                    (resolvedPreview.isFirstTimeLock && !acknowledgedNameLock)
                  }
                  className="w-full rounded-xl bg-emerald-600 py-3 text-xs font-bold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {savingBeneficiary ? (
                    <span className="inline-flex items-center justify-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Saving &amp; locking verified name...
                    </span>
                  ) : resolvedPreview.isFirstTimeLock ? (
                    "Confirm & Lock This Account Name"
                  ) : (
                    "Confirm & Save Bank Account"
                  )}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Step 2: Withdrawal Amount & Fee Summary */}
      <form
        onSubmit={(e) => void handleOpenPinModal(e)}
        className="surface space-y-4 p-4 sm:p-5"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <ArrowUpRight className="h-4 w-4 text-primary" />
            Withdrawal Amount
          </h2>
          {loadingFeeStatus ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Fetching charges...
            </span>
          ) : feeStatusError ? (
            <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-400">
              Network issue
            </span>
          ) : (
            numericAmount >= MIN_WITHDRAWAL &&
            numericAmount <= MAX_WITHDRAWAL && (
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  breakdown.isFreeWithdrawal
                    ? "bg-emerald-500/15 text-emerald-400"
                    : "bg-secondary text-muted-foreground"
                }`}
              >
                {breakdown.isFreeWithdrawal
                  ? "Daily Free Withdrawal"
                  : "Standard Fees"}
              </span>
            )
          )}
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <label className="font-semibold">
              Amount to Withdraw (₦50 – ₦100,000)
            </label>
            <span>
              Daily left:{" "}
              <strong className="text-foreground">
                {loadingFeeStatus ? "..." : formatNgn(remainingDailyLimit)}
              </strong>{" "}
              / {formatNgn(MAX_DAILY_WITHDRAWAL)}
            </span>
          </div>
          <input
            type="text"
            inputMode="decimal"
            value={amountInput}
            onChange={(e) => {
              setWithdrawalError(null);
              setAmountInput(e.target.value);
            }}
            placeholder="500"
            className="input-field text-lg font-bold"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            {[500, 2000, 10000, 50000, 100000].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  setWithdrawalError(null);
                  setAmountInput(String(preset));
                }}
                className="rounded-lg border border-border bg-secondary/60 px-2.5 py-1 text-xs font-semibold hover:border-primary transition"
              >
                ₦{preset.toLocaleString()}
              </button>
            ))}
          </div>
        </div>

        {loadingFeeStatus && (
          <div className="flex items-center gap-2 rounded-xl border border-border bg-secondary/40 px-3.5 py-2.5 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
            <span>
              Getting withdrawal charges, daily limit usage, and free-slot
              eligibility...
            </span>
          </div>
        )}

        {!loadingFeeStatus && feeStatusError && (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200"
          >
            <div className="space-y-0.5">
              <p className="font-semibold text-amber-300">
                Could not confirm fee &amp; daily limit status
              </p>
              <p className="text-amber-100/90">{feeStatusError}</p>
            </div>
            <button
              type="button"
              onClick={() => void loadWithdrawalHistory()}
              className="shrink-0 rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/30 transition"
            >
              Retry
            </button>
          </div>
        )}

        <div className="space-y-1.5 rounded-xl border border-border bg-secondary/30 p-3.5 text-xs">
          <div className="flex justify-between text-muted-foreground">
            <span>Withdrawal Amount</span>
            <span className="font-semibold text-foreground">
              {formatNgn(numericAmount)}
            </span>
          </div>
          <div className="flex justify-between text-muted-foreground">
            <span>VevuPay Service Fee</span>
            <span className="font-semibold text-foreground">
              {loadingFeeStatus
                ? "Fetching..."
                : formatNgn(breakdown.vevupayFee)}
            </span>
          </div>
          <div className="flex justify-between text-muted-foreground">
            <span>Paystack Transfer Fee</span>
            <span className="font-semibold text-foreground">
              {loadingFeeStatus
                ? "Fetching..."
                : breakdown.isFreeWithdrawal
                  ? `${formatNgn(0)} (Covered)`
                  : formatNgn(breakdown.paystackFee)}
            </span>
          </div>
          <div className="flex justify-between text-muted-foreground">
            <span>Stamp Duty</span>
            <span className="font-semibold text-foreground">
              {loadingFeeStatus
                ? "Fetching..."
                : formatNgn(breakdown.stampDuty)}
            </span>
          </div>
          <div className="flex justify-between border-t border-border pt-2 text-sm font-bold">
            <span>Total Wallet Debit</span>
            <span className="text-primary">
              {loadingFeeStatus
                ? "Fetching..."
                : formatNgn(estimatedTotalDebit)}
            </span>
          </div>
        </div>

        {withdrawalError && (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            {withdrawalError}
          </div>
        )}

        <button
          type="submit"
          disabled={
            loadingFeeStatus ||
            checkingPinStatus ||
            !selectedBeneficiary ||
            numericAmount < MIN_WITHDRAWAL ||
            numericAmount > MAX_WITHDRAWAL ||
            exceedsDailyLimit ||
            estimatedTotalDebit > walletBalance
          }
          className="btn-primary w-full py-3 text-sm font-bold disabled:opacity-50"
        >
          {loadingFeeStatus ? (
            <span className="inline-flex items-center justify-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Fetching charges...
            </span>
          ) : checkingPinStatus ? (
            <span className="inline-flex items-center justify-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Checking PIN status...
            </span>
          ) : (
            "Continue to Transaction PIN"
          )}
        </button>
      </form>

      {/* Step 3: Withdrawal History */}
      <div className="surface space-y-3 p-4 sm:p-5">
        <h2 className="text-base font-bold">Recent Withdrawals</h2>

        {loadingHistory ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : withdrawals.length === 0 ? (
          <p className="rounded-xl border border-border bg-secondary/40 p-3.5 text-xs text-muted-foreground">
            No withdrawals made yet.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {withdrawals.map((item) => (
              <li key={item.id} className="space-y-1.5 p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold">
                    {formatNgn(item.amount)}
                  </span>
                  {renderStatusBadge(item.status)}
                </div>
                <p className="text-muted-foreground">
                  {item.bank_name} ·{" "}
                  <span className="font-mono">{item.account_number}</span> (
                  {item.account_name})
                </p>
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span className="font-mono">Ref: {item.reference}</span>
                  <span>{formatDateTime(item.created_at)}</span>
                </div>
                {item.failure_reason && item.status !== "completed" && (
                  <p className="text-[11px] text-destructive">
                    {item.failure_reason}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* SET UP YOUR PIN FIRST PROMPT */}
      {pinSetupPromptOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Set up transaction PIN"
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm rounded-3xl border border-border bg-card p-6 text-card-foreground shadow-2xl">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
              <KeyRound className="h-6 w-6" />
            </div>
            <h3 className="text-center text-lg font-bold text-foreground">
              Set up your PIN first
            </h3>
            <p className="mt-1.5 text-center text-sm text-muted-foreground">
              You need a 6-digit transaction PIN before completing a withdrawal.
            </p>
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => setPinSetupPromptOpen(false)}
                className="flex-1 rounded-xl bg-secondary py-3 text-sm font-semibold text-foreground hover:bg-secondary/80 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setPinSetupPromptOpen(false);
                  navigate({ to: "/security", search: { setupPin: "1" } });
                }}
                className="flex-1 rounded-xl bg-primary py-3 text-sm font-bold text-primary-foreground shadow-md hover:opacity-95 transition"
              >
                Setup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6-DIGIT TRANSACTION PIN MODAL */}
      {showPinModal && selectedBeneficiary && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm withdrawal with 6-digit transaction PIN"
          className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 backdrop-blur-sm"
          onClick={() => {
            if (submittingWithdrawal) return;
            dismissKeyboard();
            setShowPinModal(false);
            setPin("");
            setWithdrawalError(null);
          }}
        >
          <div
            className="w-full max-w-sm rounded-t-3xl sm:rounded-3xl border border-border bg-card p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-bold">
                <Lock className="h-4 w-4 text-primary" />
                Enter 6-Digit PIN
              </h3>
              <button
                type="button"
                onClick={() => {
                  if (submittingWithdrawal) return;
                  dismissKeyboard();
                  setShowPinModal(false);
                  setPin("");
                  setWithdrawalError(null);
                }}
                aria-label="Close PIN modal"
                className="rounded-lg p-1 text-muted-foreground hover:bg-secondary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-5 space-y-1 rounded-xl border border-border bg-secondary/40 p-3 text-xs">
              <p className="font-bold text-foreground">
                {formatNgn(numericAmount)} → {selectedBeneficiary.account_name}
              </p>
              <p className="text-muted-foreground">
                {selectedBeneficiary.bank_name} ·{" "}
                <span className="font-mono">
                  {selectedBeneficiary.account_number}
                </span>
              </p>
              <p className="text-muted-foreground">
                Service Fee: <strong>{formatNgn(breakdown.vevupayFee)}</strong> ·
                Transfer: <strong>{formatNgn(breakdown.paystackFee)}</strong> ·
                Duty: <strong>{formatNgn(breakdown.stampDuty)}</strong>
              </p>
              <p className="text-muted-foreground">
                Total Debit: <strong>{formatNgn(estimatedTotalDebit)}</strong>
              </p>
            </div>

            <form
              onSubmit={(e) => void handleConfirmWithdrawalWithPin(e)}
              className="space-y-4"
            >
              <div
                className="relative flex justify-center gap-2 cursor-text"
                onClick={() => pinInputRef.current?.focus()}
              >
                <input
                  ref={pinInputRef}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  autoFocus
                  autoComplete="one-time-code"
                  name="vevu_withdraw_txn_pin"
                  value={pin}
                  onChange={(e) => {
                    const digitsOnly = e.target.value
                      .replace(/\D/g, "")
                      .slice(0, 6);
                    setWithdrawalError(null);
                    setPin(digitsOnly);
                    if (digitsOnly.length === 6) {
                      dismissKeyboard();
                    }
                  }}
                  aria-label="6-digit transaction PIN"
                  className="absolute inset-0 cursor-pointer opacity-0"
                />
                {[...Array(6)].map((_, i) => (
                  <div
                    key={i}
                    className={`flex h-12 w-10 sm:w-11 items-center justify-center rounded-xl border-2 text-xl font-bold transition-all ${
                      pin.length === i
                        ? "border-primary bg-primary/5 shadow-[0_0_0_3px_hsl(var(--primary)/0.15)]"
                        : pin.length > i
                          ? "border-primary/50 bg-primary/10 text-primary"
                          : "border-border bg-secondary text-foreground"
                    }`}
                  >
                    {pin.length > i ? "•" : ""}
                  </div>
                ))}
              </div>

              {withdrawalError && (
                <div
                  role="alert"
                  className="rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-center text-xs text-destructive"
                >
                  {withdrawalError}
                </div>
              )}

              <button
                type="submit"
                disabled={submittingWithdrawal || pin.length !== 6}
                className="btn-primary w-full py-3 text-sm font-bold disabled:opacity-50"
              >
                {submittingWithdrawal ? (
                  <span className="inline-flex items-center justify-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Processing transfer...
                  </span>
                ) : (
                  `Withdraw ${formatNgn(numericAmount)}`
                )}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* WITHDRAWAL SUCCESS SCREEN */}
      <SuccessScreen
        isOpen={Boolean(successReceipt)}
        amount={successReceipt?.amount ?? 0}
        title={
          successReceipt?.status === "completed"
            ? "Withdrawal Successful!"
            : "Withdrawal Submitted!"
        }
        subtitle={
          successReceipt?.status === "completed"
            ? `${formatNgn(successReceipt?.amount ?? 0)} has been sent to your bank account.`
            : `Your withdrawal of ${formatNgn(successReceipt?.amount ?? 0)} is being processed to your bank account.`
        }
        accountLabel={successReceipt?.accountLabel}
        reference={successReceipt?.reference}
        onClose={() => setSuccessReceipt(null)}
      />
    </div>
  );
}
