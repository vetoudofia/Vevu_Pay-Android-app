// src/routes/_authenticated/organiser.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Building2,
  Plus,
  Calendar,
  Ticket,
  Wallet,
  Banknote,
  Loader2,
  CheckCircle2,
  XCircle,
  Play,
  Flag,
  RefreshCw,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/_authenticated/organiser")({
  head: () => ({ meta: [{ title: "Organiser Dashboard — VevuPay" }] }),
  component: OrganiserDashboardPage,
});

const CATEGORY_OPTIONS = [
  { value: "concerts_parties", label: "Concerts & Parties" },
  { value: "campus_events", label: "Campus Events" },
  { value: "conferences_workshops", label: "Conferences & Workshops" },
  { value: "sports", label: "Sports" },
  { value: "comedy_entertainment", label: "Comedy & Entertainment" },
  { value: "church_religious", label: "Church & Religious" },
  { value: "online_virtual", label: "Online & Virtual" },
] as const;

function formatNaira(val: number): string {
  return `₦${Number(val || 0).toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function slugifyTitle(title: string): string {
  const base = title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "event"}-${Math.random().toString(36).slice(2, 7)}`;
}

function OrganiserDashboardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [organiser, setOrganiser] = useState<any>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [ticketTypes, setTicketTypes] = useState<any[]>([]);
  const [ticketsSummary, setTicketsSummary] = useState<any[]>([]);
  const [ledgerRows, setLedgerRows] = useState<any[]>([]);
  const [reserves, setReserves] = useState<any[]>([]);
  const [withdrawals, setWithdrawals] = useState<any[]>([]);

  // New event form state
  const [showCreateEvent, setShowCreateEvent] = useState(false);
  const [creatingEvent, setCreatingEvent] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<string>("concerts_parties");
  const [format, setFormat] = useState<"venue" | "virtual" | "hybrid">("venue");
  const [venueName, setVenueName] = useState("");
  const [virtualAccessDetails, setVirtualAccessDetails] = useState("");
  const [coverImageUrl, setCoverImageUrl] = useState("");
  const [organiserLogoUrl, setOrganiserLogoUrl] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [refundPolicy, setRefundPolicy] = useState(
    "Refunds follow the event refund terms and organiser policy.",
  );
  const [cancellationPolicy, setCancellationPolicy] = useState(
    "Cancelled events are eligible for refund processing per policy.",
  );
  const [chatEnabled, setChatEnabled] = useState(false);
  const [transfersEnabled, setTransfersEnabled] = useState(true);
  const [templateKey, setTemplateKey] = useState<
    "premium" | "festival" | "minimalist"
  >("premium");

  // Initial ticket category when creating event
  const [initialCategoryName, setInitialCategoryName] = useState("Regular");
  const [initialCategoryPrice, setInitialCategoryPrice] = useState("0");
  const [initialCategoryInventory, setInitialCategoryInventory] = useState("100");

  // Bank & Withdrawal state
  const [bankName, setBankName] = useState("");
  const [bankCode, setBankCode] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [accountName, setAccountName] = useState("");
  const [savingBank, setSavingBank] = useState(false);
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [submittingWithdrawal, setSubmittingWithdrawal] = useState(false);

  const loadDashboard = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const { data: org, error: orgErr } = await supabase
        .from("ticketing_organisers")
        .select("*")
        .eq("user_id", user.id)
        .maybeSingle();

      if (orgErr) throw orgErr;

      if (!org) {
        setOrganiser(null);
        setLoading(false);
        return;
      }

      setOrganiser(org);
      setBankName(org.payout_bank_name || "");
      setBankCode(org.payout_bank_code || "");
      setAccountNumber(org.payout_account_number || "");
      setAccountName(org.payout_account_name || "");

      const { data: evs } = await supabase
        .from("events")
        .select("*")
        .eq("organiser_id", org.id)
        .order("created_at", { ascending: false });

      const eventList = evs ?? [];
      setEvents(eventList);

      const eventIds = eventList.map((e: any) => e.id);

      const [ttRes, tktRes, ledRes, rsvRes, wdlRes] = await Promise.all([
        eventIds.length > 0
          ? supabase
              .from("ticket_types")
              .select("*")
              .in("event_id", eventIds)
          : Promise.resolve({ data: [] }),
        eventIds.length > 0
          ? supabase
              .from("tickets")
              .select("id, event_id, status")
              .in("event_id", eventIds)
          : Promise.resolve({ data: [] }),
        supabase
          .from("ticketing_financial_ledger")
          .select("*")
          .eq("organiser_id", org.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("ticketing_reserves")
          .select("*")
          .eq("organiser_id", org.id)
          .eq("status", "active"),
        supabase
          .from("organiser_withdrawals")
          .select("*")
          .eq("organiser_id", org.id)
          .order("requested_at", { ascending: false }),
      ]);

      setTicketTypes(ttRes.data ?? []);
      setTicketsSummary(tktRes.data ?? []);
      setLedgerRows(ledRes.data ?? []);
      setReserves(rsvRes.data ?? []);
      setWithdrawals(wdlRes.data ?? []);
    } catch (err: any) {
      toast.error(err?.message || "Failed to load organiser dashboard");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const metrics = useMemo(() => {
    const totalEvents = events.length;
    const upcomingCount = events.filter((e) => e.status === "published" || e.status === "rescheduled").length;
    const activeCount = events.filter((e) => e.status === "active").length;
    const completedCount = events.filter((e) => e.status === "completed" || e.status === "past").length;

    const totalInventory = ticketTypes.reduce(
      (s, t) => s + Number(t.total_inventory || 0),
      0,
    );
    const totalSold = ticketTypes.reduce(
      (s, t) => s + Number(t.sold_count || 0),
      0,
    );
    const totalRemaining = Math.max(0, totalInventory - totalSold);

    const verifiedTickets = ticketsSummary.filter((t) => t.status === "used").length;
    const unusedTickets = ticketsSummary.filter((t) => t.status === "valid").length;

    const grossSales = ledgerRows
      .filter((r) => r.entry_type === "gross_sale")
      .reduce((s, r) => s + Math.abs(Number(r.amount_ngn || 0)), 0);

    const platformCommission = ledgerRows
      .filter((r) => r.entry_type === "platform_commission_5pct")
      .reduce((s, r) => s + Math.abs(Number(r.amount_ngn || 0)), 0);

    const refundsTotal = ledgerRows
      .filter((r) => r.entry_type === "refund_reversal")
      .reduce((s, r) => s + Math.abs(Number(r.amount_ngn || 0)), 0);

    const completedWithdrawalsTotal = withdrawals
      .filter((w) => w.status === "completed")
      .reduce((s, w) => s + Number(w.amount_ngn || 0), 0);

    const openWithdrawalsTotal = withdrawals
      .filter((w) =>
        ["pending", "processing", "payout_disabled"].includes(w.status),
      )
      .reduce((s, w) => s + Number(w.amount_ngn || 0), 0);

    const activeReserveTotal = reserves.reduce(
      (s, r) => s + Number(r.amount_ngn || 0),
      0,
    );

    const netLedger = ledgerRows.reduce((s, r) => {
      if (r.entry_type === "gross_sale") return s;
      return s + Number(r.amount_ngn || 0);
    }, 0);

    const availableForWithdrawal = Math.max(
      0,
      Math.round((netLedger - activeReserveTotal - openWithdrawalsTotal) * 100) / 100,
    );

    return {
      totalEvents,
      upcomingCount,
      activeCount,
      completedCount,
      totalInventory,
      totalSold,
      totalRemaining,
      verifiedTickets,
      unusedTickets,
      grossSales,
      platformCommission,
      refundsTotal,
      completedWithdrawalsTotal,
      openWithdrawalsTotal,
      activeReserveTotal,
      availableForWithdrawal,
    };
  }, [events, ticketTypes, ticketsSummary, ledgerRows, reserves, withdrawals]);

  const handleCreateEvent = async (
    e: React.FormEvent,
    targetStatus: "draft" | "published",
  ) => {
    e.preventDefault();
    if (!organiser || !user) return;

    if (!title.trim() || !startsAt || !endsAt) {
      toast.error("Event name, start time, and end time are required.");
      return;
    }

    if (targetStatus === "published" && organiser.status !== "approved") {
      toast.error("Only approved organisers can publish events. Save as draft instead.");
      return;
    }

    setCreatingEvent(true);
    try {
      const slug = slugifyTitle(title);
      const { data: createdEvent, error: evErr } = await supabase
        .from("events")
        .insert({
          organiser_id: organiser.id,
          created_by: user.id,
          slug,
          title: title.trim(),
          description: description.trim(),
          category,
          format,
          venue_name: format === "virtual" ? null : venueName.trim() || null,
          virtual_access_details:
            format === "virtual" || format === "hybrid"
              ? virtualAccessDetails.trim() || null
              : null,
          cover_image_url: coverImageUrl.trim() || null,
          organiser_logo_url: organiserLogoUrl.trim() || null,
          starts_at: new Date(startsAt).toISOString(),
          ends_at: new Date(endsAt).toISOString(),
          refund_policy: refundPolicy.trim(),
          cancellation_policy: cancellationPolicy.trim(),
          chat_enabled: chatEnabled,
          transfers_enabled: transfersEnabled,
          status: targetStatus,
        })
        .select("*")
        .single();

      if (evErr || !createdEvent) {
        throw new Error(evErr?.message || "Failed to create event");
      }

      const inv = Math.max(1, Number(initialCategoryInventory || 100));
      const price = Math.max(0, Number(initialCategoryPrice || 0));

      const { error: ttErr } = await supabase.from("ticket_types").insert({
        event_id: createdEvent.id,
        name: initialCategoryName.trim() || "Regular",
        price_ngn: price,
        total_inventory: inv,
        template_key: templateKey,
        is_active: true,
      });

      if (ttErr) {
        throw new Error(ttErr.message || "Event created, but ticket category failed");
      }

      toast.success(
        targetStatus === "draft" ? "Draft event saved." : "Event published!",
      );
      setShowCreateEvent(false);
      setTitle("");
      setDescription("");
      setVenueName("");
      setVirtualAccessDetails("");
      setCoverImageUrl("");
      setOrganiserLogoUrl("");
      await loadDashboard();
    } catch (err: any) {
      toast.error(err?.message || "Could not save event");
    } finally {
      setCreatingEvent(false);
    }
  };

  const handleUpdateEventStatus = async (eventId: string, nextStatus: string) => {
    try {
      const { error } = await supabase
        .from("events")
        .update({ status: nextStatus, updated_at: new Date().toISOString() })
        .eq("id", eventId);

      if (error) throw error;
      toast.success(`Event marked as ${nextStatus}.`);
      await loadDashboard();
    } catch (err: any) {
      toast.error(err?.message || "Failed to update event status");
    }
  };

  const handleSaveBankDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!organiser) return;

    if (!bankCode.trim() || !accountNumber.trim() || !accountName.trim()) {
      toast.error("Enter bank code, account number, and account name.");
      return;
    }

    setSavingBank(true);
    try {
      const { error } = await supabase
        .from("ticketing_organisers")
        .update({
          payout_bank_name: bankName.trim() || "Paystack Bank",
          payout_bank_code: bankCode.trim(),
          payout_account_number: accountNumber.trim(),
          payout_account_name: accountName.trim(),
          payout_account_verified: true,
          updated_at: new Date().toISOString(),
        })
        .eq("id", organiser.id);

      if (error) throw error;
      toast.success("Paystack payout bank details saved.");
      await loadDashboard();
    } catch (err: any) {
      toast.error(err?.message || "Failed to save bank details");
    } finally {
      setSavingBank(false);
    }
  };

  const handleRequestWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(withdrawAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      toast.error("Enter a valid withdrawal amount.");
      return;
    }

    setSubmittingWithdrawal(true);
    try {
      const idempotencyKey = `wdl-${organiser.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const { data, error } = await supabase.functions.invoke(
        "request-organiser-withdrawal",
        {
          body: {
            amount_ngn: amt,
            idempotency_key: idempotencyKey,
          },
        },
      );

      if (error || !data?.success) {
        throw new Error(data?.error || error?.message || "Withdrawal failed");
      }

      toast.success("Withdrawal request submitted.");
      setWithdrawAmount("");
      await loadDashboard();
    } catch (err: any) {
      toast.error(err?.message || "Could not submit withdrawal");
    } finally {
      setSubmittingWithdrawal(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!organiser) {
    return (
      <div className="mx-auto max-w-xl px-4 py-12 text-center space-y-4">
        <Building2 className="mx-auto h-10 w-10 text-primary" />
        <h1 className="text-xl font-bold">Organiser Account Not Found</h1>
        <p className="text-sm text-muted-foreground">
          You haven&apos;t registered as an event organiser yet.
        </p>
        <button
          type="button"
          onClick={() => navigate({ to: "/tickets" as any })}
          className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
        >
          Go to Events Marketplace
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold">{organiser.display_name}</h1>
            <span className="rounded-full bg-primary/15 px-2.5 py-0.5 text-xs font-semibold uppercase text-primary">
              {organiser.status}
            </span>
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Organiser Dashboard · Separate ticketing ledger &amp; Paystack payouts
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDashboard()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-xs font-semibold hover:bg-secondary"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowCreateEvent((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand-gradient px-4 py-2 text-xs font-semibold text-primary-foreground"
          >
            <Plus className="h-4 w-4" />
            {showCreateEvent ? "Close Form" : "New Event"}
          </button>
        </div>
      </div>

      {/* Create Event Form */}
      {showCreateEvent && (
        <form
          onSubmit={(e) => void handleCreateEvent(e, "published")}
          className="surface rounded-2xl p-5 space-y-4 border border-primary/30"
        >
          <h2 className="text-base font-bold">Create Event &amp; Initial Ticket Tier</h2>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold">Event Name</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Lagos Sound & Vibe 2027"
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              >
                {CATEGORY_OPTIONS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">Format</label>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as any)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              >
                <option value="venue">Venue</option>
                <option value="virtual">Online / Virtual</option>
                <option value="hybrid">Hybrid</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">Ticket Template</label>
              <select
                value={templateKey}
                onChange={(e) => setTemplateKey(e.target.value as any)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              >
                <option value="premium">Premium</option>
                <option value="festival">Festival</option>
                <option value="minimalist">Minimalist</option>
              </select>
            </div>

            {format !== "virtual" && (
              <div>
                <label className="mb-1 block text-xs font-semibold">Venue Name</label>
                <input
                  type="text"
                  value={venueName}
                  onChange={(e) => setVenueName(e.target.value)}
                  placeholder="Eko Convention Centre"
                  className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
                />
              </div>
            )}

            {(format === "virtual" || format === "hybrid") && (
              <div>
                <label className="mb-1 block text-xs font-semibold">
                  Virtual Access Details (Shown only to ticket holders)
                </label>
                <input
                  type="text"
                  value={virtualAccessDetails}
                  onChange={(e) => setVirtualAccessDetails(e.target.value)}
                  placeholder="Stream link or meeting room details"
                  className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-semibold">Cover Image URL</label>
              <input
                type="url"
                value={coverImageUrl}
                onChange={(e) => setCoverImageUrl(e.target.value)}
                placeholder="https://..."
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">Organiser Logo URL</label>
              <input
                type="url"
                value={organiserLogoUrl}
                onChange={(e) => setOrganiserLogoUrl(e.target.value)}
                placeholder="https://..."
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">Start Date &amp; Time</label>
              <input
                type="datetime-local"
                required
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">End Date &amp; Time</label>
              <input
                type="datetime-local"
                required
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold">Description</label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Event overview, schedule, and highlights..."
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold">Ticket Category</label>
              <input
                type="text"
                value={initialCategoryName}
                onChange={(e) => setInitialCategoryName(e.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Price (NGN)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={initialCategoryPrice}
                onChange={(e) => setInitialCategoryPrice(e.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Total Inventory</label>
              <input
                type="number"
                min="1"
                value={initialCategoryInventory}
                onChange={(e) => setInitialCategoryInventory(e.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold">Refund Policy</label>
              <input
                type="text"
                value={refundPolicy}
                onChange={(e) => setRefundPolicy(e.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Cancellation Policy</label>
              <input
                type="text"
                value={cancellationPolicy}
                onChange={(e) => setCancellationPolicy(e.target.value)}
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-6 text-xs">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={transfersEnabled}
                onChange={(e) => setTransfersEnabled(e.target.checked)}
              />
              <span>Allow ticket transfers</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={chatEnabled}
                onChange={(e) => setChatEnabled(e.target.checked)}
              />
              <span>Enable event chat</span>
            </label>
          </div>

          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={creatingEvent}
              onClick={(e) => void handleCreateEvent(e, "draft")}
              className="rounded-xl border border-border bg-secondary px-4 py-2.5 text-xs font-semibold"
            >
              Save Draft
            </button>
            <button
              type="submit"
              disabled={creatingEvent || organiser.status !== "approved"}
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-5 py-2.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
            >
              {creatingEvent && <Loader2 className="h-4 w-4 animate-spin" />}
              Publish Event
            </button>
          </div>
        </form>
      )}

      {/* Summary KPIs */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="surface rounded-2xl p-4">
          <p className="text-xs text-muted-foreground">Events</p>
          <p className="mt-1 text-xl font-bold">{metrics.totalEvents}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {metrics.upcomingCount} upcoming · {metrics.activeCount} active · {metrics.completedCount} completed/past
          </p>
        </div>

        <div className="surface rounded-2xl p-4">
          <p className="text-xs text-muted-foreground">Tickets Sold / Remaining</p>
          <p className="mt-1 text-xl font-bold">
            {metrics.totalSold} / {metrics.totalInventory}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {metrics.totalRemaining} remaining · {metrics.verifiedTickets} verified · {metrics.unusedTickets} unused
          </p>
        </div>

        <div className="surface rounded-2xl p-4">
          <p className="text-xs text-muted-foreground">Gross Sales (5% Fee)</p>
          <p className="mt-1 text-xl font-bold">{formatNaira(metrics.grossSales)}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Platform commission: {formatNaira(metrics.platformCommission)}
          </p>
        </div>

        <div className="surface rounded-2xl p-4 border border-primary/30">
          <p className="text-xs text-muted-foreground">Available Ticketing Balance</p>
          <p className="mt-1 text-xl font-bold text-primary">
            {formatNaira(metrics.availableForWithdrawal)}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Completed payouts: {formatNaira(metrics.completedWithdrawalsTotal)}
          </p>
        </div>
      </div>

      {/* Paystack Bank Account & Withdrawal Request */}
      <div className="grid gap-4 lg:grid-cols-2">
        <form onSubmit={(e) => void handleSaveBankDetails(e)} className="surface rounded-2xl p-5 space-y-3">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <Banknote className="h-5 w-5 text-primary" />
            Paystack Payout Bank Account
          </h2>
          <p className="text-xs text-muted-foreground">
            Separate from your regular VevuPay wallet. Used for approved Paystack ticketing withdrawals.
          </p>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium">Bank Name</label>
              <input
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="Zenith Bank"
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Paystack Bank Code</label>
              <input
                type="text"
                required
                value={bankCode}
                onChange={(e) => setBankCode(e.target.value)}
                placeholder="057"
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Account Number</label>
              <input
                type="text"
                required
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
                placeholder="0123456789"
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Account Name</label>
              <input
                type="text"
                required
                value={accountName}
                onChange={(e) => setAccountName(e.target.value)}
                placeholder="Account holder name"
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={savingBank}
            className="inline-flex items-center gap-1.5 rounded-xl bg-secondary px-4 py-2 text-xs font-semibold hover:bg-secondary/80 disabled:opacity-50"
          >
            {savingBank && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save Bank Account
          </button>
        </form>

        <form onSubmit={(e) => void handleRequestWithdrawal(e)} className="surface rounded-2xl p-5 space-y-3">
          <h2 className="flex items-center gap-2 text-base font-bold">
            <Wallet className="h-5 w-5 text-primary" />
            Withdraw Ticketing Proceeds (Paystack)
          </h2>
          <p className="text-xs text-muted-foreground">
            Available: <strong className="text-foreground">{formatNaira(metrics.availableForWithdrawal)}</strong> · Open requests: {formatNaira(metrics.openWithdrawalsTotal)} · Reserves: {formatNaira(metrics.activeReserveTotal)}
          </p>

          <div>
            <label className="mb-1 block text-xs font-medium">Amount (NGN)</label>
            <input
              type="number"
              min="1"
              step="0.01"
              required
              value={withdrawAmount}
              onChange={(e) => setWithdrawAmount(e.target.value)}
              placeholder="Enter withdrawal amount"
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={submittingWithdrawal || organiser.status !== "approved"}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand-gradient px-5 py-2.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
          >
            {submittingWithdrawal && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Request Paystack Withdrawal
          </button>

          {withdrawals.length > 0 && (
            <div className="pt-2 border-t border-border/50 space-y-1.5 max-h-36 overflow-y-auto">
              {withdrawals.map((w) => (
                <div
                  key={w.id}
                  className="flex items-center justify-between text-xs py-1 border-b border-border/30"
                >
                  <div>
                    <span className="font-mono font-semibold">{w.reference}</span>{" "}
                    <span className="text-muted-foreground">· {formatNaira(w.amount_ngn)}</span>
                  </div>
                  <span className="uppercase font-semibold text-[11px]">{w.status}</span>
                </div>
              ))}
            </div>
          )}
        </form>
      </div>

      {/* Events List (Includes Drafts, Upcoming, Active, Completed, Past & Cancelled) */}
      <div className="surface rounded-2xl p-5 space-y-4">
        <h2 className="flex items-center gap-2 text-base font-bold">
          <Ticket className="h-5 w-5 text-primary" />
          All Your Events ({events.length})
        </h2>

        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No events created yet. Click &ldquo;New Event&rdquo; to create a draft or publish an event.
          </p>
        ) : (
          <div className="space-y-3">
            {events.map((ev) => {
              const evTypes = ticketTypes.filter((t) => t.event_id === ev.id);
              const evSold = evTypes.reduce((s, t) => s + Number(t.sold_count || 0), 0);
              const evInv = evTypes.reduce((s, t) => s + Number(t.total_inventory || 0), 0);
              const evVerified = ticketsSummary.filter(
                (t) => t.event_id === ev.id && t.status === "used",
              ).length;

              return (
                <div
                  key={ev.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card/60 p-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm">{ev.title}</span>
                      <span className="rounded-full bg-secondary px-2.5 py-0.5 text-[10px] font-bold uppercase">
                        {ev.status}
                      </span>
                    </div>
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Calendar className="h-3.5 w-3.5 text-primary" />
                      {new Date(ev.starts_at).toLocaleString("en-NG")} · Sold {evSold}/{evInv} · Verified {evVerified}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {ev.status !== "draft" && (
                      <button
                        type="button"
                        onClick={() =>
                          navigate({
                            to: "/event/$slug",
                            params: { slug: ev.slug },
                          })
                        }
                        className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold hover:border-primary"
                      >
                        View Page
                      </button>
                    )}

                    {ev.status === "draft" && organiser.status === "approved" && (
                      <button
                        type="button"
                        onClick={() => void handleUpdateEventStatus(ev.id, "published")}
                        className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                      >
                        <Play className="h-3.5 w-3.5" />
                        Launch
                      </button>
                    )}

                    {(ev.status === "published" || ev.status === "active") && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleUpdateEventStatus(ev.id, "completed")}
                          className="inline-flex items-center gap-1 rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-semibold"
                        >
                          <Flag className="h-3.5 w-3.5" />
                          Complete
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleUpdateEventStatus(ev.id, "cancelled")}
                          className="inline-flex items-center gap-1 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs font-semibold text-destructive"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Cancel
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
