// Run with: pnpm exec tsx --test lib/admin/insights.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeInsights } from './insights';
import type { QuoteDoc } from './types';

// Local noon on 1 December 2026.
const NOW = new Date(2026, 11, 1, 12);
const daysAgo = (days: number) => new Date(2026, 11, 1 - days, 12).toISOString();

function quote(id: string, fields: Partial<QuoteDoc> = {}): QuoteDoc {
  return {
    id,
    number: id,
    status: 'sent',
    language: 'he',
    currency: 'ILS',
    projectTitle: '',
    projectDescription: '',
    validUntil: '',
    terms: '',
    clientId: null,
    shareToken: null,
    sentAt: daysAgo(1),
    approvedAt: null,
    rejectedAt: null,
    client: { name: '', company: '', email: '', phone: '', taxId: '', address: '' },
    items: [],
    vatRate: 18,
    createdAt: daysAgo(1),
    updatedAt: daysAgo(1),
    ...fields,
  };
}

const attention = (quotes: QuoteDoc[], now = NOW) =>
  computeInsights(quotes, now).attention.map(({ quote: q, reason, days }) => [q.id, reason, days]);

test('flags a sent quote from seven days before its last valid day through that day', () => {
  assert.deepEqual(
    attention([
      quote('eight', { validUntil: '2026-12-09' }),
      quote('seven', { validUntil: '2026-12-08' }),
      quote('tomorrow', { validUntil: '2026-12-02' }),
      quote('today', { validUntil: '2026-12-01' }),
    ]),
    [
      ['today', 'expiringSoon', 0],
      ['tomorrow', 'expiringSoon', 1],
      ['seven', 'expiringSoon', 7],
    ],
  );
});

test('counts calendar days, whatever the hour', () => {
  const quotes = [quote('a', { validUntil: '2026-12-02' })];
  assert.deepEqual(attention(quotes, new Date(2026, 11, 1, 0, 0, 1)), [['a', 'expiringSoon', 1]]);
  assert.deepEqual(attention(quotes, new Date(2026, 11, 1, 23, 59, 58)), [['a', 'expiringSoon', 1]]);
});

test('lists a quote once: an ending validity takes the place of the follow-up reminder', () => {
  assert.deepEqual(attention([quote('a', { validUntil: '2026-12-04', sentAt: daysAgo(20) })]), [
    ['a', 'expiringSoon', 3],
  ]);
});

test('leaves the other statuses alone', () => {
  const validUntil = '2026-12-03';
  assert.deepEqual(
    attention([
      quote('draft', { status: 'draft', validUntil }),
      quote('approved', { status: 'approved', validUntil }),
      quote('rejected', { status: 'rejected', validUntil }),
      quote('expired', { status: 'expired', validUntil }),
    ]),
    [],
  );
});

test('a missing or broken validity date still allows the follow-up reminder', () => {
  assert.deepEqual(
    attention([
      quote('none', { sentAt: daysAgo(9) }),
      quote('broken', { validUntil: 'not a date', sentAt: daysAgo(8) }),
    ]),
    [
      ['none', 'followUp', 9],
      ['broken', 'followUp', 8],
    ],
  );
});

test('orders expired, expiring soon, follow-up, stale draft', () => {
  assert.deepEqual(
    attention([
      quote('stale', { status: 'draft', updatedAt: daysAgo(20) }),
      quote('follow', { validUntil: '2026-12-31', sentAt: daysAgo(10) }),
      quote('soon', { validUntil: '2026-12-05' }),
      quote('past', { validUntil: '2026-11-20' }),
    ]).map(([id, reason]) => [id, reason]),
    [
      ['past', 'expired'],
      ['soon', 'expiringSoon'],
      ['follow', 'followUp'],
      ['stale', 'staleDraft'],
    ],
  );
});
