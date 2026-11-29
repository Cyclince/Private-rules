import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_REGION_POOL_CODES } from '../../src/builtin/pools';
import type { IconPackEntry } from '../../src/domain/templates/icons';
import { regionIconKeywords } from '../../src/web/lib/region-icon-keywords';
import { REGION_ICON_NAMES } from '../../src/web/lib/region-icon-names';
import {
  BLOCK_ICON_KINDS,
  blockIconImageCandidates,
  blockIconKeywords,
  isIconImageUrl,
  isIconKeyword,
  isIconImageProxyUnavailable,
  markIconImageProxyUnavailable,
  resetIconImageProxyState,
  resolveBlockIcon,
} from '../../src/web/lib/block-icon';

/**
 * B4-W2a (design r3 §1.3): every block icon is a pack image or a type-specific neutral
 * placeholder. The decision must prefer the user's choice, then a name keyword match, and it
 * must never fall back to a letter badge or to an emoji taken from the name or the stored field.
 */

const ENTRIES: readonly IconPackEntry[] = [
  {
    name: 'Hong_Kong',
    url: 'https://example.test/qure/Hong_Kong.png',
    pack: 'qure',
    packLabel: 'Qure',
  },
  { name: 'OpenAI', url: 'https://example.test/qure/OpenAI.png', pack: 'qure', packLabel: 'Qure' },
  { name: 'Proxy', url: 'https://example.test/qure/Proxy.png', pack: 'qure', packLabel: 'Qure' },
  { name: 'hk', url: 'https://example.test/lige/hk.png', pack: 'https://example.test/lige.json', packLabel: 'lige' },
];

describe('block icon decision (B4-W2a)', () => {
  it('uses the image address the user picked before anything else', () => {
    const result = resolveBlockIcon(
      { kind: 'pool', name: '香港节点', icon: 'https://cdn.example.test/my-hk.png' },
      ENTRIES,
    );
    expect(result).toEqual({ type: 'image', url: 'https://cdn.example.test/my-hk.png', source: 'user' });
  });

  it('resolves a picked pack entry name to that entry', () => {
    const result = resolveBlockIcon({ kind: 'group', name: '随便什么', icon: 'openai' }, ENTRIES);
    expect(result).toMatchObject({
      type: 'image',
      url: 'https://example.test/qure/OpenAI.png',
      source: 'user',
      entryName: 'OpenAI',
      packKey: 'qure',
    });
  });

  it('matches a block name by keyword, with Qure before the lower-priority pack', () => {
    const result = resolveBlockIcon(
      { kind: 'pool', name: '香港节点', icon: null, extraKeywords: ['HK', 'Hong Kong', '香港'] },
      ENTRIES,
    );
    expect(result).toMatchObject({
      type: 'image',
      url: 'https://example.test/qure/Hong_Kong.png',
      source: 'match',
      packKey: 'qure',
    });
    // `hk` exists in both packs; the pack order handed in wins (Qure first).
    expect(resolveBlockIcon({ kind: 'group', name: 'hk', icon: null }, ENTRIES)).toMatchObject({
      url: 'https://example.test/qure/Hong_Kong.png',
      packKey: 'qure',
    });
  });

  it('never renders a stored emoji, and never extracts one from the name', () => {
    // Legacy emoji stored in `icon`: ignored, then the name decides.
    const fromEmoji = resolveBlockIcon(
      { kind: 'group', name: '香港节点', icon: '🇭🇰', extraKeywords: ['香港'] },
      ENTRIES,
    );
    expect(fromEmoji).toMatchObject({ type: 'image', url: 'https://example.test/qure/Hong_Kong.png' });
    expect(JSON.stringify(fromEmoji)).not.toContain('🇭🇰');

    // Emoji comes from the name only when it is not the icon source: the tile must not print it.
    const emojiName = resolveBlockIcon({ kind: 'group', name: '🛡️ 隐私跟踪拦截', icon: '🛡️' }, ENTRIES);
    expect(emojiName.type).toBe('placeholder');
    expect(JSON.stringify(emojiName)).not.toContain('🛡️');

    // No pack entry and no match: a typed placeholder, never a first letter.
    expect(resolveBlockIcon({ kind: 'module', name: 'DNS 防泄漏', icon: '🔍' }, ENTRIES)).toEqual({
      type: 'placeholder',
      reason: 'unmatched',
    });
    expect(resolveBlockIcon({ kind: 'ruleset', name: '我的规则', icon: '' }, [])).toEqual({
      type: 'placeholder',
      reason: 'unspecified',
    });
  });

  it('keeps one placeholder kind per block type', () => {
    expect([...BLOCK_ICON_KINDS]).toEqual(['pool', 'group', 'module', 'ruleset', 'source', 'preserved']);
    for (const kind of BLOCK_ICON_KINDS) {
      expect(resolveBlockIcon({ kind, name: '未命名', icon: null }, [])).toEqual({
        type: 'placeholder',
        reason: 'unspecified',
      });
    }
  });

  it('recognizes image addresses and keyword text separately', () => {
    expect(isIconImageUrl('https://example.test/a.png')).toBe(true);
    expect(isIconImageUrl('/app-icons/x.png')).toBe(true);
    expect(isIconImageUrl('openai')).toBe(false);
    expect(isIconKeyword('openai')).toBe(true);
    expect(isIconKeyword('🇭🇰')).toBe(false);
    expect(isIconKeyword('⚡')).toBe(false);
    expect(isIconKeyword('   ')).toBe(false);
  });

  it('extracts name keywords without emoji, punctuation, digits or scaffolding words', () => {
    const emojiName = blockIconKeywords({ kind: 'pool', name: '🇭🇰 香港 节点池 01', icon: null });
    expect(emojiName).toContain('香港');
    expect(emojiName.join(' ')).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(blockIconKeywords({ kind: 'group', name: 'OpenAI 服务', icon: null })).toEqual(['OpenAI', '服务']);
    expect(blockIconKeywords({ kind: 'group', name: 'Proxy Go', icon: null })).toEqual(['Go']);
    // Region words are supplied by the pool/group variant; they are tried before name tokens.
    const withRegions = blockIconKeywords({
      kind: 'pool',
      name: '香港节点',
      icon: null,
      extraKeywords: ['HK', '香港'],
    });
    expect(withRegions.slice(0, 2)).toEqual(['HK', '香港']);
  });
});

