// src/routes/_authenticated/transactions.tsx
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, useEffect, useRef, useCallback } from "react";
import {
  X, Search, ArrowDownLeft, ArrowUpRight, Receipt,
  Filter, Loader2, Download, ArrowDownCircle, ArrowUpCircle,
  CheckCircle2, XCircle, Clock, Info, Gift, ShieldCheck, Copy, RefreshCw, KeyRound,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/hooks/use-auth";
import { PageHeader } from "@/components/PageHeader";
import logo from "@/assets/vevupay-logo.png.asset.json";
import { toast } from "sonner";
import { toPng } from "html-to-image";

interface Tx {
  id: string;
  type: string;
  amount: number | string;
  created_at: string;
  status?: string | null;
  reference?: string | null;
  recipient?: string | null;
  plan_name?: string | null;
  notification_message?: string | null;
  balance_before?: number | string | null;
  balance_after?: number | string | null;
  meta?: any;
  metadata?: any;
}

export const Route = createFileRoute("/_authenticated/transactions")({
  head: () => ({ meta: [{ title: "Transactions — VevuPay" }] }),
  component: TransactionsPage,
});

type StatusFilter = "all" | "success" | "pending" | "failed";
type DateFilter = "all" | "today" | "7days" | "30days";
type ServiceFilter =
  | "all"
  | "withdrawal"
  | "ticket_purchase"
  | "ticket_refund"
  | "data"
  | "airtime"
  | "tv"
  | "electricity"
  | "bet"
  | "education"
  | "game_topup"
  | "gift_cards"
  | "esim"
  | "premium"
  | "epins"
  | "sms"
  | "flights"
  | "bus"
  | "virtual_numbers"
  | "store"
  | "cashback"
  | "referral_bonus"
  | "signup_bonus"
  | "transfer_sent"
  | "transfer_received"
  | "refund";

// Categories handled by GSUBZ — these use gsubz-get-fulfilment for fulfilment
// and gsubz-purchase action:"status" for polling.
const GSUBZ_CATEGORIES = new Set([
  "games",
  "gift_cards",
  "esim",
  "premium",
  "education",
  "flights",
  "bus",
  "virtual_numbers",
]);

const POLL_INTERVAL_MS = 12_000;
const MAX_POLL_ATTEMPTS_PER_TX = 15;

const SERVICE_FILTERS: { value: ServiceFilter; label: string }[] = [
  { value: "all", label: "All Types" },
  { value: "game_topup", label: "Game Top-Ups" },
  { value: "gift_cards", label: "Gift Cards" },
  { value: "esim", label: "eSIM" },
  { value: "premium", label: "Premium" },
  { value: "education", label: "Exam Pins" },
  { value: "flights", label: "Flights" },
  { value: "bus", label: "Bus Tickets" },
  { value: "virtual_numbers", label: "Virtual Numbers" },
  { value: "epins", label: "ePINs" },
  { value: "sms", label: "Bulk SMS" },
  { value: "store", label: "Store" },
  { value: "ticket_purchase", label: "Ticket Purchases" },
  { value: "ticket_refund", label: "Ticket Refunds" },
  { value: "withdrawal", label: "Withdrawals & Refunds" },
  { value: "transfer_sent", label: "Transfer Sent" },
  { value: "transfer_received", label: "Transfer Received" },
  { value: "data", label: "Data" },
  { value: "airtime", label: "Airtime" },
  { value: "tv", label: "Cable TV" },
  { value: "electricity", label: "Electricity" },
  { value: "bet", label: "Betting" },
  { value: "cashback", label: "Cashback" },
  { value: "referral_bonus", label: "Referral Bonus" },
  { value: "refund", label: "Refunds" },
];

const DATE_FILTERS: { value: DateFilter; label: string }[] = [
  { value: "all", label: "All Time" },
  { value: "today", label: "Today" },
  { value: "7days", label: "Last 7 Days" },
  { value: "30days", label: "Last 30 Days" },
];

const SERVICE_LABELS: Record<string, string> = {
  data: "Data",
  airtime: "Airtime",
  tv: "Cable TV",
  electricity: "Electricity",
  bet: "Betting",
  education: "Exam Pin",
  education_pin: "Exam Pin",
  games: "Game Top-Up",
  game_topup: "Game Top-Up",
  gift_cards: "Gift Card",
  esim: "eSIM",
  premium: "Premium",
  epins: "ePINs",
  sms: "Bulk SMS",
  flights: "Flights",
  bus: "Bus Tickets",
  virtual_numbers: "Virtual Numbers",
  store: "Store",
  ticket_purchase: "Ticket Purchase",
  ticket_refund: "Ticket Refund",
  cashback: "Cashback",
  referral_bonus: "Referral Bonus",
  signup_bonus: "Signup Bonus",
  refund: "Refund",
  deposit: "Wallet Deposit",
  transfer_sent: "Transfer Sent",
  transfer_received: "Transfer Received",
  withdrawal: "Withdrawal",
  withdrawal_refund: "Withdrawal Refund",
};

function isHiddenWalletLedgerTx(tx: Tx): boolean {
  const t = String(tx.type || "").trim().toLowerCase();
  return t === "wallet_debit" || t === "wallet_credit";
}

function isWithdrawalTx(tx: Tx): boolean {
  const ref = String(tx.reference || "").trim();
  return (
    tx.type === "withdrawal" ||
    tx.type === "withdrawal_refund" ||
    ref.startsWith("vvp_wd_")
  );
}

function isIncomingTx(tx: Tx): boolean {
  const t = String(tx.type || "").trim().toLowerCase();
  if (t === "ticket_purchase") return false;
  if (t === "ticket_refund") return true;
  const numericAmount = Number(tx.amount || 0);
  return (
    numericAmount >= 0 ||
    t === "cashback" ||
    t === "referral_bonus" ||
    t === "signup_bonus" ||
    t === "deposit" ||
    t === "transfer_received" ||
    t === "withdrawal_refund" ||
    t === "refund"
  );
}

// ---------------------------------------------------------------------
// GSUBZ detection — new approach: rely on category + provider, not type
// ---------------------------------------------------------------------
function getGsubzCategory(tx: Tx): string | null {
  const metaCategory = String(
    tx.metadata?.category ?? tx.meta?.category ?? "",
  )
    .trim()
    .toLowerCase();
  if (GSUBZ_CATEGORIES.has(metaCategory)) return metaCategory;

  const type = String(tx.type ?? "").trim().toLowerCase();
  if (type === "game_topup") return "games";
  if (GSUBZ_CATEGORIES.has(type)) return type;
  return null;
}

function isGsubzTransaction(tx: Tx): boolean {
  const provider = String(
    tx.metadata?.provider ?? tx.meta?.provider ?? "",
  )
    .trim()
    .toUpperCase();
  if (provider === "GSUBZ") return true;
  return getGsubzCategory(tx) !== null;
}

function isGsubzProcessingTx(tx: Tx): boolean {
  const status = String(tx.status ?? "").trim().toLowerCase();
  if (status !== "processing") return false;
  return isGsubzTransaction(tx);
}

function resolveGsubzCategory(tx: Tx): string {
  const category = getGsubzCategory(tx);
  if (category) return category;
  const type = String(tx.type ?? "").trim().toLowerCase();
  if (type === "game_topup") return "games";
  return type || "games";
}

function extractRemoteStatus(resp: Record<string, any>): string {
  const raw = String(
    resp?.orderStatus ??
      resp?.esimStatus ??
      resp?.status ??
      resp?.data?.orderStatus ??
      resp?.data?.status ??
      "",
  )
    .trim()
    .toLowerCase();

  if (raw === "refunded" || raw === "cancelled" || raw === "canceled") return "refunded";
  if (raw === "failed" || raw === "error") return "failed";
  if (raw === "completed" || raw === "active" || raw === "successful" || raw === "success") {
    return "completed";
  }
  return "processing";
}

function getTxTypeLabel(tx: Tx): string {
  const key = String(tx.type || "").trim().toLowerCase();
  if (SERVICE_LABELS[key]) {
    return SERVICE_LABELS[key];
  }
  const ref = String(tx.reference || "").trim();
  if (ref.startsWith("vvp_wd_") && ref.endsWith("-refund")) {
    return "Withdrawal Refund";
  }
  if (ref.startsWith("vvp_wd_")) {
    return "Withdrawal";
  }
  return tx.type.charAt(0).toUpperCase() + tx.type.slice(1);
}

function getStatusBadgeLabel(tx: Tx): string {
  const rawStatus = String(tx.status ?? "success").trim().toLowerCase();
  const wdStatus = String(
    tx.metadata?.withdrawal_status ?? tx.meta?.withdrawal_status ?? "",
  )
    .trim()
    .toLowerCase();

  if (isWithdrawalTx(tx) && tx.type !== "withdrawal_refund") {
    if (wdStatus === "completed" || rawStatus === "completed" || rawStatus === "success") {
      return "Completed";
    }
    if (rawStatus.includes("process")) return "Processing";
    if (rawStatus.includes("pend")) return "Pending";
    if (rawStatus.includes("fail") || wdStatus === "failed" || wdStatus === "reversed") {
      return "Failed";
    }
  }

  if (rawStatus === "completed") return "Completed";
  if (rawStatus === "refunded") return "Refunded";
  if (rawStatus === "success" || rawStatus === "successful") return "Successful";
  if (rawStatus.includes("process")) return "Processing";
  if (rawStatus.includes("pend")) return "Pending";
  if (rawStatus.includes("fail")) return "Failed";
  return tx.status || "Successful";
}

function parseBalanceValue(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const num = typeof val === "number" ? val : Number(val);
  return Number.isFinite(num) ? num : null;
}

function getBalanceBefore(tx: Tx): number | null {
  return (
    parseBalanceValue(tx.balance_before) ??
    parseBalanceValue(tx.metadata?.balance_before) ??
    parseBalanceValue(tx.meta?.balance_before)
  );
}

function getBalanceAfter(tx: Tx): number | null {
  return (
    parseBalanceValue(tx.balance_after) ??
    parseBalanceValue(tx.metadata?.balance_after) ??
    parseBalanceValue(tx.meta?.balance_after)
  );
}

function getTxNarration(tx: Tx): string {
  const candidate =
    tx.metadata?.description ??
    tx.meta?.description ??
    tx.metadata?.narration ??
    tx.meta?.narration ??
    tx.metadata?.refund_reason ??
    tx.meta?.refund_reason ??
    tx.plan_name ??
    "";
  return typeof candidate === "string" ? candidate.trim() : "";
}

function formatCodeEntry(entry: unknown): string {
  if (typeof entry === "string" || typeof entry === "number") {
    return String(entry);
  }
  if (entry && typeof entry === "object") {
    const rec = entry as Record<string, unknown>;
    const code = rec.pin ?? rec.token ?? rec.code ?? rec.serial ?? rec.voucher;
    const serial = rec.serial && rec.serial !== code ? ` (Serial: ${String(rec.serial)})` : "";
    if (code !== undefined && code !== null) return `${String(code)}${serial}`;
  }
  return "Available in receipt";
}

// Per-category hints shown in the list for completed GSUBZ transactions
function getGsubzHint(category: string | null): string {
  switch (category) {
    case "education":
      return "🔑 Tap receipt to view your PIN";
    case "gift_cards":
      return "🎟️ Tap receipt to view code(s)";
    case "esim":
      return "📶 Tap receipt to view activation details";
    case "premium":
      return "✨ Tap receipt to view activation";
    case "games":
      return "🎮 Tap receipt for delivery details";
    case "flights":
      return "✈️ Tap receipt to view ticket and PNR";
    case "bus":
      return "🚌 Tap receipt to view your booking reference";
    case "virtual_numbers":
      return "📱 Tap receipt to view your number and SMS codes";
    default:
      return "🧾 Tap receipt for details";
  }
}

// ---------------------------------------------------------------------
// Fulfilment types from gsubz-get-fulfilment
// ---------------------------------------------------------------------
type FulfilmentType = "codes" | "pins" | "pin" | "esim" | "token" | "message" | "virtual_number" | "flight" | "bus_ticket" | "none";

interface FulfilmentResponse {
  ok: true;
  reference: string;
  order_id: string;
  category: string;
  status: string;
  amount_charged_ngn: number;
  amount_refunded_ngn: number | null;
  product_name: string | null;
  denomination_label: string | null;
  customer_input: Record<string, unknown> | null;
  fulfilment_type: FulfilmentType;
  fulfilment: Record<string, any> | null;
  message: string | null;
  revealed_at: string;
}

function TransactionsPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [receipt, setReceipt] = useState<Tx | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [serviceFilter, setServiceFilter] = useState<ServiceFilter>("all");
  const [dateFilter, setDateFilter] = useState<DateFilter>("all");
  const [showFilters, setShowFilters] = useState(false);
  const [pollingTxIds, setPollingTxIds] = useState<Record<string, boolean>>({});
  const pollAttemptsRef = useRef(new Map<string, number>());
  const pollInFlightRef = useRef<Set<string>>(new Set());

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["transactions", user?.id],
    enabled: !!user,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transactions")
        .select(
          "id, type, amount, created_at, status, reference, recipient, plan_name, notification_message, balance_before, balance_after, meta, metadata"
        )
        .eq("user_id", user!.id)
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      return ((data as Tx[]) ?? []).filter((t) => !isHiddenWalletLedgerTx(t));
    },
  });

  const processingGsubzTxs = useMemo(
    () => (data ?? []).filter((tx) => isGsubzProcessingTx(tx)),
    [data],
  );

  // Polling: only detects status transition. Fulfilment data is NOT
  // fetched here — that happens on-demand in the receipt modal via
  // gsubz-get-fulfilment (rate-limited at 20/min per user).
  const pollSingleOrder = useCallback(
    async (tx: Tx) => {
      if (!user?.id || pollInFlightRef.current.has(tx.id)) return;
      const attempts = pollAttemptsRef.current.get(tx.id) ?? 0;
      if (attempts >= MAX_POLL_ATTEMPTS_PER_TX) return;

      pollInFlightRef.current.add(tx.id);
      pollAttemptsRef.current.set(tx.id, attempts + 1);
      setPollingTxIds((prev) => ({ ...prev, [tx.id]: true }));

      try {
        const category = resolveGsubzCategory(tx);
        const requestID =
          tx.metadata?.client_reference ??
          tx.meta?.client_reference ??
          tx.reference ??
          undefined;
        const orderID =
          tx.metadata?.supplier_order_id ??
          tx.meta?.supplier_order_id ??
          undefined;
        const transactionID = tx.reference ?? undefined;

        const { data: resp, error: fnErr } = await supabase.functions.invoke(
          "gsubz-purchase",
          {
            body: {
              action: "status",
              category,
              requestID,
              orderID,
              transactionID,
              order_id: orderID,
            },
          },
        );
        if (fnErr || !resp || typeof resp !== "object") return;

        const remoteStatus = extractRemoteStatus(resp as Record<string, any>);
        if (remoteStatus === "processing") return;

        const nextTxStatus =
          remoteStatus === "completed"
            ? "success"
            : remoteStatus === "refunded"
              ? "refunded"
              : "failed";

        pollAttemptsRef.current.delete(tx.id);

        // Update the open receipt's status ONLY — no metadata fields.
        // If the receipt is open, ReceiptModal's useEffect watches
        // tx.status and will re-fetch gsubz-get-fulfilment on completion.
        setReceipt((current) =>
          current?.id === tx.id
            ? { ...current, status: nextTxStatus }
            : current,
        );

        await queryClient.invalidateQueries({ queryKey: ["transactions", user.id] });
        await refetch();

        if (nextTxStatus === "refunded") {
          await queryClient.invalidateQueries({ queryKey: ["wallet", user.id] });
          toast.info(`${getTxTypeLabel(tx)} was refunded to your wallet.`);
        } else if (nextTxStatus === "success") {
          toast.success(`${getTxTypeLabel(tx)} completed.`);
        }
      } catch {
        // Ignore transient network errors during background polling
      } finally {
        pollInFlightRef.current.delete(tx.id);
        setPollingTxIds((prev) => {
          const copy = { ...prev };
          delete copy[tx.id];
          return copy;
        });
      }
    },
    [queryClient, refetch, user?.id],
  );

  useEffect(() => {
    if (!user?.id || processingGsubzTxs.length === 0) return;

    const activeIds = new Set(processingGsubzTxs.map((t) => t.id));
    for (const key of pollAttemptsRef.current.keys()) {
      if (!activeIds.has(key)) pollAttemptsRef.current.delete(key);
    }

    const runDuePolls = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      for (const tx of processingGsubzTxs) {
        const attempts = pollAttemptsRef.current.get(tx.id) ?? 0;
        if (attempts < MAX_POLL_ATTEMPTS_PER_TX) {
          void pollSingleOrder(tx);
        }
      }
    };

    const timer = window.setInterval(runDuePolls, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [user?.id, processingGsubzTxs, pollSingleOrder]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const now = new Date();
    let startDate: Date | null = null;
    if (dateFilter === "today") {
      startDate = new Date();
      startDate.setHours(0, 0, 0, 0);
    } else if (dateFilter === "7days") {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (dateFilter === "30days") {
      startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    }

    return data.filter((t) => {
      if (isHiddenWalletLedgerTx(t)) return false;
      const s = (t.status ?? "success").toLowerCase();
      if (filter !== "all") {
        if (filter === "success") {
          if (!s.includes("success") && s !== "completed" && s !== "refunded") return false;
        } else if (!s.includes(filter)) {
          return false;
        }
      }
      if (serviceFilter !== "all") {
        if (serviceFilter === "withdrawal") {
          if (!isWithdrawalTx(t)) return false;
        } else if (serviceFilter === "game_topup") {
          if (t.type !== "game_topup" && t.type !== "games") return false;
        } else if (t.type !== serviceFilter) {
          return false;
        }
      }
      if (startDate && new Date(t.created_at) < startDate) return false;
      if (q) {
        const narration = getTxNarration(t);
        const typeLabel = getTxTypeLabel(t);
        const eventTitle = t.metadata?.event_title ?? t.meta?.event_title ?? "";
        const tierName = t.metadata?.tier_name ?? t.meta?.tier_name ?? "";
        const hay = `${t.type} ${typeLabel} ${t.plan_name ?? ""} ${eventTitle} ${tierName} ${t.reference ?? ""} ${t.recipient ?? ""} ${t.notification_message ?? ""} ${narration} ${t.metadata?.provider ?? t.meta?.provider ?? ""}`.toLowerCase();
        if (!hay.includes(q.toLowerCase())) return false;
      }
      return true;
    });
  }, [data, filter, serviceFilter, dateFilter, q]);

  const summary = useMemo(() => {
    let inflow = 0;
    let outflow = 0;
    filtered.forEach((t) => {
      const s = (t.status ?? "success").toLowerCase();
      if (s !== "success" && s !== "completed" && s !== "refunded") return;
      const amt = Math.abs(Number(t.amount || 0));
      if (isIncomingTx(t)) inflow += amt;
      else outflow += amt;
    });
    return { inflow, outflow };
  }, [filtered]);

  const grouped = useMemo(() => {
    const map = new Map<string, Tx[]>();
    filtered.forEach((t) => {
      const d = new Date(t.created_at);
      const today = new Date();
      const label = d.toDateString() === today.toDateString()
        ? "Today"
        : d.toLocaleDateString("en-NG", { weekday: "long", month: "short", day: "numeric" });
      const arr = map.get(label) ?? [];
      arr.push(t);
      map.set(label, arr);
    });
    return Array.from(map.entries());
  }, [filtered]);

  const exportToCSV = () => {
    if (!filtered.length) { toast.error("No transactions to export"); return; }
    const headers = ["Date", "Type", "Reference", "Recipient", "Amount", "Balance Before", "Balance After", "Status", "Narration", "Message"];
    const rows = filtered.map((t) => {
      const isReceivedTransfer =
        t.type === "transfer_received" || String(t.reference || "").endsWith("-received");
      const before = !isReceivedTransfer ? getBalanceBefore(t) : null;
      const after = !isReceivedTransfer ? getBalanceAfter(t) : null;
      return [
        new Date(t.created_at).toLocaleString("en-NG"),
        getTxTypeLabel(t),
        t.reference || "",
        t.recipient || t.metadata?.recipient || t.meta?.recipient || "",
        Number(t.amount || 0),
        before !== null ? before : "",
        after !== null ? after : "",
        getStatusBadgeLabel(t),
        getTxNarration(t),
        t.notification_message || "",
      ];
    });
    const csv = [
      headers.join(","),
      ...rows.map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `vevupay-transactions-${Date.now()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success("CSV downloaded!");
  };

  const resetFilters = () => {
    setQ("");
    setFilter("all");
    setServiceFilter("all");
    setDateFilter("all");
  };

  const hasActiveFilters = q !== "" || filter !== "all" || serviceFilter !== "all" || dateFilter !== "all";

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader eyebrow="History" title="Transactions" subtitle="Every top-up, purchase, and reward." />
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <span className="ml-3 text-sm text-muted-foreground">Loading transactions...</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader eyebrow="History" title="Transactions" subtitle="Every top-up, purchase, and reward." />
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-red-200 dark:border-red-900/30 p-6 text-center">
          <p className="text-red-600 dark:text-red-400">Failed to load transactions</p>
          <p className="text-sm text-muted-foreground mt-1">Please check your connection and try again.</p>
          <button type="button" onClick={() => void refetch()} className="mt-4 px-4 py-2 text-sm font-medium rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition">
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl pb-16">
      <PageHeader eyebrow="History" title="Transactions" subtitle="Every top-up, purchase, and reward." />

      {processingGsubzTxs.length > 0 && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
            <span>
              Checking status for {processingGsubzTxs.length} processing{" "}
              {processingGsubzTxs.length === 1 ? "order" : "orders"} until completed or refunded.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              for (const tx of processingGsubzTxs) {
                pollAttemptsRef.current.set(tx.id, 0);
                void pollSingleOrder(tx);
              }
            }}
            className="shrink-0 font-semibold text-amber-300 hover:underline"
          >
            Check now
          </button>
        </div>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-100 dark:border-gray-700 p-4">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ArrowDownCircle className="h-3.5 w-3.5 text-green-500" />
            Money In
          </div>
          <p className="mt-1 text-lg font-bold text-green-600 dark:text-green-400">₦{summary.inflow.toLocaleString()}</p>
        </div>
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-100 dark:border-gray-700 p-4">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ArrowUpCircle className="h-3.5 w-3.5 text-destructive" />
            Money Out
          </div>
          <p className="mt-1 text-lg font-bold text-destructive">₦{summary.outflow.toLocaleString()}</p>
        </div>
      </div>

      <div className="mb-3 flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by type, event, reference, recipient, or narration"
            className="input-field pl-10"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowFilters(!showFilters)}
          className={`shrink-0 px-3 rounded-lg border transition flex items-center gap-1.5 text-sm font-medium ${
            showFilters || hasActiveFilters
              ? "bg-primary/10 border-primary/30 text-primary"
              : "bg-secondary/50 border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <Filter className="h-4 w-4" />
          Filters
          {hasActiveFilters && (
            <span className="ml-1 rounded-full bg-primary text-primary-foreground text-[10px] font-bold px-1.5 py-0.5">
              {[serviceFilter !== "all", filter !== "all", dateFilter !== "all"].filter(Boolean).length}
            </span>
          )}
        </button>
      </div>

      {showFilters && (
        <div className="mb-4 rounded-xl border border-border bg-secondary/20 p-3 space-y-3">
          <div>
            <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 block">Status</label>
            <div className="flex flex-wrap gap-1.5">
              {(["all", "success", "pending", "failed"] as StatusFilter[]).map((f) => (
                <button key={f} type="button" onClick={() => setFilter(f)}
                  className={`chip capitalize transition ${filter === f ? "bg-primary text-primary-foreground" : "bg-secondary/50 text-muted-foreground hover:text-foreground"}`}>
                  {f}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 block">Service</label>
            <select value={serviceFilter} onChange={(e) => setServiceFilter(e.target.value as ServiceFilter)} className="input-field text-sm">
              {SERVICE_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-1.5 block">Date Range</label>
            <div className="flex flex-wrap gap-1.5">
              {DATE_FILTERS.map((f) => (
                <button key={f.value} type="button" onClick={() => setDateFilter(f.value)}
                  className={`chip transition ${dateFilter === f.value ? "bg-primary text-primary-foreground" : "bg-secondary/50 text-muted-foreground hover:text-foreground"}`}>
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex justify-between pt-1 border-t border-border/60">
            <button type="button" onClick={resetFilters} className="text-xs text-muted-foreground hover:text-foreground" disabled={!hasActiveFilters}>Reset all</button>
            <button type="button" onClick={exportToCSV} className="text-xs text-primary hover:underline flex items-center gap-1">
              <Download className="h-3 w-3" /> Export CSV ({filtered.length})
            </button>
          </div>
        </div>
      )}

      {hasActiveFilters && !showFilters && (
        <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground">
          <span>{filtered.length} result{filtered.length !== 1 ? "s" : ""}</span>
          <div className="flex gap-3">
            <button type="button" onClick={resetFilters} className="hover:text-foreground">Reset</button>
            <button type="button" onClick={exportToCSV} className="text-primary hover:underline flex items-center gap-1">
              <Download className="h-3 w-3" /> Export
            </button>
          </div>
        </div>
      )}

      {!filtered.length ? (
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-100 dark:border-gray-700 flex flex-col items-center gap-3 p-10 text-center">
          <div className="grid h-14 w-14 place-items-center rounded-full bg-gray-100 dark:bg-gray-700">
            <Receipt className="h-6 w-6 text-muted-foreground" />
          </div>
          <p className="text-sm font-medium">No transactions found</p>
          <p className="text-xs text-muted-foreground">
            {hasActiveFilters ? "Try clearing your filters." : "You haven't made any transactions yet."}
          </p>
          {data?.length === 0 && (
            <Link to="/fund-wallet" className="mt-2 px-4 py-2 text-sm font-medium rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition">
              Fund your wallet
            </Link>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {grouped.map(([label, items]) => (
            <section key={label}>
              <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">{label}</h2>
              <ul className="space-y-2">
                {items.map((tx) => {
                  const numericAmount = Number(tx.amount || 0);
                  const isIncoming = isIncomingTx(tx);
                  const status = (tx.status ?? "success").toLowerCase();
                  const badge = status.includes("fail") ? "bg-destructive/15 text-destructive"
                    : status.includes("pend") || status.includes("process") ? "bg-warning/15 text-warning"
                    : "bg-success/15 text-success";
                  const statusLabel = pollingTxIds[tx.id] ? "Syncing..." : getStatusBadgeLabel(tx);
                  const providerName = tx.metadata?.provider || tx.meta?.provider || "";
                  const eventTitle = tx.metadata?.event_title || tx.meta?.event_title || "";
                  const tierName = tx.metadata?.tier_name || tx.meta?.tier_name || "";
                  const qty = Number(tx.metadata?.quantity || tx.meta?.quantity || 0);
                  const displayType = getTxTypeLabel(tx);
                  const ticketDetail =
                    tx.type === "ticket_purchase" || tx.type === "ticket_refund"
                      ? tx.plan_name ||
                        `${eventTitle}${tierName ? ` · ${tierName}` : ""}${
                          qty > 0 ? ` (${qty} ${qty === 1 ? "ticket" : "tickets"})` : ""
                        }`
                      : tx.plan_name || providerName;
                  const isCompleted = status === "success" || status === "completed";
                  const isGsubz = isGsubzTransaction(tx);
                  const gsubzCategory = getGsubzCategory(tx);

                  // Non-GSUBZ: read from metadata (existing behaviour)
                  // GSUBZ: never read from metadata — codes live server-side;
                  //       show a hint that user should open the receipt to view
                  const pinsList = !isGsubz ? (tx.metadata?.pins || tx.meta?.pins || []) : [];
                  const codesList = !isGsubz ? (tx.metadata?.codes || tx.meta?.codes || []) : [];
                  const hasPins = !isGsubz && isCompleted && Array.isArray(pinsList) && pinsList.length > 0;
                  const hasCodes = !isGsubz && isCompleted && Array.isArray(codesList) && codesList.length > 0;
                  const hasEsim = !isGsubz && isCompleted && Boolean(tx.metadata?.esim || tx.meta?.esim);

                  const cashbackUsed = Number(tx.metadata?.cashback_used || tx.meta?.cashback_used || 0);
                  const postBalance = !status.includes("fail") ? getBalanceAfter(tx) : null;

                  return (
                    <li key={tx.id} className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-100 dark:border-gray-700 flex items-center justify-between gap-3 p-4 transition hover:border-primary/40">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${isIncoming ? "bg-green-500/15 text-green-600 dark:text-green-400" : "bg-destructive/15 text-destructive"}`}>
                          {isIncoming ? <ArrowDownLeft className="h-5 w-5" /> : <ArrowUpRight className="h-5 w-5" />}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold">
                            {displayType}{ticketDetail && ` · ${ticketDetail}`}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {new Date(tx.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                            {tx.recipient ? ` · ${tx.recipient}` : ""}
                            {cashbackUsed > 0 ? ` · 🎁 Used ₦${cashbackUsed} Cashback` : ""}
                          </p>
                          {postBalance !== null && (
                            <p className="mt-0.5 text-[11px] font-mono text-muted-foreground/90">
                              Bal: ₦{postBalance.toLocaleString("en-NG", { minimumFractionDigits: 2 })}
                            </p>
                          )}
                          {/* GSUBZ completed → show generic "tap receipt" hint */}
                          {isGsubz && isCompleted && (
                            <p className="mt-0.5 text-xs font-mono text-primary">
                              {getGsubzHint(gsubzCategory)}
                            </p>
                          )}
                          {/* Non-GSUBZ → existing count-based hints */}
                          {hasPins && (
                            <p className="mt-0.5 text-xs font-mono text-primary">
                              🔑 {pinsList.length} pin{pinsList.length > 1 ? "s" : ""} available in receipt
                            </p>
                          )}
                          {hasCodes && (
                            <p className="mt-0.5 text-xs font-mono text-primary">
                              🎟️ {codesList.length} code{codesList.length > 1 ? "s" : ""} available in receipt
                            </p>
                          )}
                          {hasEsim && (
                            <p className="mt-0.5 text-xs font-mono text-primary">
                              📶 eSIM details available in receipt
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <p className={`text-sm font-bold ${isIncoming ? "text-green-600 dark:text-green-400" : "text-destructive"}`}>
                            {isIncoming ? "+" : "-"}₦{Math.abs(numericAmount).toLocaleString("en-NG", { minimumFractionDigits: 2 })}
                          </p>
                          <span className={`chip mt-0.5 ${badge}`}>{statusLabel}</span>
                        </div>
                        <button type="button" onClick={() => setReceipt(tx)} className="btn-ghost !py-1.5 !px-2" aria-label="View receipt">
                          <Receipt className="h-4 w-4" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      {receipt && <ReceiptModal tx={receipt} onClose={() => setReceipt(null)} />}
    </div>
  );
}

// ─── Branded & Downloadable Receipt Modal ────────────────────────────
function ReceiptModal({ tx, onClose }: { tx: Tx; onClose: () => void }) {
  const receiptRef = useRef<HTMLDivElement>(null);
  const logoRef = useRef<HTMLImageElement>(null);
  const [downloading, setDownloading] = useState(false);

  const sources = useMemo(() => {
    const list: string[] = [];
    if (logo?.url) list.push(logo.url);
    if (!list.includes("/vevupay-icon.png")) list.push("/vevupay-icon.png");
    return list;
  }, []);

  const [sourceIndex, setSourceIndex] = useState(0);
  const [logoReady, setLogoReady] = useState(false);

  useEffect(() => {
    setSourceIndex(0);
    setLogoReady(false);
  }, [tx.id, sources]);

  const currentSrc = sources[sourceIndex] ?? null;

  const handleLogoError = () => {
    setLogoReady(false);
    if (sourceIndex + 1 < sources.length) {
      setSourceIndex((prev) => prev + 1);
    }
  };

  const numericAmount = Number(tx.amount || 0);
  const isIncoming = isIncomingTx(tx);
  const status = (tx.status ?? "success").toLowerCase();
  const isGsubz = isGsubzTransaction(tx);
  const isCompleted = status === "success" || status === "completed";

  // -----------------------------------------------------------------
  // GSUBZ fulfilment fetch — runs once when the receipt is opened for
  // a completed GSUBZ order. Non-GSUBZ orders keep reading metadata.
  // -----------------------------------------------------------------
  const [fulfilment, setFulfilment] = useState<{
    loading: boolean;
    data: FulfilmentResponse | null;
    error: string | null;
    loaded: boolean;
  }>({ loading: false, data: null, error: null, loaded: false });
  const [numberActionBusy, setNumberActionBusy] = useState(false);
  const [numberPollCount, setNumberPollCount] = useState(0);
  const gsubzCategory = getGsubzCategory(tx);
  const isVirtualNumberOrder = gsubzCategory === "virtual_numbers";
  const isRefreshableGsubzOrder = ["gift_cards", "flights", "bus", "virtual_numbers"].includes(gsubzCategory ?? "");

  const fetchFulfilment = useCallback(async () => {
    if (!tx.reference || fulfilment.loading) return;
    setFulfilment({ loading: true, data: null, error: null, loaded: false });
    try {
      if (isRefreshableGsubzOrder) {
        // Refresh the provider order before reading owner-only fulfilment.
        // This also retrieves late tickets/codes and catches post-booking refunds.
        await supabase.functions.invoke("gsubz-purchase", {
          body: { action: "status", reference: tx.reference },
        });
      }
      const { data, error: fnErr } = await supabase.functions.invoke(
        "gsubz-get-fulfilment",
        { body: { reference: tx.reference } },
      );
      if (fnErr || !data?.ok) {
        // Read real error body if possible (invoke swallows it on non-2xx)
        let realMessage = data?.message || fnErr?.message || "Failed to load fulfilment";
        try {
          const text = await (fnErr as any)?.context?.clone?.().text?.();
          if (text) {
            try {
              const body = JSON.parse(text);
              realMessage = body?.message || body?.error || realMessage;
            } catch {
              realMessage = text || realMessage;
            }
          }
        } catch { /* ignore */ }
        setFulfilment({ loading: false, data: null, error: realMessage, loaded: true });
        return;
      }
      setFulfilment({
        loading: false,
        data: data as FulfilmentResponse,
        error: null,
        loaded: true,
      });
    } catch (e: any) {
      setFulfilment({
        loading: false,
        data: null,
        error: e?.message || "Failed to load fulfilment",
        loaded: true,
      });
    }
  }, [tx.reference, isRefreshableGsubzOrder, fulfilment.loading]);

  const manageVirtualNumber = useCallback(async (manageAction: "cancel" | "resend" | "finish") => {
    if (!tx.reference) return;
    setNumberActionBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("gsubz-purchase", {
        body: { action: "number_manage", reference: tx.reference, manage_action: manageAction },
      });
      if (error || !data?.ok) throw new Error(data?.error || error?.message || "Number action failed.");
      toast.success(manageAction === "cancel" ? "Number cancelled. Refund status updated." : manageAction === "finish" ? "Number closed." : "Another SMS requested.");
      await fetchFulfilment();
    } catch (error: any) {
      toast.error(error?.message || "Unable to manage this number.");
    } finally {
      setNumberActionBusy(false);
    }
  }, [tx.reference, fetchFulfilment]);

  useEffect(() => {
    if (!isGsubz || (!isCompleted && !isVirtualNumberOrder) || !tx.reference) return;
    if (fulfilment.loaded || fulfilment.loading) return;
    void fetchFulfilment();
  }, [isGsubz, isCompleted, isVirtualNumberOrder, tx.reference, fulfilment.loaded, fulfilment.loading, fetchFulfilment]);

  useEffect(() => {
    setNumberPollCount(0);
  }, [tx.reference]);

  useEffect(() => {
    if (!isVirtualNumberOrder || !tx.reference || fulfilment.loading || numberPollCount >= 36) return;
    const current = fulfilment.data?.fulfilment as any;
    const numberType = current?.type;
    const orderStatus = String(current?.order_status ?? "").toLowerCase();
    const shouldPoll =
      tx.status === "processing" ||
      (numberType === "rental" && !["refunded", "expired", "ended"].includes(orderStatus)) ||
      (numberType === "otp" && !["received", "refunded", "expired", "ended"].includes(orderStatus));
    if (!shouldPoll) return;
    const timer = window.setInterval(() => {
      setNumberPollCount((count) => count + 1);
      void fetchFulfilment();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [isVirtualNumberOrder, tx.reference, tx.status, fulfilment.loading, fulfilment.data, numberPollCount, fetchFulfilment]);

  // Reset fulfilment state when the receipt changes (different tx)
  useEffect(() => {
    setFulfilment({ loading: false, data: null, error: null, loaded: false });
  }, [tx.id]);

  // -----------------------------------------------------------------
  // Extract pins / codes / esim / token / message
  // -----------------------------------------------------------------
  let pins: any[] = [];
  let codes: any[] = [];
  let esim: any = null;
  let singlePin: any = null;
  let token: string | null = null;
  let gsubzMessage: string | null = null;
  let virtualNumber: any = null;
  let flightDetails: any = null;
  let busTicket: any = null;
  let fulfilmentType: FulfilmentType = "none";

  if (isGsubz && (isCompleted || isVirtualNumberOrder) && fulfilment.data?.ok) {
    fulfilmentType = fulfilment.data.fulfilment_type;
    const f = fulfilment.data.fulfilment;
    if (fulfilmentType === "pins" && Array.isArray(f?.pins)) {
      pins = f.pins;
    } else if (fulfilmentType === "pin" && f?.pin) {
      singlePin = f.pin;
    } else if (fulfilmentType === "codes" && Array.isArray(f?.codes)) {
      codes = f.codes;
    } else if (fulfilmentType === "esim" && f?.esim) {
      esim = f.esim;
    } else if (fulfilmentType === "token" && f?.token) {
      token = String(f.token);
    } else if (fulfilmentType === "message" && f?.message) {
      gsubzMessage = String(f.message);
    } else if (fulfilmentType === "virtual_number" && f) {
      virtualNumber = f;
    } else if (fulfilmentType === "flight" && f) {
      flightDetails = f;
    } else if (fulfilmentType === "bus_ticket" && f) {
      busTicket = f;
    }
  } else if (!isGsubz && isCompleted) {
    // Non-GSUBZ: existing metadata path
    pins = tx.metadata?.pins || tx.meta?.pins || [];
    codes = tx.metadata?.codes || tx.meta?.codes || [];
    esim = tx.metadata?.esim || tx.meta?.esim || null;
    if (Array.isArray(pins) && pins.length > 0) fulfilmentType = "pins";
    else if (Array.isArray(codes) && codes.length > 0) fulfilmentType = "codes";
    else if (esim) fulfilmentType = "esim";
  }

  const hasSensitiveData =
    pins.length > 0 || codes.length > 0 || Boolean(esim) || Boolean(singlePin) || Boolean(token) || Boolean(virtualNumber) || Boolean(flightDetails) || Boolean(busTicket);

  const statusConfig = {
    success: {
      label: isWithdrawalTx(tx) && tx.type !== "withdrawal_refund" ? "Completed" : "Successful",
      color: "text-emerald-400",
      bg: "bg-emerald-500/15",
      border: "border-emerald-500/30",
      icon: CheckCircle2,
    },
    completed: {
      label: "Completed",
      color: "text-emerald-400",
      bg: "bg-emerald-500/15",
      border: "border-emerald-500/30",
      icon: CheckCircle2,
    },
    refunded: {
      label: "Refunded",
      color: "text-emerald-400",
      bg: "bg-emerald-500/15",
      border: "border-emerald-500/30",
      icon: CheckCircle2,
    },
    failed: {
      label: "Failed",
      color: "text-rose-400",
      bg: "bg-rose-500/15",
      border: "border-rose-500/30",
      icon: XCircle,
    },
    processing: {
      label: "Processing",
      color: "text-amber-400",
      bg: "bg-amber-500/15",
      border: "border-amber-500/30",
      icon: Clock,
    },
    pending: {
      label: "Pending",
      color: "text-amber-400",
      bg: "bg-amber-500/15",
      border: "border-amber-500/30",
      icon: Clock,
    },
  }[status] || {
    label: getStatusBadgeLabel(tx),
    color: "text-slate-300",
    bg: "bg-slate-800",
    border: "border-slate-700",
    icon: Info,
  };

  const StatusIcon = statusConfig.icon;

  const isReceivedTransfer =
    tx.type === "transfer_received" ||
    String(tx.reference || "").endsWith("-received");

  const rawBefore = !isReceivedTransfer ? getBalanceBefore(tx) : null;
  const rawAfter = !isReceivedTransfer ? getBalanceAfter(tx) : null;

  const txTypeLabel = getTxTypeLabel(tx);
  const providerName = tx.metadata?.provider || tx.meta?.provider || "";
  const customerName = tx.metadata?.customer_name || tx.meta?.customer_name || "";
  const tierName = tx.metadata?.tier_name || tx.meta?.tier_name || "";
  const ticketQty = Number(tx.metadata?.quantity || tx.meta?.quantity || 0);
  const narration = getTxNarration(tx);
  const counterpartyLabel =
    tx.type === "transfer_received"
      ? "Sender"
      : tx.type === "transfer_sent"
        ? "Recipient"
        : tx.type === "ticket_purchase" || tx.type === "ticket_refund"
          ? "Event"
          : "Recipient / Target";
  const counterpartyValue =
    tx.type === "transfer_received"
      ? tx.metadata?.sender_name || tx.metadata?.counterparty_name || tx.meta?.sender_name || tx.meta?.counterparty_name || tx.recipient
      : tx.type === "transfer_sent"
        ? tx.metadata?.recipient_name || tx.metadata?.counterparty_name || tx.meta?.recipient_name || tx.meta?.counterparty_name || tx.recipient
        : tx.metadata?.event_title || tx.meta?.event_title || tx.recipient || tx.metadata?.recipient_name || tx.metadata?.counterparty_name || tx.meta?.recipient_name || tx.meta?.counterparty_name;
  const cashbackUsed = Number(tx.metadata?.cashback_used || tx.meta?.cashback_used || 0);
  const totalBillAmount = Math.abs(numericAmount) + cashbackUsed;
  const cashbackPercentage = totalBillAmount > 0 ? Math.round((cashbackUsed / totalBillAmount) * 100) : 0;

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [onClose]);

  const formattedDate = new Date(tx.created_at).toLocaleString("en-NG", {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
    } catch {
      toast.error("Could not copy");
    }
  };

  const handleDownloadImage = async () => {
    if (!receiptRef.current) return;

    if (hasSensitiveData) {
      const ok = window.confirm(
        "This receipt contains sensitive codes (gift card codes, PINs or activation details). Do not share it publicly. Download anyway?",
      );
      if (!ok) return;
    }

    const logoEl = logoRef.current;
    if (!logoReady || !logoEl || !logoEl.complete || logoEl.naturalWidth === 0) {
      toast.error("Unable to download receipt logo");
      return;
    }

    setDownloading(true);
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 30));

      const dataUrl = await toPng(receiptRef.current, {
        cacheBust: true,
        backgroundColor: "#0b1120",
        pixelRatio: 2,
      });
      const link = document.createElement("a");
      link.download = `VevuPay-Receipt-${tx.reference || tx.id.slice(0, 8)}.png`;
      link.href = dataUrl;
      link.click();
      toast.success("Receipt downloaded as image!");
    } catch {
      toast.error("Failed to generate receipt image");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Transaction E-Receipt"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 sm:items-center sm:p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div className="relative w-full max-w-md max-h-[95vh] overflow-y-auto rounded-t-3xl bg-[#0b1120] text-slate-100 shadow-2xl sm:rounded-3xl flex flex-col border border-slate-800" onClick={(e) => e.stopPropagation()}>

        {/* Header Controls */}
        <div className="sticky top-0 z-20 flex items-center justify-between bg-[#0b1120]/95 backdrop-blur px-5 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-teal-400" />
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-100">E-Receipt</h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleDownloadImage()}
              disabled={downloading}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-teal-500 text-slate-950 text-xs font-bold shadow hover:bg-teal-400 transition disabled:opacity-50"
            >
              {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              Save Image
            </button>
            <button type="button" onClick={onClose} aria-label="Close receipt" className="p-1.5 rounded-full hover:bg-slate-800 transition">
              <X className="h-5 w-5 text-slate-400" />
            </button>
          </div>
        </div>

        {/* Printable / Downloadable Receipt Canvas Container */}
        <div className="p-6 space-y-5 bg-[#0b1120] text-slate-100" ref={receiptRef}>

          {/* Brand Logo & Header Center */}
          <div className="text-center space-y-1.5 border-b border-slate-800 pb-5">
            <div className="relative mx-auto flex h-12 w-12 items-center justify-center overflow-hidden rounded-2xl border border-slate-700/80 bg-teal-500 text-xl font-black text-slate-950 shadow-md">
              <span aria-hidden={logoReady} className="select-none">
                V
              </span>

              {currentSrc && (
                <img
                  ref={logoRef}
                  key={currentSrc}
                  src={currentSrc}
                  alt="VevuPay Logo"
                  onLoad={(e) => {
                    if (e.currentTarget.naturalWidth > 0) {
                      setLogoReady(true);
                    }
                  }}
                  onError={handleLogoError}
                  className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
                    logoReady ? "opacity-100" : "opacity-0 pointer-events-none"
                  }`}
                />
              )}
            </div>
            <h2 className="text-lg font-black tracking-tight text-white">VevuPay</h2>
            <p className="text-[11px] text-slate-400 font-medium uppercase tracking-widest">Secure Payment Hub</p>
          </div>

          {/* Status Badge & Amount */}
          <div className={`flex flex-col items-center justify-center p-5 rounded-2xl border ${statusConfig.bg} ${statusConfig.border}`}>
            <StatusIcon className={`h-8 w-8 mb-1.5 ${statusConfig.color}`} />
            <span className={`text-xs font-bold uppercase tracking-wider ${statusConfig.color}`}>{statusConfig.label}</span>
            <p className={`text-3xl font-black mt-1 ${isIncoming ? "text-emerald-400" : "text-rose-400"}`}>
              {isIncoming ? "+" : "-"}₦{Math.abs(numericAmount).toLocaleString("en-NG", { minimumFractionDigits: 2 })}
            </p>
            <p className="text-[11px] text-slate-400 mt-1">{formattedDate}</p>
          </div>

          {/* Transaction Metadata Details */}
          <div className="space-y-3 rounded-2xl bg-slate-900/90 p-4 text-sm border border-slate-800">
            <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
              <span className="text-slate-400 text-xs">Transaction Type</span>
              <span className="font-bold text-slate-100 text-right">{txTypeLabel}</span>
            </div>

            {tierName && (
              <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
                <span className="text-slate-400 text-xs">Ticket Tier</span>
                <span className="font-semibold text-slate-100 text-right">{tierName}</span>
              </div>
            )}

            {ticketQty > 0 && (
              <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
                <span className="text-slate-400 text-xs">Tickets</span>
                <span className="font-mono text-xs font-semibold text-slate-100 text-right">
                  {ticketQty} {ticketQty === 1 ? "ticket" : "tickets"}
                </span>
              </div>
            )}

            {providerName && (
              <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
                <span className="text-slate-400 text-xs">Provider / Network</span>
                <span className="font-semibold text-slate-100 uppercase text-right">{providerName}</span>
              </div>
            )}

            {customerName && (
              <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
                <span className="text-slate-400 text-xs">Customer Name</span>
                <span className="font-semibold text-slate-100 text-right">{customerName}</span>
              </div>
            )}

            {counterpartyValue && (
              <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
                <span className="text-slate-400 text-xs">{counterpartyLabel}</span>
                <span className="font-mono text-xs font-bold text-slate-100 text-right break-all">{counterpartyValue}</span>
              </div>
            )}

            {narration && (
              <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
                <span className="text-slate-400 text-xs">Narration</span>
                <span className="font-medium text-slate-100 text-right break-words max-w-[65%]">{narration}</span>
              </div>
            )}

            {rawBefore !== null && (
              <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
                <span className="text-slate-400 text-xs">Balance Before</span>
                <span className="font-mono text-xs font-semibold text-slate-300 text-right">
                  ₦{rawBefore.toLocaleString("en-NG", { minimumFractionDigits: 2 })}
                </span>
              </div>
            )}

            {rawAfter !== null && (
              <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
                <span className="text-slate-400 text-xs">Balance After</span>
                <span className="font-mono text-xs font-bold text-slate-100 text-right">
                  ₦{rawAfter.toLocaleString("en-NG", { minimumFractionDigits: 2 })}
                </span>
              </div>
            )}

            {cashbackUsed > 0 && (
              <div className="py-2 px-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1">
                <div className="flex items-center justify-between text-xs font-bold text-emerald-400">
                  <span className="flex items-center gap-1"><Gift className="h-3.5 w-3.5" /> Cashback Applied</span>
                  <span>-₦{cashbackUsed.toLocaleString()}</span>
                </div>
                <p className="text-[10px] text-slate-400">
                  {cashbackPercentage}% of this {txTypeLabel} purchase was paid using your accumulated cashback rewards balance.
                </p>
              </div>
            )}

            {tx.reference && (
              <div className="flex justify-between gap-4 py-1 border-b border-slate-800">
                <span className="text-slate-400 text-xs">Reference ID</span>
                <span className="font-mono text-[11px] font-medium text-slate-300 text-right break-all">{tx.reference}</span>
              </div>
            )}

            <div className="flex justify-between gap-4 py-1">
              <span className="text-slate-400 text-xs">Payment Status</span>
              <span className={`font-bold capitalize ${statusConfig.color}`}>{statusConfig.label}</span>
            </div>
          </div>

          {/* ------------------------------------------------------------------ */}
          {/* GSUBZ fulfilment section — fetched via gsubz-get-fulfilment       */}
          {/* ------------------------------------------------------------------ */}
          {isGsubz && (isCompleted || isVirtualNumberOrder) && (
            <>
              {fulfilment.loading && (
                <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading your codes securely…
                </div>
              )}

              {fulfilment.error && (
                <div className="space-y-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300">
                  <p className="font-semibold">Could not load fulfilment details</p>
                  <p className="text-rose-400/80">{fulfilment.error}</p>
                  <button
                    type="button"
                    onClick={() => void fetchFulfilment()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/30 transition"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry
                  </button>
                </div>
              )}

              {!fulfilment.loading && !fulfilment.error && fulfilment.data?.ok && (
                <>
                  {/* Multiple PINs (recharge pins, etc.) */}
                  {fulfilmentType === "pins" && pins.length > 0 && (
                    <div className="space-y-2 rounded-2xl border border-teal-500/30 bg-teal-500/10 p-4">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold uppercase tracking-wider text-teal-300">
                          PINs Generated ({pins.length})
                        </p>
                        <KeyRound className="h-3.5 w-3.5 text-teal-300" />
                      </div>
                      <div className="space-y-1.5 max-h-40 overflow-y-auto">
                        {pins.map((p: any, idx: number) => {
                          const formatted = formatCodeEntry(p);
                          return (
                            <div key={idx} className="flex items-center justify-between gap-2 bg-slate-900 p-2 rounded-xl border border-slate-800 text-xs font-mono text-slate-100">
                              <span className="truncate">Pin: <strong>{formatted}</strong></span>
                              <button
                                type="button"
                                onClick={() => void copyToClipboard(formatted, "PIN")}
                                className="shrink-0 rounded p-1 hover:bg-slate-800"
                                aria-label="Copy PIN"
                              >
                                <Copy className="h-3.5 w-3.5 text-slate-400" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Single PIN (education — WAEC, NECO, NABTEB) */}
                  {fulfilmentType === "pin" && singlePin && (
                    <div className="space-y-2 rounded-2xl border border-teal-500/30 bg-teal-500/10 p-4">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold uppercase tracking-wider text-teal-300">
                          Your PIN
                        </p>
                        <KeyRound className="h-3.5 w-3.5 text-teal-300" />
                      </div>
                      <div className="bg-slate-900 p-3 rounded-xl border border-slate-800 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-mono text-slate-100">
                            PIN: <strong>{String(singlePin.pin || "")}</strong>
                          </span>
                          <button
                            type="button"
                            onClick={() => void copyToClipboard(String(singlePin.pin || ""), "PIN")}
                            className="shrink-0 rounded p-1 hover:bg-slate-800"
                            aria-label="Copy PIN"
                          >
                            <Copy className="h-3.5 w-3.5 text-slate-400" />
                          </button>
                        </div>
                        {singlePin.serial && (
                          <div className="flex items-center justify-between gap-2 border-t border-slate-800 pt-2">
                            <span className="text-[11px] font-mono text-slate-400">
                              Serial: <strong className="text-slate-200">{String(singlePin.serial)}</strong>
                            </span>
                            <button
                              type="button"
                              onClick={() => void copyToClipboard(String(singlePin.serial || ""), "Serial")}
                              className="shrink-0 rounded p-1 hover:bg-slate-800"
                              aria-label="Copy serial"
                            >
                              <Copy className="h-3.5 w-3.5 text-slate-400" />
                            </button>
                          </div>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-500 mt-1">
                        Keep this PIN private. Do not share it — treat it like cash.
                      </p>
                    </div>
                  )}

                  {/* Gift card codes (multi) */}
                  {fulfilmentType === "codes" && codes.length > 0 && (
                    <div className="space-y-2 rounded-2xl border border-teal-500/30 bg-teal-500/10 p-4">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold uppercase tracking-wider text-teal-300">
                          Redemption Codes ({codes.length})
                        </p>
                        <Gift className="h-3.5 w-3.5 text-teal-300" />
                      </div>
                      <div className="space-y-1.5 max-h-40 overflow-y-auto">
                        {codes.map((c: any, idx: number) => {
                          const formatted = formatCodeEntry(c);
                          return (
                            <div key={idx} className="bg-slate-900 p-2 rounded-xl border border-slate-800 text-xs font-mono text-slate-100 space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate">Code: <strong>{formatted}</strong></span>
                                <button
                                  type="button"
                                  onClick={() => void copyToClipboard(formatted, "Code")}
                                  className="shrink-0 rounded p-1 hover:bg-slate-800"
                                  aria-label="Copy code"
                                >
                                  <Copy className="h-3.5 w-3.5 text-slate-400" />
                                </button>
                              </div>
                              {c?.expiry && (
                                <p className="text-[10px] text-slate-500">
                                  Expires: {String(c.expiry)}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      <p className="text-[10px] text-slate-500 mt-1">
                        Keep these codes private. They are like cash — anyone with a code can redeem it.
                      </p>
                    </div>
                  )}

                  {/* eSIM activation details */}
                  {fulfilmentType === "esim" && esim && (
                    <div className="space-y-2 rounded-2xl border border-teal-500/30 bg-teal-500/10 p-4 text-xs font-mono text-slate-100">
                      <p className="font-sans text-xs font-bold uppercase tracking-wider text-teal-300">
                        eSIM Activation Details
                      </p>
                      {esim.iccid && (
                        <div className="flex items-center justify-between gap-2 bg-slate-900 p-2 rounded-xl border border-slate-800">
                          <span className="truncate">ICCID: <strong>{esim.iccid}</strong></span>
                          <button
                            type="button"
                            onClick={() => void copyToClipboard(esim.iccid, "ICCID")}
                            className="shrink-0 rounded p-1 hover:bg-slate-800"
                            aria-label="Copy ICCID"
                          >
                            <Copy className="h-3.5 w-3.5 text-slate-400" />
                          </button>
                        </div>
                      )}
                      {esim.activationCode && (
                        <div className="bg-slate-900 p-2 rounded-xl border border-slate-800">
                          <div className="flex items-center justify-between gap-2">
                            <span className="break-all text-[11px]">Activation: <strong>{esim.activationCode}</strong></span>
                            <button
                              type="button"
                              onClick={() => void copyToClipboard(esim.activationCode, "Activation code")}
                              className="shrink-0 rounded p-1 hover:bg-slate-800"
                              aria-label="Copy activation code"
                            >
                              <Copy className="h-3.5 w-3.5 text-slate-400" />
                            </button>
                          </div>
                        </div>
                      )}
                      {esim.qrCodeUrl && (
                        <div className="space-y-2 bg-slate-900 p-2 rounded-xl border border-slate-800">
                          <p className="break-all text-[11px]">QR URL: <strong>{esim.qrCodeUrl}</strong></p>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => void copyToClipboard(esim.qrCodeUrl, "QR URL")}
                              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-800 px-2 py-1.5 text-[10px] font-semibold text-slate-200 hover:bg-slate-700"
                            >
                              <Copy className="h-3 w-3" /> Copy URL
                            </button>
                            <a
                              href={esim.qrCodeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-500/20 px-2 py-1.5 text-[10px] font-semibold text-teal-200 hover:bg-teal-500/30"
                            >
                              Open QR
                            </a>
                          </div>
                        </div>
                      )}
                      <p className="text-[10px] text-slate-500 mt-1 font-sans">
                        Scan the QR code or enter the activation code in your device's eSIM settings. Keep these details private.
                      </p>
                    </div>
                  )}

                  {/* Token (rare, but supported) */}
                  {fulfilmentType === "token" && token && (
                    <div className="space-y-2 rounded-2xl border border-teal-500/30 bg-teal-500/10 p-4">
                      <p className="text-xs font-bold uppercase tracking-wider text-teal-300">Your Token</p>
                      <div className="flex items-center justify-between gap-2 bg-slate-900 p-2 rounded-xl border border-slate-800 text-xs font-mono text-slate-100">
                        <span className="break-all"><strong>{token}</strong></span>
                        <button
                          type="button"
                          onClick={() => void copyToClipboard(token, "Token")}
                          className="shrink-0 rounded p-1 hover:bg-slate-800"
                          aria-label="Copy token"
                        >
                          <Copy className="h-3.5 w-3.5 text-slate-400" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Virtual number — assigned phone appears before its SMS arrives. */}
                  {isVirtualNumberOrder && !virtualNumber && (
                    <div className="rounded-2xl border border-cyan-500/30 bg-cyan-500/10 p-4">
                      <p className="text-xs text-cyan-100">Your virtual number is still being assigned or checked.</p>
                      <button type="button" onClick={() => void fetchFulfilment()} disabled={fulfilment.loading} className="mt-2 inline-flex items-center gap-1 rounded-lg bg-cyan-500/15 px-3 py-2 text-[11px] font-semibold text-cyan-200 disabled:opacity-50"><RefreshCw className={`h-3 w-3 ${fulfilment.loading ? "animate-spin" : ""}`} /> Check number and SMS</button>
                    </div>
                  )}
                  {virtualNumber && (
                    <div className="space-y-3 rounded-2xl border border-cyan-500/30 bg-cyan-500/10 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold uppercase tracking-wider text-cyan-300">Your virtual number</p>
                        <button type="button" onClick={() => void fetchFulfilment()} disabled={fulfilment.loading} className="inline-flex items-center gap-1 rounded-lg bg-cyan-500/15 px-2 py-1 text-[10px] font-semibold text-cyan-200 disabled:opacity-50"><RefreshCw className={`h-3 w-3 ${fulfilment.loading ? "animate-spin" : ""}`} /> Refresh SMS</button>
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900 p-3">
                        <div className="min-w-0"><p className="text-[10px] text-slate-400">{virtualNumber.country || "Country"} · {virtualNumber.service || "SMS service"}</p><p className="break-all font-mono text-lg font-bold text-white">{virtualNumber.phone}</p></div>
                        <button type="button" onClick={() => void copyToClipboard(String(virtualNumber.phone), "Phone number")} className="shrink-0 rounded-lg bg-slate-800 p-2" aria-label="Copy virtual number"><Copy className="h-4 w-4 text-slate-300" /></button>
                      </div>
                      {virtualNumber.expires_at && <p className="text-[11px] text-slate-400">Expires: {new Date(virtualNumber.expires_at).toLocaleString()}</p>}
                      {Array.isArray(virtualNumber.messages) && virtualNumber.messages.length > 0 ? <div className="space-y-2"><p className="text-xs font-bold text-cyan-200">Received SMS ({virtualNumber.messages.length})</p>{virtualNumber.messages.map((message: any, index: number) => <div key={index} className="rounded-xl border border-slate-800 bg-slate-900 p-3"><div className="flex items-center justify-between gap-2"><span className="font-mono text-xl font-extrabold tracking-widest text-white">{message.code || "Message"}</span>{message.code && <button type="button" onClick={() => void copyToClipboard(String(message.code), "SMS code")} className="rounded-lg bg-slate-800 p-2"><Copy className="h-3.5 w-3.5 text-slate-300" /></button>}</div>{message.from && <p className="mt-1 text-[10px] text-slate-400">From: {message.from}</p>}{message.text && <p className="mt-1 text-xs text-slate-300">{message.text}</p>}{message.received_at && <p className="mt-1 text-[10px] text-slate-500">{new Date(message.received_at).toLocaleString()}</p>}</div>)}</div> : <p className="text-xs text-slate-300">Your number is ready. Waiting for an incoming SMS code. Tap Refresh SMS to check again.</p>}
                      <div className="flex flex-wrap gap-2 border-t border-cyan-500/20 pt-3">
                        {virtualNumber.type === "otp" && <button type="button" disabled={numberActionBusy} onClick={() => void manageVirtualNumber("resend")} className="rounded-lg border border-cyan-400/30 px-3 py-2 text-[11px] font-semibold text-cyan-200 disabled:opacity-50">Request another SMS</button>}
                        {virtualNumber.type === "otp" && Array.isArray(virtualNumber.messages) && virtualNumber.messages.length > 0 && <button type="button" disabled={numberActionBusy} onClick={() => void manageVirtualNumber("finish")} className="rounded-lg border border-cyan-400/30 px-3 py-2 text-[11px] font-semibold text-cyan-200 disabled:opacity-50">Finish number</button>}
                        {virtualNumber.can_cancel === true && <button type="button" disabled={numberActionBusy} onClick={() => void manageVirtualNumber("cancel")} className="rounded-lg border border-red-400/30 px-3 py-2 text-[11px] font-semibold text-red-300 disabled:opacity-50">Cancel number</button>}
                      </div>
                    </div>
                  )}

                  {/* Flight ticket and PNR */}
                  {flightDetails && (
                    <div className="space-y-3 rounded-2xl border border-sky-500/30 bg-sky-500/10 p-4">
                      <p className="text-xs font-bold uppercase tracking-wider text-sky-300">Flight ticket</p>
                      {flightDetails.pnr && <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900 p-3"><div><p className="text-[10px] text-slate-400">Booking reference (PNR)</p><p className="font-mono text-lg font-extrabold text-white">{flightDetails.pnr}</p></div><button type="button" onClick={() => void copyToClipboard(String(flightDetails.pnr), "PNR")} className="rounded-lg bg-slate-800 p-2"><Copy className="h-4 w-4 text-slate-300" /></button></div>}
                      <p className="text-xs text-slate-300">{flightDetails.airline || "Airline"} · {flightDetails.origin || ""} → {flightDetails.destination || ""}</p>
                      {Array.isArray(flightDetails.tickets) && flightDetails.tickets.map((ticket: any, index: number) => <div key={index} className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900 p-3 text-xs"><div><p className="font-semibold text-white">{ticket.name || `Passenger ${index + 1}`}</p><p className="text-slate-400">E-ticket: {ticket.ticketNumber || "Pending"}</p></div>{ticket.ticketNumber && <button type="button" onClick={() => void copyToClipboard(String(ticket.ticketNumber), "Ticket number")} className="rounded-lg bg-slate-800 p-2"><Copy className="h-3.5 w-3.5 text-slate-300" /></button>}</div>)}
                      {Array.isArray(flightDetails.journeys) && flightDetails.journeys.map((journey: any, index: number) => <p key={index} className="text-[11px] text-slate-400">{journey.from} → {journey.to} · {journey.flightNumber} · {journey.departsAt ? new Date(journey.departsAt).toLocaleString() : ""}</p>)}
                    </div>
                  )}

                  {/* Bus booking reference */}
                  {busTicket && (
                    <div className="space-y-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                      <p className="text-xs font-bold uppercase tracking-wider text-emerald-300">Bus ticket</p>
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900 p-3"><div><p className="text-[10px] text-slate-400">Booking reference</p><p className="font-mono text-lg font-extrabold text-white">{busTicket.booking_reference}</p></div><button type="button" onClick={() => void copyToClipboard(String(busTicket.booking_reference), "Booking reference")} className="rounded-lg bg-slate-800 p-2"><Copy className="h-4 w-4 text-slate-300" /></button></div>
                      <p className="text-xs text-slate-300">{busTicket.company || "Bus company"} · {busTicket.bus || "Bus"}</p>
                      <p className="text-xs text-slate-300">{busTicket.route || "Route"} · {busTicket.departure_date || ""} {busTicket.departure_time || ""}</p>
                      {busTicket.departure_terminal && <p className="text-[11px] text-slate-400">Departure: {busTicket.departure_terminal}</p>}
                      {busTicket.boarding_address && <p className="text-[11px] text-slate-400">Boarding: {busTicket.boarding_address}</p>}
                      {Array.isArray(busTicket.seats) && busTicket.seats.length > 0 && <p className="text-[11px] text-slate-400">Seats: {busTicket.seats.join(", ")}</p>}
                      {busTicket.boarding_map && <a href={String(busTicket.boarding_map)} target="_blank" rel="noreferrer" className="inline-flex text-[11px] font-semibold text-emerald-300 underline">Open boarding location map</a>}
                      <p className="text-[10px] text-slate-500">Present this booking reference at the terminal.</p>
                    </div>
                  )}

                  {/* Message-only (games, some premium) — informational */}
                  {gsubzMessage && (
                    <div className="space-y-1 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 text-xs text-slate-300">
                      <p className="font-semibold text-slate-200">Delivery details</p>
                      <p className="leading-relaxed">{gsubzMessage}</p>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {/* ------------------------------------------------------------------ */}
          {/* Non-GSUBZ path — existing metadata-driven rendering               */}
          {/* ------------------------------------------------------------------ */}
          {!isGsubz && Array.isArray(pins) && pins.length > 0 && (
            <div className="space-y-2 rounded-2xl border border-teal-500/30 bg-teal-500/10 p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-teal-300">PINs Generated ({pins.length})</p>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {pins.map((p: any, idx: number) => {
                  const formatted = formatCodeEntry(p);
                  return (
                    <div key={idx} className="flex items-center justify-between gap-2 bg-slate-900 p-2 rounded-xl border border-slate-800 text-xs font-mono text-slate-100">
                      <span className="truncate">Pin: <strong>{formatted}</strong></span>
                      <button
                        type="button"
                        onClick={() => void copyToClipboard(formatted, "PIN")}
                        className="shrink-0 rounded p-1 hover:bg-slate-800"
                        aria-label="Copy PIN"
                      >
                        <Copy className="h-3.5 w-3.5 text-slate-400" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {!isGsubz && Array.isArray(codes) && codes.length > 0 && (
            <div className="space-y-2 rounded-2xl border border-teal-500/30 bg-teal-500/10 p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-teal-300">Redemption Codes ({codes.length})</p>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {codes.map((c: any, idx: number) => {
                  const formatted = formatCodeEntry(c);
                  return (
                    <div key={idx} className="flex items-center justify-between gap-2 bg-slate-900 p-2 rounded-xl border border-slate-800 text-xs font-mono text-slate-100">
                      <span className="truncate">Code: <strong>{formatted}</strong></span>
                      <button
                        type="button"
                        onClick={() => void copyToClipboard(formatted, "Code")}
                        className="shrink-0 rounded p-1 hover:bg-slate-800"
                        aria-label="Copy code"
                      >
                        <Copy className="h-3.5 w-3.5 text-slate-400" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {!isGsubz && esim && (
            <div className="space-y-1.5 rounded-2xl border border-teal-500/30 bg-teal-500/10 p-4 text-xs font-mono text-slate-100">
              <p className="font-sans text-xs font-bold uppercase tracking-wider text-teal-300">eSIM Activation</p>
              {esim.iccid && <p>ICCID: <strong>{esim.iccid}</strong></p>}
              {esim.activationCode && <p className="break-all">Activation: <strong>{esim.activationCode}</strong></p>}
              {esim.qrCodeUrl && <p className="break-all">QR URL: <strong>{esim.qrCodeUrl}</strong></p>}
            </div>
          )}

          <div className="pt-2 text-center border-t border-slate-800">
            <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-400 font-medium">
              <ShieldCheck className="h-3.5 w-3.5 text-teal-400" />
              <span>Verified & Secured by VevuPay Engine</span>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
