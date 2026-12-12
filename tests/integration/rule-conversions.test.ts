import { describe, expect, it } from 'vitest';

import { compileMihomo, compileQuanx, compileTemplate } from '../../src/domain/templates/compilers';
import { TEMPLATE_CLIENT_IDS } from '../../src/shared/clients';
import { reconcileRuleConversions } from '../../src/domain/templates/compilers/rule-conversions';
import type { RuleConversionEntry } from '../../src/domain/templates/compilers/rule-conversions';
import type { AppCard, Matcher } from '../../src/shared/schemas/card';
import type { TemplateBody } from '../../src/shared/schemas/template';

/**
 * Per-source rule conversion details (A3).
 *
 * Every assertion here compares `report.ruleConversions` with the *real emitted body*: a source the
 * compiler dropped must not be reported as a success, and a source the compiler really inlined must
 * be visible in the body. The last suite additionally pins that the new report field never leaks a
 * source URL (the fixture URL carries a secret path segment, like a tokenised ruleset).
 */

const PRIVATE_PATH = 'private-token-abc123';
const PRIVATE_URL = `https://rules.example.com/${PRIVATE_PATH}/ads.list`;
const BASE_URL = 'https://pub.example.com';

const geositeMatcher: Matcher = { kind: 'geosite', name: 'openai' };
const geoipMatcher: Matcher = { kind: 'geoip', name: 'us', noResolve: true };
const inlineMatcher: Matcher = {
  kind: 'inline',
  conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'local.example.com' } }],
};
const remoteMatcher: Matcher = { kind: 'remote', url: PRIVATE_URL, behavior: 'domain', format: 'text' };

function makeCard(id: string, matchers: Matcher[]): AppCard {
  return {
    id,
    slug: id,
    name: id,
    category: 'other',
    stage: 'app',
    group: { type: 'select', candidates: [{ kind: 'builtin', id: 'REJECT' }] },
    matchers,
    tier: 'L1',
    origin: 'user',
  };
}

