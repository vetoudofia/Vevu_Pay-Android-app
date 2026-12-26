// src/routes/_authenticated/airtime-to-cash.tsx
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Wallet,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/hooks/use-auth";

export const Route = createFileRoute("/_authenticated/airtime-to-cash")({
  head: () => ({ meta: [{ title: "Airtime to Cash — VevuPay" }] }),
  component: AirtimeToCashPage,
});

const MIN_CONVERT_AMOUNT = 500;
const MAX_CONVERT_AMOUNT = 50000;

const MTN_PREFIXES = new Set([
  "0702", "0703", "0704", "0706", "0803", "0806", "0810", "0813", "0814",
  "0816", "0903", "0906", "0913", "0916",
]);
const AIRTEL_PREFIXES = new Set([
  "0701", "0708", "0802", "0808", "0812", "0901", "0902", "0904", "0907",
  "0911", "0912",
]);

type PayoutMethod = "wallet" | "bank";

interface A2CBiller {
  id: number;
  name: string;
  code: "MTN" | "AIRTEL" | string;
  network: string;
  min_amount: number;
  max_amount: number;
  convert_percent: number;
  share_pin_help?: string[] | null;
}

interface SessionState {
  session_id: string;
  phone: string;
  convert_percent: number;
  airtime_balance?: number | null;
  airtime_value?: string | null;
  expires_at?: string;
}

interface Beneficiary {
  id: string;
  bank_code: string;
  bank_name: string;
  account_number: string;
  account_name: string;
}

interface PayoutInfo {
  id: string | null;
  reference: string;
  status: "pending" | "processing" | "success" | "failed" | "reversed";
  amount: number;
  bank_name: string;
  account_number: string;
  account_name: string;
  failure_reason: string | null;
}

interface ConversionResult {
  id: string;
  reference: string;
  status: string;
  biller_code: string;
  phone: string;
  face_amount: number;
  credit_amount: number;
  convert_percent: number;
  wallet_credited: boolean;
  payout_method: PayoutMethod;
  payout_fallback_reason: string | null;
  payout: PayoutInfo | null;
  airtime_balance?: number | null;
  airtime_value?: string | null;
}

function formatNgn(amount: number): string {
  return `₦${amount.toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function maskAccount(account: string): string {
  if (!account) return "••••••";
  return `••••••${account.slice(-4)}`;
}

function createUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `a2c_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizePhoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) return digits;
  if (digits.length === 13 && digits.startsWith("234")) {
    return `0${digits.slice(3)}`;
  }
  if (digits.length === 10) return `0${digits}`;
  return digits;
}

function getNetworkPrefixMismatch(rawPhone: string, network: "MTN" | "AIRTEL"): string | null {
  const trimmed = rawPhone.trim();
  if (!trimmed) return null;
  const normalized = normalizePhoneDigits(trimmed);
  if (normalized.length < 4) return null;
  const prefix = normalized.slice(0, 4);
  if (network === "MTN" && AIRTEL_PREFIXES.has(prefix)) {
    return `Prefix ${prefix} looks like an Airtel number, not MTN. Switch to Airtel or enter an MTN number.`;
  }
  if (network === "AIRTEL" && MTN_PREFIXES.has(prefix)) {
    return `Prefix ${prefix} looks like an MTN number, not Airtel. Switch to MTN or enter an Airtel number.`;
  }
  if (normalized.length >= 11) {
    const allowed = network === "MTN" ? MTN_PREFIXES : AIRTEL_PREFIXES;
    if (!allowed.has(prefix)) {
      return `Phone number ${normalized} does not match standard ${network} prefixes (${prefix}). Verify the number or network.`;
    }
  }
  return null;
}

async function extractFunctionError(error: unknown): Promise<string> {
  if (error && typeof error === "object" && "context" in error) {
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.text === "function") {
      try {
        const rawText = await ctx.clone().text();
        if (rawText) {
          const body = JSON.parse(rawText) as { message?: string };
          if (typeof body?.message === "string" && body.message.trim()) {
            return body.message.trim();
          }
        }
      } catch {
        // Fallback
      }
    }
  }
  return error instanceof Error && error.message ? error.message : "Request failed";
}

async function invokeA2C<T>(payload: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("airtime-to-cash", {
    body: payload,
  });
  if (error) throw new Error(await extractFunctionError(error));
  const parsed = data as { success?: boolean; message?: string; data?: T };
  if (parsed?.success === false) {
    throw new Error(parsed.message || "Operation failed");
  }
  return (parsed?.data ?? parsed) as T;
}

