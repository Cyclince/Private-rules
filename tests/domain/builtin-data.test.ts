import { describe, expect, it } from 'vitest';
import {
  BLACKMATRIX7_CATALOG_MIGRATIONS,
  BUILTIN_CARDS,
  BUILTIN_CATALOG,
  BUILTIN_TEMPLATES,
  CATALOG_PROVIDERS,
  LEGACY_STARTER_TIERS,
  METACUBEX_GEO_BASE,
  STARTER_TEMPLATE_TIERS,
  applyBlackmatrix7CatalogMigration,
  buildStarterTemplate,
  getBlackmatrix7Migration,
  isBlackmatrix7Url,
  normalizeStarterTier,
} from '../../src/builtin';
import { checkStageOrdering, resolveTemplateCards, validateTemplateGraph } from '../../src/domain/templates';
import {
  CATALOG_CATEGORY_VALUES,
  LEGACY_CATALOG_CATEGORY_VALUES,
  appCardSchema,
  catalogEntrySchema,
  templateSchema,
} from '../../src/shared/schemas';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody } from '../../src/shared/schemas/template';

describe('built-in catalog, starter cards, and 3-tier starter templates', () => {
  it('validates every built-in catalog entry against catalogEntrySchema and verifies provider/parent attribution', () => {
    expect(BUILTIN_CATALOG.length).toBeGreaterThanOrEqual(30);
    const ids = new Set<string>();
    const categoriesSeen = new Set<string>();

    for (const entry of BUILTIN_CATALOG) {
      const parsed = catalogEntrySchema.parse(entry);
      expect(ids.has(parsed.id)).toBe(false);
      ids.add(parsed.id);
      categoriesSeen.add(parsed.category);
      expect(CATALOG_PROVIDERS[parsed.provider]).toBeDefined();
      expect(parsed.sourceUrl).toMatch(/^https:\/\//);
    }

    // Categories must all come from the 15 current ids (r2 §4.2), never a legacy id.
    const primaryCategories = new Set<string>(CATALOG_CATEGORY_VALUES);
    for (const category of categoriesSeen) {
      expect(primaryCategories.has(category)).toBe(true);
      expect(LEGACY_CATALOG_CATEGORY_VALUES as readonly string[]).not.toContain(category);
    }
    // The rule catalog covers most categories; shopping groups need dedicated rules (D14 draft).
    expect(categoriesSeen.size).toBeGreaterThanOrEqual(12);

    // Every parentId references an existing catalog entry
    for (const entry of BUILTIN_CATALOG) {
      if (entry.parentId) {
        expect(ids.has(entry.parentId)).toBe(true);
      }
      // Every blackmatrix7 entry (if any remain unmapped) must carry upstreamStatus
      if (entry.provider === 'blackmatrix7') {
        expect(entry.upstreamStatus).toBe('archived');
      }
    }
  });

  it('validates blackmatrix7 -> MetaCubeX catalog migration mapping and invariants', () => {
    const catalogById = new Map(BUILTIN_CATALOG.map((entry) => [entry.id, entry]));
    const migrationIds = new Set<string>();

    expect(CATALOG_PROVIDERS.blackmatrix7.license).toBe('GPL-2.0');
    expect(CATALOG_PROVIDERS.blackmatrix7.attributionNote.toLowerCase()).toContain('archived');

    for (const mapping of BLACKMATRIX7_CATALOG_MIGRATIONS) {
      expect(migrationIds.has(mapping.catalogId)).toBe(false);
      migrationIds.add(mapping.catalogId);

      const entry = catalogById.get(mapping.catalogId);
      expect(entry, `missing catalogId ${mapping.catalogId}`).toBeDefined();

      if (mapping.geosite) {
        expect(entry!.provider).toBe('metacubex');
        expect(entry!.sourceUrl).toBe(`${METACUBEX_GEO_BASE}/geosite/${mapping.geosite}.list`);
        expect(entry!.behavior).toBe('domain');
        expect(entry!.format).toBe('text');
        expect(entry!.geosite).toBe(mapping.geosite);
        expect(entry!.geoip).toBe(mapping.geoip);
        expect(entry!.upstreamStatus).toBeUndefined();
      } else {
        expect(entry!.provider).toBe('blackmatrix7');
        expect(entry!.upstreamStatus).toBe('archived');
      }

      if (mapping.geoip) {
        expect(mapping.noResolve).toBe(true);
      }
    }

    // All 5 pre-existing MetaCubeX entries also carry geosite / geoip metadata
    expect(catalogById.get('ai-all')?.geosite).toBe('category-ai-!cn');
    expect(catalogById.get('ads-all')?.geosite).toBe('category-ads-all');
    expect(catalogById.get('domestic-china-domain')?.geosite).toBe('cn');
    expect(catalogById.get('domestic-china-ip')?.geoip).toBe('cn');
    expect(catalogById.get('infra-gfw')?.geosite).toBe('gfw');

    // Preserved parentId hierarchy on migrated entries
    expect(catalogById.get('ai-openai')?.parentId).toBe('ai-all');
    expect(catalogById.get('ai-claude')?.parentId).toBe('ai-all');
    expect(catalogById.get('ai-gemini')?.parentId).toBe('ai-all');
    expect(catalogById.get('ai-copilot')?.parentId).toBe('ai-all');
    expect(catalogById.get('streaming-youtube')?.parentId).toBe('infra-google');
    expect(catalogById.get('streaming-netflix')?.parentId).toBe('streaming-global');
    expect(catalogById.get('streaming-disney')?.parentId).toBe('streaming-global');
    expect(catalogById.get('streaming-spotify')?.parentId).toBe('streaming-global');
    expect(catalogById.get('streaming-tiktok')?.parentId).toBe('streaming-global');
    expect(catalogById.get('streaming-apple-tv')?.parentId).toBe('infra-apple');
    expect(catalogById.get('gaming-steam')?.parentId).toBe('gaming-all');
    expect(catalogById.get('gaming-steam-cn')?.parentId).toBe('gaming-steam');
    expect(catalogById.get('gaming-epic')?.parentId).toBe('gaming-all');
    expect(catalogById.get('infra-google-fcm')?.parentId).toBe('infra-google');
    expect(catalogById.get('infra-onedrive')?.parentId).toBe('infra-microsoft');

    // Pure helper migrates mapped legacy entries and marks unmapped entries as archived
    expect(getBlackmatrix7Migration('social-telegram')?.geoip).toBe('telegram');
    expect(getBlackmatrix7Migration('social-telegram')?.noResolve).toBe(true);

    const legacyOpenAi = catalogEntrySchema.parse({
      id: 'ai-openai',
      provider: 'blackmatrix7',
      parentId: 'ai-all',
      name: 'OpenAI / ChatGPT',
      aliases: ['OpenAI'],
      category: 'ai',
      defaultRoute: 'proxy',
      sourceUrl: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/OpenAI/OpenAI.list',
      behavior: 'classical',
      format: 'text',
    });
    expect(applyBlackmatrix7CatalogMigration(legacyOpenAi)).toEqual({
      ...legacyOpenAi,
      provider: 'metacubex',
      sourceUrl: `${METACUBEX_GEO_BASE}/geosite/openai.list`,
      behavior: 'domain',
      format: 'text',
      geosite: 'openai',
    });

    const unmappedLegacy = catalogEntrySchema.parse({
      id: 'custom-bm7-unmapped',
      provider: 'blackmatrix7',
      name: 'Unmapped Legacy',
      aliases: [],
      category: 'other',
      defaultRoute: 'proxy',
      sourceUrl: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/Custom/Custom.list',
      behavior: 'classical',
      format: 'text',
    });
    expect(applyBlackmatrix7CatalogMigration(unmappedLegacy)).toEqual({
      ...unmappedLegacy,
      upstreamStatus: 'archived',
    });
    expect(isBlackmatrix7Url(unmappedLegacy.sourceUrl)).toBe(true);
    expect(isBlackmatrix7Url(`${METACUBEX_GEO_BASE}/geosite/openai.list`)).toBe(false);
  });

  it('validates ~25+ starter app cards against appCardSchema with unique IDs and slugs', () => {
    expect(BUILTIN_CARDS.length).toBeGreaterThanOrEqual(25);
    const ids = new Set<string>();
    const slugs = new Set<string>();
    const categoriesSeen = new Set<string>();

    for (const card of BUILTIN_CARDS) {
      const parsed = appCardSchema.parse(card);
      expect(ids.has(parsed.id)).toBe(false);
      expect(slugs.has(parsed.slug)).toBe(false);
      ids.add(parsed.id);
      slugs.add(parsed.slug);
      categoriesSeen.add(parsed.category);
    }

    // Every starter card uses one of the 15 current categories; the remaining categories
    // (finance, shopping) ship in the D14 draft before they get built-in cards.
    const primaryCategories = new Set<string>(CATALOG_CATEGORY_VALUES);
    for (const category of categoriesSeen) {
      expect(primaryCategories.has(category)).toBe(true);
      expect(LEGACY_CATALOG_CATEGORY_VALUES as readonly string[]).not.toContain(category);
    }
    expect(categoriesSeen.size).toBeGreaterThanOrEqual(12);
  });

  it.each(STARTER_TEMPLATE_TIERS)(
    'validates %s starter template schema, stage order, and acyclic group graph in both select and fallback modes',
    (tier) => {
      for (const groupMode of ['select', 'fallback'] as const) {
        for (const output of ['full', 'minimal'] as const) {
          const tpl = buildStarterTemplate(tier, { groupMode, output });
          const parsed = templateSchema.parse(tpl);

          expect(parsed.baseBody.groupMode).toBe(groupMode);
          expect(parsed.baseBody.output).toBe(output);

          const graph = validateTemplateGraph(parsed.baseBody, BUILTIN_CARDS);
          expect(graph.cycles).toEqual([]);
          expect(graph.missingRefs).toEqual([]);
          expect(graph.disabledRefs).toEqual([]);
          expect(graph.ok).toBe(true);

          const stageViolations = checkStageOrdering(parsed.baseBody.cards, BUILTIN_CARDS);
          expect(stageViolations).toEqual([]);
        }
      }
    },
  );

  it('applies template-level groupMode toggle to business cards without affecting terminal/direct-first groups', () => {
    expect(BUILTIN_TEMPLATES).toHaveLength(3);
    expect(BUILTIN_TEMPLATES.map((t) => t.slug)).toEqual(['starter-less', 'starter-recommended', 'starter-all']);

    // Legacy 4-tier aliases map cleanly to the 3 canonical tiers while preserving legacy slugs
    expect(normalizeStarterTier('minimal')).toBe('less');
    expect(normalizeStarterTier('light')).toBe('less');
    expect(normalizeStarterTier('standard')).toBe('recommended');
    expect(normalizeStarterTier('heavy')).toBe('all');
    for (const legacyTier of LEGACY_STARTER_TIERS) {
      const legacyTpl = buildStarterTemplate(legacyTier);
      expect(legacyTpl.slug).toBe(`starter-${legacyTier}`);
      expect(templateSchema.parse(legacyTpl)).toBeTruthy();
      expect(validateTemplateGraph(legacyTpl.baseBody, BUILTIN_CARDS).ok).toBe(true);
    }

    const stdSelect = buildStarterTemplate('recommended', { groupMode: 'select' });
    const stdFallback = buildStarterTemplate('recommended', { groupMode: 'fallback' });

    const resolvedSelect = resolveTemplateCards(stdSelect.baseBody, BUILTIN_CARDS);
    const resolvedFallback = resolveTemplateCards(stdFallback.baseBody, BUILTIN_CARDS);

    expect(resolvedSelect.cards.find((c) => c.cardId === 'openai')?.effectiveGroupType).toBe('select');
    const openaiFallback = resolvedFallback.cards.find((c) => c.cardId === 'openai');
    expect(openaiFallback?.effectiveGroupType).toBe('fallback');
    expect(openaiFallback?.effective.group.test?.url).toBeTruthy();

    // Terminal / direct-first groups remain `select` even in fallback mode
    expect(resolvedFallback.cards.find((c) => c.cardId === 'ad-block')?.effectiveGroupType).toBe('select');
    expect(resolvedFallback.cards.find((c) => c.cardId === 'lan-direct')?.effectiveGroupType).toBe('select');
    expect(resolvedFallback.cards.find((c) => c.cardId === 'domestic-direct')?.effectiveGroupType).toBe('select');
  });

  it('detects synthetic circular group dependencies, missing references, and disabled references', () => {
    const cyclicCards: AppCard[] = [
      {
        id: 'group-a',
        slug: 'group-a',
        name: 'Group A',
        category: 'other',
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'card', cardId: 'group-b' }] },
        matchers: [],
      },
      {
        id: 'group-b',
        slug: 'group-b',
        name: 'Group B',
        category: 'other',
        stage: 'app',
        group: {
          type: 'select',
          candidates: [
            { kind: 'card', cardId: 'group-c' },
            { kind: 'card', cardId: 'disabled-card' },
            { kind: 'region', regionGroupId: 'missing-region' },
            { kind: 'slot', slotId: 'missing-slot' },
          ],
        },
        matchers: [],
      },
      {
        id: 'group-c',
        slug: 'group-c',
        name: 'Group C',
        category: 'other',
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'card', cardId: 'group-a' }] },
        matchers: [],
      },
      {
        id: 'disabled-card',
        slug: 'disabled-card',
        name: 'Disabled',
        category: 'other',
        stage: 'app',
        group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        matchers: [],
      },
    ];

    const body: TemplateBody = {
      slots: [],
      regionGroups: [],
      cards: [
        { cardId: 'group-a', enabled: true },
        { cardId: 'group-b', enabled: true },
        { cardId: 'group-c', enabled: true },
        { cardId: 'disabled-card', enabled: false },
      ],
      groupMode: 'select',
      final: { kind: 'card', cardId: 'nonexistent-final' },
      output: 'full',
      dns: { mode: 'fake-ip' },
      modules: [],
    };

    const result = validateTemplateGraph(body, cyclicCards);
    expect(result.ok).toBe(false);
    expect(result.cycles).toEqual([['group-a', 'group-b', 'group-c', 'group-a']]);
    expect(result.disabledRefs.map((r) => r.targetId)).toEqual(['disabled-card']);
    expect(result.missingRefs.map((r) => r.targetId)).toEqual(['missing-region', 'missing-slot', 'nonexistent-final']);
  });
});
