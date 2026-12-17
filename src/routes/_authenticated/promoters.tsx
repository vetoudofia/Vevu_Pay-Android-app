// src/routes/_authenticated/promoters.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Share2,
  Copy,
  Check,
  Loader2,
  Plus,
  Coins,
  Link2,
  TrendingUp,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/_authenticated/promoters")({
  head: () => ({ meta: [{ title: "Promoter Links & Commissions — VevuPay" }] }),
  component: PromotersPage,
});

interface EventOption {
  id: string;
  slug: string;
  title: string;
}

interface PromoterLinkRow {
  id: string;
  event_id: string;
  code: string;
  commission_rate_pct: number;
  clicks_count: number;
  is_active: boolean;
  created_at: string;
  event_title?: string;
  event_slug?: string;
}

interface PromoterCommissionRow {
  id: string;
  event_id: string;
  order_id: string;
  amount_ngn: number;
  status: "eligible" | "paid" | "clawed_back" | "cancelled";
  created_at: string;
  event_title?: string;
}

function formatNaira(val: number): string {
  return `₦${Number(val || 0).toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function generateCodePrefix(handle: string): string {
  const cleaned = handle
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
  const rand = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
  return `${cleaned || "PROMO"}-${rand}`;
}

function PromotersPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [promoter, setPromoter] = useState<any>(null);
  const [events, setEvents] = useState<EventOption[]>([]);
  const [links, setLinks] = useState<PromoterLinkRow[]>([]);
  const [commissions, setCommissions] = useState<PromoterCommissionRow[]>([]);

  // Promoter registration form
  const [displayName, setDisplayName] = useState("");
  const [registering, setRegistering] = useState(false);

  // Create referral link form
  const [selectedEventId, setSelectedEventId] = useState("");
  const [customCode, setCustomCode] = useState("");
  const [ratePct, setRatePct] = useState("5");
  const [creatingLink, setCreatingLink] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadPromoterData = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const [{ data: evRows }, { data: promRow }] = await Promise.all([
        supabase
          .from("events")
          .select("id, slug, title")
          .in("status", ["published", "active", "rescheduled"])
          .eq("moderation_status", "clean")
          .order("starts_at", { ascending: true }),
        supabase
          .from("promoters")
          .select("*")
          .eq("user_id", user.id)
          .maybeSingle(),
      ]);

      const evList = (evRows ?? []) as EventOption[];
      setEvents(evList);
      if (evList.length > 0 && !selectedEventId) {
        setSelectedEventId(evList[0].id);
      }

      const evMap = new Map<string, EventOption>();
      for (const ev of evList) evMap.set(ev.id, ev);

      if (!promRow) {
        setPromoter(null);
        setLinks([]);
        setCommissions([]);
        setDisplayName(
          user.user_metadata?.full_name ||
            user.email?.split("@")[0] ||
            "Promoter",
        );
        setLoading(false);
        return;
      }

      setPromoter(promRow);

      const [{ data: linkRows }, { data: commRows }] = await Promise.all([
        supabase
          .from("promoter_links")
          .select("*")
          .eq("promoter_id", promRow.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("promoter_commissions")
          .select("*")
          .eq("promoter_id", promRow.id)
          .order("created_at", { ascending: false }),
      ]);

      setLinks(
        (linkRows ?? []).map((r: any) => ({
          ...r,
          event_title: evMap.get(r.event_id)?.title || "Event",
          event_slug: evMap.get(r.event_id)?.slug || "",
        })),
      );

      setCommissions(
        (commRows ?? []).map((c: any) => ({
          ...c,
          event_title: evMap.get(c.event_id)?.title || "Event",
        })),
      );
    } catch (err: any) {
      toast.error(err?.message || "Failed to load promoter data");
    } finally {
      setLoading(false);
    }
  }, [user, selectedEventId]);

  useEffect(() => {
    void loadPromoterData();
  }, [loadPromoterData]);

  const handleRegisterPromoter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !displayName.trim()) return;

    setRegistering(true);
    try {
      const { error } = await supabase.from("promoters").insert({
        user_id: user.id,
        display_name: displayName.trim(),
        status: "approved",
      });

      if (error) throw error;
      toast.success("Promoter profile activated! Generate your referral links below.");
      await loadPromoterData();
    } catch (err: any) {
      toast.error(err?.message || "Failed to activate promoter profile");
    } finally {
      setRegistering(false);
    }
  };

  const handleCreateLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promoter || !selectedEventId) return;

    const finalCode = (
      customCode.trim() || generateCodePrefix(promoter.display_name || "VVP")
    )
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "");

    const parsedRate = Math.max(0, Math.min(50, Number(ratePct || 0)));

    if (!finalCode) {
      toast.error("Provide a valid referral code.");
      return;
    }

    setCreatingLink(true);
    try {
      const { error } = await supabase.from("promoter_links").insert({
        promoter_id: promoter.id,
        event_id: selectedEventId,
        code: finalCode,
        commission_rate_pct: parsedRate,
        is_active: true,
      });

      if (error) throw error;
      toast.success(`Referral link created: ${finalCode}`);
      setCustomCode("");
      await loadPromoterData();
    } catch (err: any) {
      toast.error(err?.message || "Could not create referral link");
    } finally {
      setCreatingLink(false);
    }
  };

  const copyReferralShare = async (link: PromoterLinkRow) => {
    const origin =
      typeof window !== "undefined" ? window.location.origin : "https://vevupay.com";
    const shareText = link.event_slug
      ? `${origin}/event/${link.event_slug}?ref=${encodeURIComponent(link.code)}`
      : `${origin}/tickets?ref=${encodeURIComponent(link.code)} (Code: ${link.code})`;

    try {
      await navigator.clipboard.writeText(shareText);
      setCopiedId(link.id);
      toast.success("Referral link copied!");
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      toast.info(`Referral code: ${link.code}`);
    }
  };

  const commissionTotals = useMemo(() => {
    const eligible = commissions
      .filter((c) => c.status === "eligible")
      .reduce((s, c) => s + Number(c.amount_ngn || 0), 0);
    const paid = commissions
      .filter((c) => c.status === "paid")
      .reduce((s, c) => s + Number(c.amount_ngn || 0), 0);
    const reversed = commissions
      .filter((c) => c.status === "clawed_back" || c.status === "cancelled")
      .reduce((s, c) => s + Number(c.amount_ngn || 0), 0);

    return { eligible, paid, reversed };
  }, [commissions]);

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Share2 className="h-6 w-6 text-primary" />
          Promoter Links &amp; Commissions
        </h1>
        <p className="text-xs text-muted-foreground mt-0.5">
          Share event referral codes and track attributed ticket sales and commissions.
        </p>
      </div>

      {!promoter ? (
        <form
          onSubmit={(e) => void handleRegisterPromoter(e)}
          className="surface rounded-2xl p-5 space-y-4 max-w-lg"
        >
          <h2 className="text-base font-bold">Activate Promoter Account</h2>
          <p className="text-xs text-muted-foreground">
            Create your promoter profile to generate referral codes for live events.
          </p>

          <div>
            <label className="mb-1 block text-xs font-semibold">
              Promoter Display Name
            </label>
            <input
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Your name or promo handle"
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={registering}
            className="inline-flex items-center gap-2 rounded-xl bg-brand-gradient px-5 py-2.5 text-sm font-semibold text-primary-foreground"
          >
            {registering && <Loader2 className="h-4 w-4 animate-spin" />}
            Start Promoting
          </button>
        </form>
      ) : (
        <>
          {/* Commission Summary Cards */}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="surface rounded-2xl p-4">
              <p className="text-xs text-muted-foreground">Eligible Commission</p>
              <p className="mt-1 text-xl font-bold text-primary">
                {formatNaira(commissionTotals.eligible)}
              </p>
            </div>
            <div className="surface rounded-2xl p-4">
              <p className="text-xs text-muted-foreground">Paid Out</p>
              <p className="mt-1 text-xl font-bold">
                {formatNaira(commissionTotals.paid)}
              </p>
            </div>
            <div className="surface rounded-2xl p-4">
              <p className="text-xs text-muted-foreground">Clawed Back / Cancelled</p>
              <p className="mt-1 text-xl font-bold text-muted-foreground">
                {formatNaira(commissionTotals.reversed)}
              </p>
            </div>
          </div>

          {/* Create Referral Link */}
          <form
            onSubmit={(e) => void handleCreateLink(e)}
            className="surface rounded-2xl p-5 space-y-4"
          >
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Link2 className="h-5 w-5 text-primary" />
              Generate Event Referral Link
            </h2>

            {events.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No published events available right now.{" "}
                <button
                  type="button"
                  onClick={() => navigate({ to: "/tickets" as any })}
                  className="underline text-primary"
                >
                  Browse Events
                </button>
              </p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold">Event</label>
                  <select
                    value={selectedEventId}
                    onChange={(e) => setSelectedEventId(e.target.value)}
                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                  >
                    {events.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold">
                    Custom Code (Optional)
                  </label>
                  <input
                    type="text"
                    value={customCode}
                    onChange={(e) => setCustomCode(e.target.value)}
                    placeholder="Auto-generated if blank"
                    className="w-full rounded-xl border border-border bg-background px-3 py-2 font-mono text-sm uppercase"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold">
                    Commission Rate (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="50"
                    step="0.5"
                    value={ratePct}
                    onChange={(e) => setRatePct(e.target.value)}
                    className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={creatingLink || events.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
            >
              {creatingLink ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              Create Referral Link
            </button>
          </form>

          {/* Active Links */}
          <div className="surface rounded-2xl p-5 space-y-3">
            <h2 className="flex items-center gap-2 text-base font-bold">
              <TrendingUp className="h-5 w-5 text-primary" />
              Your Referral Links ({links.length})
            </h2>

            {links.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No referral links created yet.
              </p>
            ) : (
              <div className="space-y-2.5">
                {links.map((lnk) => (
                  <div
                    key={lnk.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/60 p-3.5"
                  >
                    <div>
                      <p className="text-sm font-bold">{lnk.event_title}</p>
                      <p className="text-xs text-muted-foreground">
                        Code: <span className="font-mono font-semibold text-foreground">{lnk.code}</span> ·{" "}
                        {lnk.commission_rate_pct}% commission ·{" "}
                        {lnk.is_active ? "Active" : "Inactive"}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => void copyReferralShare(lnk)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-secondary px-3.5 py-2 text-xs font-semibold hover:border-primary"
                    >
                      {copiedId === lnk.id ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-primary" />
                      )}
                      {copiedId === lnk.id ? "Copied" : "Copy Link"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Commission Ledger */}
          <div className="surface rounded-2xl p-5 space-y-3">
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Coins className="h-5 w-5 text-primary" />
              Commission History ({commissions.length})
            </h2>

            {commissions.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Attributed ticket sales and commissions will appear here once buyers check out with your code.
              </p>
            ) : (
              <div className="space-y-2">
                {commissions.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between border-b border-border/40 py-2 text-xs"
                  >
                    <div>
                      <p className="font-semibold">{c.event_title}</p>
                      <p className="text-muted-foreground">
                        {new Date(c.created_at).toLocaleDateString("en-NG")}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-bold text-foreground">
                        {formatNaira(c.amount_ngn)}
                      </p>
                      <p className="text-[11px] uppercase font-semibold text-primary">
                        {c.status.replace("_", " ")}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