async function resolveAndSaveBankAccount(params: {
  bankCode: string;
  bankName: string;
  accountNumber: string;
  acknowledgedNameLock: boolean;
}): Promise<Beneficiary> {
  // 1. Resolve
  const resolveRes = await supabase.functions.invoke("resolve-withdrawal-account", {
    body: {
      action: "resolve",
      bankCode: params.bankCode,
      bankName: params.bankName,
      accountNumber: params.accountNumber,
    },
  });
  if (resolveRes.error) {
    throw new Error(await extractFunctionError(resolveRes.error));
  }
  const resolveData = resolveRes.data as {
    success?: boolean;
    accountName?: string;
    isFirstTimeLock?: boolean;
    error?: string;
  };
  if (!resolveData?.success || !resolveData?.accountName) {
    throw new Error(resolveData?.error || "Could not verify account name");
  }

  const requiresAck = Boolean(resolveData.isFirstTimeLock);
  if (requiresAck && !params.acknowledgedNameLock) {
    throw new Error(
      "You must acknowledge the permanent name lock to save this account.",
    );
  }

  // 2. Confirm and save
  const confirmRes = await supabase.functions.invoke("resolve-withdrawal-account", {
    body: {
      action: "confirm_and_save",
      bankCode: params.bankCode,
      bankName: params.bankName,
      accountNumber: params.accountNumber,
      acknowledgedNameLock: requiresAck ? params.acknowledgedNameLock : true,
    },
  });
  if (confirmRes.error) {
    throw new Error(await extractFunctionError(confirmRes.error));
  }
  const confirmData = confirmRes.data as {
    success?: boolean;
    beneficiary?: Beneficiary;
    error?: string;
  };
  if (!confirmData?.success || !confirmData?.beneficiary) {
    throw new Error(confirmData?.error || "Could not save bank account");
  }
  return confirmData.beneficiary;
}

function AirtimeToCashPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  // Bank add flow state
  const [showAddBank, setShowAddBank] = useState(false);
  const [bankSearch, setBankSearch] = useState("");
  const [selectedBankCode, setSelectedBankCode] = useState("");
  const [newAccountNumber, setNewAccountNumber] = useState("");
  const [ackNameLock, setAckNameLock] = useState(false);

  // A2C flow state
  const [selectedCode, setSelectedCode] = useState<"MTN" | "AIRTEL">("MTN");
  const [phone, setPhone] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [sessionState, setSessionState] = useState<SessionState | null>(null);

  const [amountInput, setAmountInput] = useState("");
  const [sharePin, setSharePin] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() => createUuid());
  const [receipt, setReceipt] = useState<ConversionResult | null>(null);

  // Payout choice
  const [payoutMethod, setPayoutMethod] = useState<PayoutMethod>("wallet");
  const [selectedBeneficiaryId, setSelectedBeneficiaryId] = useState<string>("");

  // ─── Load saved bank beneficiaries ────────────────────────────────
  const {
    data: beneficiaries = [],
    isLoading: isLoadingBeneficiaries,
    refetch: refetchBeneficiaries,
  } = useQuery<Beneficiary[]>({
    queryKey: ["a2c-beneficiaries", user?.id],
    enabled: !!user?.id,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("withdrawal_beneficiaries")
        .select("id, bank_code, bank_name, account_number, account_name")
        .eq("user_id", user!.id)
        .order("last_used_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Beneficiary[];
    },
  });

  // Auto-select first beneficiary when list loads
  useEffect(() => {
    if (
      beneficiaries.length > 0 &&
      !selectedBeneficiaryId &&
      !beneficiaries.some((b) => b.id === selectedBeneficiaryId)
    ) {
      setSelectedBeneficiaryId(beneficiaries[0].id);
    }
    if (beneficiaries.length === 0 && payoutMethod === "bank") {
      setPayoutMethod("wallet");
    }
  }, [beneficiaries, selectedBeneficiaryId, payoutMethod]);

  // ─── Load banks (for add flow) ────────────────────────────────────
  const {
    data: banks = [],
    isLoading: isLoadingBanks,
    isError: isBanksError,
    refetch: refetchBanks,
  } = useQuery<{ code: string; name: string }[]>({
    queryKey: ["a2c-banks"],
    enabled: showAddBank,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const res = await fetch("https://api.paystack.co/bank?country=nigeria&type=nuban&perPage=200");
      const json = await res.json();
      if (!res.ok || !Array.isArray(json?.data)) {
        throw new Error("Could not load Nigerian banks list");
      }
      const dedup = new Map<string, { code: string; name: string }>();
      for (const item of json.data) {
        const code = String(item?.code || "").trim();
        const name = String(item?.name || "").trim();
        if (code && name && !dedup.has(code)) {
          dedup.set(code, { code, name });
        }
      }
      return Array.from(dedup.values()).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    },
  });

  const filteredBanks = useMemo(() => {
    const q = bankSearch.trim().toLowerCase();
    if (!q) return banks;
    return banks.filter(
      (b) => b.name.toLowerCase().includes(q) || b.code.includes(q),
    );
  }, [banks, bankSearch]);

  // ─── A2C billers ──────────────────────────────────────────────────
  const {
    data: billers = [],
    isLoading: isLoadingBillers,
    isError: isBillersError,
    refetch: refetchBillers,
  } = useQuery<A2CBiller[]>({
    queryKey: ["a2c-billers", user?.id],
    enabled: !!user?.id,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await invokeA2C<A2CBiller[]>({ action: "billers" });
      return Array.isArray(res) ? res : [];
    },
  });

  const activeBiller = useMemo(
    () => billers.find((b) => String(b.code).toUpperCase() === selectedCode) ?? null,
    [billers, selectedCode],
  );

  const minAllowedAmount = Math.max(
    MIN_CONVERT_AMOUNT,
    Number(activeBiller?.min_amount ?? MIN_CONVERT_AMOUNT),
  );
  const maxAllowedAmount = Math.min(
    MAX_CONVERT_AMOUNT,
    Number(activeBiller?.max_amount ?? MAX_CONVERT_AMOUNT),
  );

  const phonePrefixError = useMemo(
    () => getNetworkPrefixMismatch(phone, selectedCode),
    [phone, selectedCode],
  );

  const faceAmountNum = Number(amountInput);
  const amountValidationMessage = useMemo(() => {
    if (!amountInput.trim()) return null;
    if (!Number.isFinite(faceAmountNum) || faceAmountNum <= 0) {
      return "Enter a valid airtime amount.";
    }
    if (faceAmountNum < minAllowedAmount) {
      return `Minimum amount is ${formatNgn(minAllowedAmount)}.`;
    }
    if (faceAmountNum > maxAllowedAmount) {
      return `Maximum amount is ${formatNgn(maxAllowedAmount)}.`;
    }
    return null;
  }, [amountInput, faceAmountNum, minAllowedAmount, maxAllowedAmount]);

  const isAmountValid =
    amountInput.trim().length > 0 && amountValidationMessage === null;

  useEffect(() => {
    setOtpSent(false);
    setOtpCode("");
    setSessionState(null);
    setReceipt(null);
    setIdempotencyKey(createUuid());
  }, [selectedCode]);

  // ─── A2C flow mutations ───────────────────────────────────────────
  const sendOtpMutation = useMutation({
    mutationFn: () =>
      invokeA2C<{ phone?: string; otp_sent?: boolean }>({
        action: "send_otp",
        biller_code: "MTN",
        phone,
      }),
    onSuccess: () => {
      setOtpSent(true);
      toast.success("OTP sent to your MTN line");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const verifyOtpMutation = useMutation({
    mutationFn: () =>
      invokeA2C<SessionState>({
        action: "verify_otp",
        biller_code: "MTN",
        phone,
        otp: otpCode,
      }),
    onSuccess: (data) => {
      setSessionState(data);
      toast.success("MTN line verified");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const prepareAirtelMutation = useMutation({
    mutationFn: () =>
      invokeA2C<SessionState>({
        action: "prepare",
        biller_code: "AIRTEL",
        phone,
      }),
    onSuccess: (data) => {
      setSessionState(data);
      toast.success("Airtel session ready. Check SMS for transfer OTP.");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const refreshBalanceMutation = useMutation({
    mutationFn: () =>
      invokeA2C<{ airtime_balance?: number | null; airtime_value?: string | null }>({
        action: "refresh_balance",
        session_id: sessionState?.session_id,
      }),
    onSuccess: (data) => {
      setSessionState((prev) =>
        prev
          ? {
              ...prev,
              airtime_balance: data.airtime_balance ?? prev.airtime_balance,
              airtime_value: data.airtime_value ?? prev.airtime_value,
            }
          : prev,
      );
      toast.success("Airtime balance refreshed");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const addBankMutation = useMutation({
    mutationFn: () => {
      const bank = banks.find((b) => b.code === selectedBankCode);
      if (!bank) throw new Error("Select a bank");
      if (!/^\d{10}$/.test(newAccountNumber)) {
        throw new Error("Enter a valid 10-digit account number");
      }
      return resolveAndSaveBankAccount({
        bankCode: bank.code,
        bankName: bank.name,
        accountNumber: newAccountNumber,
        acknowledgedNameLock: ackNameLock,
      });
    },
    onSuccess: async (beneficiary) => {
      toast.success(
        `Bank account added: ${beneficiary.account_name} (${beneficiary.bank_name})`,
      );
      setShowAddBank(false);
      setBankSearch("");
      setSelectedBankCode("");
      setNewAccountNumber("");
      setAckNameLock(false);
      await refetchBeneficiaries();
      setSelectedBeneficiaryId(beneficiary.id);
      setPayoutMethod("bank");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const convertMutation = useMutation({
    mutationFn: async () => {
      const faceAmount = Number(amountInput);
      const payload: Record<string, unknown> = {
        action: "convert",
        session_id: sessionState?.session_id,
        amount: faceAmount,
        pin: sharePin,
        idempotency_key: idempotencyKey,
        payout_method: payoutMethod,
      };
      if (payoutMethod === "bank" && selectedBeneficiaryId) {
        payload.beneficiary_id = selectedBeneficiaryId;
      }
      if (selectedCode === "AIRTEL") {
        payload.otp = otpCode;
      }

      const { data, error } = await supabase.functions.invoke("airtime-to-cash", {
        body: payload,
      });
      if (error) throw new Error(await extractFunctionError(error));
      const parsed = data as {
        success?: boolean;
        message?: string;
        data?: ConversionResult;
      };
      if (!parsed?.data) {
        throw new Error(parsed?.message || "Conversion failed");
      }
      return {
        ok: Boolean(parsed.success),
        message: parsed.message || "Conversion processed",
        result: parsed.data,
      };
    },
    onSuccess: ({ ok, message, result }) => {
      setReceipt(result);
      setSharePin("");
      setOtpCode("");
      setIdempotencyKey(createUuid());
      if (ok) {
        toast.success(message);
        queryClient.invalidateQueries({ queryKey: ["transactions", user?.id] });
        queryClient.invalidateQueries({ queryKey: ["wallet", user?.id] });
        if (selectedCode === "MTN") {
          setSessionState((prev) =>
            prev
              ? {
                  ...prev,
                  airtime_balance:
                    result.airtime_balance !== undefined &&
                    result.airtime_balance !== null
                      ? Number(result.airtime_balance)
                      : prev.airtime_balance,
                  airtime_value:
                    typeof result.airtime_value === "string"
                      ? result.airtime_value
                      : prev.airtime_value,
                }
              : prev,
          );
        }
      } else {
        toast.info(message);
      }
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const pollPayoutMutation = useMutation({
    mutationFn: (reference: string) =>
      invokeA2C<{ payout: PayoutInfo }>({
        action: "poll_payout",
        reference,
      }),
    onSuccess: (data) => {
      setReceipt((prev) =>
        prev ? { ...prev, payout: data.payout } : prev,
      );
      if (data.payout.status === "success") {
        toast.success("Payout completed");
        queryClient.invalidateQueries({ queryKey: ["transactions", user?.id] });
      } else if (data.payout.status === "failed") {
        toast.info("Payout failed. Funds credited to your wallet.");
        queryClient.invalidateQueries({ queryKey: ["wallet", user?.id] });
        queryClient.invalidateQueries({ queryKey: ["transactions", user?.id] });
      }
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const ratePercent =
    sessionState?.convert_percent ?? activeBiller?.convert_percent ?? 0;
  const estimatedCredit =
    Number.isFinite(faceAmountNum) && faceAmountNum > 0
      ? (faceAmountNum * ratePercent) / 100
      : 0;

  const needsBeneficiary = payoutMethod === "bank";
  const hasBeneficiarySelected = !!selectedBeneficiaryId;

  const canConvert =
    !!sessionState &&
    isAmountValid &&
    !phonePrefixError &&
    !!sharePin.trim() &&
    (selectedCode !== "AIRTEL" || !!otpCode.trim()) &&
    (!needsBeneficiary || hasBeneficiarySelected) &&
    !convertMutation.isPending;

  const selectedBeneficiary = useMemo(
    () => beneficiaries.find((b) => b.id === selectedBeneficiaryId) ?? null,
    [beneficiaries, selectedBeneficiaryId],
  );

  return (
    <div className="space-y-6 pb-20">
      <div className="flex items-center gap-3">
        <Link
          to="/dashboard"
          aria-label="Back to dashboard"
          className="rounded-2xl border border-slate-800 bg-slate-900/90 p-2.5 text-slate-300 transition hover:border-slate-700 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-white">
            <ArrowRightLeft className="h-5 w-5 text-cyan-400" />
            Airtime to Cash
          </h1>
          <p className="text-xs text-slate-400">
            Convert airtime on your line to your wallet or bank account
          </p>
        </div>
      </div>

      {/* ─── RECEIPT ──────────────────────────────────────────────── */}
      {receipt && (
        <section
          className={`rounded-3xl border p-5 space-y-3 ${
            receipt.status !== "success"
              ? "border-amber-500/40 bg-amber-950/20"
              : receipt.payout?.status === "failed" && receipt.wallet_credited
                ? "border-amber-500/40 bg-amber-950/20"
                : receipt.payout?.status === "success" || receipt.wallet_credited
                  ? "border-emerald-500/40 bg-emerald-950/25"
                  : "border-cyan-500/40 bg-cyan-950/20"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-sm font-extrabold text-white">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              {receipt.status !== "success"
                ? `Status: ${receipt.status}`
                : receipt.payout_method === "bank" && receipt.payout
                  ? receipt.payout.status === "success"
                    ? "Bank Payout Complete"
                    : receipt.payout.status === "failed"
                      ? "Bank Payout Failed — Wallet Fallback"
                      : "Bank Payout Processing"
                  : "Wallet Credited"}
            </span>
            <span className="font-mono text-xs text-slate-300">
              {receipt.reference}
            </span>
          </div>

          <p className="text-xs text-slate-300">
            Converted{" "}
            <strong className="text-white">
              {formatNgn(receipt.face_amount)}
            </strong>{" "}
            ({receipt.biller_code} · {receipt.phone}) at{" "}
            <strong className="text-cyan-300">{receipt.convert_percent}%</strong>{" "}
            →{" "}
            <strong className="text-emerald-300">
              {formatNgn(receipt.credit_amount)}
            </strong>
          </p>

          {/* Bank payout details */}
          {receipt.payout_method === "bank" && receipt.payout && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs space-y-1.5">
              <div className="flex items-center gap-2">
                <Building2 className="h-3.5 w-3.5 text-cyan-400" />
                <span className="font-bold text-slate-200">
                  {receipt.payout.bank_name}
                </span>
              </div>
              <p className="font-mono text-slate-300">
                {maskAccount(receipt.payout.account_number)} ·{" "}
                {receipt.payout.account_name}
              </p>
              <p className="text-[11px] text-slate-400">
                Payout reference:{" "}
                <span className="font-mono">{receipt.payout.reference}</span>
              </p>

              {receipt.payout.status === "success" && (
                <p className="text-emerald-300">
                  Sent to your bank account successfully.
                </p>
              )}

              {receipt.payout.status === "failed" && (
                <>
                  <p className="text-rose-300">
                    Bank payout failed:{" "}
                    {receipt.payout.failure_reason || "unknown error"}
                    {receipt.wallet_credited &&
                      " — funds credited to your wallet instead."}
                  </p>
                </>
              )}

              {(receipt.payout.status === "pending" ||
                receipt.payout.status === "processing") && (
                <>
                  <p className="text-amber-200">
                    Paystack is sending your money. Usually completes within 1–2
                    minutes.
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      pollPayoutMutation.mutate(receipt.payout!.reference)
                    }
                    disabled={pollPayoutMutation.isPending}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-cyan-300 hover:bg-slate-800 disabled:opacity-50"
                  >
                    {pollPayoutMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    Check payout status
                  </button>
                </>
              )}
            </div>
          )}

          {/* Wallet fallback / wallet credit note */}
          {receipt.payout_method === "bank" &&
            receipt.payout_fallback_reason &&
            receipt.wallet_credited && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-3 text-xs text-amber-200">
                <p className="font-bold text-amber-300">
                  Fallback to wallet applied
                </p>
                <p className="mt-1 text-slate-300">
                  Bank payout failed:{" "}
                  <span className="font-mono">
                    {receipt.payout_fallback_reason}
                  </span>
                  . The {formatNgn(receipt.credit_amount)} was credited to your
                  wallet so you don't lose it.
                </p>
              </div>
            )}

          {typeof receipt.airtime_value === "string" && receipt.airtime_value && (
            <p className="text-xs text-slate-400">
              Remaining line airtime: {receipt.airtime_value}
            </p>
          )}
        </section>
      )}

      {/* ─── NETWORK SELECTION ──────────────────────────────────────── */}
      <section className="rounded-3xl border border-slate-800/80 bg-slate-900/70 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            1. Select Network
          </h2>
          {activeBiller && (
            <span className="rounded-full bg-cyan-500/15 px-3 py-1 text-xs font-bold text-cyan-300">
              Rate: {activeBiller.convert_percent}%
            </span>
          )}
        </div>

        {isBillersError ? (
          <div className="flex items-center justify-between rounded-2xl border border-rose-500/30 bg-rose-950/20 p-3 text-xs text-rose-200">
            <span>Unable to load networks</span>
            <button
              type="button"
              onClick={() => void refetchBillers()}
              className="font-bold text-rose-300 underline"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {(["MTN", "AIRTEL"] as const).map((code) => {
              const info = billers.find(
                (b) => String(b.code).toUpperCase() === code,
              );
              const selected = selectedCode === code;
              return (
                <button
                  key={code}
                  type="button"
                  onClick={() => setSelectedCode(code)}
                  className={`flex flex-col items-start rounded-2xl border p-3.5 text-left transition ${
                    selected
                      ? "border-cyan-400 bg-cyan-500/10 text-white"
                      : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <span className="text-sm font-extrabold">
                    {info?.name || code}
                  </span>
                  <span className="mt-0.5 text-[11px] text-slate-400">
                    {isLoadingBillers
                      ? "Loading rate..."
                      : info
                        ? `${info.convert_percent}% payout · ${formatNgn(minAllowedAmount)}–${formatNgn(maxAllowedAmount)}`
                        : "Check availability"}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">
            {selectedCode} Phone Number
          </label>
          <div className="relative">
            <Smartphone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="tel"
              inputMode="numeric"
              maxLength={14}
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                setSessionState(null);
                setOtpSent(false);
              }}
              placeholder={
                selectedCode === "MTN" ? "e.g. 08031234567" : "e.g. 08021234567"
              }
              className={`w-full rounded-2xl border bg-slate-950 py-2.5 pl-10 pr-4 text-sm text-white outline-none ${
                phonePrefixError
                  ? "border-rose-500/80 focus:border-rose-400"
                  : "border-slate-800 focus:border-cyan-400"
              }`}
            />
          </div>
          {phonePrefixError && (
            <p role="alert" className="text-[11px] font-medium text-rose-400">
              {phonePrefixError}
            </p>
          )}
        </div>

        {selectedCode === "MTN" ? (
          <div className="space-y-3">
            {!sessionState ? (
              <>
                <button
                  type="button"
                  disabled={
                    !phone.trim() ||
                    Boolean(phonePrefixError) ||
                    sendOtpMutation.isPending
                  }
                  onClick={() => sendOtpMutation.mutate()}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-800 py-2.5 text-xs font-bold text-cyan-300 transition hover:bg-slate-700 disabled:opacity-45"
                >
                  {sendOtpMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : null}
                  {otpSent ? "Resend MTN OTP" : "Send MTN OTP"}
                </button>

                {otpSent && (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="Enter SMS OTP"
                      className="flex-1 rounded-2xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-cyan-400"
                    />
                    <button
                      type="button"
                      disabled={
                        !otpCode.trim() ||
                        Boolean(phonePrefixError) ||
                        verifyOtpMutation.isPending
                      }
                      onClick={() => verifyOtpMutation.mutate()}
                      className="rounded-2xl bg-gradient-to-r from-blue-600 to-cyan-600 px-4 py-2.5 text-xs font-bold text-white disabled:opacity-45"
                    >
                      {verifyOtpMutation.isPending ? "Verifying..." : "Verify OTP"}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center justify-between rounded-2xl border border-emerald-500/30 bg-emerald-950/20 px-4 py-3 text-xs">
                <div>
                  <p className="font-bold text-emerald-300">MTN Line Verified</p>
                  <p className="text-slate-300">
                    Airtime balance:{" "}
                    <strong className="text-white">
                      {sessionState.airtime_value ||
                        (sessionState.airtime_balance !== null &&
                        sessionState.airtime_balance !== undefined
                          ? formatNgn(Number(sessionState.airtime_balance))
                          : "Available")}
                    </strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => refreshBalanceMutation.mutate()}
                  disabled={refreshBalanceMutation.isPending}
                  className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3 py-1.5 font-semibold text-cyan-300 hover:bg-slate-800"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      refreshBalanceMutation.isPending ? "animate-spin" : ""
                    }`}
                  />
                  Refresh
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {!sessionState ? (
              <button
                type="button"
                disabled={
                  !phone.trim() ||
                  Boolean(phonePrefixError) ||
                  prepareAirtelMutation.isPending
                }
                onClick={() => prepareAirtelMutation.mutate()}
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-blue-600 to-cyan-600 py-2.5 text-xs font-bold text-white transition hover:brightness-110 disabled:opacity-45"
              >
                {prepareAirtelMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : null}
                Continue (Send Airtel Transfer OTP)
              </button>
            ) : (
              <div className="rounded-2xl border border-emerald-500/30 bg-emerald-950/20 px-4 py-3 text-xs text-emerald-200">
                Airtel session prepared for <strong>{sessionState.phone}</strong>.
                Enter the transfer OTP sent to your SMS and your Airtel share PIN
                below.
              </div>
            )}

            {Array.isArray(activeBiller?.share_pin_help) &&
              activeBiller.share_pin_help.length > 0 && (
                <div className="rounded-2xl border border-slate-800 bg-slate-950/80 p-3 text-xs space-y-1">
                  <p className="flex items-center gap-1.5 font-bold text-slate-300">
                    <Info className="h-3.5 w-3.5 text-cyan-400" />
                    Airtel Share PIN Help
                  </p>
                  <ul className="list-disc pl-5 text-slate-400 space-y-0.5">
                    {activeBiller.share_pin_help.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ul>
                </div>
              )}
          </div>
        )}
      </section>

      {/* ─── AMOUNT + PIN ──────────────────────────────────────────── */}
      <section className="rounded-3xl border border-slate-800/80 bg-slate-900/70 p-5 space-y-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
          2. Convert Airtime
        </h2>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">
            Airtime Face Amount (₦)
          </label>
          <input
            type="number"
            inputMode="numeric"
            min={minAllowedAmount}
            max={maxAllowedAmount}
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
            placeholder="e.g. 1000"
            className={`w-full rounded-2xl border bg-slate-950 px-4 py-2.5 text-sm text-white outline-none ${
              amountValidationMessage
                ? "border-rose-500/80 focus:border-rose-400"
                : "border-slate-800 focus:border-cyan-400"
            }`}
          />
          {amountValidationMessage ? (
            <p role="alert" className="text-[11px] font-medium text-rose-400">
              {amountValidationMessage}
            </p>
          ) : (
            <p className="text-[11px] text-slate-400">
              Allowed range: {formatNgn(minAllowedAmount)} –{" "}
              {formatNgn(maxAllowedAmount)}
            </p>
          )}
        </div>

        {selectedCode === "AIRTEL" && (
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300">
              Airtel Transfer OTP (from SMS)
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value)}
              placeholder="Enter transfer OTP"
              className="w-full rounded-2xl border border-slate-800 bg-slate-950 px-4 py-2.5 text-sm text-white outline-none focus:border-cyan-400"
            />
          </div>
        )}

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-slate-300">
            {selectedCode} Share PIN
          </label>
          <input
            type="password"
            inputMode="numeric"
            value={sharePin}
            onChange={(e) => setSharePin(e.target.value)}
            placeholder="Enter network share PIN"
            className="w-full rounded-2xl border border-slate-800 bg-slate-950 px-4 py-2.5 text-sm text-white outline-none focus:border-cyan-400"
          />
          <p className="text-[11px] text-cyan-300/90">
            Note: Enter the PIN you use for {selectedCode} Airtime Share
            {selectedCode === "MTN" ? " (MTN Share 'N' Sell)" : " (Airtel Share)"}
            —this is the PIN required here to authorize the airtime transfer.
          </p>
          <p className="text-[11px] text-slate-400">
            {selectedCode === "MTN"
              ? "4-digit MTN Share 'N' Sell PIN (dial *321# to set or reset it), not your VevuPay PIN."
              : "4-digit Airtel Share PIN (dial *321# → PIN Management to set or reset it), not your VevuPay PIN."}
          </p>
        </div>

        <div className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-950/90 px-4 py-3 text-xs">
          <span className="text-slate-400">You receive ({ratePercent}%)</span>
          <span className="text-base font-extrabold text-emerald-400">
            {formatNgn(estimatedCredit)}
          </span>
        </div>
      </section>

      {/* ─── PAYOUT METHOD ─────────────────────────────────────────── */}
      <section className="rounded-3xl border border-slate-800/80 bg-slate-900/70 p-5 space-y-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
          3. Where should the money go?
        </h2>

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setPayoutMethod("wallet")}
            className={`flex flex-col items-start gap-2 rounded-2xl border p-4 text-left transition ${
              payoutMethod === "wallet"
                ? "border-emerald-400 bg-emerald-500/10"
                : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
            }`}
          >
            <div className="flex items-center gap-2">
              <Wallet
                className={`h-5 w-5 ${
                  payoutMethod === "wallet" ? "text-emerald-400" : "text-slate-400"
                }`}
              />
              <span
                className={`text-sm font-extrabold ${
                  payoutMethod === "wallet" ? "text-white" : "text-slate-200"
                }`}
              >
                VevuPay Wallet
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Instant credit. Spend on airtime, data, bills, betting &amp; more.
            </p>
          </button>

          <button
            type="button"
            onClick={() => setPayoutMethod("bank")}
            disabled={beneficiaries.length === 0}
            className={`flex flex-col items-start gap-2 rounded-2xl border p-4 text-left transition ${
              payoutMethod === "bank"
                ? "border-cyan-400 bg-cyan-500/10"
                : beneficiaries.length === 0
                  ? "border-slate-800 bg-slate-950/40 opacity-50 cursor-not-allowed"
                  : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
            }`}
          >
            <div className="flex items-center gap-2">
              <Building2
                className={`h-5 w-5 ${
                  payoutMethod === "bank" ? "text-cyan-400" : "text-slate-400"
                }`}
              />
              <span
                className={`text-sm font-extrabold ${
                  payoutMethod === "bank" ? "text-white" : "text-slate-200"
                }`}
              >
                Bank Account
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              {beneficiaries.length === 0
                ? "Add a payout bank account first."
                : "Direct transfer to your bank via Paystack."}
            </p>
          </button>
        </div>

        {/* Bank account picker */}
        {payoutMethod === "bank" && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-300">
                Payout Bank Account
              </label>
              <button
                type="button"
                onClick={() => setShowAddBank(true)}
                className="text-xs font-bold text-cyan-300 hover:underline"
              >
                + Add New
              </button>
            </div>

            {isLoadingBeneficiaries ? (
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading bank accounts…
              </div>
            ) : beneficiaries.length === 0 ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-3 text-xs text-amber-200">
                No bank accounts saved yet. Tap "+ Add New" to add one — it must
                be in your own name.
              </div>
            ) : (
              <div className="space-y-2">
                {beneficiaries.map((b) => {
                  const active = b.id === selectedBeneficiaryId;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setSelectedBeneficiaryId(b.id)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition ${
                        active
                          ? "border-cyan-400 bg-cyan-500/10"
                          : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-white">
                          {b.bank_name}
                        </p>
                        <p className="font-mono text-xs text-slate-300">
                          {maskAccount(b.account_number)} · {b.account_name}
                        </p>
                      </div>
                      {active && (
                        <CheckCircle2 className="h-5 w-5 shrink-0 text-cyan-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Inline add-bank flow */}
        {showAddBank && (
          <div className="space-y-3 rounded-2xl border border-cyan-500/40 bg-cyan-950/20 p-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-cyan-300">
                Add Payout Bank Account
              </p>
              <button
                type="button"
                onClick={() => {
                  setShowAddBank(false);
                  setBankSearch("");
                  setSelectedBankCode("");
                  setNewAccountNumber("");
                  setAckNameLock(false);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-900"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-300">Bank</label>
              <input
                type="text"
                value={bankSearch}
                onChange={(e) => setBankSearch(e.target.value)}
                placeholder="Search banks (e.g. GTBank, Access, Zenith)"
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white outline-none focus:border-cyan-400"
              />
              {isBanksError ? (
                <div className="flex items-center justify-between rounded-lg border border-rose-500/30 bg-rose-950/20 p-2 text-xs text-rose-200">
                  <span>Could not load banks</span>
                  <button
                    type="button"
                    onClick={() => void refetchBanks()}
                    className="font-bold text-rose-300 underline"
                  >
                    Retry
                  </button>
                </div>
              ) : (
                <div className="max-h-52 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950">
                  {isLoadingBanks ? (
                    <div className="flex items-center gap-2 p-3 text-xs text-slate-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Loading banks…
                    </div>
                  ) : filteredBanks.length === 0 ? (
                    <p className="p-3 text-xs text-slate-500">
                      No banks match "{bankSearch}"
                    </p>
                  ) : (
                    filteredBanks.map((b) => (
                      <button
                        key={b.code}
                        type="button"
                        onClick={() => setSelectedBankCode(b.code)}
                        className={`flex w-full items-center justify-between p-3 text-left text-xs transition ${
                          selectedBankCode === b.code
                            ? "bg-cyan-500/10 text-cyan-300"
                            : "text-slate-200 hover:bg-slate-900"
                        }`}
                      >
                        <span className="font-semibold">{b.name}</span>
                        {selectedBankCode === b.code && (
                          <CheckCircle2 className="h-4 w-4 text-cyan-400" />
                        )}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-300">
                10-Digit Account Number
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={10}
                value={newAccountNumber}
                onChange={(e) =>
                  setNewAccountNumber(e.target.value.replace(/\D/g, ""))
                }
                placeholder="0123456789"
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 font-mono text-sm tracking-wider text-white outline-none focus:border-cyan-400"
              />
            </div>

            <label className="flex items-start gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={ackNameLock}
                onChange={(e) => setAckNameLock(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-cyan-500"
              />
              <span>
                I confirm this account belongs to me. The account name on this
                account will be locked as my permanent payout identity and must
                match all future payouts.
              </span>
            </label>

            <button
              type="button"
              disabled={
                !selectedBankCode ||
                newAccountNumber.length !== 10 ||
                !ackNameLock ||
                addBankMutation.isPending
              }
              onClick={() => addBankMutation.mutate()}
              className="w-full rounded-xl bg-gradient-to-r from-teal-600 to-emerald-600 py-3 text-sm font-bold text-white shadow-md transition hover:brightness-110 disabled:opacity-45"
            >
              {addBankMutation.isPending ? (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Verifying &amp; saving…
                </span>
              ) : (
                "Verify & Save Bank Account"
              )}
            </button>
          </div>
        )}

        {/* Summary line */}
        {selectedBeneficiary && payoutMethod === "bank" && (
          <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3 text-xs">
            <p className="text-slate-400">Payout destination</p>
            <p className="mt-0.5 font-bold text-white">
              {selectedBeneficiary.bank_name}
            </p>
            <p className="font-mono text-slate-300">
              {maskAccount(selectedBeneficiary.account_number)} ·{" "}
              {selectedBeneficiary.account_name}
            </p>
          </div>
        )}

        <p className="flex items-start gap-1.5 text-[11px] text-slate-400">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
          Your {payoutMethod === "bank" ? "bank payout" : "wallet credit"} is
          only processed after VendPower confirms the airtime transfer succeeds.
          {payoutMethod === "bank" &&
            " If the bank transfer fails, funds will be credited to your wallet automatically."}
        </p>

        <button
          type="button"
          disabled={!canConvert}
          onClick={() => convertMutation.mutate()}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-teal-600 to-emerald-600 py-3 text-sm font-bold text-white shadow-lg shadow-emerald-500/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {convertMutation.isPending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Converting...
            </>
          ) : payoutMethod === "bank" ? (
            `Convert & Send ${formatNgn(estimatedCredit)} to Bank`
          ) : (
            `Convert & Receive ${formatNgn(estimatedCredit)} in Wallet`
          )}
        </button>
      </section>
    </div>
  );
}
