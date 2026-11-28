import type { TemplateClientId } from '../shared/clients';
import { METACUBEX_GEO_BASE } from './catalog-migration';

/**
 * Geographic data source presets (design revision r3 §5.5.2).
 *
 * Pure data only — every URL below was verified with `curl -sI` (HEAD, no download).
 * The MetaCubeX preset is the historical hard-coded behaviour and must stay the default so
 * existing configs keep their exact bytes.
 */

export const GEO_SOURCE_PRESET_IDS = ['metacubex', 'loyalsoldier', 'custom'] as const;
export type GeoSourcesPresetId = (typeof GEO_SOURCE_PRESET_IDS)[number];

export const DEFAULT_GEO_SOURCES_PRESET: GeoSourcesPresetId = 'metacubex';

/** Settings keys that may override one individual address of the chosen preset. */
export const GEO_SOURCE_OVERRIDE_KEYS = [
  'geoGeositeUrl',
  'geoGeoipUrl',
  'geoMmdbUrl',
  'geoAsnUrl',
  'geoMihomoMrsBase',
  'geoSingboxSrsBase',
] as const;
export type GeoSourceOverrideKey = (typeof GEO_SOURCE_OVERRIDE_KEYS)[number];

export type GeoSourceUrls = {
  /** GeoSite database (`geosite.dat`). */
  geosite: string;
  /** GeoIP database (`geoip.dat`). */
  geoip: string;
  /** `Country.mmdb`. */
  mmdb: string;
  /** `GeoLite2-ASN.mmdb`. */
  asn: string;
  /** Base for mihomo / Stash `.mrs` rule-providers (`<base>/<geosite|geoip>/<name>.mrs`). */
  mihomoMrsBase: string;
  /** Base for sing-box `.srs` rule-sets (`<base>/<geosite|geoip>/<name>.srs`). */
  singboxSrsBase: string;
};

/**
 * MetaCubeX meta-rules-dat — the built-in default (mihomo's own default geox URLs).
 * HEAD verified:
 * - `release/geosite.dat`, `release/geoip.dat`, `release/country.mmdb`, `release/GeoLite2-ASN.mmdb` → 200
 * - `meta/geo/geosite/<name>.mrs` (via `METACUBEX_GEO_BASE`) → 200
 * - `sing/geo/geosite/<name>.srs` → 200
 */
export const METACUBEX_GEO_SOURCES: GeoSourceUrls = {
  geosite: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/release/geosite.dat',
  geoip: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/release/geoip.dat',
  mmdb: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/release/country.mmdb',
  asn: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/release/GeoLite2-ASN.mmdb',
  mihomoMrsBase: METACUBEX_GEO_BASE,
  singboxSrsBase: 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing/geo',
};

/**
 * Loyalsoldier v2ray-rules-dat (enhanced GeoSite / GeoIP) + Loyalsoldier/geoip (mmdb / ASN).
 * HEAD verified (all 200):
 * - `Loyalsoldier/v2ray-rules-dat` `release/geosite.dat`, `release/geoip.dat`
 * - `Loyalsoldier/geoip` `release/Country.mmdb`, `release/GeoLite2-ASN.mmdb`
 *
 * Loyalsoldier publishes no `.mrs` / `.srs` binaries, so those two bases stay empty and fall
 * back to the built-in MetaCubeX ones — the rules themselves still resolve.
 */
export const LOYALSDOLDIER_GEO_SOURCES: GeoSourceUrls = {
  geosite: 'https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/geosite.dat',
  geoip: 'https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/geoip.dat',
  mmdb: 'https://raw.githubusercontent.com/Loyalsoldier/geoip/release/Country.mmdb',
  asn: 'https://raw.githubusercontent.com/Loyalsoldier/geoip/release/GeoLite2-ASN.mmdb',
  mihomoMrsBase: '',
  singboxSrsBase: '',
};

/** `custom` starts from the built-in preset; anything left empty keeps the historical default. */
const GEO_SOURCE_PRESETS: Record<GeoSourcesPresetId, GeoSourceUrls> = {
  metacubex: METACUBEX_GEO_SOURCES,
  loyalsoldier: LOYALSDOLDIER_GEO_SOURCES,
  custom: METACUBEX_GEO_SOURCES,
};

/** Clients that cannot take a custom geo database address; they keep their own built-in data. */
export const GEO_SOURCE_UNSUPPORTED_CLIENTS: readonly TemplateClientId[] = [
  'surge',
  'loon',
  'quantumult-x',
  'shadowrocket',
];

export function isGeoSourceConfigurableClient(client: TemplateClientId): boolean {
  return !GEO_SOURCE_UNSUPPORTED_CLIENTS.includes(client);
}

export function normalizeGeoSourcesPreset(value: unknown): GeoSourcesPresetId {
  return GEO_SOURCE_PRESET_IDS.find((preset) => preset === value) ?? DEFAULT_GEO_SOURCES_PRESET;
}

export function getGeoSourcesPreset(preset: GeoSourcesPresetId): GeoSourceUrls {
  return GEO_SOURCE_PRESETS[normalizeGeoSourcesPreset(preset)];
}

