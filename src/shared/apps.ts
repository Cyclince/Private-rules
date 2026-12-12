import type { ClientId, ClientLink } from '../types/domain-rules';
import { getImportLink } from './client-import';
import { TEMPLATE_CLIENTS, type NodeAccessClass, type TemplateClientId } from './clients';

/**
 * Single catalog for "which software do you use?" (design revision r3 §1.1).
 * This file is shared by server and web and must stay free of DOM I/O.
 * Families describe the kernel family a piece of software speaks; the picker shows their badges.
 */
export const APP_PLATFORMS = [
  'ios',
  'ipados',
  'macos',
  'tvos',
  'android',
  'windows',
  'linux',
  'openwrt',
  'harmonyos',
] as const;
export type AppPlatform = (typeof APP_PLATFORMS)[number];

/**
 * Five kernel families (r3 §1.1). Ids are internal; the UI renders `apps.picker.family.<id>`.
 * `clash-compatible` is software with its own kernel that still reads Clash YAML;
 * `surge-compatible` is the Android software that reads a subset of the Surge format.
 */
export const APP_FAMILIES = ['mihomo', 'clash-compatible', 'singbox', 'apple', 'surge-compatible'] as const;
export type AppFamily = (typeof APP_FAMILIES)[number];

export const APP_STATUSES = ['ready', 'rules-only', 'planned'] as const;
export type AppStatus = (typeof APP_STATUSES)[number];

/** Open-source status as reported by the client survey; `unknown` is honest, not a guess. */
export const APP_LICENSES = ['open-source', 'partial', 'closed', 'unknown'] as const;
export type AppLicense = (typeof APP_LICENSES)[number];

/** Free / paid / in-app purchase, again only where the survey states it. */
export const APP_PRICING = ['free', 'paid', 'iap', 'unknown'] as const;
export type AppPricing = (typeof APP_PRICING)[number];

/** What this project emits for the software. Derived from the ids below, never hand-written. */
export const APP_OUTPUTS = ['rules', 'both'] as const;
export type AppOutput = (typeof APP_OUTPUTS)[number];

export type AppDefinitionInput = {
  id: string;
  name: string;
  aliases: readonly string[];
  platforms: readonly AppPlatform[];
  family: AppFamily;
  /** Existing rule subscription id (src/types/domain-rules.ts ClientId). */
  ruleClientId: ClientId;
  /** Existing full-config compiler id, or null when only rule subscriptions are supported. */
  templateClientId: TemplateClientId | null;
  /** Existing one-click import key (src/shared/client-import.ts), or null when unavailable. */
  importClientId: TemplateClientId | null;
  status: AppStatus;
  license: AppLicense;
  pricing: AppPricing;
  /** Official repository or website; empty string when it could not be verified. */
  officialUrl: string;
  /** i18n key prefix; the resolved key is `apps.howTo.<id>`. */
  howToKey: string;
  /**
   * Optional icon asset path, registered as `/app-icons/<id>-128.png` (design r3 §1.2). The 64px
   * sibling is derived for `srcset`; the AppIcon component falls back to the letter badge when this
   * is empty or the file fails to load. Files are static assets, never bundled as data URIs.
   */
  icon?: string;
};

export type AppDefinition = Omit<AppDefinitionInput, 'templateClientId' | 'icon'> & {
  templateClientId: TemplateClientId | null;
  /** Derived from templateClientId so catalog and compiler can never disagree (design §11.1). */
  nodeAccess: NodeAccessClass | null;
  /** Derived from ruleClientId + templateClientId, so "what do we emit" cannot drift either. */
  output: AppOutput;
  /** Empty when no official artwork exists (or it failed to load); AppIcon then shows the badge. */
  icon: string;
};

/**
 * Mapping notes for review (r3 §1.1 D1–D2). These are the rows where more than one existing
 * ClientId could have been chosen; each one picked the closest existing id:
 * - surge: one row for iOS/iPadOS/macOS. `surge` and `surge-mac` emit the same LIST content, so the
 *   row maps to `surge`; `surge-mac` remains in the family fallback order.
 * - clash-party / flclash / sparkle / nikki / shellcrash / gui-for-clash / clash-by-hako: no dedicated
 *   rule link exists, so all map to `mihomo` (classical YAML).
 * - clash-meta-android / clashmi: no dedicated rule link exists, so both map to the generic `clash`.
 * - clashx-meta: newer mihomo client without its own rule link, so it also maps to `mihomo`.
 * - karing / hiddify / gui-for-singbox / homeproxy: sing-box family, so the closest rule link is
 *   `sing-box`; HomeProxy keeps its own OpenWrt config format, so no full config is assumed.
 * - openclash: mihomo config only; there is no import URL scheme, so `importClientId` is null.
 * - egern / surfboard / clashmi / karing / homeproxy: no compiler yet, so `templateClientId` is null
 *   and status is `rules-only`.
 * - loon-lite: same file format as Loon, so it shares the Loon rule link and compiler.
 * - hiddify: rule-subscription support is unverified, so the row stays `planned` (hidden).
 */