function makeBody(cards: AppCard[], enabled: ReadonlySet<string>): TemplateBody {
  return {
    slots: [],
    cards: cards.map((card) => ({ cardId: card.id, enabled: enabled.has(card.id) })),
    cardLibrary: 'v2',
    groupMode: 'select',
    final: { kind: 'builtin', id: 'DIRECT' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
  };
}

function cardLookup(cards: AppCard[]): Map<string, AppCard> {
  return new Map(cards.map((card) => [card.id, card]));
}

function entryFor(
  conversions: readonly RuleConversionEntry[],
  cardId: string,
  source: RuleConversionEntry['source'],
): RuleConversionEntry | undefined {
  return conversions.find((entry) => entry.cardId === cardId && entry.source === source);
}

describe('rule conversion details — mihomo', () => {
  it('reports a native Geo database rule only when the body really carries the keyword', () => {
    const ads = makeCard('ads', [geositeMatcher, geoipMatcher, inlineMatcher]);
    const media = makeCard('media', [remoteMatcher]);
    const disabled = makeCard('disabled', [geoipMatcher]);
    const cards = [ads, media, disabled];

    const result = compileMihomo({
      body: makeBody(cards, new Set(['ads', 'media'])),
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
    });
    const conversions = result.report.ruleConversions ?? [];
    const lowerBody = result.content.toLowerCase();

    const geosite = entryFor(conversions, 'ads', 'geosite');
    expect(geosite?.geoName).toBe('openai');
    // The reported mode must equal what the body actually does: mihomo either keeps the native
    // keyword or degrades the name into a `.mrs` rule-provider reference.
    expect(geosite?.mode).toBe(lowerBody.includes('geosite,openai') ? 'native' : 'remote-reference');

    const geoip = entryFor(conversions, 'ads', 'geoip');
    expect(geoip?.mode).toBe('native');
    expect(lowerBody).toContain('geoip,us');

    const inline = entryFor(conversions, 'ads', 'inline-rule');
    expect(inline?.mode).toBe('inline');
    expect(result.content).toContain('local.example.com');

    const remote = entryFor(conversions, 'media', 'url-ruleset');
    expect(remote?.mode).toBe('remote-reference');
    expect(remote?.providerId).toBeTruthy();

    // Every emitting matcher is registered exactly once, and a disabled card never is.
    const keys = conversions.map((entry) => `${entry.cardId}:${entry.matcherIndex}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(['ads:0', 'ads:1', 'ads:2', 'media:0']));
    expect(conversions.some((entry) => entry.cardId === 'disabled')).toBe(false);
  });

  it('keeps an explicitly empty local GeoSite unavailable on Quantumult X', () => {
    const ads = makeCard('ads', [geositeMatcher]);
    const cards = [ads];

    const result = compileQuanx({
      body: makeBody(cards, new Set(['ads'])),
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
      authoritativeEmptyGeositeNames: new Set(['openai']),
    });
    const conversions = result.report.ruleConversions ?? [];

    expect(result.report.items.some((item) => item.code === 'PARTIAL_GEOSITE_SUPPORT')).toBe(true);
    expect(conversions.length).toBeGreaterThan(0);
    for (const entry of conversions) {
      expect(entry.mode).toBe('unavailable');
    }
  });
});

describe('rule conversion details — Quantumult X', () => {
  it('reports a priority-inlined remote ruleset as inline only when its body is in the config', () => {
    const ads = makeCard('ads', [remoteMatcher, inlineMatcher]);
    const cards = [ads];
    const body = makeBody(cards, new Set(['ads']));

    const withBody = compileQuanx({
      body,
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
      experimentalFullConfig: true,
      remoteRules: new Map([[PRIVATE_URL, [{ type: 'DOMAIN-SUFFIX' as const, value: 'ads.example.com' }]]]),
    });
    const inlineEntry = (withBody.report.ruleConversions ?? []).find((entry) => entry.source === 'url-ruleset');
    expect(inlineEntry?.mode).toBe('inline');
    expect(withBody.content).toContain('ads.example.com');
    expect(withBody.content).not.toContain(PRIVATE_PATH);

    // Without a body the compiler can only emit a comment placeholder: never a success.
    const withoutBody = compileQuanx({
      body,
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
      experimentalFullConfig: true,
    });
    const placeholderEntry = (withoutBody.report.ruleConversions ?? []).find((entry) => entry.source === 'url-ruleset');
    expect(placeholderEntry?.mode).toBe('unavailable');
  });

  it('reports a deferred remote ruleset as a reference only in the experimental full config', () => {
    const ads = makeCard('ads', [inlineMatcher, remoteMatcher]);
    const cards = [ads];
    const body = makeBody(cards, new Set(['ads']));

    const full = compileQuanx({
      body,
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
      experimentalFullConfig: true,
    });
    const fullEntry = (full.report.ruleConversions ?? []).find((entry) => entry.source === 'url-ruleset');
    expect(fullEntry?.mode).toBe('remote-reference');
    expect(full.content).toContain('[filter_remote]');
    expect(full.content).toMatch(/tag=/);

    // Safe default mode comments the `[filter_remote]` line out: the client never fetches it.
    const rulesOnly = compileQuanx({ body, cards: cardLookup(cards), baseUrl: BASE_URL });
    const rulesOnlyEntry = (rulesOnly.report.ruleConversions ?? []).find((entry) => entry.source === 'url-ruleset');
    expect(rulesOnlyEntry?.mode).toBe('unavailable');
    expect(rulesOnly.content).toMatch(/^# https:\/\/pub\.example\.com\/sub\/remote\/.+tag=/m);
  });

  it('reports a denied ruleset source as unavailable with its diagnostic code', () => {
    const ads = makeCard('ads', [remoteMatcher, inlineMatcher]);
    const cards = [ads];

    const result = compileQuanx({
      body: makeBody(cards, new Set(['ads'])),
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
      experimentalFullConfig: true,
      deniedRemoteUrls: new Set([PRIVATE_URL]),
    });
    const conversions = result.report.ruleConversions ?? [];
    const denied = conversions.find((entry) => entry.source === 'url-ruleset');

    expect(result.report.items.some((item) => item.code === 'RULESET_ACCESS_DENIED')).toBe(true);
    expect(denied?.mode).toBe('unavailable');
    expect(denied?.diagnosticCodes).toContain('RULESET_ACCESS_DENIED');
  });

  it('never reports a native GeoSite database rule for a client without the keyword', () => {
    const ads = makeCard('ads', [geositeMatcher]);
    const cards = [ads];

    const result = compileQuanx({
      body: makeBody(cards, new Set(['ads'])),
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
      experimentalFullConfig: true,
    });
    const conversions = result.report.ruleConversions ?? [];
    const geosite = entryFor(conversions, 'ads', 'geosite');

    expect(result.content.toLowerCase()).not.toContain('geosite,');
    expect(geosite?.mode).not.toBe('native');
  });
});

describe('rule conversion details — seven-client emission and preparation', () => {
  it.each(TEMPLATE_CLIENT_IDS)('%s reports GeoIP according to its emitted representation', (client) => {
    const cards = [makeCard('geo', [geoipMatcher])];
    const result = compileTemplate(client, {
      body: makeBody(cards, new Set(['geo'])),
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
      experimentalFullConfig: true,
    });
    const entry = entryFor(result.report.ruleConversions ?? [], 'geo', 'geoip');
    expect(entry).toBeDefined();
    if (client === 'sing-box') {
      expect(entry?.mode).toBe('remote-reference');
      expect(result.content).toContain('"rule_set"');
      expect(result.content).not.toContain('"geoip"');
    } else {
      expect(entry?.mode).toBe('native');
      expect(result.content.toLowerCase()).toMatch(/geoip,\s*us/);
    }
  });

  it('reports entirely unsupported inline rules and payloads as unavailable', () => {
    const unsupported: Matcher = {
      kind: 'inline',
      conditions: [{ op: 'rule', rule: { type: 'PROCESS-NAME', value: 'unsupported-app' } }],
    };
    const cards = [makeCard('unsupported', [remoteMatcher, unsupported])];
    const result = compileQuanx({
      body: makeBody(cards, new Set(['unsupported'])),
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
      experimentalFullConfig: true,
      remoteRules: new Map([[PRIVATE_URL, [{ type: 'PROCESS-NAME', value: 'unsupported-app' }]]]),
    });
    const conversions = result.report.ruleConversions ?? [];
    expect(entryFor(conversions, 'unsupported', 'inline-rule')?.mode).toBe('unavailable');
    expect(result.report.items.some((item) => item.code === 'UNSUPPORTED_RULE_TYPE')).toBe(true);
    expect(result.content).not.toMatch(/^process-name,/im);
  });

  it('reports the sing-box private-IP native rule without claiming a remote GeoIP file', () => {
    const cards = [makeCard('private', [{ kind: 'geoip', name: 'private' }])];
    const result = compileTemplate('sing-box', {
      body: makeBody(cards, new Set(['private'])),
      cards: cardLookup(cards),
    });
    expect(entryFor(result.report.ruleConversions ?? [], 'private', 'geoip')?.mode).toBe('native');
    expect(result.content).toContain('"ip_is_private": true');
  });

  it('keeps a prepared inline body usable when the appended diagnostic only reports a stale cache', () => {
    const cards = [makeCard('ads', [remoteMatcher, inlineMatcher])];
    const result = compileQuanx({
      body: makeBody(cards, new Set(['ads'])),
      cards: cardLookup(cards),
      baseUrl: BASE_URL,
      remoteRules: new Map([[PRIVATE_URL, [{ type: 'DOMAIN-SUFFIX', value: 'ads.example.com' }]]]),
    });
    const entry = entryFor(result.report.ruleConversions ?? [], 'ads', 'url-ruleset')!;
    expect(entry.mode).toBe('inline');
    expect(entry.targetFormat).toBe('text');
    expect(result.content).toContain('ads.example.com');
    result.report.items.push({
      code: 'INLINE_PAYLOAD_UNAVAILABLE',
      severity: 'warning',
      message: 'Cached body used',
      location: { providerId: entry.providerId },
    });
    reconcileRuleConversions(result.report);
    expect(entry.mode).toBe('inline');
    result.report.items.push({
      code: 'INLINE_PAYLOAD_UNAVAILABLE',
      severity: 'error',
      message: 'Body unavailable',
      location: { providerId: entry.providerId },
    });
    reconcileRuleConversions(result.report);
    expect(entry.mode).toBe('unavailable');
  });
});

describe('rule conversion details — leak safety', () => {
  it('never serialises a rule source URL, token or dedupe key', () => {
    const ads = makeCard('ads', [remoteMatcher, geositeMatcher, geoipMatcher, inlineMatcher]);
    const media = makeCard('media', [remoteMatcher]);
    const cards = [ads, media];
    const body = makeBody(cards, new Set(['ads', 'media']));

    const results = [
      compileMihomo({ body, cards: cardLookup(cards), baseUrl: BASE_URL }),
      compileQuanx({
        body,
        cards: cardLookup(cards),
        baseUrl: BASE_URL,
        experimentalFullConfig: true,
      }),
    ];

    for (const result of results) {
      const serialized = JSON.stringify(result.report.ruleConversions ?? []);
      expect(serialized).not.toContain(PRIVATE_PATH);
      expect(serialized).not.toContain('https://');
      expect(serialized).not.toContain('rules.example.com');
      expect(serialized).not.toContain('dedupeKey');
      expect(serialized).not.toContain('pub.example.com');
    }
  });
});
