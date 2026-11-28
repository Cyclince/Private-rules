import { describe, expect, it } from 'vitest';
import { LOW_RATE_POOL, RESIDENTIAL_POOL } from '../../src/builtin/pools';
import { buildPoolFilterChips, summarizePoolFilter } from '../../src/web/components/pools/pool-filter-summary';

describe('node pool filter summary (B4-W6b)', () => {
  it('reads plain keyword alternatives as a word list', () => {
    expect(summarizePoolFilter('家宽|原生|店宽')).toEqual({ kind: 'keywords', words: ['家宽', '原生', '店宽'] });
  });

  it('unwraps the boundary guards we author around latin keywords', () => {
    expect(summarizePoolFilter('(?:^|[^A-Za-z])foo(?:$|[^A-Za-z])')).toEqual({ kind: 'keywords', words: ['foo'] });
    expect(summarizePoolFilter('(?:^|[^A-Za-z])(?:ISP|Comcast|AT&T)(?:$|[^A-Za-z])')).toEqual({
      kind: 'keywords',
      words: ['ISP', 'Comcast', 'AT&T'],
    });
  });

  it('keeps readable keywords but drops the fragments it cannot read', () => {
    const summary = summarizePoolFilter('低倍率|low[ _-]?rate|(?:^|[^0-9.])0?\\.\\d+');
    expect(summary).toEqual({ kind: 'keywords', words: ['低倍率'] });
  });

  it('deduplicates case-insensitively while keeping the first spelling', () => {
    expect(summarizePoolFilter('Gaming|gaming|Game')).toEqual({ kind: 'keywords', words: ['Gaming', 'Game'] });
  });

  it('falls back to a custom rule when nothing is readable', () => {
    expect(summarizePoolFilter('\\d{3}')).toEqual({ kind: 'custom' });
    expect(summarizePoolFilter('(?=foo)bar')).toEqual({ kind: 'custom' });
    expect(summarizePoolFilter('')).toEqual({ kind: 'none' });
    expect(summarizePoolFilter(null)).toEqual({ kind: 'none' });
    expect(summarizePoolFilter('   ')).toEqual({ kind: 'none' });
  });

  it('truncates the chips the card shows to the first few keywords', () => {
    const chips = buildPoolFilterChips('家宽|原生|店宽|住宅|ISP', '到期|官网');
    expect(chips).toEqual([
      { key: 'include', words: ['家宽', '原生', '店宽'], total: 5, custom: false },
      { key: 'exclude', words: ['到期', '官网'], total: 2, custom: false },
    ]);
  });

  it('marks unreadable patterns as custom chips instead of leaking the pattern', () => {
    expect(buildPoolFilterChips('\\d{3}', undefined)).toEqual([{ key: 'include', words: [], total: 0, custom: true }]);
    expect(buildPoolFilterChips(undefined, '\\d{3}')).toEqual([{ key: 'exclude', words: [], total: 0, custom: true }]);
    expect(buildPoolFilterChips(undefined, undefined)).toEqual([]);
  });

  it('summarizes the real built-in trait pools without any regex syntax', () => {
    const lowRate = summarizePoolFilter(LOW_RATE_POOL.include);
    expect(lowRate.kind).toBe('keywords');
    expect(lowRate.kind === 'keywords' ? lowRate.words.slice(0, 3) : []).toEqual(['低倍率', '低倍', '免费']);

    const residential = summarizePoolFilter(RESIDENTIAL_POOL.include);
    expect(residential.kind).toBe('keywords');
    const words = residential.kind === 'keywords' ? residential.words : [];
    expect(words).toContain('家宽');
    expect(words).toContain('原生');
    expect(words).toContain('ISP');
    expect(words.some((word) => /[()[\]\\^$*+?]/.test(word))).toBe(false);
  });
});
