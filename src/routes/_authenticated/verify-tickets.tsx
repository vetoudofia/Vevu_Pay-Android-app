// src/routes/_authenticated/verify-tickets.tsx
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  ShieldCheck,
  QrCode,
  KeyRound,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/_authenticated/verify-tickets")({
  head: () => ({ meta: [{ title: "Verify Tickets — VevuPay" }] }),
  component: VerifyTicketsPage,
});

interface AssignedEventOption {
  id: string;
  title: string;
  starts_at: string;
  has_overlap_warning: boolean;
}

function VerifyTicketsPage() {
  const { user } = useAuth();

  const [loadingEvents, setLoadingEvents] = useState(true);
  const [events, setEvents] = useState<AssignedEventOption[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>("");

  const [method, setMethod] = useState<"manual_code" | "qr">("manual_code");
  const [credentialInput, setCredentialInput] = useState("");
  const [gateLabel, setGateLabel] = useState("Main Gate");
  const [verifying, setVerifying] = useState(false);
  const [lastResult, setLastResult] = useState<any>(null);

  useEffect(() => {
    let active = true;

    const loadAuthorisedEvents = async () => {
      if (!user) {
        setLoadingEvents(false);
        return;
      }

      setLoadingEvents(true);
      try {
        const eventMap = new Map<string, { id: string; title: string; starts_at: string }>();

        // 1. Events owned via ticketing_organisers
        const { data: orgs } = await supabase
          .from("ticketing_organisers")
          .select("id")
          .eq("user_id", user.id);

        if (orgs && orgs.length > 0) {
          const orgIds = orgs.map((o) => o.id);
          const { data: orgEvents } = await supabase
            .from("events")
            .select("id, title, starts_at")
            .in("organiser_id", orgIds);

          for (const ev of orgEvents ?? []) {
            eventMap.set(ev.id, ev);
          }
        }

        // 2. Events assigned via event_staff
        const { data: staffRows } = await supabase
          .from("event_staff")
          .select("event_id, organiser_id, role")
          .eq("user_id", user.id)
          .eq("is_active", true);

        for (const s of staffRows ?? []) {
          if (s.event_id) {
            const { data: ev } = await supabase
              .from("events")
              .select("id, title, starts_at")
              .eq("id", s.event_id)
              .maybeSingle();
            if (ev) eventMap.set(ev.id, ev);
          } else if (s.organiser_id) {
            const { data: evs } = await supabase
              .from("events")
              .select("id, title, starts_at")
              .eq("organiser_id", s.organiser_id);
            for (const ev of evs ?? []) {
              eventMap.set(ev.id, ev);
            }
          }
        }

        const list = Array.from(eventMap.values()).sort(
          (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime(),
        );

        // Flag date/time overlap warning without prohibiting assignment
        const withWarnings: AssignedEventOption[] = list.map((ev, idx) => {
          const t = new Date(ev.starts_at).getTime();
          const dayStr = Number.isNaN(t) ? "" : new Date(t).toDateString();
          const overlaps = list.some((other, oIdx) => {
            if (idx === oIdx) return false;
            const ot = new Date(other.starts_at).getTime();
            return !Number.isNaN(ot) && new Date(ot).toDateString() === dayStr;
          });
          return { ...ev, has_overlap_warning: overlaps };
        });

        if (active) {
          setEvents(withWarnings);
          if (withWarnings.length === 1) {
            setSelectedEventId(withWarnings[0].id);
          }
        }
      } catch (err: any) {
        toast.error(err?.message || "Failed to load assigned events");
      } finally {
        if (active) setLoadingEvents(false);
      }
    };

    void loadAuthorisedEvents();
    return () => {
      active = false;
    };
  }, [user]);

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) {
      toast.error("Please select an event before verifying tickets.");
      return;
    }
    if (!credentialInput.trim()) {
      toast.error(
        method === "qr"
          ? "Scan or paste the QR credential payload."
          : "Enter the manual verification code.",
      );
      return;
    }

    setVerifying(true);
    setLastResult(null);
    try {
      const { data, error } = await supabase.rpc("verify_and_admit_ticket", {
        p_event_id: selectedEventId,
        p_credential: credentialInput.trim(),
        p_method: method,
        p_gate_label: gateLabel.trim() || null,
        p_device_info: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 120) : null,
      });

      if (error) throw error;

      setLastResult(data);
      if (data?.result === "valid_admitted") {
        toast.success(`Admitted: ${data.attendee_name || "Ticket verified"}`);
        setCredentialInput("");
      } else {
        toast.warning(`Check result: ${String(data?.result || "invalid")}`);
      }
    } catch (err: any) {
      toast.error(err?.message || "Verification failed");
    } finally {
      setVerifying(false);
    }
  };

  const selectedEventObj = events.find((e) => e.id === selectedEventId) ?? null;

  return (
    <div className="mx-auto max-w-xl px-4 py-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <ShieldCheck className="h-6 w-6 text-primary" />
          Ticket Verification
        </h1>
        <p className="text-xs text-muted-foreground mt-0.5">
          Select your assigned event first, then verify by QR payload or manual ticket code.
        </p>
      </div>

      {loadingEvents ? (
        <div className="flex min-h-[180px] items-center justify-center">
          <Loader2 className="h-7 w-7 animate-spin text-primary" />
        </div>
      ) : events.length === 0 ? (
        <div className="surface rounded-2xl p-6 text-center space-y-2">
          <AlertTriangle className="mx-auto h-7 w-7 text-amber-500" />
          <p className="text-sm font-semibold">No authorised events assigned</p>
          <p className="text-xs text-muted-foreground">
            Ask the event&apos;s Primary Organiser to assign your account as a Ticket Verifier.
          </p>
        </div>
      ) : (
        <form onSubmit={(e) => void handleVerifySubmit(e)} className="surface rounded-2xl p-5 space-y-4">
          <div>
            <label className="mb-1 block text-xs font-semibold">
              1. Select Event
            </label>
            <select
              value={selectedEventId}
              onChange={(e) => setSelectedEventId(e.target.value)}
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
            >
              <option value="">-- Choose an event --</option>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.title}
                </option>
              ))}
            </select>
            {selectedEventObj?.has_overlap_warning && (
              <p className="mt-1.5 flex items-center gap-1 text-[11px] text-amber-400">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Warning: You are assigned to another event on the same date.
              </p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold">
              2. Verification Method
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMethod("manual_code")}
                className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-semibold transition ${
                  method === "manual_code"
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border bg-card text-muted-foreground"
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                Manual Code
              </button>
              <button
                type="button"
                onClick={() => setMethod("qr")}
                className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-semibold transition ${
                  method === "qr"
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border bg-card text-muted-foreground"
                }`}
              >
                <QrCode className="h-3.5 w-3.5" />
                QR Credential
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold">
              {method === "qr" ? "QR Payload" : "Verification Code"}
            </label>
            <input
              type="text"
              value={credentialInput}
              onChange={(e) => setCredentialInput(e.target.value)}
              placeholder={method === "qr" ? "Paste or scan VVQR_..." : "e.g. VVP-XXXXX-XXXXX"}
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 font-mono text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold">
              Gate / Checkpoint Label
            </label>
            <input
              type="text"
              value={gateLabel}
              onChange={(e) => setGateLabel(e.target.value)}
              placeholder="Main Gate"
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={verifying || !selectedEventId}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand-gradient py-3 text-sm font-semibold text-primary-foreground shadow-lg transition hover:opacity-95 disabled:opacity-50"
          >
            {verifying ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            Verify &amp; Admit
          </button>
        </form>
      )}

      {lastResult && (
        <div className="surface rounded-2xl p-5 space-y-2 border border-border">
          <div className="flex items-center gap-2">
            {lastResult.result === "valid_admitted" ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-500" />
            ) : (
              <XCircle className="h-5 w-5 text-amber-500" />
            )}
            <span className="text-sm font-bold uppercase">
              {String(lastResult.result).replace("_", " ")}
            </span>
          </div>

          {lastResult.attendee_name && (
            <div className="text-xs text-muted-foreground space-y-1 pt-1">
              <p>
                Attendee: <strong className="text-foreground">{lastResult.attendee_name}</strong>
              </p>
              <p>
                Category: <strong className="text-foreground">{lastResult.ticket_category}</strong> (#
                {lastResult.category_seq_display})
              </p>
              <p>
                Ticket No: <span className="font-mono text-foreground">{lastResult.ticket_number}</span>
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
