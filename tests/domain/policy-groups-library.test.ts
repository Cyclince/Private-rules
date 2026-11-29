import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALL_STARTER_TEMPLATE_TIERS,
  BUILTIN_CARDS,
  BUILTIN_CATALOG,
  BUILTIN_POLICY_GROUPS,
  BUILTIN_POLICY_GROUP_MAP,
  BUILTIN_STATIC_POOLS,
  LEGACY_CARD_ID_MAP,
  buildComplexityStarterTemplate,
  buildStarterTemplate,
  getBuiltinCard,
  getBuiltinPolicyGroup,
  resolvePolicyGroupIds,
} from '../../src/builtin';
import {
  ALWAYS_ENABLED_CARD_IDS,
  CANONICAL_BUILTIN_CARD_ORDER,
  WIZARD_SCENARIO_DEFINITIONS,
} from '../../src/domain/templates/quick-create';
import { CATALOG_CATEGORY_VALUES, appCardSchema } from '../../src/shared/schemas/card';

const EMOJI_RE = /[\u{1F1E6}-\u{1F1FF}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const PROBE_GROUP_TYPES = new Set(['url-test', 'fallback', 'load-balance']);

function loadMetaCubeXGeoFixture(): { raw: string; entries: Set<string> } {
  const fixturePath = resolve('tests/fixtures/metacubex-geo-names.txt');
  const raw = readFileSync(fixturePath, 'utf8');
  const entries = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    entries.add(trimmed);
  }
  return { raw, entries };
}

