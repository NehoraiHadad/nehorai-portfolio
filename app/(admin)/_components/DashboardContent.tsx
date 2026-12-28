'use client';

import Link from 'next/link';
import { Plus, UserPlus, AlertCircle, CheckCircle2, ArrowUpRight } from 'lucide-react';
import { useDictionary, useLocale } from '@/lib/i18n/provider';
import { computeTotals, formatMoney } from '@/lib/admin/totals';
import { computeInsights, type AttentionReason } from '@/lib/admin/insights';
import { QuoteStatusBadge } from './QuoteStatusBadge';
import type { QuoteDoc } from '@/lib/admin/types';

export function DashboardContent({ quotes }: { quotes: QuoteDoc[] }) {
  const { admin } = useDictionary();
  const lang = useLocale();
  const d = admin.dashboard;
  const insights = computeInsights(quotes);
  const recent = quotes.slice(0, 5);

  const reasonTemplate: Record<AttentionReason, string> = {
    followUp: d.reasonFollowUp,
    expired: d.reasonExpired,
    expiringSoon: d.reasonExpiringSoon,
    staleDraft: d.reasonStaleDraft,
  };
  const reasonText = (reason: AttentionReason, days: number) => {
    if (reason === 'expiringSoon' && days === 0) return d.reasonExpiringToday;
    if (reason === 'expiringSoon' && days === 1) return d.reasonExpiringTomorrow;
    return reasonTemplate[reason].replace('{days}', String(days));
  };

  const stats = [
    {
      label: d.statPipeline,
      value: formatMoney(insights.pipelineValue, lang),
      hint: `${d.statPipelineHint} · ${insights.counts.sent}`,
    },
    {
      label: d.statWon,
      value: formatMoney(insights.approvedValue, lang),
      hint: `${d.statWonHint} · ${insights.counts.approved}`,
    },
    {
      label: d.statWinRate,
      value: insights.winRate === null ? '—' : `${Math.round(insights.winRate * 100)}%`,
      hint: insights.winRate === null ? d.statWinRateEmpty : d.statWinRateHint,
    },
    {
      label: d.statDrafts,
      value: String(insights.counts.draft),
      hint: null,
    },
  ];

  return (
    <div data-ds="admin-dashboard" className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-2">
        <Link href="/admin/quotes/new" className="ds-button ds-button--primary">
          <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          {d.quickNewQuote}
        </Link>
        <Link href="/admin/clients/new" className="ds-button ds-button--secondary">
          <UserPlus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          {d.quickNewClient}
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="ds-card p-5">
            <p className="ds-label">{s.label}</p>
            <p className="mt-2 text-[length:var(--t-24)] font-extrabold leading-none text-fg-0 nums">{s.value}</p>
            {s.hint && <p className="mt-2 text-xs text-fg-2">{s.hint}</p>}
          </div>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="ds-card p-5">
          <h2 className="!mb-4 flex items-center gap-2 !text-[length:var(--t-20)]">
            <AlertCircle className="h-5 w-5 text-warn" strokeWidth={1.5} aria-hidden="true" />
            {d.needsAttention}
            {insights.attention.length > 0 && (
              <span className="nums rounded-[var(--r-pill)] bg-accent-dim px-2 py-0.5 text-xs text-accent-text">
                {insights.attention.length}
              </span>
            )}
          </h2>
          {insights.attention.length === 0 ? (
            <p className="flex items-center gap-2 py-4 text-sm text-fg-2">
              <CheckCircle2 className="h-4 w-4 text-[var(--ok)]" strokeWidth={1.5} aria-hidden="true" />
              {d.attentionEmpty}
            </p>
          ) : (
            <ul className="divide-y divide-[var(--line)]">
              {insights.attention.slice(0, 6).map(({ quote: q, reason, days, total }) => (
                <li key={q.id}>
                  <Link
                    href={reason === 'followUp' || reason === 'expiringSoon' ? `/admin/quotes/${q.id}/preview` : `/admin/quotes/${q.id}`}
                    className="group flex items-start justify-between gap-3 py-3 text-sm outline-none focus-visible:[box-shadow:var(--shadow-focus-ring)]"
                  >
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-fg-0 group-hover:text-accent">
                        {q.client.name || q.projectTitle || admin.quotes.untitled}
                        <span className="font-mono text-xs text-fg-3"> · {q.number}</span>
                      </span>
                      <span className="text-xs text-fg-2">{reasonText(reason, days)}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="nums text-fg-1">{formatMoney(total, q.language)}</span>
                      <ArrowUpRight className="h-4 w-4 text-fg-3 rtl:-scale-x-100" strokeWidth={1.5} aria-hidden="true" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="ds-card p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="!mb-0 !text-[length:var(--t-20)]">{d.recentQuotes}</h2>
            {quotes.length > 0 && (
              <Link href="/admin/quotes" className="text-xs text-accent-text hover:underline">
                {d.viewAll}
              </Link>
            )}
          </div>

          {recent.length === 0 ? (
            <p className="py-6 text-center text-sm text-fg-2">{d.emptyHint}</p>
          ) : (
            <ul className="divide-y divide-[var(--line)]">
              {recent.map((q) => {
                const totals = computeTotals(q.items, q.vatRate);
                return (
                  <li key={q.id}>
                    <Link
                      href={`/admin/quotes/${q.id}`}
                      className="flex items-center justify-between gap-3 py-3 text-sm outline-none hover:text-accent focus-visible:[box-shadow:var(--shadow-focus-ring)]"
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="font-mono text-xs text-fg-2">{q.number}</span>
                        <span className="truncate text-fg-0">
                          {q.projectTitle || q.client.name || admin.quotes.untitled}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-3">
                        <span className="nums text-fg-1">{formatMoney(totals.total, q.language)}</span>
                        <QuoteStatusBadge status={q.status} />
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
