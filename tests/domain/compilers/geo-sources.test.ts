import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { BUILTIN_CARDS } from '../../../src/builtin/cards';
import { LOYALSDOLDIER_GEO_SOURCES, METACUBEX_GEO_SOURCES, resolveGeoSources } from '../../../src/builtin/geo-sources';
import type { AppCard, TemplateBody } from '../../../src/domain/templates';
import {
  compileLoon,
  compileMihomo,
  compileQuanx,
  compileSingbox,
  compileStash,
  compileSurge,
} from '../../../src/domain/templates';

const FIXED_GENERATED_AT = '2026-01-01T00:00:00.000Z';

const GEO_CARD: AppCard = {
  id: 'geo-source-test',
  slug: 'geo-source-test',
  name: '🧪 地理数据来源',
  category: 'other',
  stage: 'app',
  group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
  matchers: [
    { kind: 'geosite', name: 'openai' },
    { kind: 'geoip', name: 'cn', noResolve: true },
  ],
};

function baseBody(output: 'full' | 'minimal' = 'full'): TemplateBody {
  return {
    slots: [],
    regionGroups: [],
    cards: [{ cardId: GEO_CARD.id, enabled: true }],
    groupMode: 'select',
    final: { kind: 'builtin', id: 'DIRECT' },
    output,
    dns: { mode: 'fake-ip' },
    modules: [],
  };
}

const CARDS = [...BUILTIN_CARDS, GEO_CARD];

function compileAll(client: 'mihomo' | 'stash' | 'sing-box' | 'surge' | 'loon' | 'quantumult-x', extra = {}) {
  const input = {
    body: baseBody(),
    cards: CARDS,
    generatedAt: FIXED_GENERATED_AT,
    ...extra,
  };
  switch (client) {
    case 'mihomo':
      return compileMihomo(input);
    case 'stash':
      return compileStash(input);
    case 'sing-box':
      return compileSingbox(input);
    case 'surge':
      return compileSurge(input);
    case 'loon':
      return compileLoon(input);
    case 'quantumult-x':
      return compileQuanx(input);
  }
}

