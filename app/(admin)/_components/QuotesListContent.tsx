'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { Plus, FileText, Search, Copy, Trash2 } from 'lucide-react';
import { useDictionary, useLocale } from '@/lib/i18n/provider';
import { computeTotals, formatMoney } from '@/lib/admin/totals';
import { matchesQuery } from '@/lib/admin/insights';
import { QUOTE_STATUSES, type QuoteDoc, type QuoteStatus } from '@/lib/admin/types';
import { QuoteStatusBadge } from './QuoteStatusBadge';
import { deleteQuoteAction, duplicateQuoteAction } from './quote-actions';

type Filter = QuoteStatus | 'all';

function formatDate(iso: string, lang: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function QuotesListContent({ quotes }: { quotes: QuoteDoc[] }) {
  const { admin } = useDictionary();
  const uiLang = useLocale();
  const t = admin.quotes;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: quotes.length, draft: 0, sent: 0, approved: 0, rejected: 0, expired: 0 };
    for (const q of quotes) c[q.status] += 1;
    return c;
  }, [quotes]);

  const visible = useMemo(
    () => quotes.filter((q) => (filter === 'all' || q.status === filter) && matchesQuery(q, query)),
    [quotes, filter, query],
  );

  if (quotes.length === 0) {
    return (
      <div className="card flex flex-col items-center gap-3 p-10 text-center">
        <FileText className="h-8 w-8 text-fg-3" strokeWidth={1.5} aria-hidden="true" />
        <p className="text-sm text-fg-1">{t.empty}</p>
        <Link href="/admin/quotes/new" className="btn btn-primary btn-sm">
          <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          {t.emptyCta}
        </Link>
      </div>
    );
  }

  const handleDuplicate = (id: string) => {
    setBusyId(id);
    startTransition(async () => {
      try {
        await duplicateQuoteAction(id);
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleDelete = (id: string) => {
    if (!window.confirm(t.deleteConfirm)) return;
    setBusyId(id);
    startTransition(async () => {
      try {
        await deleteQuoteAction(id);
      } finally {
        setBusyId(null);
      }
    });
  };

  // Only show filter chips for statuses that actually occur (plus "All").
  const filters: Filter[] = ['all', ...QUOTE_STATUSES.filter((s) => counts[s] > 0)];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="relative block w-full sm:max-w-xs">
          <span className="sr-only">{t.searchPlaceholder}</span>
          <Search
            className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-y-1/2 text-fg-3"
            style={{ insetInlineStart: '0.75rem' }}
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="admin-input w-full"
            style={{ paddingInlineStart: '2.25rem' }}
          />
        </label>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t.colStatus}>
          {filters.map((f) => {
            const active = filter === f;
            return (
              <button
                key={f}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(f)}
                className={`inline-flex items-center gap-1.5 rounded-[var(--r-pill)] border px-3 py-1 text-xs transition-colors outline-none focus-visible:[box-shadow:var(--shadow-focus-ring)] ${
                  active
                    ? 'border-accent bg-accent-dim text-accent-text'
                    : 'border-line text-fg-1 hover:border-line-strong hover:text-fg-0'
                }`}
              >
                {f === 'all' ? t.filterAll : admin.status[f]}
                <span className="nums text-fg-2">{counts[f]}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="card overflow-hidden">
        {visible.length === 0 ? (
          <p className="p-8 text-center text-sm text-fg-2">{t.noMatches}</p>
        ) : (
          // `relative` keeps the absolutely positioned sr-only header inside the
          // scroller; without it, it widens the whole page on phones.
          <div className="relative overflow-x-auto scrollbar-slim">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t.colNumber}</th>
                  <th>{t.colClient}</th>
                  <th>{t.colStatus}</th>
                  <th className="hidden md:table-cell">{t.colUpdated}</th>
                  <th className="text-end">{t.colTotal}</th>
                  <th className="text-end"><span className="sr-only">{t.colActions}</span></th>
                </tr>
              </thead>
              <tbody>
                {visible.map((q) => {
                  const totals = computeTotals(q.items, q.vatRate);
                  const busy = isPending && busyId === q.id;
                  return (
                    <tr key={q.id} className={`transition-colors hover:bg-surface-raised ${busy ? 'opacity-50' : ''}`}>
                      <td>
                        <Link
                          href={`/admin/quotes/${q.id}`}
                          className="whitespace-nowrap font-mono text-xs text-accent-text outline-none hover:underline focus-visible:[box-shadow:var(--shadow-focus-ring)]"
                        >
                          {q.number}
                        </Link>
                      </td>
                      <td>
                        <span className="block text-fg-0">{q.client.name || t.untitled}</span>
                        {(q.projectTitle || q.client.company) && (
                          <span className="block text-xs text-fg-2">{q.projectTitle || q.client.company}</span>
                        )}
                      </td>
                      <td><QuoteStatusBadge status={q.status} /></td>
                      <td className="hidden text-xs text-fg-2 md:table-cell">{formatDate(q.updatedAt, uiLang)}</td>
                      <td className="admin-num text-end text-fg-1">{formatMoney(totals.total, q.language)}</td>
                      <td className="text-end">
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDuplicate(q.id)}
                            disabled={busy}
                            title={t.duplicate}
                            aria-label={`${t.duplicate} ${q.number}`}
                            className="btn btn-ghost btn-sm !px-2"
                          >
                            <Copy className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(q.id)}
                            disabled={busy}
                            title={t.delete}
                            aria-label={`${t.delete} ${q.number}`}
                            className="btn btn-ghost btn-sm !px-2 hover:text-[var(--danger)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                          </button>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
