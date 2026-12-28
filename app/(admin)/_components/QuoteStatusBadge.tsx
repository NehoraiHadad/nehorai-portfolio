'use client';

import type { QuoteStatus } from '@/lib/admin/types';
import { useDictionary } from '@/lib/i18n/provider';

// Status pill. Color + text together (never color alone) for a11y.
// Carries its own data-ds, so it looks the same on every admin screen,
// including those that have not opted in to the shared system.
export function QuoteStatusBadge({ status }: { status: QuoteStatus }) {
  const { admin } = useDictionary();
  return (
    <span data-ds="quote-status" className="ds-badge whitespace-nowrap" data-status={status}>
      {admin.status[status]}
    </span>
  );
}