describe('icon image loading plan (B4-W2a)', () => {
  it('tries the project cache proxy first, then the original address', () => {
    resetIconImageProxyState();
    expect(blockIconImageCandidates('https://example.test/a.png')).toEqual([
      `/api/icon-packs/image?url=${encodeURIComponent('https://example.test/a.png')}`,
      'https://example.test/a.png',
    ]);
    // Local files never go through the proxy.
    expect(blockIconImageCandidates('/app-icons/x.png')).toEqual(['/app-icons/x.png']);
  });

  it('drops the proxy attempt for the rest of the session once it is missing', () => {
    resetIconImageProxyState();
    expect(isIconImageProxyUnavailable()).toBe(false);
    markIconImageProxyUnavailable();
    expect(isIconImageProxyUnavailable()).toBe(true);
    expect(blockIconImageCandidates('https://example.test/a.png')).toEqual(['https://example.test/a.png']);
    resetIconImageProxyState();
    expect(blockIconImageCandidates('https://example.test/a.png')).toHaveLength(2);
  });
});

/* --------------------------------------------------------------------------------------------
 * Region-code matching (B4-W2a review follow-up).
 *
 * The offline fixtures are the repo's own slices of the real pack payloads
 * (`tests/fixtures/icon-packs/*.json`), so these assertions run against the actual entry names:
 * Qure `Hong_Kong` / `United_States` / `Korea`, lige `01Country/Hong Kong(1)` / `.../Netherlands(1)`.
 * ------------------------------------------------------------------------------------------ */

type SamplePack = { icons: Array<{ name: string; url: string }> };

async function loadSamplePack(file: string): Promise<IconPackEntry[]> {
  const raw = await readFile(resolve(process.cwd(), 'tests/fixtures/icon-packs', file), 'utf8');
  const payload = JSON.parse(raw) as SamplePack;
  const pack = file.includes('lige') ? 'https://example.test/ligeicon.json' : 'qure';
  const packLabel = file.includes('lige') ? 'lige' : 'Qure';
  return payload.icons.map((icon) => ({ ...icon, pack, packLabel }));
}

