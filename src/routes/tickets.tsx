// src/routes/tickets.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  Calendar,
  MapPin,
  Ticket,
  Search,
  Sparkles,
  Loader2,
  Building2,
  Clock,
  AlertTriangle,
  Ban,
  ChevronRight,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/tickets")({
  head: () => ({
    meta: [{ title: "Events & Tickets — VevuPay" }],
  }),
  component: TicketsMarketplacePage,
});

const EVENT_CATEGORIES = [
  { key: "all", label: "All Events" },
  { key: "concerts_parties", label: "Concerts & Parties" },
  { key: "campus_events", label: "Campus Events" },
  { key: "conferences_workshops", label: "Conferences & Workshops" },
  { key: "sports", label: "Sports" },
  { key: "comedy_entertainment", label: "Comedy & Entertainment" },
  { key: "church_religious", label: "Church & Religious" },
  { key: "online_virtual", label: "Online & Virtual" },
] as const;

interface MarketplaceEvent {
  id: string;
  slug: string;
  title: string;
  category: string;
  format: "venue" | "virtual" | "hybrid";
  venue_name: string | null;
  cover_image_url: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  organiser_name: string;
  organiser_verified: boolean;
  confirmed_sold_count: number;
  lowest_price_ngn: number | null;
}

interface OrganiserStatusState {
  kind:
    | "guest"
    | "none"
    | "pending"
    | "info_requested"
    | "approved"
    | "rejected"
    | "suspended"
    | "revoked";
  reapplicationAllowed?: boolean;
  notes?: string | null;
}

function formatNaira(amount: number): string {
  if (amount <= 0) return "Free";
  return `₦${Number(amount).toLocaleString("en-NG", {
    maximumFractionDigits: 0,
  })}`;
}

function formatEventDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "TBA";
  return new Intl.DateTimeFormat("en-NG", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

function TicketsMarketplacePage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [events, setEvents] = useState<MarketplaceEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [organiserStatus, setOrganiserStatus] = useState<OrganiserStatusState>({
    kind: "guest",
  });

  useEffect(() => {
    let active = true;

    const loadMarketplace = async () => {
      setLoading(true);
      try {
        const { data: evRows, error: evError } = await supabase
          .from("events")
          .select(
            `
            id,
            slug,
            title,
            category,
            format,
            venue_name,
            cover_image_url,
            starts_at,
            ends_at,
            status,
            ticketing_organisers ( display_name, status ),
            ticket_types ( price_ngn, sold_count, is_active )
          `,
          )
          .in("status", ["published", "active", "rescheduled"])
          .eq("moderation_status", "clean");

        if (evError) throw evError;

        const mapped: MarketplaceEvent[] = (evRows ?? []).map((row: any) => {
          const org = Array.isArray(row.ticketing_organisers)
            ? row.ticketing_organisers[0]
            : row.ticketing_organisers;

          const tts = Array.isArray(row.ticket_types) ? row.ticket_types : [];
          const activeTts = tts.filter((t: any) => t.is_active !== false);

          const confirmedSold = activeTts.reduce(
            (sum: number, t: any) => sum + Number(t.sold_count || 0),
            0,
          );

          const lowestPrice =
            activeTts.length > 0
              ? Math.min(...activeTts.map((t: any) => Number(t.price_ngn || 0)))
              : null;

          return {
            id: row.id,
            slug: row.slug,
            title: row.title,
            category: row.category,
            format: row.format,
            venue_name: row.venue_name,
            cover_image_url: row.cover_image_url,
            starts_at: row.starts_at,
            ends_at: row.ends_at,
            status: row.status,
            organiser_name: org?.display_name || "Event Organiser",
            organiser_verified: org?.status === "approved",
            confirmed_sold_count: confirmedSold,
            lowest_price_ngn: lowestPrice,
          };
        });

        // Sort strictly by successfully purchased & issued tickets descending
        mapped.sort((a, b) => b.confirmed_sold_count - a.confirmed_sold_count);

        if (active) setEvents(mapped);
      } catch (err) {
        console.error("Failed to load marketplace events:", err);
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadMarketplace();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;

    const loadOrganiserStatus = async () => {
      if (!user) {
        setOrganiserStatus({ kind: "guest" });
        return;
      }

      const [{ data: org }, { data: app }] = await Promise.all([
        supabase
          .from("ticketing_organisers")
          .select("status, suspension_reason")
          .eq("user_id", user.id)
          .maybeSingle(),
        supabase
          .from("organiser_applications")
          .select("status, reapplication_allowed, admin_notes")
          .eq("applicant_id", user.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      if (!active) return;

      if (org) {
        if (org.status === "approved") {
          setOrganiserStatus({ kind: "approved" });
          return;
        }
        if (org.status === "suspended") {
          setOrganiserStatus({
            kind: "suspended",
            notes: org.suspension_reason,
          });
          return;
        }
        if (org.status === "revoked") {
          setOrganiserStatus({ kind: "revoked" });
          return;
        }
      }

      if (app) {
        if (app.status === "pending") {
          setOrganiserStatus({ kind: "pending" });
          return;
        }
        if (app.status === "info_requested") {
          setOrganiserStatus({
            kind: "info_requested",
            notes: app.admin_notes,
          });
          return;
        }
        if (app.status === "rejected") {
          setOrganiserStatus({
            kind: "rejected",
            reapplicationAllowed: app.reapplication_allowed !== false,
            notes: app.admin_notes,
          });
          return;
        }
      }

      setOrganiserStatus({ kind: "none" });
    };

    void loadOrganiserStatus();
    return () => {
      active = false;
    };
  }, [user]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      const catMatch =
        selectedCategory === "all" || ev.category === selectedCategory;
      const searchMatch =
        !q ||
        ev.title.toLowerCase().includes(q) ||
        ev.organiser_name.toLowerCase().includes(q) ||
        (ev.venue_name ?? "").toLowerCase().includes(q);
      return catMatch && searchMatch;
    });
  }, [events, selectedCategory, searchQuery]);

  // Discovery strip shows 3 to 9 events when >= 3 exist, else all available
  const discoveryEvents = useMemo(() => {
    if (events.length < 3) return events;
    return events.slice(0, Math.min(9, events.length));
  }, [events]);

  const handleOrganiserClick = () => {
    if (!user) {
      navigate({ to: "/auth" });
      return;
    }
    if (organiserStatus.kind === "approved") {
      navigate({ to: "/organiser" as any });
      return;
    }
    navigate({ to: "/organiser/apply" as any });
  };

  const renderOrganiserBadge = () => {
    switch (organiserStatus.kind) {
      case "approved":
        return (
          <button
            type="button"
            onClick={handleOrganiserClick}
            className="inline-flex items-center gap-1.5 rounded-full bg-brand-gradient px-3.5 py-2 text-xs font-semibold text-primary-foreground shadow-sm transition hover:opacity-95"
          >
            <Building2 className="h-3.5 w-3.5" />
            Organiser Dashboard
          </button>
        );
      case "pending":
        return (
          <button
            type="button"
            onClick={handleOrganiserClick}
            className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-400"
          >
            <Clock className="h-3.5 w-3.5" />
            Application Pending
          </button>
        );
      case "info_requested":
        return (
          <button
            type="button"
            onClick={handleOrganiserClick}
            className="inline-flex items-center gap-1.5 rounded-full border border-blue-500/40 bg-blue-500/10 px-3.5 py-2 text-xs font-semibold text-blue-400"
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            Info Requested
          </button>
        );
      case "rejected":
        return (
          <button
            type="button"
            onClick={handleOrganiserClick}
            className="inline-flex items-center gap-1.5 rounded-full border border-destructive/40 bg-destructive/10 px-3.5 py-2 text-xs font-semibold text-destructive"
          >
            <Ban className="h-3.5 w-3.5" />
            {organiserStatus.reapplicationAllowed
              ? "Rejected · Reapply"
              : "Application Rejected"}
          </button>
        );
      case "suspended":
      case "revoked":
        return (
          <button
            type="button"
            onClick={handleOrganiserClick}
            className="inline-flex items-center gap-1.5 rounded-full border border-destructive/40 bg-destructive/10 px-3.5 py-2 text-xs font-semibold text-destructive"
          >
            <Ban className="h-3.5 w-3.5" />
            Organiser {organiserStatus.kind === "suspended" ? "Suspended" : "Revoked"}
          </button>
        );
      default:
        return (
          <button
            type="button"
            onClick={handleOrganiserClick}
            className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary transition hover:bg-primary/20"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Become an Organiser
          </button>
        );
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 space-y-6">
      {/* Header & Organiser Action */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Ticket className="h-6 w-6 text-primary" />
            Events & Tickets
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Discover verified events and book tickets securely on VevuPay.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {user && (
            <button
              type="button"
              onClick={() => navigate({ to: "/my-tickets" as any })}
              className="rounded-full border border-border bg-card px-3.5 py-2 text-xs font-semibold text-foreground hover:bg-secondary transition"
            >
              My Tickets
            </button>
          )}
          {renderOrganiserBadge()}
        </div>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search events, venues, or organisers..."
          className="w-full rounded-xl border border-border bg-card py-2.5 pl-10 pr-4 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
        />
      </div>

      {/* Swipeable Discovery Strip (3–9 events when >= 3 available) */}
      {!loading && discoveryEvents.length > 0 && selectedCategory === "all" && !searchQuery && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wider text-muted-foreground">
              Trending Events
            </h2>
            <span className="text-[11px] text-muted-foreground">
              Swipe to explore
            </span>
          </div>

          <div className="flex gap-3 overflow-x-auto pb-2 snap-x snap-mandatory">
            {discoveryEvents.map((ev) => (
              <button
                key={ev.id}
                type="button"
                onClick={() =>
                  navigate({
                    to: "/event/$slug",
                    params: { slug: ev.slug },
                  })
                }
                className="surface group min-w-[260px] max-w-[280px] shrink-0 snap-start overflow-hidden rounded-2xl text-left transition hover:border-primary"
              >
                <div className="relative h-36 w-full overflow-hidden bg-secondary">
                  {ev.cover_image_url ? (
                    <img
                      src={ev.cover_image_url}
                      alt={ev.title}
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                      <Ticket className="h-8 w-8" />
                    </div>
                  )}
                  <span className="absolute right-2 top-2 rounded-full bg-black/70 px-2.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm">
                    {ev.lowest_price_ngn === null
                      ? "TBA"
                      : formatNaira(ev.lowest_price_ngn)}
                  </span>
                </div>

                <div className="p-3.5 space-y-1.5">
                  <p className="truncate text-sm font-bold text-foreground">
                    {ev.title}
                  </p>
                  <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Calendar className="h-3.5 w-3.5 shrink-0 text-primary" />
                    <span className="truncate">{formatEventDate(ev.starts_at)}</span>
                  </p>
                  <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <MapPin className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">
                      {ev.format === "virtual"
                        ? "Online / Virtual Event"
                        : ev.venue_name || "Venue TBA"}
                    </span>
                  </p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 7 Category Filter Pills */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {EVENT_CATEGORIES.map((cat) => {
          const active = selectedCategory === cat.key;
          return (
            <button
              key={cat.key}
              type="button"
              onClick={() => setSelectedCategory(cat.key)}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                active
                  ? "bg-primary text-primary-foreground"
                  : "border border-border bg-card text-muted-foreground hover:text-foreground"
              }`}
            >
              {cat.label}
            </button>
          );
        })}
      </div>

      {/* Event Grid */}
      {loading ? (
        <div className="flex min-h-[220px] items-center justify-center">
          <Loader2 className="h-7 w-7 animate-spin text-primary" />
        </div>
      ) : filteredEvents.length === 0 ? (
        <div className="surface rounded-2xl p-8 text-center">
          <Ticket className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
          <p className="text-sm font-semibold">No events found</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Try another category or check back soon for upcoming events.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredEvents.map((ev) => (
            <button
              key={ev.id}
              type="button"
              onClick={() =>
                navigate({
                  to: "/event/$slug",
                  params: { slug: ev.slug },
                })
              }
              className="surface group flex flex-col overflow-hidden rounded-2xl text-left transition hover:border-primary"
            >
              <div className="relative h-40 w-full overflow-hidden bg-secondary">
                {ev.cover_image_url ? (
                  <img
                    src={ev.cover_image_url}
                    alt={ev.title}
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                    <Ticket className="h-8 w-8" />
                  </div>
                )}
              </div>

              <div className="flex flex-1 flex-col p-4">
                <p className="truncate text-base font-bold text-foreground">
                  {ev.title}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  By {ev.organiser_name}
                  {ev.organiser_verified ? " · Verified" : ""}
                </p>

                <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                  <p className="flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5 text-primary" />
                    {formatEventDate(ev.starts_at)}
                  </p>
                  <p className="flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5" />
                    <span className="truncate">
                      {ev.format === "virtual"
                        ? "Online / Virtual"
                        : ev.venue_name || "Venue TBA"}
                    </span>
                  </p>
                </div>

                <div className="mt-auto flex items-center justify-between border-t border-border/50 pt-3">
                  <span className="text-sm font-bold text-primary">
                    {ev.lowest_price_ngn === null
                      ? "Tickets TBA"
                      : `From ${formatNaira(ev.lowest_price_ngn)}`}
                  </span>
                  <span className="inline-flex items-center gap-0.5 text-xs font-medium text-muted-foreground group-hover:text-foreground">
                    View <ChevronRight className="h-3.5 w-3.5" />
                  </span>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
