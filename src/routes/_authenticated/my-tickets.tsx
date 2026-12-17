// src/routes/_authenticated/my-tickets.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Ticket,
  Calendar,
  MapPin,
  QrCode,
  Send,
  ShieldCheck,
  Loader2,
  X,
  Eye,
  CheckCircle2,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/_authenticated/my-tickets")({
  head: () => ({ meta: [{ title: "My Tickets — VevuPay" }] }),
  component: MyTicketsPage,
});

interface WalletTicket {
  id: string;
  event_id: string;
  purchaser_id: string;
  holder_user_id: string;
  attendee_name: string;
  category_seq_display: string;
  unique_ticket_number: string;
  purchase_price_ngn: number;
  purchased_at: string;
  status: "valid" | "used" | "expired" | "cancelled" | "refunded" | "transferred";
  seat_label: string | null;
  category_name: string;
  event_title: string;
  event_slug: string;
  event_starts_at: string;
  event_ends_at: string;
  event_venue: string | null;
  event_status: string;
  transfers_enabled: boolean;
}

interface RevealedCredential {
  qr_credential: string;
  verification_code: string;
  credential_version: number;
}

type TicketGroupKey = "active" | "upcoming" | "past" | "cancelled_refunded";

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "TBA";
  return new Intl.DateTimeFormat("en-NG", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d);
}

function classifyTicket(t: WalletTicket, nowMs: number): TicketGroupKey {
  if (t.status === "cancelled" || t.status === "refunded" || t.event_status === "cancelled") {
    return "cancelled_refunded";
  }
  const startMs = new Date(t.event_starts_at).getTime();
  const endMs = new Date(t.event_ends_at).getTime();

  if (t.event_status === "completed" || t.event_status === "past" || (!Number.isNaN(endMs) && nowMs > endMs)) {
    return "past";
  }
  if (t.event_status === "active" || (!Number.isNaN(startMs) && !Number.isNaN(endMs) && nowMs >= startMs && nowMs <= endMs)) {
    return "active";
  }
  return "upcoming";
}

function MyTicketsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [tickets, setTickets] = useState<WalletTicket[]>([]);
  const [activeTab, setActiveTab] = useState<TicketGroupKey>("upcoming");

  // Reveal modal state
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [revealedTicket, setRevealedTicket] = useState<WalletTicket | null>(null);
  const [revealedCredential, setRevealedCredential] = useState<RevealedCredential | null>(null);

  // Transfer modal state
  const [transferTarget, setTransferTarget] = useState<WalletTicket | null>(null);
  const [recipientEmail, setRecipientEmail] = useState("");
  const [newAttendeeName, setNewAttendeeName] = useState("");
  const [transferring, setTransferring] = useState(false);

  const loadTickets = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const { data, error } = await supabase
        .from("tickets")
        .select(
          `
          id,
          event_id,
          purchaser_id,
          holder_user_id,
          attendee_name,
          category_seq_display,
          unique_ticket_number,
          purchase_price_ngn,
          purchased_at,
          status,
          ticket_types ( name ),
          seats ( seat_label ),
          events (
            title,
            slug,
            starts_at,
            ends_at,
            venue_name,
            format,
            status,
            transfers_enabled
          )
        `,
        )
        .eq("holder_user_id", user.id)
        .order("purchased_at", { ascending: false });

      if (error) throw error;

      const mapped: WalletTicket[] = (data ?? []).map((row: any) => {
        const ev = Array.isArray(row.events) ? row.events[0] : row.events;
        const tt = Array.isArray(row.ticket_types) ? row.ticket_types[0] : row.ticket_types;
        const seat = Array.isArray(row.seats) ? row.seats[0] : row.seats;

        return {
          id: row.id,
          event_id: row.event_id,
          purchaser_id: row.purchaser_id,
          holder_user_id: row.holder_user_id,
          attendee_name: row.attendee_name,
          category_seq_display: row.category_seq_display,
          unique_ticket_number: row.unique_ticket_number,
          purchase_price_ngn: Number(row.purchase_price_ngn || 0),
          purchased_at: row.purchased_at,
          status: row.status,
          seat_label: seat?.seat_label ?? null,
          category_name: tt?.name || "Ticket",
          event_title: ev?.title || "Event",
          event_slug: ev?.slug || "",
          event_starts_at: ev?.starts_at || row.purchased_at,
          event_ends_at: ev?.ends_at || row.purchased_at,
          event_venue:
            ev?.format === "virtual" ? "Online / Virtual Event" : ev?.venue_name || "Venue TBA",
          event_status: ev?.status || "published",
          transfers_enabled: Boolean(ev?.transfers_enabled),
        };
      });

      setTickets(mapped);
    } catch (err: any) {
      toast.error(err?.message || "Failed to load your tickets");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  const grouped = useMemo(() => {
    const nowMs = Date.now();
    const buckets: Record<TicketGroupKey, WalletTicket[]> = {
      active: [],
      upcoming: [],
      past: [],
      cancelled_refunded: [],
    };
    for (const t of tickets) {
      buckets[classifyTicket(t, nowMs)].push(t);
    }
    return buckets;
  }, [tickets]);

  const handleRevealTicket = async (ticket: WalletTicket) => {
    if (ticket.status !== "valid") {
      toast.error(`This ticket is ${ticket.status} and cannot be revealed.`);
      return;
    }

    setRevealingId(ticket.id);
    try {
      const { data, error } = await supabase.functions.invoke(
        "reveal-ticket-credential",
        {
          body: { ticket_id: ticket.id },
        },
      );

      if (error || !data?.success) {
        throw new Error(data?.error || error?.message || "Could not reveal ticket");
      }

      setRevealedTicket(ticket);
      setRevealedCredential({
        qr_credential: data.qr_credential,
        verification_code: data.verification_code,
        credential_version: Number(data.credential_version || 1),
      });
    } catch (err: any) {
      toast.error(err?.message || "Failed to reveal ticket credential");
    } finally {
      setRevealingId(null);
    }
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferTarget) return;

    const cleanEmail = recipientEmail.trim().toLowerCase();
    if (!cleanEmail) {
      toast.error("Enter the recipient's VevuPay email address.");
      return;
    }

    setTransferring(true);
    try {
      const { data, error } = await supabase.functions.invoke("transfer-ticket", {
        body: {
          ticket_id: transferTarget.id,
          recipient_email: cleanEmail,
          new_attendee_name: newAttendeeName.trim() || undefined,
        },
      });

      if (error || !data?.success) {
        throw new Error(data?.error || error?.message || "Transfer failed");
      }

      toast.success("Ticket transferred. Previous QR code is now invalid.");
      setTransferTarget(null);
      setRecipientEmail("");
      setNewAttendeeName("");
      await loadTickets();
    } catch (err: any) {
      toast.error(err?.message || "Could not transfer ticket");
    } finally {
      setTransferring(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const currentList = grouped[activeTab];

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Ticket className="h-6 w-6 text-primary" />
            My Tickets
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Reveal your QR code only at the entrance. Only your account can unlock credentials.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate({ to: "/verify-tickets" as any })}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-semibold text-foreground hover:border-primary transition"
          >
            <ShieldCheck className="h-4 w-4 text-primary" />
            Verify Ticket
          </button>
          <button
            type="button"
            onClick={() => navigate({ to: "/tickets" as any })}
            className="rounded-xl bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground hover:opacity-95 transition"
          >
            Browse Events
          </button>
        </div>
      </div>

      {/* Group Tabs */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {(
          [
            { key: "upcoming", label: "Upcoming" },
            { key: "active", label: "Active" },
            { key: "past", label: "Past" },
            { key: "cancelled_refunded", label: "Cancelled / Refunded" },
          ] as const
        ).map((tab) => {
          const count = grouped[tab.key].length;
          const selected = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                selected
                  ? "bg-primary text-primary-foreground"
                  : "border border-border bg-card text-muted-foreground hover:text-foreground"
              }`}
            >
              <span>{tab.label}</span>
              <span className="rounded-full bg-black/20 px-1.5 py-0.2 text-[10px]">
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Ticket List */}
      {currentList.length === 0 ? (
        <div className="surface rounded-2xl p-8 text-center">
          <Ticket className="mx-auto mb-2 h-8 w-8 text-muted-foreground" />
          <p className="text-sm font-semibold">No tickets in this group</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Purchased tickets appear here grouped by event timing and status.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {currentList.map((ticket) => (
            <div key={ticket.id} className="surface rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <button
                    type="button"
                    onClick={() =>
                      ticket.event_slug &&
                      navigate({
                        to: "/event/$slug",
                        params: { slug: ticket.event_slug },
                      })
                    }
                    className="text-left text-base font-bold text-foreground hover:text-primary transition"
                  >
                    {ticket.event_title}
                  </button>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {ticket.category_name} · Seq #{ticket.category_seq_display}
                    {ticket.seat_label ? ` · Seat ${ticket.seat_label}` : ""}
                  </p>
                </div>

                <span className="rounded-full border border-border bg-secondary/50 px-3 py-1 text-[11px] font-semibold uppercase">
                  {ticket.status}
                </span>
              </div>

              <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
                <p className="flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5 text-primary" />
                  {formatDateTime(ticket.event_starts_at)}
                </p>
                <p className="flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-primary" />
                  <span className="truncate">{ticket.event_venue}</span>
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-secondary/20 px-3.5 py-2.5 text-xs">
                <div>
                  <span className="text-muted-foreground">Attendee: </span>
                  <strong className="text-foreground">{ticket.attendee_name}</strong>
                </div>
                <div className="font-mono text-[11px] text-muted-foreground">
                  {ticket.unique_ticket_number}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                {ticket.status === "valid" && (
                  <button
                    type="button"
                    disabled={revealingId === ticket.id}
                    onClick={() => void handleRevealTicket(ticket)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-brand-gradient px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:opacity-95 disabled:opacity-50"
                  >
                    {revealingId === ticket.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                    Reveal Ticket
                  </button>
                )}

                {ticket.status === "valid" && ticket.transfers_enabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setTransferTarget(ticket);
                      setRecipientEmail("");
                      setNewAttendeeName(ticket.attendee_name);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-semibold text-foreground hover:border-primary transition"
                  >
                    <Send className="h-3.5 w-3.5 text-primary" />
                    Transfer Ticket
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Reveal Credential Modal */}
      {revealedTicket && revealedCredential && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => {
            setRevealedTicket(null);
            setRevealedCredential(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <QrCode className="h-5 w-5 text-primary" />
                <h2 className="text-base font-bold">Ticket Pass</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRevealedTicket(null);
                  setRevealedCredential(null);
                }}
                className="rounded-full p-1.5 hover:bg-secondary"
              >
                <X className="h-4 w-4 text-muted-foreground" />
              </button>
            </div>

            <div className="space-y-1 text-center">
              <p className="text-sm font-bold">{revealedTicket.event_title}</p>
              <p className="text-xs text-muted-foreground">
                Attendee: <strong className="text-foreground">{revealedTicket.attendee_name}</strong> ·{" "}
                {revealedTicket.category_name} #{revealedTicket.category_seq_display}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-secondary/40 p-4 text-center space-y-2">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Manual Verification Code
              </p>
              <p className="font-mono text-lg font-bold tracking-widest text-primary">
                {revealedCredential.verification_code}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-background p-3 space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground">
                QR Credential Payload (v{revealedCredential.credential_version})
              </p>
              <p className="font-mono text-xs break-all text-foreground">
                {revealedCredential.qr_credential}
              </p>
            </div>

            <p className="text-[11px] text-muted-foreground text-center">
              Keep this pass private until gate verification. If transferred, old credentials become invalid.
            </p>
          </div>
        </div>
      )}

      {/* Transfer Ticket Modal */}
      {transferTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => !transferring && setTransferTarget(null)}
        >
          <form
            onSubmit={(e) => void handleTransferSubmit(e)}
            className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h2 className="text-base font-bold">Transfer Ticket</h2>
              <button
                type="button"
                disabled={transferring}
                onClick={() => setTransferTarget(null)}
                className="rounded-full p-1.5 hover:bg-secondary"
              >
                <X className="h-4 w-4 text-muted-foreground" />
              </button>
            </div>

            <p className="text-xs text-muted-foreground">
              Transferring <strong className="text-foreground">{transferTarget.event_title}</strong> (
              {transferTarget.unique_ticket_number}). This invalidates your current QR code and issues a new one to the recipient.
            </p>

            <div>
              <label className="mb-1 block text-xs font-medium">
                Recipient VevuPay Email
              </label>
              <input
                type="email"
                required
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                placeholder="recipient@example.com"
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium">
                Attendee Name on Ticket
              </label>
              <input
                type="text"
                value={newAttendeeName}
                onChange={(e) => setNewAttendeeName(e.target.value)}
                placeholder="Attendee full name"
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
              />
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                disabled={transferring}
                onClick={() => setTransferTarget(null)}
                className="flex-1 rounded-xl border border-border bg-secondary py-2.5 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={transferring}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary py-2.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
              >
                {transferring ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                Confirm Transfer
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
