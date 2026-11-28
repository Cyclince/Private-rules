import { describe, expect, it } from 'vitest';
import {
  APPS,
  APP_IDS,
  APP_FAMILIES,
  APP_LICENSES,
  APP_PLATFORMS,
  APP_PRICING,
  appsByFamily,
  appsByPlatform,
  getApp,
  importLinkForApp,
  ruleLinkForApp,
  templateClientForApp,
  type AppDefinition,
  type AppFamily,
  type AppPlatform,
} from '../../src/shared/apps';
import { CLIENT_IMPORTS, getImportLink } from '../../src/shared/client-import';
import { TEMPLATE_CLIENTS, type TemplateClientId } from '../../src/shared/clients';
import type { ClientId, ClientLink } from '../../src/types/domain-rules';

/**
 * Catalog after r3 §1.1: the original 16 rows plus the nine software added by the classification
 * task. B1 rules out Xray/V2Ray clients, archived clients and Root modules.
 */
const CATALOG_IDS = [
  'shadowrocket',
  'quantumult-x',
  'loon',
  'surge',
  'stash',
  'egern',
  'sing-box',
  'clash-verge-rev',
  'clash-party',
  'flclash',
  'clash-meta-android',
  'karing',
  'surfboard',
  'openclash',
  'clashmi',
  'hiddify',
  'sparkle',
  'clashx-meta',
  'nikki',
  'shellcrash',
  'gui-for-clash',
  'gui-for-singbox',
  'homeproxy',
  'clash-by-hako',
  'loon-lite',
] as const;

/** Rows that existed before r3; their link behaviour is pinned below. */
const LEGACY_IDS = CATALOG_IDS.slice(0, 16);

const EXCLUDED_IDS = [
  'v2rayn',
  'v2rayng',
  'v2rayu',
  'v2raya',
  'nekobox',
  'nekoray',
  'box-for-root',
  'box4magisk',
  'akashaproxy',
];

function makeLink(id: ClientId, options: { recommendedUrl?: string; supported?: boolean } = {}): ClientLink {
  return {
    id,
    name: id,
    icon: id,
    description: id,
    fileName: `${id}.txt`,
    publicUrl: `https://rules.example.com/p/demo/${id}`,
    tokenUrl: `https://rules.example.com/t/demo/${id}`,
    recommendedUrl: options.recommendedUrl ?? `https://rules.example.com/p/demo/${id}`,
    supported: options.supported ?? true,
  };
}

function links(entries: Array<[ClientId, Parameters<typeof makeLink>[1]] | ClientId>): ClientLink[] {
  return entries.map((entry) => (Array.isArray(entry) ? makeLink(entry[0], entry[1]) : makeLink(entry)));
}

function appOrThrow(id: string): AppDefinition {
  const app = getApp(id);
  if (!app) throw new Error(`missing app ${id}`);
  return app;
}

