import { eq } from 'drizzle-orm';
import {
  DEFAULT_GEO_AUTO_UPDATE,
  DEFAULT_GEO_SOURCES_PRESET,
  DEFAULT_GEO_UPDATE_INTERVAL_HOURS,
  GEO_SOURCE_OVERRIDE_KEYS,
  normalizeGeoSourcesPreset,
} from '../../builtin/geo-sources';
import { normalizeGithubMirrorUrl } from '../../lib/github-mirror';
import type { RuleSettings } from '../../types/domain-rules';
import type { AppDatabase } from '../db';
import { settings } from '../schema';

export const DEFAULT_SETTINGS: RuleSettings = {
  baseUrl: '',
  policyName: '',
  githubMirrorUrl: '',
  publicLinksEnabled: true,
  tokenLinksEnabled: true,
  customIconPackUrls: [],
  customIconPackNames: {},
  iconPackPriority: [],
  iconPackDisabled: [],
  iconPackIndexMatching: true,
  iconPackAutoUpdate: true,
  iconPackUpdateIntervalHours: 24,
  iconPackLastUpdatedAt: '',
  geoDataSource: DEFAULT_GEO_SOURCES_PRESET,
  geoGeositeUrl: '',
  geoGeoipUrl: '',
  geoMmdbUrl: '',
  geoAsnUrl: '',
  geoMihomoMrsBase: '',
  geoSingboxSrsBase: '',
  geoAutoUpdate: DEFAULT_GEO_AUTO_UPDATE,
  geoUpdateIntervalHours: DEFAULT_GEO_UPDATE_INTERVAL_HOURS,
};

/** Trims, de-duplicates and caps a string list coming from settings / API input. */
function sanitizeStringList(values: unknown, max = 50, maxLength = 500): string[] {
  if (!Array.isArray(values)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim().slice(0, maxLength);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= max) break;
  }
  return result;
}

function parseStringList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    return sanitizeStringList(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Trims and caps a geo override URL; empty keeps the preset. */
function sanitizeGeoUrl(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 500) : '';
}

export function resolveSettingsPatch(current: RuleSettings, input: Partial<RuleSettings> = {}): RuleSettings {
  return {
    baseUrl: input.baseUrl ?? current.baseUrl,
    policyName: input.policyName ?? current.policyName,
    githubMirrorUrl:
      input.githubMirrorUrl === undefined ? current.githubMirrorUrl : normalizeGithubMirrorUrl(input.githubMirrorUrl),
    publicLinksEnabled: input.publicLinksEnabled ?? current.publicLinksEnabled,
    tokenLinksEnabled: input.tokenLinksEnabled ?? current.tokenLinksEnabled,
    customIconPackUrls: input.customIconPackUrls ?? current.customIconPackUrls,
    customIconPackNames: input.customIconPackNames ?? current.customIconPackNames,
    iconPackPriority:
      input.iconPackPriority === undefined ? current.iconPackPriority : sanitizeStringList(input.iconPackPriority),
    iconPackDisabled:
      input.iconPackDisabled === undefined ? current.iconPackDisabled : sanitizeStringList(input.iconPackDisabled),
    iconPackIndexMatching: input.iconPackIndexMatching ?? current.iconPackIndexMatching,
    iconPackAutoUpdate: input.iconPackAutoUpdate ?? current.iconPackAutoUpdate,
    iconPackUpdateIntervalHours: Math.max(
      1,
      Math.min(720, Number(input.iconPackUpdateIntervalHours ?? current.iconPackUpdateIntervalHours) || 24),
    ),
    iconPackLastUpdatedAt: input.iconPackLastUpdatedAt ?? current.iconPackLastUpdatedAt,
    geoDataSource:
      input.geoDataSource === undefined ? current.geoDataSource : normalizeGeoSourcesPreset(input.geoDataSource),
    geoGeositeUrl: input.geoGeositeUrl === undefined ? current.geoGeositeUrl : sanitizeGeoUrl(input.geoGeositeUrl),
    geoGeoipUrl: input.geoGeoipUrl === undefined ? current.geoGeoipUrl : sanitizeGeoUrl(input.geoGeoipUrl),
    geoMmdbUrl: input.geoMmdbUrl === undefined ? current.geoMmdbUrl : sanitizeGeoUrl(input.geoMmdbUrl),
    geoAsnUrl: input.geoAsnUrl === undefined ? current.geoAsnUrl : sanitizeGeoUrl(input.geoAsnUrl),
    geoMihomoMrsBase:
      input.geoMihomoMrsBase === undefined ? current.geoMihomoMrsBase : sanitizeGeoUrl(input.geoMihomoMrsBase),
    geoSingboxSrsBase:
      input.geoSingboxSrsBase === undefined ? current.geoSingboxSrsBase : sanitizeGeoUrl(input.geoSingboxSrsBase),
    geoAutoUpdate: input.geoAutoUpdate ?? current.geoAutoUpdate,
    geoUpdateIntervalHours: Math.max(
      1,
      Math.min(720, Number(input.geoUpdateIntervalHours ?? current.geoUpdateIntervalHours) || 24),
    ),
    // Absent stays absent so "never chosen" remains distinguishable from an explicit beginner choice.
    experienceMode: input.experienceMode ?? current.experienceMode,
  };
}

