// src/routes/_authenticated/spending-insights.tsx
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  BarChart3,
  CreditCard,
  Wifi,
  Zap,
  Tv,
  Dice6,
  GraduationCap,
  Ticket,
  Gamepad2,
  Gift,
  Smartphone,
  KeyRound,
  MessageSquare,
  Plane,
  ShoppingBag,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
  ShieldCheck,
  AlertTriangle,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/hooks/use-auth";

export const Route = createFileRoute("/_authenticated/spending-insights")({
  head: () => ({ meta: [{ title: "Spending Insights — VevuPay" }] }),
  component: SpendingInsightsPage,
});

type InsightCategoryKey =
  | "airtime"
  | "data"
  | "electricity"
  | "tv"
  | "bet"
  | "education"
  | "ticket_purchase"
  | "games"
  | "gift_cards"
  | "esim"
  | "epins"
  | "sms"
  | "flights"
  | "store";

interface SpendingInsightRow {
  id: string;
  user_id: string;
  category: InsightCategoryKey;
  period_month: string; // e.g. "2026-12-01"
  total_amount: number | string;
  transaction_count: number;
  last_transaction_at: string | null;
}

const BUDGET_STORAGE_KEY = "vevupay_monthly_spend_cap";

const CATEGORY_CONFIG: Record<
  InsightCategoryKey,
  {
    label: string;
    subtitle: string;
    stroke: string;
    barClass: string;
    iconBg: string;
    icon: typeof CreditCard;
    serviceSlug?: string;
    actionTo?: string;
    actionLabel: string;
  }
> = {
  airtime: {
    label: "Airtime",
    subtitle: "Mobile top-ups across networks",
    stroke: "#22d3ee",
    barClass: "bg-cyan-400",
    iconBg: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
    icon: CreditCard,
    serviceSlug: "airtime",
    actionLabel: "Buy Airtime",
  },
  data: {
    label: "Data",
    subtitle: "SME, CG & gifting data bundles",
    stroke: "#34d399",
    barClass: "bg-emerald-400",
    iconBg: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    icon: Wifi,
    serviceSlug: "data",
    actionLabel: "Buy Data",
  },
  electricity: {
    label: "Electricity",
    subtitle: "Prepaid & postpaid meter tokens",
    stroke: "#fbbf24",
    barClass: "bg-amber-400",
    iconBg: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    icon: Zap,
    serviceSlug: "electricity",
    actionLabel: "Buy Electricity",
  },
  tv: {
    label: "Cable TV",
    subtitle: "DStv, GOtv & StarTimes renewals",
    stroke: "#a78bfa",
    barClass: "bg-purple-400",
    iconBg: "bg-purple-500/15 text-purple-300 border-purple-500/30",
    icon: Tv,
    serviceSlug: "tv",
    actionLabel: "Buy Cable TV",
  },
  bet: {
    label: "Betting",
    subtitle: "Sportsbook wallet top-ups",
    stroke: "#f472b6",
    barClass: "bg-pink-400",
    iconBg: "bg-pink-500/15 text-pink-300 border-pink-500/30",
    icon: Dice6,
    serviceSlug: "bet",
    actionLabel: "Fund Betting",
  },
  education: {
    label: "Education",
    subtitle: "Exam pins & educational bills",
    stroke: "#60a5fa",
    barClass: "bg-blue-400",
    iconBg: "bg-blue-500/15 text-blue-300 border-blue-500/30",
    icon: GraduationCap,
    serviceSlug: "education",
    actionLabel: "Buy Exam Pin",
  },
  ticket_purchase: {
    label: "Event Tickets",
    subtitle: "Concerts, shows & live event passes",
    stroke: "#2dd4bf",
    barClass: "bg-teal-400",
    iconBg: "bg-teal-500/15 text-teal-300 border-teal-500/30",
    icon: Ticket,
    actionTo: "/events",
    actionLabel: "Browse Events",
  },
  games: {
    label: "Game Top-Ups",
    subtitle: "Diamonds, UC, CP & in-game packs",
    stroke: "#fb7185",
    barClass: "bg-rose-400",
    iconBg: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    icon: Gamepad2,
    actionTo: "/all-services",
    actionLabel: "Top Up Games",
  },
  gift_cards: {
    label: "Gift Cards",
    subtitle: "Digital vouchers & regional cards",
    stroke: "#f97316",
    barClass: "bg-orange-400",
    iconBg: "bg-orange-500/15 text-orange-300 border-orange-500/30",
    icon: Gift,
    actionTo: "/all-services",
    actionLabel: "Buy Gift Card",
  },
  esim: {
    label: "eSIM",
    subtitle: "Travel & international data eSIMs",
    stroke: "#38bdf8",
    barClass: "bg-sky-400",
    iconBg: "bg-sky-500/15 text-sky-300 border-sky-500/30",
    icon: Smartphone,
    actionTo: "/all-services",
    actionLabel: "Get eSIM",
  },
  epins: {
    label: "ePINs",
    subtitle: "Recharge PIN batches",
    stroke: "#c084fc",
    barClass: "bg-violet-400",
    iconBg: "bg-violet-500/15 text-violet-300 border-violet-500/30",
    icon: KeyRound,
    actionTo: "/all-services",
    actionLabel: "Generate ePIN",
  },
  sms: {
    label: "Bulk SMS",
    subtitle: "Sender ID & campaign messaging",
    stroke: "#4ade80",
    barClass: "bg-green-400",
    iconBg: "bg-green-500/15 text-green-300 border-green-500/30",
    icon: MessageSquare,
    actionTo: "/all-services",
    actionLabel: "Send SMS",
  },
  flights: {
    label: "Flights",
    subtitle: "Domestic & international bookings",
    stroke: "#facc15",
    barClass: "bg-yellow-400",
    iconBg: "bg-yellow-500/15 text-yellow-300 border-yellow-500/30",
    icon: Plane,
    actionTo: "/all-services",
    actionLabel: "Book Flight",
  },
  store: {
    label: "Store",
    subtitle: "Marketplace items & shipping",
    stroke: "#94a3b8",
    barClass: "bg-slate-400",
    iconBg: "bg-slate-500/15 text-slate-300 border-slate-500/30",
    icon: ShoppingBag,
    actionTo: "/all-services",
    actionLabel: "Shop Store",
  },
};

