import { describe, expect, it } from 'vitest';
import { buildLastPullMap, clientKindMessageKey, pullAgeMessage, type PullStatsPayload } from '../../src/web/lib/pulls';

const payload: PullStatsPayload = {
  days: ['2026-11-27', '2026-11-28', '2026-11-29'],
  daily: [
    { day: '2026-11-27', count: 0, notModified: 0 },
    { day: '2026-11-28', count: 2, notModified: 1 },
    { day: '2026-11-29', count: 1, notModified: 0 },
  ],
  total: 3,
  totalNotModified: 1,
  top: [],
  lastPull: [
    {
      type: 'ruleset',
      id: 'alpha',
      lastPulledAt: '2026-11-29T11:57:00.000Z',
      clientKind: 'surge',
      windowCount: 3,
    },
    {
      type: 'publication',
      id: 'pub-1',
      lastPulledAt: '2026-11-29T09:00:00.000Z',
      clientKind: 'mihomo',
      windowCount: 0,
    },
  ],
};

describe('pull statistics view helpers (B4-W3b)', () => {
  it('indexes the latest pull per ruleset/publication by object key', () => {
    const map = buildLastPullMap(payload);
    expect(map.get('ruleset:alpha')).toEqual({
      at: '2026-11-29T11:57:00.000Z',
      clientKind: 'surge',
      count: 3,
    });
    expect(map.get('publication:pub-1')).toMatchObject({ clientKind: 'mihomo', count: 0 });
    expect(buildLastPullMap(undefined).size).toBe(0);
  });

  it('maps every client category to a message key and unknown values to other', () => {
    expect(clientKindMessageKey('quantumultx')).toBe('pulls.clientQuantumultX');
    expect(clientKindMessageKey('browser')).toBe('pulls.clientBrowser');
    expect(clientKindMessageKey('surge')).toBe('pulls.clientSurge');
    expect(clientKindMessageKey('something-else' as never)).toBe('pulls.clientOther');
  });

  it('describes ages without inventing a timestamp', () => {
    const now = Date.parse('2026-11-29T12:00:00.000Z');
    expect(pullAgeMessage('2026-11-29T11:57:00.000Z', now)).toEqual({ key: 'pulls.minutesAgo', count: 3 });
    expect(pullAgeMessage('2026-11-29T09:00:00.000Z', now)).toEqual({ key: 'pulls.hoursAgo', count: 3 });
    expect(pullAgeMessage('2026-11-26T12:00:00.000Z', now)).toEqual({ key: 'pulls.daysAgo', count: 3 });
    expect(pullAgeMessage('2026-11-29T11:59:30.000Z', now)).toEqual({ key: 'pulls.justNow', count: 0 });
    expect(pullAgeMessage('bad', now)).toBeNull();
  });
});