describe('R1 software catalog (src/shared/apps.ts)', () => {
  it('contains exactly the catalog rows with complete, unique records', () => {
    expect([...APP_IDS].sort()).toEqual([...CATALOG_IDS].sort());
    expect(new Set(APP_IDS).size).toBe(APP_IDS.length);

    for (const app of APPS) {
      expect(app.id).toMatch(/^[a-z0-9-]+$/);
      expect(app.name.length).toBeGreaterThan(0);
      expect(Array.isArray(app.aliases)).toBe(true);
      expect(app.platforms.length).toBeGreaterThan(0);
      for (const platform of app.platforms) expect(APP_PLATFORMS).toContain(platform);
      expect(APP_FAMILIES).toContain(app.family);
      expect(['ready', 'rules-only', 'planned']).toContain(app.status);
      expect(APP_LICENSES).toContain(app.license);
      expect(APP_PRICING).toContain(app.pricing);
      expect(app.officialUrl === '' || /^https:\/\//.test(app.officialUrl)).toBe(true);
      expect(app.ruleClientId.length).toBeGreaterThan(0);
      expect(app.howToKey).toBe(`apps.howTo.${app.id}`);
      // Artwork is optional per row (B4-W1b): registered as a committed static PNG, or empty so the
      // card falls back to the letter badge. Nothing may be an inline data URI or a remote URL.
      expect(app.icon === '' || /^\/app-icons\/[a-z0-9-]+-128\.png$/.test(app.icon)).toBe(true);
    }
  });

  it('uses the five r3 families and moves Stash and Surfboard accordingly', () => {
    expect([...APP_FAMILIES]).toEqual(['mihomo', 'clash-compatible', 'singbox', 'apple', 'surge-compatible']);
    expect(appOrThrow('stash').family).toBe('clash-compatible');
    expect(appOrThrow('surfboard').family).toBe('surge-compatible');
    expect(appOrThrow('egern').family).toBe('apple');
    expect(appOrThrow('loon-lite').family).toBe('apple');
    expect(appOrThrow('sing-box').family).toBe('singbox');

    // Every family has at least one visible row, otherwise the grouped view would render empty.
    for (const family of APP_FAMILIES) {
      expect(appsByFamily(family as AppFamily).length).toBeGreaterThan(0);
    }
    expect(appsByFamily('mihomo').map((app) => app.id)).toEqual(
      expect.arrayContaining(['sparkle', 'clashx-meta', 'nikki', 'shellcrash', 'gui-for-clash', 'clash-by-hako']),
    );
    expect(appsByFamily('singbox').map((app) => app.id)).toEqual(
      expect.arrayContaining(['gui-for-singbox', 'homeproxy']),
    );
  });

  it('records the new software with the expected platforms and no unverified import scheme', () => {
    const expected: Record<string, AppPlatform[]> = {
      sparkle: ['macos', 'windows', 'linux'],
      'clashx-meta': ['macos'],
      nikki: ['openwrt'],
      shellcrash: ['linux', 'openwrt'],
      'gui-for-clash': ['macos', 'windows', 'linux'],
      'gui-for-singbox': ['macos', 'windows', 'linux'],
      homeproxy: ['openwrt'],
      'clash-by-hako': ['ios', 'ipados', 'macos', 'tvos'],
      'loon-lite': ['ios', 'tvos'],
    };
    for (const [id, platforms] of Object.entries(expected)) {
      const app = appOrThrow(id);
      expect([...app.platforms]).toEqual(platforms);
      expect(app.importClientId).toBeNull();
    }
    // Stash is also sold for Android and Windows now (survey §2).
    expect(appOrThrow('stash').platforms).toEqual(['ios', 'ipados', 'macos', 'android', 'windows']);
    expect(appOrThrow('openclash').platforms).toEqual(['openwrt']);
  });

  it('excludes Xray/V2Ray clients, archived clients and Root modules', () => {
    for (const id of EXCLUDED_IDS) expect(APP_IDS).not.toContain(id);
    expect(APPS.filter((app) => /v2ray|nekobox|nekoray|xray/i.test(app.name))).toEqual([]);
  });

  it('derives "what we emit" from the rule link and compiler ids instead of hand-writing it', () => {
    for (const app of APPS) {
      expect(app.output).toBe(app.templateClientId ? 'both' : 'rules');
    }
    expect(appOrThrow('clash-verge-rev').output).toBe('both');
    expect(appOrThrow('homeproxy').output).toBe('rules');
  });

  it('maps each app to an existing rule client and a full-config compiler only when supported', () => {
    const ruleClientIds = new Set<ClientId>([
      'general',
      'clash',
      'mihomo',
      'openclash',
      'clash-verge',
      'stash',
      'loon',
      'shadowrocket',
      'quantumult-x',
      'surge',
      'surge-mac',
      'egern',
      'surfboard',
      'sing-box',
      'v2ray',
      'url',
      'json',
      'yaml-classical',
      'yaml-domain',
      'yaml-ipcidr',
    ]);

    for (const app of APPS) {
      expect(ruleClientIds.has(app.ruleClientId)).toBe(true);
      if (app.templateClientId !== null) {
        expect(Object.keys(TEMPLATE_CLIENTS)).toContain(app.templateClientId);
      }
      if (app.importClientId !== null) {
        expect(Object.keys(CLIENT_IMPORTS)).toContain(app.importClientId);
      }
    }

    expect(appOrThrow('clash-verge-rev').ruleClientId).toBe('clash-verge');
    expect(appOrThrow('surge').ruleClientId).toBe('surge');
    expect(appOrThrow('sing-box').ruleClientId).toBe('sing-box');
    expect(appOrThrow('sing-box').templateClientId).toBe('sing-box');
    expect(appOrThrow('clash-verge-rev').templateClientId).toBe('mihomo');
    expect(appOrThrow('stash').templateClientId).toBe('stash');
    expect(appOrThrow('egern').templateClientId).toBeNull();
    expect(appOrThrow('surfboard').templateClientId).toBeNull();
    // Loon Lite shares Loon's link and compiler; HomeProxy keeps its own OpenWrt config.
    expect(appOrThrow('loon-lite').ruleClientId).toBe('loon');
    expect(appOrThrow('loon-lite').templateClientId).toBe('loon');
    expect(appOrThrow('homeproxy').templateClientId).toBeNull();
  });

  it('derives node access from the compiler instead of duplicating it', () => {
    for (const app of APPS) {
      const expected = app.templateClientId
        ? TEMPLATE_CLIENTS[app.templateClientId as TemplateClientId].nodeAccess
        : null;
      expect(app.nodeAccess).toBe(expected);
    }
    expect(appOrThrow('sing-box').nodeAccess).toBe('B');
    expect(appOrThrow('clash-verge-rev').nodeAccess).toBe('A');
    expect(appOrThrow('loon').nodeAccess).toBe('C');
    expect(appOrThrow('egern').nodeAccess).toBeNull();
  });

  it('marks rule-only and planned software honestly', () => {
    const rulesOnly = APPS.filter((app) => app.status === 'rules-only').map((app) => app.id);
    expect(rulesOnly).toEqual(['egern', 'karing', 'surfboard', 'clashmi', 'homeproxy']);
    expect(APPS.filter((app) => app.status === 'planned').map((app) => app.id)).toEqual(['hiddify']);

    for (const app of APPS) {
      if (app.status === 'ready') expect(app.templateClientId).not.toBeNull();
      else expect(app.templateClientId).toBeNull();
    }
  });

  it('looks apps up by id and ignores unknown ids', () => {
    expect(getApp('shadowrocket')?.name).toBe('Shadowrocket');
    expect(getApp('nope')).toBeUndefined();
    expect(templateClientForApp('nope' as never)).toBeNull();
    expect(ruleLinkForApp('nope' as never, links(['yaml-classical']))).toBeNull();
  });

  it('filters by platform and hides planned software unless asked', () => {
    const ids = (platform: AppPlatform) => appsByPlatform(platform).map((app) => app.id);

    expect(ids('ios')).toEqual(expect.arrayContaining(['shadowrocket', 'quantumult-x', 'loon', 'surge', 'stash']));
    expect(ids('macos')).toContain('clash-verge-rev');
    expect(ids('windows')).toEqual(expect.arrayContaining(['clash-verge-rev', 'flclash', 'clash-party', 'karing']));
    expect(ids('android')).toEqual(expect.arrayContaining(['flclash', 'clash-meta-android', 'surfboard']));
    // OpenWrt replaced the old internal "router" tag (r3 §1.1).
    expect(ids('openwrt')).toEqual(expect.arrayContaining(['openclash', 'nikki', 'shellcrash', 'homeproxy']));
    expect(ids('linux')).toContain('clash-verge-rev');
    expect(ids('tvos')).toEqual(expect.arrayContaining(['clash-by-hako', 'loon-lite']));

    // Platform isolation: a Mac-only app never leaks into the iPhone list.
    expect(ids('ios')).not.toContain('clash-verge-rev');
    expect(ids('android')).not.toContain('openclash');

    expect(ids('ios')).not.toContain('hiddify');
    expect(appsByPlatform('ios', { includePlanned: true }).map((app) => app.id)).toContain('hiddify');
  });
});

/**
 * Behaviour frozen at HEAD 59ba976, before the r3 family split. The values were read off the old
 * implementation, not recomputed here, so a regression in the fallback order fails this table.
 */
const HEAD_LINK_RESULTS: Record<
  (typeof LEGACY_IDS)[number],
  { all: ClientId; generic: ClientId; mihomo: ClientId | null; apple: ClientId | null; singbox: ClientId }
> = {
  shadowrocket: { all: 'shadowrocket', generic: 'general', mihomo: null, apple: 'shadowrocket', singbox: 'general' },
  'quantumult-x': { all: 'quantumult-x', generic: 'general', mihomo: null, apple: 'quantumult-x', singbox: 'general' },
  loon: { all: 'loon', generic: 'general', mihomo: null, apple: 'loon', singbox: 'general' },
  surge: { all: 'surge', generic: 'general', mihomo: null, apple: 'surge', singbox: 'general' },
  stash: { all: 'stash', generic: 'general', mihomo: 'stash', apple: null, singbox: 'general' },
  egern: { all: 'egern', generic: 'general', mihomo: null, apple: 'egern', singbox: 'general' },
  'sing-box': { all: 'sing-box', generic: 'json', mihomo: null, apple: null, singbox: 'sing-box' },
  'clash-verge-rev': {
    all: 'clash-verge',
    generic: 'general',
    mihomo: 'clash-verge',
    apple: null,
    singbox: 'general',
  },
  'clash-party': { all: 'mihomo', generic: 'general', mihomo: 'mihomo', apple: null, singbox: 'general' },
  flclash: { all: 'mihomo', generic: 'general', mihomo: 'mihomo', apple: null, singbox: 'general' },
  'clash-meta-android': { all: 'clash', generic: 'general', mihomo: 'clash', apple: null, singbox: 'general' },
  karing: { all: 'sing-box', generic: 'json', mihomo: null, apple: null, singbox: 'sing-box' },
  surfboard: { all: 'surfboard', generic: 'general', mihomo: null, apple: 'surfboard', singbox: 'general' },
  openclash: { all: 'openclash', generic: 'general', mihomo: 'openclash', apple: null, singbox: 'general' },
  clashmi: { all: 'clash', generic: 'general', mihomo: 'clash', apple: null, singbox: 'general' },
  hiddify: { all: 'sing-box', generic: 'json', mihomo: null, apple: null, singbox: 'sing-box' },
};

const HEAD_TEMPLATE_RESULTS: Record<string, TemplateClientId | null> = {
  shadowrocket: 'shadowrocket',
  'quantumult-x': 'quantumult-x',
  loon: 'loon',
  surge: 'surge',
  stash: 'stash',
  egern: null,
  'sing-box': 'sing-box',
  'clash-verge-rev': 'mihomo',
  'clash-party': 'mihomo',
  flclash: 'mihomo',
  'clash-meta-android': 'mihomo',
  karing: null,
  surfboard: null,
  openclash: 'mihomo',
  clashmi: null,
  hiddify: null,
};

const HEAD_IMPORT_RESULTS: Record<string, TemplateClientId | null> = {
  shadowrocket: 'shadowrocket',
  'quantumult-x': 'quantumult-x',
  loon: 'loon',
  surge: 'surge',
  stash: 'stash',
  'sing-box': 'sing-box',
  'clash-verge-rev': 'mihomo',
  'clash-party': 'mihomo',
  flclash: 'mihomo',
  'clash-meta-android': 'mihomo',
};

const HEAD_UNIVERSES: Record<keyof (typeof HEAD_LINK_RESULTS)['loon'], ClientId[]> = {
  all: [
    'general',
    'clash',
    'mihomo',
    'openclash',
    'clash-verge',
    'stash',
    'loon',
    'shadowrocket',
    'quantumult-x',
    'surge',
    'surge-mac',
    'egern',
    'surfboard',
    'sing-box',
    'v2ray',
    'url',
    'json',
    'yaml-classical',
    'yaml-domain',
    'yaml-ipcidr',
  ],
  generic: ['general', 'json', 'url'],
  mihomo: ['yaml-classical', 'mihomo', 'clash', 'stash', 'clash-verge', 'openclash', 'yaml-domain', 'yaml-ipcidr'],
  apple: ['surge', 'surge-mac', 'loon', 'quantumult-x', 'shadowrocket', 'egern', 'surfboard'],
  singbox: ['sing-box', 'json', 'general'],
};

describe('R1 regression: existing apps keep their HEAD rule links', () => {
  it('picks exactly the same link as before r3 for every existing app', () => {
    for (const appId of LEGACY_IDS) {
      for (const [universe, ids] of Object.entries(HEAD_UNIVERSES) as Array<
        [keyof typeof HEAD_UNIVERSES, ClientId[]]
      >) {
        const picked = ruleLinkForApp(appId, links(ids));
        const expected = HEAD_LINK_RESULTS[appId][universe];
        expect(picked?.id ?? null, `${appId} / ${universe}`).toBe(expected);
        if (expected) expect(picked?.recommendedUrl).toBe(`https://rules.example.com/p/demo/${expected}`);
      }

      // An address-less universe still resolves to the app's own file, exactly as at HEAD.
      const withoutAddress = ruleLinkForApp(
        appId,
        links(HEAD_UNIVERSES.all.map((id) => [id, { recommendedUrl: '' }] as [ClientId, { recommendedUrl: '' }])),
      );
      expect(withoutAddress?.id, `${appId} empty address`).toBe(appOrThrow(appId).ruleClientId);
    }
  });

  it('keeps the compiler and import mapping of every existing app unchanged', () => {
    for (const appId of LEGACY_IDS) {
      expect(templateClientForApp(appId), appId).toBe(HEAD_TEMPLATE_RESULTS[appId]);
      expect(appOrThrow(appId).importClientId, appId).toBe(HEAD_IMPORT_RESULTS[appId] ?? null);
    }
    // Every import scheme is still unverified, so no app may show an import button.
    for (const appId of LEGACY_IDS) {
      expect(importLinkForApp(appId, 'https://rules.example.com/p/demo/mihomo.yaml', 'demo'), appId).toBeNull();
    }
  });

  it('keeps Stash on the same fallback chain after moving to the Clash-compatible family', () => {
    // Stash's own file wins, and the mihomo-style fallbacks follow in the old order.
    expect(ruleLinkForApp('stash', links(['general', 'yaml-classical']))?.id).toBe('yaml-classical');
    expect(ruleLinkForApp('stash', links(['general', 'clash']))?.id).toBe('clash');
    expect(ruleLinkForApp('stash', links(['general']))?.id).toBe('general');
    // A shared LIST is still never preferred over a YAML rule provider.
    expect(ruleLinkForApp('stash', links(['general', 'yaml-classical', 'json']))?.id).toBe('yaml-classical');
  });
});

describe('R1 rule link selection for an app', () => {
  it('prefers the software-specific file, then the family fallback', () => {
    const clashVerge = appOrThrow('clash-verge-rev');
    expect(ruleLinkForApp(clashVerge, links(['yaml-classical']))?.id).toBe('yaml-classical');
    expect(ruleLinkForApp(clashVerge, links(['yaml-classical', 'clash-verge']))?.id).toBe('clash-verge');
    expect(ruleLinkForApp(clashVerge, links(['clash', 'mihomo']))?.id).toBe('mihomo');
    // A shared LIST must never be picked while a YAML rule provider is available.
    expect(ruleLinkForApp(clashVerge, links(['general', 'yaml-classical']))?.id).toBe('yaml-classical');
  });

  it('gives mihomo-family apps a classical YAML rule provider', () => {
    for (const id of [
      'clash-party',
      'flclash',
      'clash-meta-android',
      'stash',
      'openclash',
      'sparkle',
      'clashx-meta',
      'nikki',
      'shellcrash',
      'gui-for-clash',
      'clash-by-hako',
    ]) {
      const picked = ruleLinkForApp(appOrThrow(id), links(['general', 'mihomo', 'yaml-classical']));
      expect(['yaml-classical', 'mihomo'], id).toContain(picked?.id);
      expect(picked?.id, id).not.toBe('general');
    }
    // Stash has its own YAML link and keeps it.
    expect(ruleLinkForApp(appOrThrow('stash'), links(['yaml-classical', 'stash']))?.id).toBe('stash');
  });

  it('gives sing-box apps the JSON rule set and never a YAML provider', () => {
    const singBox = appOrThrow('sing-box');
    expect(ruleLinkForApp(singBox, links(['sing-box', 'json']))?.id).toBe('sing-box');
    expect(ruleLinkForApp(singBox, links(['yaml-classical', 'json', 'general']))?.id).toBe('json');
    expect(ruleLinkForApp(singBox, links(['yaml-classical']))).toBeNull();
    expect(ruleLinkForApp(singBox, links(['yaml-classical', 'general']))?.id).toBe('general');
    expect(ruleLinkForApp(appOrThrow('karing'), links(['yaml-classical', 'json']))?.id).toBe('json');
    expect(ruleLinkForApp(appOrThrow('homeproxy'), links(['yaml-classical', 'json']))?.id).toBe('json');
  });

  it('gives Apple-family and Surge-compatible apps their own LIST, falling back within the family', () => {
    expect(ruleLinkForApp(appOrThrow('loon'), links(['general', 'loon']))?.id).toBe('loon');
    expect(ruleLinkForApp(appOrThrow('quantumult-x'), links(['general', 'quantumult-x']))?.id).toBe('quantumult-x');
    expect(ruleLinkForApp(appOrThrow('shadowrocket'), links(['surge', 'shadowrocket']))?.id).toBe('shadowrocket');
    expect(ruleLinkForApp(appOrThrow('egern'), links(['general', 'egern']))?.id).toBe('egern');
    expect(ruleLinkForApp(appOrThrow('surfboard'), links(['general', 'surfboard']))?.id).toBe('surfboard');
    // Loon Lite shares the Loon file.
    expect(ruleLinkForApp(appOrThrow('loon-lite'), links(['general', 'loon']))?.id).toBe('loon');
    // Only a generic list exists: still better than nothing, and never a YAML file.
    expect(ruleLinkForApp(appOrThrow('loon'), links(['yaml-classical', 'general']))?.id).toBe('general');
    expect(ruleLinkForApp(appOrThrow('surfboard'), links(['loon', 'yaml-classical']))?.id).toBe('loon');
  });

  it('prefers a link with a usable address and skips unsupported ones', () => {
    const clashVerge = appOrThrow('clash-verge-rev');
    expect(ruleLinkForApp(clashVerge, links([['clash-verge', { recommendedUrl: '' }], 'yaml-classical']))?.id).toBe(
      'yaml-classical',
    );
    expect(ruleLinkForApp(clashVerge, links([['clash-verge', { supported: false }], 'yaml-classical']))?.id).toBe(
      'yaml-classical',
    );
    expect(ruleLinkForApp(clashVerge, [])).toBeNull();
    expect(ruleLinkForApp(clashVerge, links([['clash-verge', { supported: false }]]))).toBeNull();
  });

  it('resolves the compiler for an app id or a definition object', () => {
    expect(templateClientForApp('sing-box')).toBe('sing-box');
    expect(templateClientForApp(appOrThrow('flclash'))).toBe('mihomo');
    expect(templateClientForApp('egern')).toBeNull();
    expect(templateClientForApp('surfboard')).toBeNull();
    expect(templateClientForApp('loon-lite')).toBe('loon');
  });

  it('reuses the verified-only import gate from client-import.ts', () => {
    for (const app of APPS) {
      if (app.importClientId === null) {
        expect(importLinkForApp(app, 'https://rules.example.com/p/demo/mihomo.yaml', 'demo')).toBeNull();
        continue;
      }
      expect(importLinkForApp(app, 'https://rules.example.com/p/demo/mihomo.yaml', 'demo')).toBe(
        getImportLink(app.importClientId, 'https://rules.example.com/p/demo/mihomo.yaml', 'demo'),
      );
    }
    // Every scheme is unverified today, so no app may expose an import button yet.
    expect(importLinkForApp('clash-verge-rev', 'https://rules.example.com/p/demo/mihomo.yaml', 'demo')).toBeNull();

    const metadata = CLIENT_IMPORTS.mihomo;
    const original = metadata.verified;
    try {
      metadata.verified = true;
      expect(importLinkForApp('clash-verge-rev', 'https://rules.example.com/p/demo/mihomo.yaml', 'demo')).toBe(
        'clash://install-config?url=https%3A%2F%2Frules.example.com%2Fp%2Fdemo%2Fmihomo.yaml&name=demo',
      );
      // New rows opt out of import entirely until verified, even with the gate open.
      expect(importLinkForApp('sparkle', 'https://rules.example.com/p/demo/mihomo.yaml', 'demo')).toBeNull();
    } finally {
      metadata.verified = original;
    }
  });
});
