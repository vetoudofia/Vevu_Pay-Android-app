export interface TicketingCheckoutDraft {
  eventSlug: string;
  eventId: string;
  ticketTypeId: string;
  quantity: number;
  attendees: Array<{ attendeeName: string }>;
}

const STORAGE_KEY = "vevupay_ticketing_checkout_draft";

export function loadTicketingCheckoutDraft(
  eventId: string,
): TicketingCheckoutDraft | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;

    const draft = JSON.parse(raw) as TicketingCheckoutDraft;
    return draft.eventId === eventId ? draft : null;
  } catch {
    return null;
  }
}

export function saveTicketingCheckoutDraft(
  draft: TicketingCheckoutDraft,
): void {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Checkout can continue in memory if storage is unavailable.
  }
}

export function clearTicketingCheckoutDraft(): void {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage may be unavailable in restricted browsing contexts.
  }
}