describe('B4-W11 built-in 83 policy groups library', () => {
  it('contains exact 83 policy groups (28 L1, 50 L2, 5 L3) matching schema and tier counts', () => {
    expect(BUILTIN_POLICY_GROUPS).toHaveLength(83);

    const byTier = { L1: 0, L2: 0, L3: 0 };
    const ids = new Set<string>();
    const slugs = new Set<string>();
    const poolIds = new Set(BUILTIN_STATIC_POOLS.map((pool) => pool.id));
    const categories = new Set<string>(CATALOG_CATEGORY_VALUES);

    let simpleCount = 0;
    let advancedCount = 0;
    let proDefaultCount = 0;
    let proExtCount = 0;

    for (const raw of BUILTIN_POLICY_GROUPS) {
      const card = appCardSchema.parse(raw);
      expect(ids.has(card.id), `duplicate policy group id: ${card.id}`).toBe(false);
      expect(slugs.has(card.slug), `duplicate policy group slug: ${card.slug}`).toBe(false);
      ids.add(card.id);
      slugs.add(card.slug);

      expect(card.origin).toBe('builtin');
      expect(categories.has(card.category)).toBe(true);
      expect(card.tier).toBeDefined();
      byTier[card.tier!] += 1;

      // No emoji in name or icon (icons rely on icon-pack keyword matching)
      expect(card.name, `emoji in policy group name: ${card.name}`).not.toMatch(EMOJI_RE);
      if (card.icon) {
        expect(card.icon, `emoji in policy group icon: ${card.icon}`).not.toMatch(EMOJI_RE);
      }

      // L2 groups must point to an existing parent group
      if (card.tier === 'L2') {
        expect(card.parent, `L2 group ${card.id} missing parent`).toBeTruthy();
        expect(BUILTIN_POLICY_GROUP_MAP.has(card.parent!), `L2 ${card.id} parent missing: ${card.parent}`).toBe(true);
      }

      // Recommended pools must exist in built-in pools
      for (const poolId of card.recommendedPools ?? []) {
        expect(poolIds.has(poolId), `unknown recommendedPool ${poolId} on ${card.id}`).toBe(true);
      }

      // DIRECT and REJECT must never enter url-test / fallback / load-balance groups
      if (PROBE_GROUP_TYPES.has(card.group.type)) {
        for (const candidate of card.group.candidates) {
          if (candidate.kind === 'builtin') {
            expect(['DIRECT', 'REJECT', 'REJECT-DROP']).not.toContain(candidate.id);
          }
        }
      }

      // Starter tier coverage
      const tiers = new Set(card.starterTiers ?? []);
      if (tiers.has('simple')) simpleCount += 1;
      if (tiers.has('advanced')) advancedCount += 1;
      if (tiers.has('pro')) proDefaultCount += 1;
      if (tiers.has('pro-ext')) proExtCount += 1;
      expect(tiers.has('pro') && tiers.has('pro-ext'), `${card.id} cannot be both pro and pro-ext`).toBe(false);
    }

    expect(byTier).toEqual({ L1: 28, L2: 50, L3: 5 });
    expect(simpleCount).toBe(9);
    expect(advancedCount).toBe(39);
    expect(proDefaultCount).toBe(60);
    expect(proExtCount).toBe(23);
    expect(proDefaultCount + proExtCount).toBe(83);
  });

  it('validates all BUILTIN_CARDS entries against appCardSchema without emoji icons', () => {
    expect(BUILTIN_CARDS.length).toBeGreaterThanOrEqual(83);
    const ids = new Set<string>();
    for (const raw of BUILTIN_CARDS) {
      const card = appCardSchema.parse(raw);
      expect(ids.has(card.id), `duplicate BUILTIN_CARDS id: ${card.id}`).toBe(false);
      ids.add(card.id);
      if (card.icon) {
        expect(card.icon, `emoji in BUILTIN_CARDS icon: ${card.id}`).not.toMatch(EMOJI_RE);
      }
    }
  });

  it('resolves every built-in card ID referenced by beta.3 starter templates and wizard definitions', () => {
    const referencedIds = new Set<string>();

    for (const tier of ALL_STARTER_TEMPLATE_TIERS) {
      const tpl = buildStarterTemplate(tier);
      for (const ref of tpl.baseBody.cards) {
        referencedIds.add(ref.cardId);
      }
      if (tpl.baseBody.final.kind === 'card') {
        referencedIds.add(tpl.baseBody.final.cardId);
      }
    }

    for (const complexity of ['simple', 'advanced', 'pro'] as const) {
      const tpl = buildComplexityStarterTemplate(complexity);
      for (const ref of tpl.baseBody.cards) {
        referencedIds.add(ref.cardId);
      }
      if (tpl.baseBody.final.kind === 'card') {
        referencedIds.add(tpl.baseBody.final.cardId);
      }
    }

    for (const scenario of WIZARD_SCENARIO_DEFINITIONS) {
      for (const cardId of scenario.cardIds) referencedIds.add(cardId);
    }
    for (const cardId of ALWAYS_ENABLED_CARD_IDS) referencedIds.add(cardId);
    for (const cardId of CANONICAL_BUILTIN_CARD_ORDER) referencedIds.add(cardId);

    expect(referencedIds.size).toBeGreaterThanOrEqual(25);

    for (const oldId of referencedIds) {
      expect(getBuiltinCard(oldId), `getBuiltinCard(${oldId}) returned undefined`).toBeDefined();
      if (!BUILTIN_POLICY_GROUP_MAP.has(oldId)) {
        expect(LEGACY_CARD_ID_MAP[oldId], `missing LEGACY_CARD_ID_MAP entry for ${oldId}`).toBeDefined();
      }
      const mappedIds = resolvePolicyGroupIds(oldId);
      expect(mappedIds.length, `resolvePolicyGroupIds(${oldId}) is empty`).toBeGreaterThan(0);
      for (const mappedId of mappedIds) {
        expect(BUILTIN_POLICY_GROUP_MAP.has(mappedId), `mapped id ${mappedId} missing`).toBe(true);
      }
      expect(getBuiltinPolicyGroup(oldId), `getBuiltinPolicyGroup(${oldId}) returned undefined`).toBeDefined();
    }
  });

  it('verifies every GeoSite and GeoIP name in built-in policy groups, cards, and catalog exists in MetaCubeX fixture', () => {
    const { raw, entries } = loadMetaCubeXGeoFixture();
    expect(raw).toContain('MetaCubeX/meta-rules-dat');
    expect(raw).toMatch(/# Date: \d{4}-\d{2}-\d{2}/);
    expect(entries.size).toBeGreaterThan(2000);

    const checkedGeosites = new Set<string>();
    const checkedGeoips = new Set<string>();

    for (const card of [...BUILTIN_POLICY_GROUPS, ...BUILTIN_CARDS]) {
      for (const matcher of card.matchers) {
        if (matcher.kind === 'geosite') {
          checkedGeosites.add(matcher.name);
          expect(
            entries.has(`geosite:${matcher.name}`),
            `missing MetaCubeX geosite: ${matcher.name} (${card.id})`,
          ).toBe(true);
        } else if (matcher.kind === 'geoip') {
          checkedGeoips.add(matcher.name);
          expect(entries.has(`geoip:${matcher.name}`), `missing MetaCubeX geoip: ${matcher.name} (${card.id})`).toBe(
            true,
          );
          if (BUILTIN_POLICY_GROUP_MAP.has(card.id)) {
            expect(matcher.noResolve, `geoip:${matcher.name} on ${card.id} must set noResolve`).toBe(true);
          }
        }
      }
    }

    for (const entry of BUILTIN_CATALOG) {
      if (entry.upstreamStatus === 'archived') continue;
      if (entry.geosite) {
        checkedGeosites.add(entry.geosite);
        expect(entries.has(`geosite:${entry.geosite}`), `missing catalog geosite: ${entry.geosite}`).toBe(true);
      }
      if (entry.geoip) {
        checkedGeoips.add(entry.geoip);
        expect(entries.has(`geoip:${entry.geoip}`), `missing catalog geoip: ${entry.geoip}`).toBe(true);
      }
    }

    expect(checkedGeosites.size).toBeGreaterThanOrEqual(80);
    expect(checkedGeoips.size).toBeGreaterThanOrEqual(7);
  });
});