/**
 * Region codes whose entry is missing from the offline Qure slice. The real
 * `QureColor-All.json` ships `Netherlands.png`, but the repository's 52-entry sampling of it does
 * not, so this is a fixture gap rather than a product gap — lige covers it below.
 */
const MISSING_FROM_QURE_SLICE: ReadonlySet<string> = new Set(['NL']);

describe('region-code icon matching (B4-W2a review)', () => {
  it('resolves all 12 built-in region pools by code before any name keyword', async () => {
    const qure = await loadSamplePack('qure-sample.json');
    const lige = await loadSamplePack('lige-sample.json');

    expect([...BUILTIN_REGION_POOL_CODES]).toEqual([
      'HK',
      'TW',
      'JP',
      'SG',
      'US',
      'KR',
      'GB',
      'DE',
      'FR',
      'NL',
      'CA',
      'AU',
    ]);

    for (const code of BUILTIN_REGION_POOL_CODES) {
      expect(REGION_ICON_NAMES[code], `${code} needs candidates in REGION_ICON_NAMES`).toBeTruthy();
      const extraKeywords = regionIconKeywords(code === 'HK' ? '香港节点' : '节点', code);

      // The stored emoji `icon` and the bare name cannot resolve anything by themselves.
      expect(resolveBlockIcon({ kind: 'pool', name: '节点', icon: '🌐' }, qure)).toEqual({
        type: 'placeholder',
        reason: 'unmatched',
      });

      const fromQure = resolveBlockIcon({ kind: 'pool', name: '节点', icon: '🌐', region: code, extraKeywords }, qure);
      if (MISSING_FROM_QURE_SLICE.has(code)) {
        expect(fromQure).toEqual({ type: 'placeholder', reason: 'unmatched' });
        expect(
          resolveBlockIcon({ kind: 'pool', name: '节点', icon: '🌐', region: code, extraKeywords }, [...qure, ...lige]),
        ).toMatchObject({ type: 'image', source: 'match', packLabel: 'lige' });
      } else {
        expect(fromQure).toMatchObject({ type: 'image', source: 'match', packLabel: 'Qure' });
      }

      // With both packs enabled every built-in region pool gets a flag.
      expect(
        resolveBlockIcon({ kind: 'pool', name: '节点', icon: '🌐', region: code, extraKeywords }, [...qure, ...lige]),
      ).toMatchObject({ type: 'image', source: 'match' });
    }
  });

  it('uses the spelling each pack actually ships', async () => {
    const qure = await loadSamplePack('qure-sample.json');
    const lige = await loadSamplePack('lige-sample.json');
    const entryFor = (code: string, entries: readonly IconPackEntry[]) => {
      const result = resolveBlockIcon(
        { kind: 'pool', name: '节点', icon: null, region: code, extraKeywords: regionIconKeywords('节点', code) },
        entries,
      );
      return result.type === 'image' ? result.entryName : result;
    };

    expect(entryFor('HK', qure)).toBe('Hong_Kong');
    expect(entryFor('US', qure)).toBe('United_States');
    // Qure says `Korea`; the region dictionary says "South Korea".
    expect(entryFor('KR', qure)).toBe('Korea');
    expect(entryFor('GB', qure)).toBe('United_Kingdom');
    expect(entryFor('TW', qure)).toBe('Taiwan');
    // lige keeps a directory prefix and a serial number; the matcher normalizes them.
    expect(entryFor('NL', [...qure, ...lige])).toBe('01Country/Netherlands(1)');
    expect(entryFor('HK', [...qure, ...lige])).toBe('Hong_Kong');
  });

  it('lets a region code win over unrelated words in the pool name', async () => {
    const qure = await loadSamplePack('qure-sample.json');
    const result = resolveBlockIcon(
      {
        kind: 'pool',
        name: '🇯🇵 YouTube 日本节点',
        icon: '🇯🇵',
        region: 'JP',
        extraKeywords: regionIconKeywords('🇯🇵 YouTube 日本节点', 'JP'),
      },
      qure,
    );
    expect(result).toMatchObject({ type: 'image', entryName: 'Japan', source: 'match' });
  });
});