const APP_SOURCES = [
  {
    id: 'shadowrocket',
    name: 'Shadowrocket',
    aliases: ['小火箭'],
    platforms: ['ios', 'ipados', 'macos'],
    family: 'apple',
    ruleClientId: 'shadowrocket',
    templateClientId: 'shadowrocket',
    importClientId: 'shadowrocket',
    status: 'ready',
    license: 'closed',
    pricing: 'unknown',
    officialUrl: '',
    howToKey: 'apps.howTo.shadowrocket',
    icon: '/app-icons/shadowrocket-128.png',
  },
  {
    id: 'quantumult-x',
    name: 'Quantumult X',
    aliases: ['圈X', 'QX', 'QuantumultX'],
    platforms: ['ios', 'ipados', 'macos'],
    family: 'apple',
    ruleClientId: 'quantumult-x',
    templateClientId: 'quantumult-x',
    importClientId: 'quantumult-x',
    status: 'ready',
    license: 'closed',
    pricing: 'unknown',
    officialUrl: '',
    howToKey: 'apps.howTo.quantumult-x',
    icon: '/app-icons/quantumult-x-128.png',
  },
  {
    id: 'loon',
    name: 'Loon',
    aliases: [],
    platforms: ['ios', 'ipados', 'macos'],
    family: 'apple',
    ruleClientId: 'loon',
    templateClientId: 'loon',
    importClientId: 'loon',
    status: 'ready',
    license: 'closed',
    pricing: 'unknown',
    officialUrl: '',
    howToKey: 'apps.howTo.loon',
    icon: '/app-icons/loon-128.png',
  },
  {
    id: 'surge',
    // Surge for iOS and Mac share one output file (both formatters emit the same LIST and differ only
    // in filename), so the catalog keeps one row instead of asking users to pick iOS vs Mac.
    // `ruleLinkForApp` therefore prefers `surge`; `surge-mac` sits in the family fallback order.
    name: 'Surge',
    aliases: ['Surge Mac', 'Surge for Mac'],
    platforms: ['ios', 'ipados', 'macos'],
    family: 'apple',
    ruleClientId: 'surge',
    templateClientId: 'surge',
    importClientId: 'surge',
    status: 'ready',
    license: 'closed',
    pricing: 'unknown',
    officialUrl: 'https://nssurge.com',
    howToKey: 'apps.howTo.surge',
    icon: '/app-icons/surge-128.png',
  },
  {
    id: 'stash',
    // r3 §1.1: Stash keeps its own kernel family ("Clash compatible, own kernel") instead of mihomo.
    // The survey does not state its license, so it stays unknown rather than being guessed.
    name: 'Stash',
    aliases: [],
    platforms: ['ios', 'ipados', 'macos', 'android', 'windows'],
    family: 'clash-compatible',
    ruleClientId: 'stash',
    templateClientId: 'stash',
    importClientId: 'stash',
    status: 'ready',
    license: 'unknown',
    pricing: 'unknown',
    officialUrl: 'https://stash.wiki',
    howToKey: 'apps.howTo.stash',
    icon: '/app-icons/stash-128.png',
  },
  {
    id: 'egern',
    name: 'Egern',
    aliases: [],
    platforms: ['ios', 'ipados', 'macos'],
    family: 'apple',
    ruleClientId: 'egern',
    templateClientId: null,
    importClientId: null,
    status: 'rules-only',
    license: 'closed',
    pricing: 'unknown',
    officialUrl: 'https://egernapp.com',
    howToKey: 'apps.howTo.egern',
    icon: '/app-icons/egern-128.png',
  },
  {
    id: 'sing-box',
    name: 'sing-box',
    aliases: ['SFA', 'SFI', 'SFM', 'singbox'],
    platforms: ['ios', 'ipados', 'macos', 'windows', 'android', 'linux'],
    family: 'singbox',
    ruleClientId: 'sing-box',
    templateClientId: 'sing-box',
    importClientId: 'sing-box',
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://sing-box.sagernet.org',
    howToKey: 'apps.howTo.sing-box',
    icon: '/app-icons/sing-box-128.png',
  },
  {
    id: 'clash-verge-rev',
    name: 'Clash Verge Rev',
    aliases: ['Clash Verge'],
    platforms: ['macos', 'windows', 'linux'],
    family: 'mihomo',
    // `clash-verge` is the most specific rule link; classical YAML is the family fallback.
    ruleClientId: 'clash-verge',
    templateClientId: 'mihomo',
    importClientId: 'mihomo',
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/clash-verge-rev/clash-verge-rev',
    howToKey: 'apps.howTo.clash-verge-rev',
    icon: '/app-icons/clash-verge-rev-128.png',
  },
  {
    id: 'clash-party',
    name: 'Clash Party',
    aliases: ['Mihomo Party'],
    platforms: ['macos', 'windows'],
    family: 'mihomo',
    ruleClientId: 'mihomo',
    templateClientId: 'mihomo',
    importClientId: 'mihomo',
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/mihomo-party-org/clash-party',
    howToKey: 'apps.howTo.clash-party',
    icon: '/app-icons/clash-party-128.png',
  },
  {
    id: 'flclash',
    name: 'FlClash',
    aliases: [],
    platforms: ['macos', 'windows', 'android', 'linux'],
    family: 'mihomo',
    ruleClientId: 'mihomo',
    templateClientId: 'mihomo',
    importClientId: 'mihomo',
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/Vialibrex/FlClash',
    howToKey: 'apps.howTo.flclash',
    icon: '/app-icons/flclash-128.png',
  },
  {
    id: 'clash-meta-android',
    // Mapping uncertainty: no dedicated link exists; the generic `clash` YAML provider is closest.
    name: 'Clash Meta for Android',
    aliases: ['Clash Meta', 'CMFA'],
    platforms: ['android'],
    family: 'mihomo',
    ruleClientId: 'clash',
    templateClientId: 'mihomo',
    importClientId: 'mihomo',
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/MetaCubeX/ClashMetaForAndroid',
    howToKey: 'apps.howTo.clash-meta-android',
    icon: '/app-icons/clash-meta-android-128.png',
  },
  {
    id: 'karing',
    // The survey marks Karing's source as incomplete, hence `partial`; no full config yet.
    name: 'Karing',
    aliases: [],
    platforms: ['windows', 'android'],
    family: 'singbox',
    ruleClientId: 'sing-box',
    templateClientId: null,
    importClientId: null,
    status: 'rules-only',
    license: 'partial',
    pricing: 'unknown',
    officialUrl: 'https://github.com/KaringX/karing',
    howToKey: 'apps.howTo.karing',
    icon: '/app-icons/karing-128.png',
  },
  {
    id: 'surfboard',
    // r3 §1.1: Surfboard reads the Surge format from Android, so it moved out of the Apple family.
    name: 'Surfboard',
    aliases: [],
    platforms: ['android'],
    family: 'surge-compatible',
    ruleClientId: 'surfboard',
    templateClientId: null,
    importClientId: null,
    status: 'rules-only',
    license: 'closed',
    pricing: 'unknown',
    officialUrl: '',
    howToKey: 'apps.howTo.surfboard',
    icon: '/app-icons/surfboard-128.png',
  },
  {
    id: 'openclash',
    // OpenClash consumes a Clash-compatible config; the template output chooses the minimal profile later.
    name: 'OpenClash',
    aliases: ['OpenClash for OpenWrt'],
    platforms: ['openwrt'],
    family: 'mihomo',
    ruleClientId: 'openclash',
    templateClientId: 'mihomo',
    importClientId: null,
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/vernesong/OpenClash',
    howToKey: 'apps.howTo.openclash',
    icon: '/app-icons/openclash-128.png',
  },
  {
    id: 'clashmi',
    // Mapping uncertainty: ClashMi speaks Clash syntax; generic `clash` link chosen, no compiler yet.
    name: 'ClashMi',
    aliases: [],
    platforms: ['ios', 'ipados', 'android'],
    family: 'mihomo',
    ruleClientId: 'clash',
    templateClientId: null,
    importClientId: null,
    status: 'rules-only',
    license: 'partial',
    pricing: 'unknown',
    officialUrl: '',
    howToKey: 'apps.howTo.clashmi',
    icon: '/app-icons/clashmi-128.png',
  },
  {
    id: 'hiddify',
    // Mapping uncertainty: Hiddify rule-subscription support is unverified, so it stays hidden until checked.
    name: 'Hiddify',
    aliases: [],
    platforms: ['ios', 'ipados', 'macos', 'windows', 'android', 'linux'],
    family: 'singbox',
    ruleClientId: 'sing-box',
    templateClientId: null,
    importClientId: null,
    status: 'planned',
    license: 'partial',
    pricing: 'unknown',
    officialUrl: 'https://github.com/hiddify/hiddify-app',
    howToKey: 'apps.howTo.hiddify',
    icon: '/app-icons/hiddify-128.png',
  },
  {
    id: 'sparkle',
    // New in r3 §1.1; no official repository could be verified, so officialUrl stays empty.
    name: 'Sparkle',
    aliases: [],
    platforms: ['macos', 'windows', 'linux'],
    family: 'mihomo',
    ruleClientId: 'mihomo',
    templateClientId: 'mihomo',
    importClientId: null,
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: '',
    howToKey: 'apps.howTo.sparkle',
  },
  {
    id: 'clashx-meta',
    name: 'ClashX Meta',
    aliases: ['ClashX'],
    platforms: ['macos'],
    family: 'mihomo',
    ruleClientId: 'mihomo',
    templateClientId: 'mihomo',
    importClientId: null,
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/MetaCubeX/ClashX.Meta',
    howToKey: 'apps.howTo.clashx-meta',
    icon: '/app-icons/clashx-meta-128.png',
  },
  {
    id: 'nikki',
    name: 'Nikki',
    aliases: ['OpenWrt Nikki'],
    platforms: ['openwrt'],
    family: 'mihomo',
    ruleClientId: 'mihomo',
    templateClientId: 'mihomo',
    importClientId: null,
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/nikkinikki-org/OpenWrt-nikki',
    howToKey: 'apps.howTo.nikki',
    icon: '/app-icons/nikki-128.png',
  },
  {
    id: 'shellcrash',
    name: 'ShellCrash',
    aliases: ['ShellClash'],
    platforms: ['linux', 'openwrt'],
    family: 'mihomo',
    ruleClientId: 'mihomo',
    templateClientId: 'mihomo',
    importClientId: null,
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/juewuy/ShellCrash',
    howToKey: 'apps.howTo.shellcrash',
    icon: '/app-icons/shellcrash-128.png',
  },
  {
    id: 'gui-for-clash',
    name: 'GUI.for.Clash',
    aliases: ['GUI for Clash'],
    platforms: ['macos', 'windows', 'linux'],
    family: 'mihomo',
    ruleClientId: 'mihomo',
    templateClientId: 'mihomo',
    importClientId: null,
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/GUI-for-Cores/GUI.for.Clash',
    howToKey: 'apps.howTo.gui-for-clash',
    icon: '/app-icons/gui-for-clash-128.png',
  },
  {
    id: 'gui-for-singbox',
    name: 'GUI.for.SingBox',
    aliases: ['GUI for SingBox'],
    platforms: ['macos', 'windows', 'linux'],
    family: 'singbox',
    ruleClientId: 'sing-box',
    templateClientId: 'sing-box',
    importClientId: null,
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/GUI-for-Cores/GUI.for.SingBox',
    howToKey: 'apps.howTo.gui-for-singbox',
    icon: '/app-icons/gui-for-singbox-128.png',
  },
  {
    id: 'homeproxy',
    // ImmortalWrt keeps its own UCI configuration, so our sing-box file is not a drop-in profile.
    name: 'HomeProxy',
    aliases: ['Home Proxy'],
    platforms: ['openwrt'],
    family: 'singbox',
    ruleClientId: 'sing-box',
    templateClientId: null,
    importClientId: null,
    status: 'rules-only',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: 'https://github.com/immortalwrt/homeproxy',
    howToKey: 'apps.howTo.homeproxy',
    icon: '/app-icons/homeproxy-128.png',
  },
  {
    id: 'clash-by-hako',
    // New in r3 §1.1; no official repository could be verified, so officialUrl stays empty.
    name: 'Clash by Hako',
    aliases: ['Hako'],
    platforms: ['ios', 'ipados', 'macos', 'tvos'],
    family: 'mihomo',
    ruleClientId: 'mihomo',
    templateClientId: 'mihomo',
    importClientId: null,
    status: 'ready',
    license: 'open-source',
    pricing: 'unknown',
    officialUrl: '',
    howToKey: 'apps.howTo.clash-by-hako',
    icon: '/app-icons/clash-by-hako-128.png',
  },
  {
    id: 'loon-lite',
    // Same file format as Loon, so it shares Loon's rule link and full-config compiler.
    name: 'Loon Lite',
    aliases: ['LoonLite'],
    platforms: ['ios', 'tvos'],
    family: 'apple',
    ruleClientId: 'loon',
    templateClientId: 'loon',
    importClientId: null,
    status: 'ready',
    license: 'closed',
    pricing: 'paid',
    officialUrl: '',
    howToKey: 'apps.howTo.loon-lite',
    icon: '/app-icons/loon-lite-128.png',
  },
] as const satisfies readonly AppDefinitionInput[];

