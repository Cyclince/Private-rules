import type { CatalogEntry, CatalogUpstreamStatus } from '../shared/schemas/card';

export const METACUBEX_GEO_BASE = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo';

export type Blackmatrix7CatalogMapping = {
  /** Catalog entry ID in `BUILTIN_CATALOG`. */
  catalogId: string;
  /** Legacy blackmatrix7 Clash ruleset folder/name. */
  legacyName: string;
  /** Mapped MetaCubeX GeoSite list name under `geo/geosite/<geosite>.list`, or `null` if unmapped. */
  geosite: string | null;
  /** Optional MetaCubeX GeoIP list name under `geo/geoip/<geoip>.list` when upstream carries IP ranges. */
  geoip?: string;
  /** Whether IP-CIDR / GeoIP rules for this entry require `no-resolve`. */
  noResolve?: boolean;
  /** Explicit upstream status when unmapped. */
  upstreamStatus?: CatalogUpstreamStatus;
};

/**
 * Migration mapping from legacy `blackmatrix7/ios_rule_script` catalog entries
 * (archived 2026-10-27) to `MetaCubeX/meta-rules-dat` GeoSite/GeoIP lists.
 */
export const BLACKMATRIX7_CATALOG_MIGRATIONS: readonly Blackmatrix7CatalogMapping[] = [
  // AI
  { catalogId: 'ai-openai', legacyName: 'OpenAI', geosite: 'openai' },
  { catalogId: 'ai-claude', legacyName: 'Claude', geosite: 'anthropic' },
  { catalogId: 'ai-gemini', legacyName: 'Gemini', geosite: 'google-gemini' },
  { catalogId: 'ai-copilot', legacyName: 'Copilot', geosite: 'github-copilot' },

  // Streaming
  { catalogId: 'streaming-global', legacyName: 'GlobalMedia', geosite: 'category-media' },
  { catalogId: 'streaming-youtube', legacyName: 'YouTube', geosite: 'youtube' },
  {
    catalogId: 'streaming-netflix',
    legacyName: 'Netflix',
    geosite: 'netflix',
    geoip: 'netflix',
    noResolve: true,
  },
  { catalogId: 'streaming-disney', legacyName: 'Disney', geosite: 'disney' },
  { catalogId: 'streaming-bilibili', legacyName: 'BiliBili', geosite: 'bilibili' },
  { catalogId: 'streaming-spotify', legacyName: 'Spotify', geosite: 'spotify' },
  { catalogId: 'streaming-tiktok', legacyName: 'TikTok', geosite: 'tiktok' },
  { catalogId: 'streaming-apple-tv', legacyName: 'AppleTV', geosite: 'apple-tvplus' },

  // Social
  {
    catalogId: 'social-telegram',
    legacyName: 'Telegram',
    geosite: 'telegram',
    geoip: 'telegram',
    noResolve: true,
  },
  {
    catalogId: 'social-twitter',
    legacyName: 'Twitter',
    geosite: 'twitter',
    geoip: 'twitter',
    noResolve: true,
  },
  { catalogId: 'social-discord', legacyName: 'Discord', geosite: 'discord' },
  {
    catalogId: 'social-facebook',
    legacyName: 'Facebook',
    geosite: 'facebook',
    geoip: 'facebook',
    noResolve: true,
  },

  // Gaming
  { catalogId: 'gaming-all', legacyName: 'Game', geosite: 'category-games' },
  { catalogId: 'gaming-steam', legacyName: 'Steam', geosite: 'steam' },
  { catalogId: 'gaming-steam-cn', legacyName: 'SteamCN', geosite: 'steam@cn' },
  { catalogId: 'gaming-epic', legacyName: 'Epic', geosite: 'epicgames' },

  // Infrastructure & Major Tech
  { catalogId: 'infra-github', legacyName: 'GitHub', geosite: 'github' },
  {
    catalogId: 'infra-google',
    legacyName: 'Google',
    geosite: 'google',
    geoip: 'google',
    noResolve: true,
  },
  { catalogId: 'infra-google-fcm', legacyName: 'GoogleFCM', geosite: 'googlefcm' },
  { catalogId: 'infra-apple', legacyName: 'Apple', geosite: 'apple' },
  { catalogId: 'infra-microsoft', legacyName: 'Microsoft', geosite: 'microsoft' },
  { catalogId: 'infra-onedrive', legacyName: 'OneDrive', geosite: 'onedrive' },
  { catalogId: 'infra-encrypted-dns', legacyName: 'DNS', geosite: 'category-doh' },
  { catalogId: 'infra-tunnel-direct', legacyName: 'Tailscale', geosite: 'tailscale' },

  // Other
  { catalogId: 'other-speedtest', legacyName: 'Speedtest', geosite: 'category-speedtest' },
  { catalogId: 'other-paypal', legacyName: 'PayPal', geosite: 'paypal' },
];

