import { describe, expect, it } from 'vitest';
import {
  deriveUsagePeriodKey,
  evaluateUsageAlerts,
  fallbackPeriodKey,
  formatByteSize,
  isNodeCountDrop,
  parseSubscriptionUserInfo,
  remainingDays,
  usagePercent,
  usageRatio,
  usedBytes,
  type SubscriptionAlertKind,
  type SubscriptionUsage,
} from '../../src/domain/nodes/subscription-usage';

const GB = 1024 ** 3;
const observedAt = '2026-11-28T00:00:00.000Z';

function usage(overrides: Partial<SubscriptionUsage> = {}): SubscriptionUsage {
  return { uploadBytes: 0, downloadBytes: 0, totalBytes: null, expireAt: null, ...overrides };
}

describe('subscription-userinfo parsing', () => {
  it('parses the canonical header into bytes and an ISO expiry', () => {
    expect(parseSubscriptionUserInfo('upload=1024; download=2048; total=107374182400; expire=1798761600')).toEqual({
      uploadBytes: 1024,
      downloadBytes: 2048,
      totalBytes: 107374182400,
      expireAt: new Date(1798761600 * 1000).toISOString(),
    });
  });

  it('is case-insensitive, tolerates whitespace and quoted values, and ignores unknown fields', () => {
    const parsed = parseSubscriptionUserInfo(
      ' Upload = "305" ;DOWNLOAD=7; TOTAL=1000000; expire=1798761600; refill=9 ',
    );
    expect(parsed).toMatchObject({ uploadBytes: 305, downloadBytes: 7, totalBytes: 1000000 });
    expect(parsed?.expireAt).toBe(new Date(1798761600 * 1000).toISOString());
  });

  it('keeps partial data when fields are missing', () => {
    expect(parseSubscriptionUserInfo('download=42')).toEqual({
      uploadBytes: null,
      downloadBytes: 42,
      totalBytes: null,
      expireAt: null,
    });
    expect(parseSubscriptionUserInfo('expire=1798761600')).toEqual({
      uploadBytes: null,
      downloadBytes: null,
      totalBytes: null,
      expireAt: new Date(1798761600 * 1000).toISOString(),
    });
  });

  it('ignores invalid values instead of failing the whole header', () => {
    const parsed = parseSubscriptionUserInfo('upload=abc; download=-5; total=12.5; expire=nope; upload=10; total=500');
    expect(parsed).toEqual({ uploadBytes: 10, downloadBytes: null, totalBytes: 500, expireAt: null });
  });

  it('treats total=0 and expire=0 as "unknown" and drops a header without usable fields', () => {
    expect(parseSubscriptionUserInfo('total=0; expire=0; upload=3')).toEqual({
      uploadBytes: 3,
      downloadBytes: null,
      totalBytes: null,
      expireAt: null,
    });
    expect(parseSubscriptionUserInfo('total=0')).toBeNull();
    expect(parseSubscriptionUserInfo('garbage; nope=1')).toBeNull();
    expect(parseSubscriptionUserInfo('')).toBeNull();
    expect(parseSubscriptionUserInfo(undefined)).toBeNull();
  });

  it('tolerates millisecond expiry stamps and ISO expiry strings, but rejects absurd dates', () => {
    expect(parseSubscriptionUserInfo('expire=1798761600000')?.expireAt).toBe(new Date(1798761600 * 1000).toISOString());
    expect(parseSubscriptionUserInfo('expire=2027-01-01T00:00:00Z')?.expireAt).toBe('2027-01-01T00:00:00.000Z');
    expect(parseSubscriptionUserInfo('expire=999999999999999999')).toBeNull();
  });
});

describe('subscription usage helpers', () => {
  it('computes used bytes, ratios, percentages and remaining days', () => {
    const info = usage({ uploadBytes: 10 * GB, downloadBytes: 30 * GB, totalBytes: 100 * GB });
    expect(usedBytes(info)).toBe(40 * GB);
    expect(usageRatio(info)).toBeCloseTo(0.4);
    expect(usagePercent(info)).toBe(40);
    expect(usagePercent(usage({ uploadBytes: 99 * GB, totalBytes: 100 * GB }))).toBe(99);
    expect(usageRatio(usage({ uploadBytes: 1, totalBytes: null }))).toBeNull();
    expect(usedBytes(usage({ uploadBytes: null, downloadBytes: null }))).toBeNull();

    const now = Date.parse('2026-11-28T00:00:00.000Z');
    expect(remainingDays('2026-12-05T00:00:00.000Z', now)).toBe(7);
    expect(remainingDays('2026-11-28T12:00:00.000Z', now)).toBe(1);
    expect(remainingDays('2026-11-27T00:00:00.000Z', now)).toBe(-1);
    expect(remainingDays(null, now)).toBeNull();
    expect(remainingDays('not-a-date', now)).toBeNull();
  });

  it('formats byte sizes with binary units', () => {
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(1024)).toBe('1 KB');
    expect(formatByteSize(1536)).toBe('1.5 KB');
    expect(formatByteSize(100 * GB)).toBe('100 GB');
    expect(formatByteSize(1.25 * 1024 ** 4)).toBe('1.3 TB');
    expect(formatByteSize(null)).toBeNull();
    expect(formatByteSize(-1)).toBeNull();
  });

  it('detects a >=50% node drop without flagging the first fetch', () => {
    expect(isNodeCountDrop(null, 10)).toBe(false);
    expect(isNodeCountDrop(0, 0)).toBe(false);
    expect(isNodeCountDrop(40, 40)).toBe(false);
    expect(isNodeCountDrop(40, 21)).toBe(false);
    expect(isNodeCountDrop(40, 20)).toBe(true);
    expect(isNodeCountDrop(40, 3)).toBe(true);
  });
});