export type AppId = (typeof APP_SOURCES)[number]['id'];

function defineApp(input: AppDefinitionInput): AppDefinition {
  return {
    ...input,
    icon: input.icon ?? '',
    nodeAccess: input.templateClientId ? TEMPLATE_CLIENTS[input.templateClientId].nodeAccess : null,
    output: input.templateClientId ? 'both' : 'rules',
  };
}

export const APPS: readonly AppDefinition[] = APP_SOURCES.map((app) => defineApp(app));
export const APP_IDS: readonly AppId[] = APP_SOURCES.map((app) => app.id);

const APP_BY_ID = new Map<string, AppDefinition>(APPS.map((app) => [app.id, app]));

export function getApp(id: string): AppDefinition | undefined {
  return APP_BY_ID.get(id);
}

/** Platform lookup for the picker. Hidden "planned" apps are excluded unless explicitly requested. */
export function appsByPlatform(platform: AppPlatform, options: { includePlanned?: boolean } = {}): AppDefinition[] {
  return APPS.filter((app) => app.platforms.includes(platform) && (options.includePlanned || app.status !== 'planned'));
}

/** Family lookup for the "by software type" view and the catalog tests. */
export function appsByFamily(family: AppFamily, options: { includePlanned?: boolean } = {}): AppDefinition[] {
  return APPS.filter((app) => app.family === family && (options.includePlanned || app.status !== 'planned'));
}