const BLACKMATRIX7_MIGRATION_MAP = new Map<string, Blackmatrix7CatalogMapping>(
  BLACKMATRIX7_CATALOG_MIGRATIONS.map((item) => [item.catalogId, item]),
);

const BLACKMATRIX7_REPO_URL_RE =
  /^https?:\/\/(?:raw\.githubusercontent\.com|github\.com)\/blackmatrix7\/ios_rule_script(?:\/|$)/i;

export function buildMetacubexGeositeListUrl(name: string): string {
  return `${METACUBEX_GEO_BASE}/geosite/${name}.list`;
}

export function buildMetacubexGeoipListUrl(name: string): string {
  return `${METACUBEX_GEO_BASE}/geoip/${name}.list`;
}

export function getBlackmatrix7Migration(catalogId: string): Blackmatrix7CatalogMapping | undefined {
  return BLACKMATRIX7_MIGRATION_MAP.get(catalogId);
}

export function isBlackmatrix7Url(url: string | undefined): boolean {
  if (!url) return false;
  return BLACKMATRIX7_REPO_URL_RE.test(url.trim());
}

export function resolveCatalogUpstreamStatus(
  entry: Pick<CatalogEntry, 'provider' | 'sourceUrl' | 'upstreamStatus'>,
): CatalogUpstreamStatus | undefined {
  if (entry.upstreamStatus) return entry.upstreamStatus;
  if (entry.provider === 'blackmatrix7' || isBlackmatrix7Url(entry.sourceUrl)) {
    return 'archived';
  }
  return undefined;
}

/**
 * Populates `geosite` / `geoip` fields on a catalog entry from the migration table
 * when a mapping exists, without altering other fields.
 */
export function withCatalogMigrationGeo(entry: CatalogEntry): CatalogEntry {
  const mapping = BLACKMATRIX7_MIGRATION_MAP.get(entry.id);
  if (!mapping || (!mapping.geosite && !mapping.geoip)) {
    return entry;
  }
  return {
    ...entry,
    ...(mapping.geosite ? { geosite: mapping.geosite } : {}),
    ...(mapping.geoip ? { geoip: mapping.geoip } : {}),
  };
}

/**
 * Pure migration helper for a legacy `blackmatrix7` catalog entry.
 * Mapped entries switch to MetaCubeX GeoSite `.list` (`domain`/`text`), while
 * preserving `id`, `name`, `aliases`, `parentId`, `category`, and `defaultRoute`.
 * Unmapped entries keep their original URL and receive `upstreamStatus: 'archived'`.
 */
export function applyBlackmatrix7CatalogMigration(entry: CatalogEntry): CatalogEntry {
  if (entry.provider !== 'blackmatrix7' && !isBlackmatrix7Url(entry.sourceUrl)) {
    return entry;
  }
  const mapping = BLACKMATRIX7_MIGRATION_MAP.get(entry.id);
  if (!mapping || !mapping.geosite) {
    return {
      ...entry,
      upstreamStatus: mapping?.upstreamStatus ?? 'archived',
    };
  }
  const next: CatalogEntry = {
    ...entry,
    provider: 'metacubex',
    sourceUrl: buildMetacubexGeositeListUrl(mapping.geosite),
    behavior: 'domain',
    format: 'text',
    geosite: mapping.geosite,
    ...(mapping.geoip ? { geoip: mapping.geoip } : {}),
  };
  delete next.upstreamStatus;
  return next;
}
