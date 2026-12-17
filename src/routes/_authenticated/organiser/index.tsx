// src/routes/_authenticated/organiser/index.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Wallet,
  Calendar,
  ArrowUpRight,
  Loader2,
  Clock,
  CheckCircle2,
  Plus,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/_authenticated/organiser/")({
  head: () => ({ meta: [{ title: "Organiser Dashboard — VevuPay" }] }),
  component: OrganiserDashboardPage,
});

interface LedgerRow {
  id: string;
  event_id: string | null;
  order_id: string | null;
  entry_type: string;
  amount_ngn: number;
  reference: string | null;
  description: string | null;
  created_at: string;
}

interface WithdrawalRow {
  id: string;
  reference: string;
  amount_ngn: number;
  bank_name: string;
  account_number: string;
  account_name: string;
  status: string;
  failure_reason: string | null;
  requested_at: string;
}

interface EventRow {
  id: string;
  title: string;
  slug: string;
  status: string;
  starts_at: string;
}

interface OrderLookupRow {
  id: string;
  order_reference: string | null;
  event_id: string | null;
  quantity: number | null;
  tier_id?: string | null;
  ticket_tier_id?: string | null;
  tier_name?: string | null;
}

interface TicketTierRow {
  id: string;
  name?: string | null;
  title?: string | null;
  tier_name?: string | null;
}

interface TicketRow {
  order_id?: string | null;
  order_reference?: string | null;
  tier_id?: string | null;
  ticket_tier_id?: string | null;
  tier_name?: string | null;
}

type TxFilter = "all" | "sales" | "withdrawals";

interface OrganiserActivityItem {
  id: string;
  kind: "sale" | "withdrawal";
  title: string;
  subtitle: string;
  reference: string;
  amount: number;
  signedAmount: number;
  status: string;
  timestamp: string;
}

