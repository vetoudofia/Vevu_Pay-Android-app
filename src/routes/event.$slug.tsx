// src/routes/event.$slug.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeft,
  Calendar,
  MapPin,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  Ticket,
  Lock,
  Minus,
  Plus,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";
import {
  loadTicketingCheckoutDraft,
  saveTicketingCheckoutDraft,
  clearTicketingCheckoutDraft,
} from "@/lib/ticketing-checkout-draft";

export const Route = createFileRoute("/event/$slug")({
  head: () => ({
    meta: [{ title: "Event Details — VevuPay" }],
  }),
  component: PublicEventPage,
});

interface TicketTypeRow {
  id: string;
  name: string;
  description: string | null;
  price_ngn: number;
  total_inventory: number;
  sold_count: number;
  per_customer_limit: number;
  sales_opens_at: string | null;
  sales_closes_at: string | null;
  colour_hex: string;
  benefits: string | null;
  restrictions: string | null;
}

function formatNaira(amount: number): string {
  if (amount <= 0) return "Free";
  return `₦${Number(amount).toLocaleString("en-NG", {
    maximumFractionDigits: 2,
  })}`;
}

function PublicEventPage() {
  const { slug } = Route.useParams();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [event, setEvent] = useState<any>(null);
  const [ticketTypes, setTicketTypes] = useState<TicketTypeRow[]>([]);
  const [hasValidTicket, setHasValidTicket] = useState(false);

  const [selectedTypeId, setSelectedTypeId] = useState<string>("");
  const [quantity, setQuantity] = useState<number>(1);
  const [attendeeNames, setAttendeeNames] = useState<string[]>([""]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;

    const loadEvent = async () => {
      setLoading(true);
      try {
        const { data: ev, error } = await supabase
          .from("events")
          .select(
            `
            *,
            ticketing_organisers ( display_name, status )
          `,
          )
          .eq("slug", slug)
          .maybeSingle();

        if (error) throw error;
        if (!ev) {
          if (active) setEvent(null);
          return;
        }

        const { data: tts } = await supabase
          .from("ticket_types")
          .select("*")
          .eq("event_id", ev.id)
          .eq("is_active", true)
          .order("sort_order", { ascending: true });

        if (active) {
          setEvent(ev);
          setTicketTypes((tts ?? []) as TicketTypeRow[]);

          // Restore any pre-auth checkout draft for this event
          const draft = loadTicketingCheckoutDraft(ev.id);
          if (draft) {
            setSelectedTypeId(draft.ticketTypeId);
            setQuantity(draft.quantity);
            setAttendeeNames(
              draft.attendees.map((a) => a.attendeeName || ""),
            );
          } else if (tts && tts.length > 0) {
            setSelectedTypeId(tts[0].id);
            setQuantity(1);
            setAttendeeNames([""]);
          }
        }

        // Check if current signed-in user owns a valid/used ticket to unlock virtual access
        if (user) {
          const { count } = await supabase
            .from("tickets")
            .select("id", { count: "exact", head: true })
            .eq("event_id", ev.id)
            .eq("holder_user_id", user.id)
            .in("status", ["valid", "used"]);

          if (active) setHasValidTicket((count ?? 0) > 0);
        } else if (active) {
          setHasValidTicket(false);
        }
      } catch (err: any) {
        toast.error(err?.message || "Failed to load event");
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadEvent();
    return () => {
      active = false;
    };
  }, [slug, user]);

  // Keep attendeeNames array length synchronized with quantity
  useEffect(() => {
    setAttendeeNames((prev) => {
      if (prev.length === quantity) return prev;
      if (prev.length < quantity) {
        return [...prev, ...Array(quantity - prev.length).fill("")];
      }
      return prev.slice(0, quantity);
    });
  }, [quantity]);

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!event) {
    return (
      <div className="mx-auto max-w-xl px-4 py-12 text-center space-y-4">
        <Ticket className="mx-auto h-10 w-10 text-muted-foreground" />
        <h1 className="text-xl font-bold">Event not found</h1>
        <button
          type="button"
          onClick={() => navigate({ to: "/tickets" as any })}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
        >
          Back to Events
        </button>
      </div>
    );
  }

  const org = Array.isArray(event.ticketing_organisers)
    ? event.ticketing_organisers[0]
    : event.ticketing_organisers;

  const selectedType =
    ticketTypes.find((t) => t.id === selectedTypeId) ?? null;

  const remaining = selectedType
    ? Math.max(0, selectedType.total_inventory - selectedType.sold_count)
    : 0;

  const maxAllowed = selectedType
    ? Math.min(remaining, selectedType.per_customer_limit)
    : 1;

  const totalAmount = selectedType
    ? Number(selectedType.price_ngn) * quantity
    : 0;

  const handleCheckout = async () => {
    if (!selectedType) {
      toast.error("Select a ticket category first.");
      return;
    }

    // Require distinct explicit attendee names (never auto-fill purchaser profile)
    const trimmedNames = attendeeNames.map((n) => n.trim());
    const missingIdx = trimmedNames.findIndex((n) => !n);
    if (missingIdx !== -1) {
      toast.error(`Please enter the attendee name for Ticket #${missingIdx + 1}.`);
      return;
    }

    // Preserve checkout draft across auth if user is not signed in
    if (!user) {
      saveTicketingCheckoutDraft({
        eventSlug: event.slug,
        eventId: event.id,
        ticketTypeId: selectedType.id,
        quantity,
        attendees: trimmedNames.map((name) => ({ attendeeName: name })),
      });
      toast.info("Please sign in to complete your ticket purchase.");
      navigate({ to: "/auth" });
      return;
    }

    setSubmitting(true);
    try {
      const attendeesPayload = trimmedNames.map((name) => ({
        attendee_name: name,
      }));

      const { data: reservationRows, error: resErr } = await supabase.rpc(
        "reserve_ticket_inventory",
        {
          p_ticket_type_id: selectedType.id,
          p_quantity: quantity,
          p_attendees: attendeesPayload,
          p_ttl_seconds: 600,
        },
      );

      if (resErr || !reservationRows || reservationRows.length === 0) {
        throw new Error(resErr?.message || "Could not reserve tickets.");
      }

      const reservationId = reservationRows[0].reservation_id;

      // Free ticket orders confirm immediately; paid orders proceed to Paystack checkout
      if (totalAmount === 0) {
        const { data: confirmData, error: confirmErr } =
          await supabase.functions.invoke("confirm-ticket-order", {
            body: {
              reservation_id: reservationId,
              attendees: attendeesPayload,
            },
          });

        if (confirmErr || !confirmData?.success) {
          throw new Error(confirmData?.error || confirmErr?.message || "Order confirmation failed");
        }

        clearTicketingCheckoutDraft();
        toast.success("Tickets issued! Check My Tickets.");
        navigate({ to: "/my-tickets" as any });
        return;
      }

      toast.info(
        `Tickets reserved for 10 minutes. Complete Paystack payment of ${formatNaira(totalAmount)} to issue your tickets.`,
      );
    } catch (err: any) {
      toast.error(err?.message || "Checkout failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 space-y-6">
      <button
        type="button"
        onClick={() => navigate({ to: "/tickets" as any })}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Events
      </button>

      {/* Cover Image & Header */}
      <div className="surface overflow-hidden rounded-2xl">
        <div className="relative h-56 w-full bg-secondary sm:h-72">
          {event.cover_image_url ? (
            <img
              src={event.cover_image_url}
              alt={event.title}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-muted-foreground">
              <Ticket className="h-12 w-12" />
            </div>
          )}
        </div>

        <div className="p-5 space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-3 py-1 font-semibold text-primary">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {org?.display_name || "Organiser"}
              {org?.status === "approved" ? " (Verified)" : ""}
            </span>
          </div>

          <h1 className="text-2xl font-bold">{event.title}</h1>

          <div className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
            <p className="flex items-center gap-2">
              <Calendar className="h-4 w-4 text-primary" />
              {new Intl.DateTimeFormat("en-NG", {
                dateStyle: "full",
                timeStyle: "short",
              }).format(new Date(event.starts_at))}
            </p>
            <p className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-primary" />
              {event.format === "virtual"
                ? "Online / Virtual Event"
                : event.venue_name || event.venue_address || "Venue TBA"}
            </p>
          </div>
        </div>
      </div>

      {/* Private Virtual Access Details */}
      {(event.format === "virtual" || event.format === "hybrid") && (
        <div className="surface rounded-2xl p-4">
          <h2 className="flex items-center gap-2 text-sm font-bold">
            <Lock className="h-4 w-4 text-primary" />
            Virtual Event Access
          </h2>
          {hasValidTicket && event.virtual_access_details ? (
            <p className="mt-2 rounded-xl bg-secondary/40 p-3 text-sm text-foreground break-words">
              {event.virtual_access_details}
            </p>
          ) : (
            <p className="mt-1.5 text-xs text-muted-foreground">
              Virtual access link and instructions remain private until you purchase a ticket for this event.
            </p>
          )}
        </div>
      )}

      {/* Description & Policies */}
      <div className="surface rounded-2xl p-5 space-y-4">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-muted-foreground">
            About This Event
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-foreground whitespace-pre-line">
            {event.description}
          </p>
        </div>

        <div className="grid gap-4 border-t border-border/50 pt-4 text-xs sm:grid-cols-2">
          <div>
            <p className="font-bold text-foreground">Refund Policy</p>
            <p className="mt-1 text-muted-foreground">{event.refund_policy}</p>
          </div>
          <div>
            <p className="font-bold text-foreground">Cancellation Policy</p>
            <p className="mt-1 text-muted-foreground">
              {event.cancellation_policy}
            </p>
          </div>
        </div>
      </div>

      {/* Ticket Selection & Per-Attendee Naming */}
      <div className="surface rounded-2xl p-5 space-y-5">
        <h2 className="flex items-center gap-2 text-base font-bold">
          <Ticket className="h-5 w-5 text-primary" />
          Select Tickets
        </h2>

        {ticketTypes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No ticket categories are currently on sale.
          </p>
        ) : (
          <>
            <div className="space-y-2.5">
              {ticketTypes.map((tt) => {
                const avail = Math.max(0, tt.total_inventory - tt.sold_count);
                const isSelected = tt.id === selectedTypeId;
                return (
                  <button
                    key={tt.id}
                    type="button"
                    disabled={avail === 0}
                    onClick={() => {
                      setSelectedTypeId(tt.id);
                      setQuantity(1);
                    }}
                    className={`w-full rounded-xl border p-4 text-left transition ${
                      isSelected
                        ? "border-primary bg-primary/10"
                        : "border-border bg-card hover:border-primary/50"
                    } ${avail === 0 ? "opacity-50 cursor-not-allowed" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="font-bold text-foreground">{tt.name}</p>
                        {tt.description && (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {tt.description}
                          </p>
                        )}
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-bold text-primary">
                          {formatNaira(Number(tt.price_ngn))}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {avail === 0 ? "Sold out" : `${avail} left`}
                        </p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {selectedType && remaining > 0 && (
              <>
                {/* Quantity Picker */}
                <div className="flex items-center justify-between rounded-xl border border-border bg-secondary/30 p-3.5">
                  <div>
                    <p className="text-sm font-semibold">Quantity</p>
                    <p className="text-[11px] text-muted-foreground">
                      Max {selectedType.per_customer_limit} per customer
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                      className="rounded-lg border border-border bg-card p-1.5 hover:bg-secondary"
                    >
                      <Minus className="h-4 w-4" />
                    </button>
                    <span className="w-6 text-center text-sm font-bold">
                      {quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setQuantity((q) => Math.min(maxAllowed, q + 1))
                      }
                      className="rounded-lg border border-border bg-card p-1.5 hover:bg-secondary"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Per-Ticket Attendee Names */}
                <div className="space-y-3">
                  <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Attendee Name(s) Required
                  </p>
                  {attendeeNames.map((name, idx) => (
                    <div key={idx}>
                      <label className="mb-1 block text-xs font-medium text-muted-foreground">
                        Ticket #{idx + 1} Attendee Full Name
                      </label>
                      <input
                        type="text"
                        value={name}
                        onChange={(e) => {
                          const next = [...attendeeNames];
                          next[idx] = e.target.value;
                          setAttendeeNames(next);
                        }}
                        placeholder={`Enter full name for attendee ${idx + 1}`}
                        className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm text-foreground focus:border-primary focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between border-t border-border/50 pt-4">
                  <div>
                    <p className="text-xs text-muted-foreground">Total</p>
                    <p className="text-xl font-bold text-foreground">
                      {formatNaira(totalAmount)}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleCheckout}
                    className="inline-flex items-center gap-2 rounded-xl bg-brand-gradient px-6 py-3 text-sm font-semibold text-primary-foreground shadow-lg transition hover:opacity-95 disabled:opacity-50"
                  >
                    {submitting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-4 w-4" />
                    )}
                    {user ? "Reserve & Continue" : "Sign in to Buy"}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
