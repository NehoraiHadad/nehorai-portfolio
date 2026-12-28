// Pure, isomorphic quote analytics for the admin dashboard and quotes list.
// No persistence or React here, so it can be unit-checked under plain tsx.

import { computeTotals } from './totals';
import type { QuoteDoc, QuoteStatus } from './types';

/** A sent quote with no client response after this many days needs a nudge. */
export const FOLLOW_UP_AFTER_DAYS = 7;
/** A draft untouched for this many days is probably forgotten. */
export const STALE_DRAFT_AFTER_DAYS = 14;
/** A sent quote whose validity ends within this many days is about to lapse. */
export const EXPIRING_WITHIN_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export type AttentionReason = 'followUp' | 'expired' | 'expiringSoon' | 'staleDraft';

export interface AttentionItem {
  quote: QuoteDoc;
  reason: AttentionReason;
  /**
   * Whole days since the relevant event (sent / valid-until / last edit).
   * For `expiringSoon`: calendar days left, 0 when today is the last valid day.
   */
  days: number;
  total: number;
}

export interface QuoteInsights {
  counts: Record<QuoteStatus, number>;
  /** Sum of totals for quotes waiting on the client (status `sent`). */
  pipelineValue: number;
  /** Sum of totals for approved quotes. */
  approvedValue: number;
  /** approved / (approved + rejected), 0–1; null when nothing was decided yet. */
  winRate: number | null;
  attention: AttentionItem[];
}

function daysBetween(fromIso: string, now: Date): number {
  const from = new Date(fromIso).getTime();
  if (Number.isNaN(from)) return 0;
  return Math.floor((now.getTime() - from) / DAY_MS);
}

/** `validUntil` is a yyyy-mm-dd date; it is valid through the end of that day. */
export function isPastValidity(validUntil: string, now: Date): boolean {
  if (!validUntil) return false;
  const end = new Date(`${validUntil}T23:59:59`);
  if (Number.isNaN(end.getTime())) return false;
  return end.getTime() < now.getTime();
}

/** Calendar days until the last valid day (0 = today); null without a valid date. */
function daysUntilValidityEnds(validUntil: string, now: Date): number | null {
  if (!validUntil) return null;
  const lastDay = new Date(`${validUntil}T00:00:00`);
  if (Number.isNaN(lastDay.getTime())) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // Rounded, because a day on which the clock changes is 23 or 25 hours long.
  return Math.round((lastDay.getTime() - today.getTime()) / DAY_MS);
}

export function computeInsights(quotes: QuoteDoc[], now: Date = new Date()): QuoteInsights {
  const counts: Record<QuoteStatus, number> = {
    draft: 0,
    sent: 0,
    approved: 0,
    rejected: 0,
    expired: 0,
  };
  let pipelineValue = 0;
  let approvedValue = 0;
  const attention: AttentionItem[] = [];

  for (const q of quotes) {
    counts[q.status] += 1;
    const total = computeTotals(q.items, q.vatRate).total;
    if (q.status === 'sent') pipelineValue += total;
    if (q.status === 'approved') approvedValue += total;

    if (q.status === 'sent' || q.status === 'draft') {
      if (isPastValidity(q.validUntil, now)) {
        attention.push({ quote: q, reason: 'expired', days: daysBetween(q.validUntil, now), total });
        continue;
      }
    }
    if (q.status === 'sent') {
      const daysLeft = daysUntilValidityEnds(q.validUntil, now);
      if (daysLeft !== null && daysLeft <= EXPIRING_WITHIN_DAYS) {
        attention.push({ quote: q, reason: 'expiringSoon', days: daysLeft, total });
        continue;
      }
      const days = daysBetween(q.sentAt ?? q.updatedAt, now);
      if (days >= FOLLOW_UP_AFTER_DAYS) attention.push({ quote: q, reason: 'followUp', days, total });
    } else if (q.status === 'draft') {
      const days = daysBetween(q.updatedAt, now);
      if (days >= STALE_DRAFT_AFTER_DAYS) attention.push({ quote: q, reason: 'staleDraft', days, total });
    }
  }

  const order: Record<AttentionReason, number> = { expired: 0, expiringSoon: 1, followUp: 2, staleDraft: 3 };
  // Longest-waiting first, except `expiringSoon`, where the fewest days left come first.
  attention.sort(
    (a, b) =>
      order[a.reason] - order[b.reason] ||
      (a.reason === 'expiringSoon' ? a.days - b.days : b.days - a.days),
  );

  const decided = counts.approved + counts.rejected;
  return {
    counts,
    pipelineValue,
    approvedValue,
    winRate: decided === 0 ? null : counts.approved / decided,
    attention,
  };
}

/** Case-insensitive match over number, client, company, email and project title. */
export function matchesQuery(q: QuoteDoc, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [q.number, q.client.name, q.client.company, q.client.email, q.projectTitle]
    .some((field) => field.toLowerCase().includes(needle));
}

/**
 * Copy of `source` as a fresh draft: new ids, the given number, no share link
 * or lifecycle timestamps, and a validity date cleared (it belonged to the old
 * offer). Client snapshot, items, terms and language carry over.
 */
export function duplicateQuote(source: QuoteDoc, number: string, now: Date = new Date()): QuoteDoc {
  const iso = now.toISOString();
  return {
    ...source,
    id: crypto.randomUUID(),
    number,
    status: 'draft',
    shareToken: null,
    sentAt: null,
    approvedAt: null,
    rejectedAt: null,
    validUntil: '',
    client: { ...source.client },
    items: source.items.map((item) => ({ ...item, id: crypto.randomUUID() })),
    createdAt: iso,
    updatedAt: iso,
  };
}