export const DEFAULT_GEO_AUTO_UPDATE = false;
export const DEFAULT_GEO_UPDATE_INTERVAL_HOURS = 24;

function trimUrl(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function trimBase(value: string): string {
  return value.replace(/\/+$/, '');
}

/** Raw settings shape accepted by {@link resolveGeoSources} (all fields optional). */
export type GeoSettingsInput = {
  geoDataSource?: unknown;
  geoAutoUpdate?: boolean;
  geoUpdateIntervalHours?: number;
} & Partial<Record<GeoSourceOverrideKey, string>>;

export type ResolvedGeoSources = GeoSourceUrls & {
  preset: GeoSourcesPresetId;
  autoUpdate: boolean;
  updateIntervalHours: number;
  /** True when every address still equals the built-in MetaCubeX preset (byte-identical output). */
  isDefault: boolean;
};

/**
 * Resolves the effective geo source addresses: a per-item override wins, then the chosen
 * preset, then the built-in MetaCubeX default (so an empty Loyalsoldier `.mrs` base falls back).
 */
export function resolveGeoSources(input: GeoSettingsInput = {}): ResolvedGeoSources {
  const preset = normalizeGeoSourcesPreset(input.geoDataSource);
  const presetUrls = getGeoSourcesPreset(preset);
  const pick = (override: unknown, presetValue: string, fallback: string): string => {
    const explicit = trimUrl(override);
    if (explicit) return explicit;
    return presetValue.trim() || fallback;
  };
  const resolved: GeoSourceUrls = {
    geosite: pick(input.geoGeositeUrl, presetUrls.geosite, METACUBEX_GEO_SOURCES.geosite),
    geoip: pick(input.geoGeoipUrl, presetUrls.geoip, METACUBEX_GEO_SOURCES.geoip),
    mmdb: pick(input.geoMmdbUrl, presetUrls.mmdb, METACUBEX_GEO_SOURCES.mmdb),
    asn: pick(input.geoAsnUrl, presetUrls.asn, METACUBEX_GEO_SOURCES.asn),
    mihomoMrsBase: trimBase(
      pick(input.geoMihomoMrsBase, presetUrls.mihomoMrsBase, METACUBEX_GEO_SOURCES.mihomoMrsBase),
    ),
    singboxSrsBase: trimBase(
      pick(input.geoSingboxSrsBase, presetUrls.singboxSrsBase, METACUBEX_GEO_SOURCES.singboxSrsBase),
    ),
  };
  const interval = Number(input.geoUpdateIntervalHours);
  return {
    ...resolved,
    preset,
    autoUpdate: input.geoAutoUpdate === true,
    updateIntervalHours:
      Number.isFinite(interval) && interval >= 1
        ? Math.min(720, Math.trunc(interval))
        : DEFAULT_GEO_UPDATE_INTERVAL_HOURS,
    isDefault:
      resolved.geosite === METACUBEX_GEO_SOURCES.geosite &&
      resolved.geoip === METACUBEX_GEO_SOURCES.geoip &&
      resolved.mmdb === METACUBEX_GEO_SOURCES.mmdb &&
      resolved.asn === METACUBEX_GEO_SOURCES.asn &&
      resolved.mihomoMrsBase === METACUBEX_GEO_SOURCES.mihomoMrsBase &&
      resolved.singboxSrsBase === METACUBEX_GEO_SOURCES.singboxSrsBase,
  };
}

/** Built-in default resolution; compilers use it when no settings were supplied. */
export const DEFAULT_RESOLVED_GEO_SOURCES: ResolvedGeoSources = resolveGeoSources({});

/** `geox-url` partial map for mihomo / Stash: only addresses that differ from the client default. */
export function buildGeoXUrls(sources: ResolvedGeoSources): Record<string, string> {
  const urls: Record<string, string> = {};
  if (sources.geosite !== METACUBEX_GEO_SOURCES.geosite) urls.geosite = sources.geosite;
  if (sources.geoip !== METACUBEX_GEO_SOURCES.geoip) urls.geoip = sources.geoip;
  if (sources.mmdb !== METACUBEX_GEO_SOURCES.mmdb) urls.mmdb = sources.mmdb;
  if (sources.asn !== METACUBEX_GEO_SOURCES.asn) urls.asn = sources.asn;
  return urls;
}

/** mihomo / Stash `.mrs` rule-provider URL (`<base>/<kind>/<name>.mrs`). */
export function buildMihomoMrsUrl(sources: ResolvedGeoSources, kind: 'geosite' | 'geoip', name: string): string {
  return `${sources.mihomoMrsBase}/${kind}/${encodeURIComponent(name)}.mrs`;
}

/**
 * sing-box `.srs` rule-set URL (`<base>/<kind>/<name>.srs`).
 * `encode` stays false on the MetaCubeX rewrite path that historically kept names verbatim.
 */
export function buildSingboxSrsUrl(sources: ResolvedGeoSources, kind: string, name: string, encode = true): string {
  return `${sources.singboxSrsBase}/${kind}/${encode ? encodeURIComponent(name) : name}.srs`;
}