describe('geo data source compilation (design r3 §5.5.2)', () => {
  it('keeps every client byte-identical when no geo source is configured', () => {
    for (const client of ['mihomo', 'stash', 'sing-box', 'surge', 'loon', 'quantumult-x'] as const) {
      const baseline = compileAll(client).content;
      expect(compileAll(client, { geoSources: resolveGeoSources({}) }).content).toBe(baseline);
      expect(compileAll(client, { geoSources: resolveGeoSources({ geoDataSource: 'custom' }) }).content).toBe(baseline);
      expect(baseline).not.toContain('geox-url');
      expect(baseline).not.toContain('geo-auto-update');
    }
  });

  it('writes geox-url for mihomo/Stash with the Loyalsoldier preset and leaves MetaCubeX mrs URLs alone', () => {
    const geoSources = resolveGeoSources({ geoDataSource: 'loyalsoldier' });
    for (const client of ['mihomo', 'stash'] as const) {
      const doc = parseYaml(compileAll(client, { geoSources }).content) as Record<string, unknown>;
      expect(doc['geox-url']).toEqual({
        geosite: LOYALSDOLDIER_GEO_SOURCES.geosite,
        geoip: LOYALSDOLDIER_GEO_SOURCES.geoip,
        mmdb: LOYALSDOLDIER_GEO_SOURCES.mmdb,
        asn: LOYALSDOLDIER_GEO_SOURCES.asn,
      });
      expect(doc['geo-auto-update']).toBeUndefined();
      expect(doc['geo-update-interval']).toBeUndefined();
    }

    const mihomoDoc = parseYaml(compileAll('mihomo', { geoSources }).content) as Record<string, unknown>;
    const providers = mihomoDoc['rule-providers'] as Record<string, Record<string, unknown>>;
    expect(providers['geosite-openai'].url).toBe(`${METACUBEX_GEO_SOURCES.mihomoMrsBase}/geosite/openai.mrs`);
    expect(providers['geoip-cn'].url).toBe(`${METACUBEX_GEO_SOURCES.mihomoMrsBase}/geoip/cn.mrs`);
  });

  it('uses a custom mrs base for mihomo rule-providers without touching geox-url', () => {
    const geoSources = resolveGeoSources({ geoMihomoMrsBase: 'https://cdn.example.com/mrs' });
    const doc = parseYaml(compileAll('mihomo', { geoSources }).content) as Record<string, unknown>;
    const providers = doc['rule-providers'] as Record<string, Record<string, unknown>>;
    expect(providers['geosite-openai'].url).toBe('https://cdn.example.com/mrs/geosite/openai.mrs');
    expect(providers['geoip-cn'].url).toBe('https://cdn.example.com/mrs/geoip/cn.mrs');
    expect(doc['geox-url']).toBeUndefined();
  });

  it('stacks the GitHub mirror on top of geox-url and on sing-box .srs URLs', () => {
    const geoSources = resolveGeoSources({
      geoDataSource: 'loyalsoldier',
      geoSingboxSrsBase: 'https://raw.githubusercontent.com/example/geo-rules/main/srs',
      geoMihomoMrsBase: 'https://raw.githubusercontent.com/example/geo-rules/main/mrs',
    });
    const mirror = 'https://ghproxy.example.com';

    const mihomoDoc = parseYaml(compileAll('mihomo', { geoSources, githubMirrorUrl: mirror }).content) as Record<
      string,
      unknown
    >;
    expect((mihomoDoc['geox-url'] as Record<string, string>).geosite).toBe(
      `${mirror}/${LOYALSDOLDIER_GEO_SOURCES.geosite}`,
    );
    const providers = mihomoDoc['rule-providers'] as Record<string, Record<string, unknown>>;
    expect(providers['geosite-openai'].url).toBe(
      `${mirror}/https://raw.githubusercontent.com/example/geo-rules/main/mrs/geosite/openai.mrs`,
    );

    const singbox = JSON.parse(compileAll('sing-box', { geoSources, githubMirrorUrl: mirror }).content) as {
      route: { rule_set: Array<{ tag: string; url?: string }> };
    };
    const geositeRuleSet = singbox.route.rule_set.find((item) => item.tag === 'geosite-openai');
    expect(geositeRuleSet?.url).toBe(
      `${mirror}/https://raw.githubusercontent.com/example/geo-rules/main/srs/geosite/openai.srs`,
    );
  });

  it('writes sing-box rule-set URLs from the configured srs base', () => {
    const geoSources = resolveGeoSources({ geoSingboxSrsBase: 'https://cdn.example.com/srs' });
    const singbox = JSON.parse(compileAll('sing-box', { geoSources }).content) as {
      route: { rule_set: Array<{ tag: string; url?: string }> };
    };
    const urls = singbox.route.rule_set.map((item) => item.url).filter(Boolean);
    expect(urls).toContain('https://cdn.example.com/srs/geosite/openai.srs');
    expect(urls).toContain('https://cdn.example.com/srs/geoip/cn.srs');
    expect(urls?.some((url) => url!.includes('MetaCubeX'))).toBe(false);
  });

  it('writes mihomo geo-auto-update only when enabled and the interval only when non-default', () => {
    const enabled = resolveGeoSources({ geoAutoUpdate: true });
    const doc = parseYaml(compileAll('mihomo', { geoSources: enabled }).content) as Record<string, unknown>;
    expect(doc['geo-auto-update']).toBe(true);
    expect(doc['geo-update-interval']).toBeUndefined();
    expect(doc['geox-url']).toBeUndefined();

    const custom = resolveGeoSources({ geoAutoUpdate: true, geoUpdateIntervalHours: 12 });
    const customDoc = parseYaml(compileAll('mihomo', { geoSources: custom }).content) as Record<string, unknown>;
    expect(customDoc['geo-auto-update']).toBe(true);
    expect(customDoc['geo-update-interval']).toBe(12);
  });

  it('emits geox-url for the minimal mihomo profile as well', () => {
    const doc = parseYaml(
      compileAll('mihomo', {
        body: baseBody('minimal'),
        geoSources: resolveGeoSources({ geoDataSource: 'loyalsoldier' }),
      }).content,
    ) as Record<string, unknown>;
    expect(doc['geox-url']).toBeTruthy();
  });

  it('never writes geo addresses for Surge, Loon and Quantumult X', () => {
    const geoSources = resolveGeoSources({
      geoDataSource: 'loyalsoldier',
      geoAutoUpdate: true,
      geoUpdateIntervalHours: 12,
    });
    for (const client of ['surge', 'loon', 'quantumult-x'] as const) {
      const content = compileAll(client, { geoSources }).content;
      expect(content).toBe(compileAll(client).content);
      expect(content).not.toContain('geox-url');
      expect(content).not.toContain(LOYALSDOLDIER_GEO_SOURCES.geosite);
    }
  });
});
