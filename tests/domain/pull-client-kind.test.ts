import { describe, expect, it } from 'vitest';
import { classifyPullClientKind, PULL_CLIENT_KINDS } from '../../src/domain/stats/client-kind';
import { pullObjectIdForRulesetSlug, pullObjectKey } from '../../src/domain/stats/pull-identity';
import { describePullAge, pullDayKey, pullDayKeys } from '../../src/shared/stats/pull-age';

describe('pull client category classification (B4-W3b)', () => {
  it.each([
    ['clash-verge/v2.5.1', 'mihomo'],
    ['mihomo/v1.18.2', 'mihomo'],
    ['FlClash/0.8.77', 'mihomo'],
    ['Stash/2.4.0 CFNetwork/1494.0.7 Darwin/23.4.0', 'stash'],
    ['Surge/5.8.0', 'surge'],
    ['Surfboard/2.24.0', 'surge'],
    ['Loon/3.2.1', 'loon'],
    ['Quantumult X/1.0.30', 'quantumultx'],
    ['Shadowrocket/2.2.42', 'shadowrocket'],
    ['sing-box 1.10.0', 'singbox'],
    ['SFA/1.10.0 (sing-box)', 'singbox'],
    ['Karing/1.0.31', 'singbox'],
    ['Hiddify/2.0.5', 'singbox'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15', 'browser'],
    ['curl/8.4.0', 'other'],
    ['', 'other'],
  ] as const)('maps %j to %s', (userAgent, expected) => {
    expect(classifyPullClientKind(userAgent)).toBe(expected);
  });

  it('always returns one of the documented categories and never the raw UA', () => {
    const kind = classifyPullClientKind('Surge/5.8.0 (private-token 203.0.113.9)');
    expect(PULL_CLIENT_KINDS).toContain(kind);
    expect(kind).toBe('surge');
    expect(String(kind)).not.toContain('Surge/');
  });

  it('handles missing User-Agent as other', () => {
    expect(classifyPullClientKind(undefined)).toBe('other');
    expect(classifyPullClientKind(null)).toBe('other');
  });
});

describe('pull identity and day keys', () => {
  it('normalizes ruleset slugs so every file suffix shares one counter row', () => {
    expect(pullObjectIdForRulesetSlug('Drill-Added')).toBe('drill-added');
    expect(pullObjectIdForRulesetSlug('drill-added')).toBe('drill-added');
    expect(pullObjectKey('publication', 'pub-1')).toBe('publication:pub-1');
  });

  it('builds the last N UTC day keys ending today', () => {
    const now = Date.parse('2026-11-29T12:00:00.000Z');
    expect(pullDayKey(now)).toBe('2026-11-29');
    expect(pullDayKeys(now, 3)).toEqual(['2026-11-27', '2026-11-28', '2026-11-29']);
  });
});

describe('relative pull age', () => {
  const now = Date.parse('2026-11-29T12:00:00.000Z');
  it.each([
    ['2026-11-29T11:59:30.000Z', { unit: 'justNow', value: 0 }],
    ['2026-11-29T11:57:00.000Z', { unit: 'minutes', value: 3 }],
    ['2026-11-29T09:00:00.000Z', { unit: 'hours', value: 3 }],
    ['2026-11-26T12:00:00.000Z', { unit: 'days', value: 3 }],
  ] as const)('describes %s', (iso, expected) => {
    expect(describePullAge(iso, now)).toEqual(expected);
  });

  it('returns null for missing or invalid timestamps and never goes negative', () => {
    expect(describePullAge(null, now)).toBeNull();
    expect(describePullAge('not-a-date', now)).toBeNull();
    expect(describePullAge('2026-11-29T13:00:00.000Z', now)).toEqual({ unit: 'justNow', value: 0 });
  });
});
