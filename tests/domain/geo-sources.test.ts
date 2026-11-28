import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RESOLVED_GEO_SOURCES,
  GEO_SOURCE_UNSUPPORTED_CLIENTS,
  LOYALSDOLDIER_GEO_SOURCES,
  METACUBEX_GEO_SOURCES,
  buildGeoXUrls,
  buildMihomoMrsUrl,
  buildSingboxSrsUrl,
  isGeoSourceConfigurableClient,
  resolveGeoSources,
} from '../../src/builtin/geo-sources';

describe('geo data source presets (design r3 §5.5.2)', () => {
  it('defaults to the MetaCubeX preset and reports itself as default', () => {
    const resolved = resolveGeoSources();
    expect(resolved.preset).toBe('metacubex');
    expect(resolved.isDefault).toBe(true);
    expect(resolved.geosite).toBe(METACUBEX_GEO_SOURCES.geosite);
    expect(resolved.geoip).toBe(METACUBEX_GEO_SOURCES.geoip);
    expect(resolved.mmdb).toBe(METACUBEX_GEO_SOURCES.mmdb);
    expect(resolved.asn).toBe(METACUBEX_GEO_SOURCES.asn);
    expect(resolved.autoUpdate).toBe(false);
    expect(resolved.updateIntervalHours).toBe(24);
    expect(DEFAULT_RESOLVED_GEO_SOURCES).toEqual(resolved);
  });

  it('builds the historical MetaCubeX rule-set URLs byte for byte', () => {
    expect(buildMihomoMrsUrl(DEFAULT_RESOLVED_GEO_SOURCES, 'geosite', 'openai')).toBe(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/openai.mrs',
    );
    expect(buildMihomoMrsUrl(DEFAULT_RESOLVED_GEO_SOURCES, 'geoip', 'cn')).toBe(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.mrs',
    );
    expect(buildSingboxSrsUrl(DEFAULT_RESOLVED_GEO_SOURCES, 'geosite', 'cn')).toBe(
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo/geosite/cn.srs',
    );
  });

  it('resolves the Loyalsoldier preset and falls back to MetaCubeX for unpublished .mrs / .srs', () => {
    const resolved = resolveGeoSources({ geoDataSource: 'loyalsoldier' });
    expect(resolved.preset).toBe('loyalsoldier');
    expect(resolved.isDefault).toBe(false);
    expect(resolved.geosite).toBe(LOYALSDOLDIER_GEO_SOURCES.geosite);
    expect(resolved.geoip).toBe(LOYALSDOLDIER_GEO_SOURCES.geoip);
    expect(resolved.mmdb).toBe(LOYALSDOLDIER_GEO_SOURCES.mmdb);
    expect(resolved.asn).toBe(LOYALSDOLDIER_GEO_SOURCES.asn);
    expect(LOYALSDOLDIER_GEO_SOURCES.mihomoMrsBase).toBe('');
    expect(LOYALSDOLDIER_GEO_SOURCES.singboxSrsBase).toBe('');
    expect(resolved.mihomoMrsBase).toBe(METACUBEX_GEO_SOURCES.mihomoMrsBase);
    expect(resolved.singboxSrsBase).toBe(METACUBEX_GEO_SOURCES.singboxSrsBase);
  });

  it('applies per-item overrides on top of the preset and keeps empty entries on the preset', () => {
    const resolved = resolveGeoSources({
      geoDataSource: 'loyalsoldier',
      geoGeositeUrl: ' https://cdn.example.com/geosite.dat ',
      geoMihomoMrsBase: 'https://cdn.example.com/mrs///',
      geoGeoipUrl: '',
    });
    expect(resolved.geosite).toBe('https://cdn.example.com/geosite.dat');
    expect(resolved.geoip).toBe(LOYALSDOLDIER_GEO_SOURCES.geoip);
    expect(resolved.mihomoMrsBase).toBe('https://cdn.example.com/mrs');
    expect(buildMihomoMrsUrl(resolved, 'geoip', 'cn')).toBe('https://cdn.example.com/mrs/geoip/cn.mrs');
  });

  it('treats the custom preset without overrides as the built-in default', () => {
    const resolved = resolveGeoSources({ geoDataSource: 'custom' });
    expect(resolved.preset).toBe('custom');
    expect(resolved.isDefault).toBe(true);
  });

  it('only emits geox-url entries that differ from the client default', () => {
    expect(buildGeoXUrls(resolveGeoSources())).toEqual({});
    expect(buildGeoXUrls(resolveGeoSources({ geoDataSource: 'loyalsoldier' }))).toEqual({
      geosite: LOYALSDOLDIER_GEO_SOURCES.geosite,
      geoip: LOYALSDOLDIER_GEO_SOURCES.geoip,
      mmdb: LOYALSDOLDIER_GEO_SOURCES.mmdb,
      asn: LOYALSDOLDIER_GEO_SOURCES.asn,
    });
    expect(buildGeoXUrls(resolveGeoSources({ geoMmdbUrl: 'https://cdn.example.com/Country.mmdb' }))).toEqual({
      mmdb: 'https://cdn.example.com/Country.mmdb',
    });
  });

  it('marks Surge, Loon, Quantumult X and Shadowrocket as not configurable', () => {
    expect([...GEO_SOURCE_UNSUPPORTED_CLIENTS]).toEqual(['surge', 'loon', 'quantumult-x', 'shadowrocket']);
    for (const client of GEO_SOURCE_UNSUPPORTED_CLIENTS) {
      expect(isGeoSourceConfigurableClient(client)).toBe(false);
    }
    for (const client of ['mihomo', 'stash', 'sing-box'] as const) {
      expect(isGeoSourceConfigurableClient(client)).toBe(true);
    }
  });
});