function formatNaira(val: number): string {
  return `₦${Number(val \vert{}\vert{} 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2, })}`; }  function OrganiserDashboardPage() { const { user } = useAuth(); const navigate = useNavigate();  const [loading, setLoading] = useState(true); const [organiser, setOrganiser] = useState<any>(null); const [events, setEvents] = useState<EventRow[]>([]); const [eventTitleMap, setEventTitleMap] = useState>( () => new Map(), ); const [qtyByOrderId, setQtyByOrderId] = useState>( () => new Map(), ); const [qtyByOrderRef, setQtyByOrderRef] = useState>( () => new Map(), ); const [tierByOrderId, setTierByOrderId] = useState>( () => new Map(), ); const [tierByOrderRef, setTierByOrderRef] = useState>( () => new Map(), ); const [ledger, setLedger] = useState<LedgerRow[]>([]); const [withdrawals, setWithdrawals] = useState<WithdrawalRow[]>([]); const [txFilter, setTxFilter] = useState<TxFilter>("all");  // Withdrawal request form state const [amountInput, setAmountInput] = useState(""); const [bankCode, setBankCode] = useState(""); const [bankName, setBankName] = useState(""); const [accountNumber, setAccountNumber] = useState(""); const [accountName, setAccountName] = useState(""); const [requesting, setRequesting] = useState(false);  const loadDashboard = useCallback(async () => { if (!user) { setLoading(false); return; }  setLoading(true); try { const { data: org, error: orgErr } = await supabase .from("ticketing_organisers") .select("*") .eq("user_id", user.id) .maybeSingle();  if (orgErr) throw orgErr; setOrganiser(org);  if (!org) { setLoading(false); return; }  setBankCode(org.payout_bank_code \vert{}\vert{} ""); setBankName(org.payout_bank_name \vert{}\vert{} ""); setAccountNumber(org.payout_account_number \vert{}\vert{} ""); setAccountName(org.payout_account_name \vert{}\vert{} "");  const [{ data: evRows }, { data: ledRows }, { data: wdlRows }] = await Promise.all([ supabase .from("events") .select("id, title, slug, status, starts_at") .eq("organiser_id", org.id) .order("starts_at", { ascending: false }), supabase .from("ticketing_financial_ledger") .select( "id, event_id, order_id, entry_type, amount_ngn, reference, description, created_at", ) .eq("organiser_id", org.id) .order("created_at", { ascending: false }) .limit(100), supabase .from("organiser_withdrawals") .select( "id, reference, amount_ngn, bank_name, account_number, account_name, status, failure_reason, requested_at", ) .eq("organiser_id", org.id) .order("requested_at", { ascending: false }) .limit(50), ]);  const typedEvents = (evRows ?? []) as EventRow[]; const typedLedger = (ledRows ?? []) as LedgerRow[]; const typedWithdrawals = (wdlRows ?? []) as WithdrawalRow[];  setEvents(typedEvents); setLedger(typedLedger); setWithdrawals(typedWithdrawals);  // 1. Build event_id -> event title map const nextEventMap = new Map<string, string>(); for (const ev of typedEvents) { nextEventMap.set(ev.id, ev.title); }  const missingEventIds = [ ...new Set( typedLedger .map((r) => r.event_id) .filter((id): id is string => Boolean(id) && !nextEventMap.has(id)), ), ];  if (missingEventIds.length > 0) { const { data: extraEvents } = await supabase .from("events") .select("id, title") .in("id", missingEventIds); for (const extra of extraEvents ?? []) { if (extra.id && extra.title) { nextEventMap.set(extra.id, extra.title); } } } setEventTitleMap(nextEventMap);  // 2. Fetch ticket_orders matching order_id or reference const orderIds = [ ...new Set( typedLedger .map((r) => r.order_id) .filter((id): id is string => Boolean(id)), ), ]; const orderRefs = [ ...new Set( typedLedger .map((r) => r.reference) .filter((ref): ref is string => Boolean(ref)), ), ];  const orderRecords: OrderLookupRow[] = []; if (orderIds.length > 0) { const { data: ordersById } = await supabase .from("ticket_orders") .select("*") .in("id", orderIds); for (const ord of (ordersById ?? []) as OrderLookupRow[]) { orderRecords.push(ord); } } if (orderRefs.length > 0) { const seenIds = new Set(orderRecords.map((o) => o.id)); const { data: ordersByRef } = await supabase .from("ticket_orders") .select("*") .in("order_reference", orderRefs); for (const ord of (ordersByRef ?? []) as OrderLookupRow[]) { if (!seenIds.has(ord.id)) { seenIds.add(ord.id); orderRecords.push(ord); } } }  const nextQtyById = new Map<string, number>(); const nextQtyByRef = new Map<string, number>(); const tierIdsToLookup = new Set<string>(); const directTierByOrderId = new Map<string, string>(); const directTierByOrderRef = new Map<string, string>();  for (const ord of orderRecords) { const qty = Number(ord.quantity ?? 1); if (ord.id) { nextQtyById.set(ord.id, (nextQtyById.get(ord.id) ?? 0) + qty); } if (ord.order_reference) { nextQtyByRef.set( ord.order_reference, (nextQtyByRef.get(ord.order_reference) ?? 0) + qty, ); }  const directName = String(ord.tier_name \vert{}\vert{} "").trim(); const tierFk = String(ord.tier_id \vert{}\vert{} ord.ticket_tier_id \vert{}\vert{} "").trim();  if (directName) { if (ord.id) directTierByOrderId.set(ord.id, directName); if (ord.order_reference) { directTierByOrderRef.set(ord.order_reference, directName); } } else if (tierFk) { tierIdsToLookup.add(tierFk); } }  // 3. Fallback to issued tickets rows if tier info isn't directly on ticket_orders const ticketRows: TicketRow[] = []; if (orderIds.length > 0) { const { data: tkByOrder } = await supabase .from("tickets") .select("*") .in("order_id", orderIds); for (const tk of (tkByOrder ?? []) as TicketRow[]) { ticketRows.push(tk); } } if (orderRefs.length > 0) { const { data: tkByRef } = await supabase .from("tickets") .select("*") .in("order_reference", orderRefs); for (const tk of (tkByRef ?? []) as TicketRow[]) { ticketRows.push(tk); } }  const ticketTierNamesByOrderId = new Map<string, Set<string>>(); const ticketTierNamesByOrderRef = new Map<string, Set<string>>(); const ticketTierIdsByOrderId = new Map<string, Set<string>>(); const ticketTierIdsByOrderRef = new Map<string, Set<string>>();  for (const tk of ticketRows) { const tName = String(tk.tier_name \vert{}\vert{} "").trim(); const tId = String(tk.tier_id \vert{}\vert{} tk.ticket_tier_id \vert{}\vert{} "").trim(); if (tId) tierIdsToLookup.add(tId);  if (tk.order_id) { if (!nextQtyById.has(tk.order_id)) { nextQtyById.set(tk.order_id, (nextQtyById.get(tk.order_id) ?? 0) + 1); } if (tName) { if (!ticketTierNamesByOrderId.has(tk.order_id)) { ticketTierNamesByOrderId.set(tk.order_id, new Set()); } ticketTierNamesByOrderId.get(tk.order_id)!.add(tName); } if (tId) { if (!ticketTierIdsByOrderId.has(tk.order_id)) { ticketTierIdsByOrderId.set(tk.order_id, new Set()); } ticketTierIdsByOrderId.get(tk.order_id)!.add(tId); } }  if (tk.order_reference) { if (!nextQtyByRef.has(tk.order_reference)) { nextQtyByRef.set( tk.order_reference, (nextQtyByRef.get(tk.order_reference) ?? 0) + 1, ); } if (tName) { if (!ticketTierNamesByOrderRef.has(tk.order_reference)) { ticketTierNamesByOrderRef.set(tk.order_reference, new Set()); } ticketTierNamesByOrderRef.get(tk.order_reference)!.add(tName); } if (tId) { if (!ticketTierIdsByOrderRef.has(tk.order_reference)) { ticketTierIdsByOrderRef.set(tk.order_reference, new Set()); } ticketTierIdsByOrderRef.get(tk.order_reference)!.add(tId); } } }  // 4. Resolve tier IDs -> tier names from ticket_tiers (with fallback table check) const tierNameById = new Map<string, string>(); if (tierIdsToLookup.size > 0) { const tierIdArr = [...tierIdsToLookup]; let tierRows: TicketTierRow[] = [];  const primaryRes = await supabase .from("ticket_tiers") .select("*") .in("id", tierIdArr);  if (!primaryRes.error && primaryRes.data) { tierRows = primaryRes.data as TicketTierRow[]; } else { const fallbackRes = await supabase .from("event_ticket_tiers") .select("*") .in("id", tierIdArr); if (!fallbackRes.error && fallbackRes.data) { tierRows = fallbackRes.data as TicketTierRow[]; } }  for (const tr of tierRows) { const resolved = String( tr.name \vert{}\vert{} tr.title \vert{}\vert{} tr.tier_name \vert{}\vert{} "", ).trim(); if (tr.id && resolved) { tierNameById.set(tr.id, resolved); } } }  const nextTierByOrderId = new Map<string, string>(); const nextTierByOrderRef = new Map<string, string>();  for (const ord of orderRecords) { if (!ord.id) continue; if (directTierByOrderId.has(ord.id)) { nextTierByOrderId.set(ord.id, directTierByOrderId.get(ord.id)!); continue; } const tFk = String(ord.tier_id \vert{}\vert{} ord.ticket_tier_id \vert{}\vert{} "").trim(); if (tFk && tierNameById.has(tFk)) { nextTierByOrderId.set(ord.id, tierNameById.get(tFk)!); continue; } const names = new Set<string>(ticketTierNamesByOrderId.get(ord.id) \vert{}\vert{} []); for (const id of ticketTierIdsByOrderId.get(ord.id) \vert{}\vert{} []) { if (tierNameById.has(id)) names.add(tierNameById.get(id)!); } if (names.size > 0) { nextTierByOrderId.set(ord.id, [...names].join(", ")); } }  for (const ref of orderRefs) { if (directTierByOrderRef.has(ref)) { nextTierByOrderRef.set(ref, directTierByOrderRef.get(ref)!); continue; } const names = new Set<string>(ticketTierNamesByOrderRef.get(ref) \vert{}\vert{} []); for (const id of ticketTierIdsByOrderRef.get(ref) \vert{}\vert{} []) { if (tierNameById.has(id)) names.add(tierNameById.get(id)!); } if (names.size > 0) { nextTierByOrderRef.set(ref, [...names].join(", ")); } }  setQtyByOrderId(nextQtyById); setQtyByOrderRef(nextQtyByRef); setTierByOrderId(nextTierByOrderId); setTierByOrderRef(nextTierByOrderRef); } catch (err: any) { toast.error(err?.message \vert{}\vert{} "Failed to load organiser dashboard"); } finally { setLoading(false); } }, [user]);  useEffect(() => { void loadDashboard(); }, [loadDashboard]);  // Calculate ticketing balance separately from VevuPay ordinary wallet const balanceSummary = useMemo(() => { const netCredits = ledger .filter((row) => [ "ticket_sale_organiser_credit", "organiser_credit", "withdrawal_failed", "withdrawal_reversed", ].includes(String(row.entry_type \vert{}\vert{} "").toLowerCase()), ) .reduce((sum, row) => sum + Number(row.amount_ngn \vert{}\vert{} 0), 0);  const requestedOrCompletedOut = withdrawals .filter((w) => ["pending", "payout_disabled", "processing", "completed"].includes( String(w.status \vert{}\vert{} "").toLowerCase(), ), ) .reduce((sum, w) => sum + Number(w.amount_ngn \vert{}\vert{} 0), 0);  const pendingAmount = withdrawals .filter((w) => ["pending", "payout_disabled", "processing"].includes( String(w.status \vert{}\vert{} "").toLowerCase(), ), ) .reduce((sum, w) => sum + Number(w.amount_ngn \vert{}\vert{} 0), 0);  const paidOutAmount = withdrawals .filter((w) => String(w.status \vert{}\vert{} "").toLowerCase() === "completed") .reduce((sum, w) => sum + Number(w.amount_ngn \vert{}\vert{} 0), 0);  const availableBalance = Math.max(0, netCredits - requestedOrCompletedOut);  return { availableBalance, pendingAmount, paidOutAmount, }; }, [ledger, withdrawals]);  // Combined Ticket Purchase Credits & Withdrawals History const activityFeed = useMemo<OrganiserActivityItem[]>(() => { const saleItems: OrganiserActivityItem[] = ledger .filter((row) => [ "ticket_sale_organiser_credit", "organiser_credit", "withdrawal_failed", "withdrawal_reversed", ].includes(String(row.entry_type \vert{}\vert{} "").toLowerCase()), ) .map((row) => { const isRestored = ["withdrawal_failed", "withdrawal_reversed"].includes( String(row.entry_type \vert{}\vert{} "").toLowerCase(), ); const amt = Math.abs(Number(row.amount_ngn \vert{}\vert{} 0)); const eventTitle = row.event_id ? eventTitleMap.get(row.event_id) \vert{}\vert{} "Event" : "Event"; const tierName = (row.order_id ? tierByOrderId.get(row.order_id) : undefined) ?? (row.reference ? tierByOrderRef.get(row.reference) : undefined) ?? null; const ticketQty = (row.order_id ? qtyByOrderId.get(row.order_id) : undefined) ?? (row.reference ? qtyByOrderRef.get(row.reference) : undefined);  const qtyLabel = !isRestored && ticketQty && ticketQty > 0 ? `${ticketQty} ${ticketQty === 1 ? "ticket" : "tickets"}` : null;  const detailParts = [ !isRestored && tierName ? tierName : null, qtyLabel, ].filter(Boolean);  return { id: `led-${row.id}`,
          kind: "sale",
          title: isRestored
            ? `Payout Restored · ${eventTitle}` : `${eventTitle}${ detailParts.length ? ` · ${detailParts.join(" · ")}` : "" }`, subtitle: isRestored ? row.description \vert{}\vert{} "Returned after failed/reversed transfer" : `${
                detailParts.length ? `${detailParts.join(" · ")} sold · ` : ""
              }Net organiser proceeds (after 5% VevuPay fee)`,
          reference: row.reference || "—",
          amount: amt,
          signedAmount: amt,
          status: isRestored ? "restored" : "credited",
          timestamp: row.created_at,
        };
      });

    const withdrawalItems: OrganiserActivityItem[] = withdrawals.map((w) => {
      const amt = Math.abs(Number(w.amount_ngn || 0));
      return {
        id: `wdl-${w.