const ALL_CATEGORIES = Object.keys(CATEGORY_CONFIG) as InsightCategoryKey[];

function normalizeInsightCategory(raw: unknown): InsightCategoryKey | null {
  const key = String(raw ?? "").trim().toLowerCase();
  if (key === "game_topup") return "games";
  if (key in CATEGORY_CONFIG) return key as InsightCategoryKey;
  return null;
}

function toMonthKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}-01`;
}

function formatMonthLabel(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split("-");
  const year = Number(yearStr);
  const monthIndex = Number(monthStr) - 1;
  if (!Number.isFinite(year) || monthIndex < 0 || monthIndex > 11) {
    return monthKey;
  }
  return new Date(year, monthIndex, 1).toLocaleDateString("en-NG", {
    month: "long",
    year: "numeric",
  });
}

function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [yearStr, monthStr] = monthKey.split("-");
  const d = new Date(Number(yearStr), Number(monthStr) - 1 + deltaMonths, 1);
  return toMonthKey(d);
}

function formatNgn(amount: number): string {
  return `₦${amount.toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function SpendingInsightsPage() {
  const { user } = useAuth();
  const currentMonthKey = useMemo(() => toMonthKey(new Date()), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonthKey);

  const [budgetCap, setBudgetCap] = useState<number>(() => {
    if (typeof window === "undefined") return 0;
    const saved = Number(window.localStorage.getItem(BUDGET_STORAGE_KEY) || "0");
    return Number.isFinite(saved) && saved > 0 ? saved : 0;
  });
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState(budgetCap > 0 ? String(budgetCap) : "");

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (budgetCap > 0) {
      window.localStorage.setItem(BUDGET_STORAGE_KEY, String(budgetCap));
    } else {
      window.localStorage.removeItem(BUDGET_STORAGE_KEY);
    }
  }, [budgetCap]);

  const { data: rows = [], isLoading, isError, refetch } = useQuery<SpendingInsightRow[]>({
    queryKey: ["spending-insights", user?.id, selectedMonth],
    enabled: !!user?.id,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("spending_insights")
        .select(
          "id, user_id, category, period_month, total_amount, transaction_count, last_transaction_at"
        )
        .eq("user_id", user!.id)
        .eq("period_month", selectedMonth);

      if (error) throw error;
      return (data as SpendingInsightRow[]) ?? [];
    },
  });

  const summary = useMemo(() => {
    const byCategory = new Map<
      InsightCategoryKey,
      { amount: number; count: number; lastAt: string | null }
    >();

    for (const key of ALL_CATEGORIES) {
      byCategory.set(key, { amount: 0, count: 0, lastAt: null });
    }

    let totalSpend = 0;
    let totalCount = 0;

    for (const row of rows) {
      const normalized = normalizeInsightCategory(row.category);
      if (!normalized) continue;
      const amt = Math.max(0, Number(row.total_amount) || 0);
      const cnt = Math.max(0, Number(row.transaction_count) || 0);
      const entry = byCategory.get(normalized)!;

      entry.amount += amt;
      entry.count += cnt;
      if (
        row.last_transaction_at &&
        (!entry.lastAt || row.last_transaction_at > entry.lastAt)
      ) {
        entry.lastAt = row.last_transaction_at;
      }

      totalSpend += amt;
      totalCount += cnt;
    }

    const items = ALL_CATEGORIES.map((key) => {
      const entry = byCategory.get(key)!;
      const share = totalSpend > 0 ? (entry.amount / totalSpend) * 100 : 0;
      return {
        key,
        amount: entry.amount,
        count: entry.count,
        lastAt: entry.lastAt,
        share,
        ...CATEGORY_CONFIG[key],
      };
    }).sort((a, b) => b.amount - a.amount);

    const topCategory = items[0] && items[0].amount > 0 ? items[0] : null;

    return {
      totalSpend,
      totalCount,
      items,
      topCategory,
    };
  }, [rows]);

  const budgetUsagePct =
    budgetCap > 0 ? Math.min(100, (summary.totalSpend / budgetCap) * 100) : 0;
  const remainingBudget = Math.max(0, budgetCap - summary.totalSpend);
  const isOverBudget = budgetCap > 0 && summary.totalSpend > budgetCap;
  const isNearBudget = budgetCap > 0 && !isOverBudget && budgetUsagePct >= 80;

  const radius = 54;
  const circumference = 2 * Math.PI * radius;
  let accumulatedLength = 0;

  return (
    <div className="space-y-6 pb-20">
      <div className="flex items-center justify-between gap-3">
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
              <BarChart3 className="h-5 w-5 text-cyan-400" />
              Spending Insights
            </h1>
            <p className="text-xs text-slate-400">
              Understand and control your digital expenses
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-2xl border border-slate-800 bg-slate-900/90 px-2 py-1.5">
          <button
            type="button"
            onClick={() => setSelectedMonth((prev) => shiftMonthKey(prev, -1))}
            aria-label="Previous month"
            className="rounded-xl p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-[116px] text-center text-xs font-bold text-slate-200">
            {formatMonthLabel(selectedMonth)}
          </span>
          <button
            type="button"
            onClick={() => setSelectedMonth((prev) => shiftMonthKey(prev, 1))}
            disabled={selectedMonth >= currentMonthKey}
            aria-label="Next month"
            className="rounded-xl p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <section className="relative overflow-hidden rounded-3xl border border-slate-800/80 bg-gradient-to-br from-slate-900 via-slate-950 to-slate-900 p-5 shadow-2xl">
        <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-cyan-500/10 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-12 -left-10 h-40 w-40 rounded-full bg-purple-600/10 blur-2xl" />

        <div className="relative z-10 flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Total digital spend · {formatMonthLabel(selectedMonth)}
            </p>
            <p className="text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
              {isLoading ? "Loading..." : formatNgn(summary.totalSpend)}
            </p>
            <p className="text-xs text-slate-400">
              {summary.totalCount} completed{" "}
              {summary.totalCount === 1 ? "purchase" : "purchases"}
              {summary.topCategory ? (
                <>
                  {" "}
                  · Top:{" "}
                  <span className="font-semibold text-cyan-300">
                    {summary.topCategory.label} ({Math.round(summary.topCategory.share)}%)
                  </span>
                </>
              ) : null}
            </p>
          </div>

          <div className="relative mx-auto flex h-36 w-36 shrink-0 items-center justify-center sm:mx-0">
            <svg viewBox="0 0 140 140" className="h-36 w-36 -rotate-90">
              <circle
                cx="70"
                cy="70"
                r={radius}
                fill="none"
                stroke="rgba(30, 41, 59, 0.9)"
                strokeWidth="14"
              />
              {summary.totalSpend > 0 &&
                summary.items.map((item) => {
                  if (item.amount <= 0) return null;
                  const segmentLength = (item.amount / summary.totalSpend) * circumference;
                  const dashArray = `${Math.max(0, segmentLength - 2)} ${circumference}`;
                  const dashOffset = -accumulatedLength;
                  accumulatedLength += segmentLength;

                  return (
                    <circle
                      key={item.key}
                      cx="70"
                      cy="70"
                      r={radius}
                      fill="none"
                      stroke={item.stroke}
                      strokeWidth="14"
                      strokeDasharray={dashArray}
                      strokeDashoffset={dashOffset}
                    />
                  );
                })}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Share
              </span>
              <span className="text-sm font-extrabold text-white">
                {summary.totalSpend > 0 ? "100%" : "₦0"}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-3xl border border-slate-800/80 bg-slate-900/70 p-4 shadow-lg space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-emerald-400" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Monthly Spend Control
            </span>
          </div>
          {!editingBudget && (
            <button
              type="button"
              onClick={() => {
                setBudgetDraft(budgetCap > 0 ? String(budgetCap) : "");
                setEditingBudget(true);
              }}
              className="text-xs font-semibold text-cyan-400 hover:underline"
            >
              {budgetCap > 0 ? "Edit budget" : "Set budget"}
            </button>
          )}
        </div>

        {editingBudget ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = Number(budgetDraft.replace(/[^\d.]/g, ""));
              setBudgetCap(Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0);
              setEditingBudget(false);
            }}
            className="flex items-center gap-2"
          >
            <input
              type="number"
              inputMode="numeric"
              min={0}
              step={100}
              value={budgetDraft}
              onChange={(e) => setBudgetDraft(e.target.value)}
              placeholder="Enter monthly cap in ₦ (0 to disable)"
              className="flex-1 rounded-2xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs text-white outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              className="rounded-2xl bg-gradient-to-r from-blue-600 to-cyan-600 px-4 py-2 text-xs font-bold text-white transition hover:brightness-110"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => setEditingBudget(false)}
              className="rounded-2xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-400 hover:text-white"
            >
              Cancel
            </button>
          </form>
        ) : budgetCap > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">
                Budget: <strong className="text-white">{formatNgn(budgetCap)}</strong>
              </span>
              <span
                className={`font-semibold ${
                  isOverBudget
                    ? "text-rose-400"
                    : isNearBudget
                      ? "text-amber-300"
                      : "text-emerald-300"
                }`}
              >
                {isOverBudget
                  ? `Exceeded by ${formatNgn(summary.totalSpend - budgetCap)}`
                  : `${formatNgn(remainingBudget)} left (${Math.round(budgetUsagePct)}%)`}
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  isOverBudget
                    ? "bg-rose-500"
                    : isNearBudget
                      ? "bg-amber-400"
                      : "bg-emerald-400"
                }`}
                style={{ width: `${Math.min(100, budgetUsagePct)}%` }}
              />
            </div>
            {(isOverBudget || isNearBudget) && (
              <p className="flex items-center gap-1.5 text-xs text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {isOverBudget
                  ? "You have crossed your monthly digital expense limit."
                  : "You are approaching your monthly digital expense limit."}
              </p>
            )}
          </div>
        ) : (
          <p className="flex items-center gap-2 text-xs text-slate-400">
            <ShieldCheck className="h-4 w-4 shrink-0 text-cyan-400" />
            Set a monthly target to monitor how much goes toward airtime, data, bills, games, gift cards, and event tickets.
          </p>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Category Breakdown
          </h2>
          <Link
            to="/transactions"
            className="text-xs font-semibold text-cyan-400 hover:underline"
          >
            Transaction history
          </Link>
        </div>

        {isError ? (
          <div className="rounded-3xl border border-rose-500/30 bg-rose-950/20 p-5 text-center space-y-2.5">
            <p className="text-sm font-semibold text-rose-300">
              Could not load spending insights
            </p>
            <button
              type="button"
              onClick={() => void refetch()}
              className="rounded-xl bg-rose-500/20 px-3.5 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/30"
            >
              Try again
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {summary.items.map((item) => {
              const Icon = item.icon;
              const pctRounded = Math.round(item.share);
              return (
                <div
                  key={item.key}
                  className="rounded-3xl border border-slate-800/80 bg-slate-900/60 p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className={`rounded-2xl border p-2.5 ${item.iconBg}`}>
                        <Icon className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-bold text-white">{item.label}</p>
                          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                            {pctRounded}%
                          </span>
                        </div>
                        <p className="text-xs text-slate-400">
                          {item.count} {item.count === 1 ? "txn" : "txns"} · {item.subtitle}
                        </p>
                      </div>
                    </div>

                    <div className="text-right">
                      <p className="text-sm font-extrabold text-white">
                        {formatNgn(item.amount)}
                      </p>
                      {item.actionTo ? (
                        <Link
                          to={item.actionTo as any}
                          className="text-[11px] font-semibold text-cyan-400 hover:underline"
                        >
                          {item.actionLabel}
                        </Link>
                      ) : (
                        <Link
                          to="/purchase/$service"
                          params={{ service: item.serviceSlug! }}
                          className="text-[11px] font-semibold text-cyan-400 hover:underline"
                        >
                          {item.actionLabel}
                        </Link>
                      )}
                    </div>
                  </div>

                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${item.barClass}`}
                      style={{ width: `${Math.min(100, item.share)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