describe('billing period keys', () => {
  it('starts a new period on the first observation and keeps it while nothing changes', () => {
    const first = usage({ uploadBytes: 10, downloadBytes: 10, totalBytes: 1000, expireAt: '2027-01-01T00:00:00.000Z' });
    const key = deriveUsagePeriodKey(null, first, observedAt);
    expect(key).toBe('2027-01-01T00:00:00.000Z|1000|2026-11-28T00:00:00.000Z');
    const previous = { periodKey: key, ...first };
    const next = usage({ uploadBytes: 15, downloadBytes: 15, totalBytes: 1000, expireAt: first.expireAt });
    expect(deriveUsagePeriodKey(previous, next, '2026-11-28T01:00:00.000Z')).toBe(key);
  });

  it('starts a new period when total or expiry changes, or usage drops', () => {
    const first = usage({ uploadBytes: 10, downloadBytes: 10, totalBytes: 1000, expireAt: '2027-01-01T00:00:00.000Z' });
    const previous = { periodKey: 'period-a', ...first };
    expect(
      deriveUsagePeriodKey(
        previous,
        usage({ uploadBytes: 10, downloadBytes: 10, totalBytes: 2000, expireAt: first.expireAt }),
        '2026-11-28T01:00:00.000Z',
      ),
    ).not.toBe('period-a');
    expect(
      deriveUsagePeriodKey(
        previous,
        usage({ uploadBytes: 10, downloadBytes: 10, totalBytes: 1000, expireAt: '2027-02-01T00:00:00.000Z' }),
        '2026-11-28T01:00:00.000Z',
      ),
    ).not.toBe('period-a');
    expect(
      deriveUsagePeriodKey(
        previous,
        usage({ uploadBytes: 1, downloadBytes: 1, totalBytes: 1000, expireAt: first.expireAt }),
        '2026-11-28T01:00:00.000Z',
      ),
    ).not.toBe('period-a');
  });

  it('has a monthly fallback period for alerts without usage data', () => {
    expect(fallbackPeriodKey(Date.parse('2026-11-28T00:00:00.000Z'))).toBe('auto:2026-11');
    expect(fallbackPeriodKey(Date.parse('2026-12-01T00:00:00.000Z'))).toBe('auto:2026-12');
  });
});

describe('usage alert evaluation', () => {
  const now = Date.parse('2026-11-28T00:00:00.000Z');
  const handled = (...kinds: SubscriptionAlertKind[]) => new Set<SubscriptionAlertKind>(kinds);

  it('raises the 80% threshold once and stops repeating it in the same period', () => {
    const info = usage({ downloadBytes: 82, totalBytes: 100 });
    const first = evaluateUsageAlerts({ usage: info, nowMs: now, alreadyHandled: handled() });
    expect(first.reached).toEqual(['traffic80']);
    expect(first.send).toEqual(['traffic80']);

    const again = evaluateUsageAlerts({
      usage: usage({ downloadBytes: 90, totalBytes: 100 }),
      nowMs: now,
      alreadyHandled: handled('traffic80'),
    });
    expect(again.send).toEqual([]);
  });

  it('sends only the highest newly crossed traffic alert but marks the lower one as handled', () => {
    const evaluation = evaluateUsageAlerts({
      usage: usage({ downloadBytes: 96, totalBytes: 100 }),
      nowMs: now,
      alreadyHandled: handled(),
    });
    expect(evaluation.reached).toEqual(['traffic95', 'traffic80']);
    expect(evaluation.send).toEqual(['traffic95']);
  });

  it('alerts 7 days and 1 day before expiry, once each', () => {
    const sevenDays = evaluateUsageAlerts({
      usage: usage({ expireAt: '2026-12-05T00:00:00.000Z' }),
      nowMs: now,
      alreadyHandled: handled(),
    });
    expect(sevenDays.send).toEqual(['expire7']);

    const oneDay = evaluateUsageAlerts({
      usage: usage({ expireAt: '2026-11-28T12:00:00.000Z' }),
      nowMs: now,
      alreadyHandled: handled('expire7'),
    });
    expect(oneDay.reached).toEqual(['expire1', 'expire7']);
    expect(oneDay.send).toEqual(['expire1']);

    expect(
      evaluateUsageAlerts({
        usage: usage({ expireAt: '2026-12-06T00:00:00.000Z' }),
        nowMs: now,
        alreadyHandled: handled(),
      }).send,
    ).toEqual([]);
  });

  it('resets thresholds in a new billing period', () => {
    const evaluation = evaluateUsageAlerts({
      usage: usage({ downloadBytes: 96, totalBytes: 100 }),
      nowMs: now,
      alreadyHandled: handled(),
    });
    expect(evaluation.send).toEqual(['traffic95']);
    // New period = empty handled ledger again
    expect(
      evaluateUsageAlerts({
        usage: usage({ downloadBytes: 96, totalBytes: 100 }),
        nowMs: now,
        alreadyHandled: handled(),
      }).send,
    ).toEqual(['traffic95']);
  });

  it('reports a node drop only when it was not already handled', () => {
    const evaluation = evaluateUsageAlerts({ usage: null, nowMs: now, alreadyHandled: handled(), nodeDrop: true });
    expect(evaluation.reached).toEqual(['node_drop']);
    expect(evaluation.send).toEqual(['node_drop']);
    expect(
      evaluateUsageAlerts({ usage: null, nowMs: now, alreadyHandled: handled('node_drop'), nodeDrop: true }).send,
    ).toEqual([]);
  });
});