export function serializeSettingsEntries(resolved: RuleSettings): Array<{ key: string; value: string }> {
  return Object.entries(resolved)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({
      key,
      value: typeof value === 'object' ? JSON.stringify(value) : String(value ?? ''),
    }));
}

export class SettingsRepository {
  constructor(private readonly db: AppDatabase) {}

  async getAll(): Promise<RuleSettings> {
    const rows = await this.db.select().from(settings);
    const result: RuleSettings = {
      ...DEFAULT_SETTINGS,
      customIconPackUrls: [...DEFAULT_SETTINGS.customIconPackUrls],
      customIconPackNames: { ...DEFAULT_SETTINGS.customIconPackNames },
      iconPackPriority: [...DEFAULT_SETTINGS.iconPackPriority],
      iconPackDisabled: [...DEFAULT_SETTINGS.iconPackDisabled],
    };
    for (const row of rows) {
      if (row.key === 'baseUrl') result.baseUrl = row.value ?? '';
      if (row.key === 'policyName') result.policyName = row.value ?? '';
      if (row.key === 'githubMirrorUrl') result.githubMirrorUrl = row.value ?? '';
      if (row.key === 'publicLinksEnabled') result.publicLinksEnabled = row.value !== 'false';
      if (row.key === 'tokenLinksEnabled') result.tokenLinksEnabled = row.value !== 'false';
      if (row.key === 'customIconPackUrls') {
        try {
          result.customIconPackUrls = JSON.parse(row.value || '[]') as string[];
        } catch {
          result.customIconPackUrls = [];
        }
      }
      if (row.key === 'customIconPackNames') {
        try {
          result.customIconPackNames = JSON.parse(row.value || '{}') as Record<string, string>;
        } catch {
          result.customIconPackNames = {};
        }
      }
      if (row.key === 'iconPackAutoUpdate') result.iconPackAutoUpdate = row.value !== 'false';
      if (row.key === 'iconPackPriority') result.iconPackPriority = parseStringList(row.value);
      if (row.key === 'iconPackDisabled') result.iconPackDisabled = parseStringList(row.value);
      // Enabled by default (Qure first keeps existing icons); only an explicit `false` turns it off.
      if (row.key === 'iconPackIndexMatching') result.iconPackIndexMatching = row.value !== 'false';
      if (row.key === 'iconPackUpdateIntervalHours') {
        result.iconPackUpdateIntervalHours = Math.max(1, Number(row.value) || 24);
      }
      if (row.key === 'iconPackLastUpdatedAt') result.iconPackLastUpdatedAt = row.value ?? '';
      if (row.key === 'geoDataSource') result.geoDataSource = normalizeGeoSourcesPreset(row.value ?? '');
      if ((GEO_SOURCE_OVERRIDE_KEYS as readonly string[]).includes(row.key)) {
        result[row.key as (typeof GEO_SOURCE_OVERRIDE_KEYS)[number]] = row.value ?? '';
      }
      if (row.key === 'geoAutoUpdate') result.geoAutoUpdate = row.value === 'true';
      if (row.key === 'geoUpdateIntervalHours') {
        result.geoUpdateIntervalHours = Math.max(1, Number(row.value) || 24);
      }
      if (row.key === 'experienceMode' && (row.value === 'beginner' || row.value === 'expert')) {
        result.experienceMode = row.value;
      }
    }
    return result;
  }

  async save(patch: Partial<RuleSettings>): Promise<RuleSettings> {
    const next = resolveSettingsPatch(await this.getAll(), patch);
    const entries = serializeSettingsEntries(next);
    const queries = entries.map((entry) =>
      this.db
        .insert(settings)
        .values(entry)
        .onConflictDoUpdate({ target: settings.key, set: { value: entry.value } }),
    );
    await this.db.batch(queries as [(typeof queries)[0], ...(typeof queries)[0][]]);
    return next;
  }

  async getRaw(key: string): Promise<string | null> {
    const rows = await this.db.select().from(settings).where(eq(settings.key, key)).limit(1);
    return rows[0]?.value ?? null;
  }

  async setRawIfMissing(key: string, value: string): Promise<void> {
    await this.db.insert(settings).values({ key, value }).onConflictDoNothing();
  }
}
