import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { supabase } from "@/lib/supabase"; // adjust import path if needed

export const Route = createFileRoute("/_authenticated/withdraw")({
  component: WithdrawPage,
});

interface Beneficiary {
  id: string;
  bank_code: string;
  bank_name: string;
  account_number: string;
  account_name: string;
  is_verified?: boolean;
}

interface WithdrawalReceipt {
  reference: string;
  transferCode: string | null;
  status: string;
  amount: number;
  fee: number;
  vevupayFee: number;
  paystackFee: number;
  absorbedPaystackFee: number;
  stampDuty: number;
  isFreeWithdrawal: boolean;
  totalDebit: number;
  balanceBefore: number;
  balanceAfter: number;
  beneficiary: Beneficiary;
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

export function formatNgn(value: number): string {
  const hasCents = Math.abs(value % 1) > 0;
  return `₦${value.toLocaleString("en-NG", {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

function WithdrawPage() {
  const [walletBalance, setWalletBalance] = useState<number>(0);
  const [beneficiaries, setBeneficiaries] = useState<Beneficiary[]>([]);
  const [selectedBeneficiaryId, setSelectedBeneficiaryId] = useState<string>("");
  const [hasUsedDailyFreeSlotToday, setHasUsedDailyFreeSlotToday] =
    useState<boolean>(false);
  const [isLoadingAccount, setIsLoadingAccount] = useState<boolean>(true);

  const [amountInput, setAmountInput] = useState("");
  const [pin, setPin] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<WithdrawalReceipt | null>(null);

  const pinInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;

    async function loadWithdrawalContext() {
      setIsLoadingAccount(true);
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user || !active) return;

        const lagosToday = getLagosCalendarDate();

        const [{ data: walletRow }, { data: benRows }, { data: wdRows }] =
          await Promise.all([
            supabase
              .from("wallets")
              .select("balance")
              .eq("profile_id", user.id)
              .maybeSingle(),
            supabase
              .from("withdrawal_beneficiaries")
              .select(
                "id, bank_code, bank_name, account_number, account_name, is_verified",
              )
              .eq("user_id", user.id)
              .order("created_at", { ascending: false }),
            supabase
              .from("withdrawals")
              .select("id, status, lagos_day, created_at")
              .eq("user_id", user.id)
              .in("status", ["completed", "processing", "pending", "reversed"]),
          ]);

        if (!active) return;

        setWalletBalance(Number(walletRow?.balance ?? 0));

        const list = (benRows ?? []) as Beneficiary[];
        setBeneficiaries(list);
        if (list.length > 0) {
          setSelectedBeneficiaryId((prev) => prev || list[0].id);
        }

        const usedToday = (wdRows ?? []).some((row) => {
          const day =
            row.lagos_day ?? getLagosCalendarDate(new Date(row.created_at));
          return day === lagosToday;
        });
        setHasUsedDailyFreeSlotToday(usedToday);
      } catch (err: any) {
        if (active) {
          setErrorMessage(
            err?.message || "Unable to load withdrawal account details.",
          );
        }
      } finally {
        if (active) setIsLoadingAccount(false);
      }
    }

    loadWithdrawalContext();
    return () => {
      active = false;
    };
  }, []);

  const selectedBeneficiary = useMemo(
    () =>
      beneficiaries.find((b) => b.id === selectedBeneficiaryId) ?? null,
    [beneficiaries, selectedBeneficiaryId],
  );

  const parsedAmount = Number(amountInput);
  const isValidAmount =
    Number.isFinite(parsedAmount) &&
    parsedAmount >= 500 &&
    parsedAmount <= 500000;

  const breakdown = useMemo(
    () =>
      calculateWithdrawalBreakdown({
        amount: isValidAmount ? parsedAmount : 0,
        hasUsedDailyFreeSlotToday,
      }),
    [isValidAmount, parsedAmount, hasUsedDailyFreeSlotToday],
  );

  const hasInsufficientBalance =
    isValidAmount && walletBalance < breakdown.totalDebit;

  function dismissKeyboard() {
    const active = document.activeElement as HTMLElement | null;
    if (active && typeof active.blur === "function") {
      active.blur();
    }
    pinInputRef.current?.blur();
  }

  async function handleConfirmWithdrawal(overridePin?: string) {
    const pinToUse = (overridePin ?? pin).trim();
    setErrorMessage(null);

    if (!selectedBeneficiary) {
      setErrorMessage("Please select a saved bank account.");
      return;
    }

    if (!isValidAmount) {
      setErrorMessage("Enter a withdrawal amount between ₦500 and ₦500,000.");
      return;
    }

    if (hasInsufficientBalance) {
      setErrorMessage(
        `Insufficient wallet balance. Need ${formatNgn(breakdown.totalDebit)} including fees.`,
      );
      return;
    }

    if (!/^\d{6}$/.test(pinToUse)) {
      setErrorMessage("Enter your 6-digit transaction PIN.");
      return;
    }

    dismissKeyboard();
    setIsSubmitting(true);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session?.access_token) {
        throw new Error("Your session has expired. Please sign in again.");
      }

      const { data, error } = await supabase.functions.invoke(
        "initiate-withdrawal",
        {
          body: {
            beneficiaryId: selectedBeneficiary.id,
            amount: parsedAmount,
            pin: pinToUse,
          },
          headers: {
            Authorization: `Bearer ${session.access_token}`,
          },
        },
      );

      if (error) {
        throw new Error(error.message || "Unable to initiate withdrawal.");
      }

      if (!data?.success) {
        throw new Error(data?.error || "Withdrawal failed. Please try again.");
      }

      const nextBalance = Number(
        data.balanceAfter ??
          Math.max(0, walletBalance - Number(data.totalDebit)),
      );
      setWalletBalance(nextBalance);

      if (data.isFreeWithdrawal || parsedAmount < 2001) {
        setHasUsedDailyFreeSlotToday(true);
      }

      setReceipt({
        reference: String(data.reference),
        transferCode: data.transferCode ?? null,
        status: String(data.status ?? "processing"),
        amount: Number(data.amount ?? parsedAmount),
        fee: Number(data.fee ?? 0),
        vevupayFee: Number(data.vevupayFee ?? 0),
        paystackFee: Number(data.paystackFee ?? 0),
        absorbedPaystackFee: Number(data.absorbedPaystackFee ?? 0),
        stampDuty: Number(data.stampDuty ?? 0),
        isFreeWithdrawal: Boolean(data.isFreeWithdrawal),
        totalDebit: Number(data.totalDebit ?? breakdown.totalDebit),
        balanceBefore: Number(data.balanceBefore ?? walletBalance),
        balanceAfter: nextBalance,
        beneficiary: selectedBeneficiary,
      });

      setPin("");
    } catch (err: any) {
      setErrorMessage(err?.message || "Withdrawal failed. Please try again.");
    } finally {
      dismissKeyboard();
      setIsSubmitting(false);
    }
  }

  function handlePinChange(e: React.ChangeEvent<HTMLInputElement>) {
    const digitsOnly = e.target.value.replace(/\D/g, "").slice(0, 6);
    setPin(digitsOnly);
    if (errorMessage) setErrorMessage(null);

    if (digitsOnly.length === 6) {
      dismissKeyboard();
    }
  }

  function handleResetForNewWithdrawal() {
    setReceipt(null);
    setAmountInput("");
    setPin("");
    setErrorMessage(null);
  }

  if (receipt) {
    return (
      <div className="mx-auto max-w-lg p-4 space-y-4 text-sm">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h1 className="text-base font-semibold text-slate-900">
              Withdrawal{" "}
              {receipt.status === "completed" ? "Completed" : "Processing"}
            </h1>
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 capitalize">
              {receipt.status}
            </span>
          </div>

          <div className="space-y-2 border-t border-slate-100 pt-3 text-slate-700">
            <div className="flex justify-between gap-4">
              <span>Beneficiary</span>
              <span className="font-medium text-slate-900 text-right">
                {receipt.beneficiary.account_name} ·{" "}
                {receipt.beneficiary.bank_name}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Withdrawal amount</span>
              <span>{formatNgn(receipt.amount)}</span>
            </div>
            <div className="flex justify-between">
              <span>VevuPay service fee</span>
              <span>{formatNgn(receipt.vevupayFee)}</span>
            </div>
            <div className="flex justify-between">
              <span>Paystack transfer fee</span>
              <span>
                {receipt.isFreeWithdrawal
                  ? `${formatNgn(0)} (Covered by VevuPay)`
                  : formatNgn(receipt.paystackFee)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Stamp duty</span>
              <span>{formatNgn(receipt.stampDuty)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-2 font-semibold text-slate-900">
              <span>Total wallet debit</span>
              <span>{formatNgn(receipt.totalDebit)}</span>
            </div>
            <div className="flex justify-between text-xs text-slate-500">
              <span>Reference</span>
              <span className="font-mono">{receipt.reference}</span>
            </div>
            <div className="flex justify-between text-xs text-slate-500">
              <span>Remaining wallet balance</span>
              <span>{formatNgn(receipt.balanceAfter)}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleResetForNewWithdrawal}
            className="w-full rounded-xl bg-slate-900 py-2.5 text-sm font-medium text-white"
          >
            Make Another Withdrawal
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-lg p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold text-slate-900">Withdraw Funds</h1>
        <span className="text-xs font-medium text-slate-600">
          Wallet: {formatNgn(walletBalance)}
        </span>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700"
        >
          {errorMessage}
        </div>
      )}

      {isSubmitting && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs font-medium text-blue-800">
          Processing your withdrawal...
        </div>
      )}

      {isLoadingAccount ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
          Loading saved bank accounts...
        </div>
      ) : (
        <>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Saved Bank Account
            </label>
            <select
              value={selectedBeneficiaryId}
              onChange={(e) => {
                setSelectedBeneficiaryId(e.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              disabled={isSubmitting || beneficiaries.length === 0}
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm"
            >
              {beneficiaries.length === 0 ? (
                <option value="">No saved bank account found</option>
              ) : (
                beneficiaries.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.account_name} — {b.bank_name} ({b.account_number})
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Amount (₦500 – ₦500,000)
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => {
                const cleaned = e.target.value.replace(/[^0-9.]/g, "");
                setAmountInput(cleaned);
                if (errorMessage) setErrorMessage(null);
              }}
              placeholder="Enter amount (e.g. 20000)"
              disabled={isSubmitting}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
            />
          </div>

          {isValidAmount && selectedBeneficiary && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  Withdrawal Summary
                </span>
                {breakdown.isFreeWithdrawal ? (
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                    Daily Free Withdrawal Applied
                  </span>
                ) : (
                  <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                    Standard Charges
                  </span>
                )}
              </div>

              <div className="space-y-2 border-t border-slate-200 pt-3">
                <div className="flex justify-between text-slate-700">
                  <span>Withdrawal amount</span>
                  <span className="font-medium text-slate-900">
                    {formatNgn(breakdown.amount)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>VevuPay service fee</span>
                  <span>{formatNgn(breakdown.vevupayFee)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Paystack transfer fee</span>
                  <span>
                    {breakdown.isFreeWithdrawal
                      ? `${formatNgn(0)} (Covered by VevuPay)`
                      : formatNgn(breakdown.paystackFee)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Stamp duty</span>
                  <span>{formatNgn(breakdown.stampDuty)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-2 font-semibold text-slate-900">
                  <span>Total wallet debit</span>
                  <span>{formatNgn(breakdown.totalDebit)}</span>
                </div>
                <div className="flex justify-between text-emerald-700 font-medium">
                  <span>Bank account receives</span>
                  <span>{formatNgn(breakdown.bankReceives)}</span>
                </div>
              </div>

              {hasInsufficientBalance && (
                <p className="text-xs font-medium text-red-600">
                  Insufficient wallet balance. Need{" "}
                  {formatNgn(breakdown.totalDebit)} (including fees), available{" "}
                  {formatNgn(walletBalance)}.
                </p>
              )}
            </div>
          )}

          {isValidAmount && selectedBeneficiary && !hasInsufficientBalance && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  6-Digit Transaction PIN
                </label>
                <input
                  ref={pinInputRef}
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={pin}
                  onChange={handlePinChange}
                  placeholder="••••••"
                  disabled={isSubmitting}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm tracking-widest"
                />
              </div>

              <button
                type="button"
                disabled={isSubmitting || pin.length !== 6}
                onClick={() => handleConfirmWithdrawal()}
                className="w-full rounded-xl bg-slate-900 py-3 text-sm font-semibold text-white disabled:opacity-50"
              >
                {isSubmitting
                  ? "Withdrawing..."
                  : `Confirm & Withdraw ${formatNgn(breakdown.amount)}`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