/**
 * Family fallback order. A software's own ruleClientId always wins; these order the
 * remaining links when that exact file is absent (least specific last).
 * `clash-compatible` and `surge-compatible` deliberately mirror the mihomo and Apple orders so
 * apps that changed family keep picking exactly the same fallback link as before r3.
 */
const FAMILY_LINK_PREFERENCE: Record<AppFamily, readonly ClientId[]> = {
  mihomo: ['yaml-classical', 'mihomo', 'clash', 'stash', 'clash-verge', 'openclash', 'general', 'json'],
  'clash-compatible': ['yaml-classical', 'mihomo', 'clash', 'stash', 'clash-verge', 'openclash', 'general', 'json'],
  singbox: ['sing-box', 'json', 'general', 'url'],
  apple: ['surge', 'surge-mac', 'loon', 'quantumult-x', 'shadowrocket', 'egern', 'surfboard', 'general', 'url'],
  'surge-compatible': [
    'surge',
    'surge-mac',
    'loon',
    'quantumult-x',
    'shadowrocket',
    'egern',
    'surfboard',
    'general',
    'url',
  ],
};

function resolveApp(app: AppId | AppDefinition): AppDefinition | undefined {
  return typeof app === 'string' ? getApp(app) : app;
}

/**
 * Picks the single most suitable rule subscription link for a software.
 * Within a family the shape never changes: mihomo apps get a classical YAML rule provider, sing-box
 * apps get the JSON rule set, Apple-family apps get their own LIST. The app's own file is preferred,
 * then the family fallback. A link with a usable address beats an identically shaped but empty one,
 * so callers can render a disabled state instead of an obviously wrong file.
 */
export function ruleLinkForApp(app: AppId | AppDefinition, links: readonly ClientLink[]): ClientLink | null {
  const definition = resolveApp(app);
  if (!definition) return null;
  const order = [
    definition.ruleClientId,
    ...FAMILY_LINK_PREFERENCE[definition.family].filter((clientId) => clientId !== definition.ruleClientId),
  ];
  const available = links.filter((link) => link.supported !== false);
  const byId = new Map(available.map((link) => [link.id, link]));
  for (const clientId of order) {
    const link = byId.get(clientId);
    if (link?.recommendedUrl) return link;
  }
  for (const clientId of order) {
    const link = byId.get(clientId);
    if (link) return link;
  }
  return null;
}

export function templateClientForApp(app: AppId | AppDefinition): TemplateClientId | null {
  return resolveApp(app)?.templateClientId ?? null;
}

/** Reuses the verification gate in client-import.ts: unverified or missing schemes return null. */
export function importLinkForApp(app: AppId | AppDefinition, url: string, name: string): string | null {
  const definition = resolveApp(app);
  if (!definition?.importClientId) return null;
  return getImportLink(definition.importClientId, url, name);
}
