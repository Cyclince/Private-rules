import { describe, expect, it } from 'vitest';

import {
  mergeRemoteInlineReportItems,
  needsInlineRemoteBody,
  prepareRemoteInlineRules,
  remoteInlineReportItems,
  selectRemoteInlineCandidates,
  type RemoteInlineContext,
  type RemoteInlineDiagnostic,
  type RemoteInlineSourceLoader,
} from '../../src/application/remote-rulesets';
import type {
  RemoteRulesetSourceResult,
  RemoteSourceWarningCode,
} from '../../src/application/remote-rulesets/source-cache';
import type { CompatibilityItem } from '../../src/domain/templates/compilers/types';
import type { AppCard, Matcher } from '../../src/shared/schemas/card';
import type { TemplateBody } from '../../src/shared/schemas/template';
import type { Env } from '../../src/types';

const REMOTE_URL = 'https://example.com/rules/ads.list';
const REMOTE_BODY = ['# ads', 'DOMAIN-SUFFIX,ads.example.com', 'ads.example.net', ''].join('\n');

/** Nothing in this suite may reach the database: settings are never read when a mirror is passed. */
const env = {
  get DB(): never {
    throw new Error('env.DB must not be read by the remote inline prep');
  },
} as unknown as Env;

function makeCard(matchers: Matcher[], overrides: Partial<AppCard> = {}): AppCard {
  return {
    id: 'ads',
    slug: 'ads',
    name: 'Ads',
    category: 'other',
    stage: 'app',
    group: { type: 'select', candidates: [{ kind: 'builtin', id: 'REJECT' }] },
    matchers,
    tier: 'L1',
    origin: 'user',
    ...overrides,
  };
}

function makeBody(card: AppCard, overrides: Partial<TemplateBody> = {}): TemplateBody {
  return {
    slots: [],
    cards: [{ cardId: card.id, enabled: true }],
    cardLibrary: 'v2',
    groupMode: 'select',
    final: { kind: 'builtin', id: 'DIRECT' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
    ...overrides,
  };
}

const remoteMatcher: Matcher = { kind: 'remote', url: REMOTE_URL, behavior: 'domain', format: 'text' };
const localInlineMatcher: Matcher = {
  kind: 'inline',
  conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'local.example.com' } }],
};

/** Remote matcher first, local inline rule second: the remote ruleset must be inlined for priority. */
function inlinedPlan() {
  const card = makeCard([remoteMatcher, localInlineMatcher]);
  return { card, body: makeBody(card), cards: new Map([[card.id, card]]) };
}

/** Local inline rule first: the remote ruleset stays a normal remote resource and is never fetched. */
function deferredPlan() {
  const card = makeCard([localInlineMatcher, remoteMatcher]);
  return { card, body: makeBody(card), cards: new Map([[card.id, card]]) };
}

function emptyContext(): RemoteInlineContext {
  return { remoteRules: new Map(), deniedRemoteUrls: new Set<string>() };
}

type StubSource = {
  rawContent: string;
  successAt?: string;
  warnings?: RemoteSourceWarningCode[];
  upstreamErrorCode?: RemoteRulesetSourceResult['upstreamErrorCode'];
};

/** Deterministic stand-in for the source cache loader; records every requested URL. */
function loaderStub(result: StubSource | Error) {
  const calls: Array<{ url: string; format: string }> = [];
  const loadSource: RemoteInlineSourceLoader = async ({ url, format }) => {
    calls.push({ url, format });
    if (result instanceof Error) throw result;
    return {
      rawContent: result.rawContent,
      format,
      sourceHash: 'a'.repeat(64),
      contentHash: 'b'.repeat(64),
      cacheStatus: result.warnings?.includes('STALE_FALLBACK') ? 'STALE' : 'MISS',
      successAt: result.successAt ?? '2026-01-01T00:00:00.000Z',
      expiresAt: null,
      warnings: result.warnings ?? [],
      ...(result.upstreamErrorCode ? { upstreamErrorCode: result.upstreamErrorCode } : {}),
    } satisfies RemoteRulesetSourceResult;
  };
  return { calls, loadSource };
}

describe('needsInlineRemoteBody', () => {
  it('only materialises bodies for the local-first rule engines', () => {
    expect(needsInlineRemoteBody('loon')).toBe(true);
    expect(needsInlineRemoteBody('quantumult-x')).toBe(true);
    expect(needsInlineRemoteBody('mihomo')).toBe(false);
    expect(needsInlineRemoteBody('stash')).toBe(false);
    expect(needsInlineRemoteBody('sing-box')).toBe(false);
    expect(needsInlineRemoteBody('surge')).toBe(false);
    expect(needsInlineRemoteBody(undefined)).toBe(false);
  });
});

describe('selectRemoteInlineCandidates', () => {
  it('selects the remote ruleset that is sorted before the local rules', () => {
    const { body, cards } = inlinedPlan();
    const candidates = selectRemoteInlineCandidates({ client: 'loon', body, cards });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      url: REMOTE_URL,
      source: { url: REMOTE_URL, behavior: 'domain', format: 'text' },
    });
  });

  it('selects nothing when the remote ruleset is sorted after every local rule', () => {
    const { body, cards } = deferredPlan();
    expect(selectRemoteInlineCandidates({ client: 'loon', body, cards })).toEqual([]);
  });

  it('selects nothing for a client that pulls remote rulesets natively', () => {
    const { body, cards } = inlinedPlan();
    expect(selectRemoteInlineCandidates({ client: 'mihomo', body, cards })).toEqual([]);
  });

  it('selects nothing for legacy beta.3 card libraries', () => {
    const { card, body, cards } = inlinedPlan();
    expect(selectRemoteInlineCandidates({ client: 'loon', body, cards })).toHaveLength(1);
    expect(
      selectRemoteInlineCandidates({ client: 'loon', body: makeBody(card, { cardLibrary: 'legacy' }), cards }),
    ).toEqual([]);
  });

  it('never selects an unknown binary ruleset the client cannot inline', () => {
    const card = makeCard(
      [
        { kind: 'remote', url: 'https://example.com/rules/ads.mrs', behavior: 'domain', format: 'mrs' },
        localInlineMatcher,
      ],
      { id: 'mrs', slug: 'mrs' },
    );
    const body = makeBody(card);
    expect(selectRemoteInlineCandidates({ client: 'loon', body, cards: new Map([[card.id, card]]) })).toEqual([]);
  });
});

describe('prepareRemoteInlineRules', () => {
  it('materialises the pending remote body keyed by the original referenced URL', async () => {
    const { body, cards } = inlinedPlan();
    const ctx = emptyContext();
    const stub = loaderStub({ rawContent: REMOTE_BODY });

    const diagnostics = await prepareRemoteInlineRules(env, ctx, {
      client: 'loon',
      body,
      cards,
      githubMirrorUrl: '',
      loadSource: stub.loadSource,
    });

    expect(diagnostics).toEqual([]);
    expect(stub.calls).toEqual([{ url: REMOTE_URL, format: 'text' }]);
    expect([...ctx.remoteRules.keys()]).toEqual([REMOTE_URL]);
    expect(ctx.remoteRules.get(REMOTE_URL)).toEqual([
      { type: 'DOMAIN-SUFFIX', value: 'ads.example.com' },
      { type: 'DOMAIN', value: 'ads.example.net' },
    ]);
  });

  it('does not fetch when the remote ruleset is not inlined for priority', async () => {
    const { body, cards } = deferredPlan();
    const ctx = emptyContext();
    const stub = loaderStub({ rawContent: REMOTE_BODY });

    const diagnostics = await prepareRemoteInlineRules(env, ctx, {
      client: 'loon',
      body,
      cards,
      githubMirrorUrl: '',
      loadSource: stub.loadSource,
    });

    expect(diagnostics).toEqual([]);
    expect(stub.calls).toEqual([]);
    expect(ctx.remoteRules.size).toBe(0);
  });

  it('does not fetch for a client outside the local-first set', async () => {
    const { body, cards } = inlinedPlan();
    const ctx = emptyContext();
    const stub = loaderStub({ rawContent: REMOTE_BODY });

    const diagnostics = await prepareRemoteInlineRules(env, ctx, {
      client: 'mihomo',
      body,
      cards,
      githubMirrorUrl: '',
      loadSource: stub.loadSource,
    });

    expect(diagnostics).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it('reuses an already cached body without any request', async () => {
    const { body, cards } = inlinedPlan();
    const ctx = emptyContext();
    ctx.remoteRules.set(REMOTE_URL, [{ type: 'DOMAIN-SUFFIX', value: 'cached.example.com' }]);
    const stub = loaderStub({ rawContent: REMOTE_BODY });

    const diagnostics = await prepareRemoteInlineRules(env, ctx, {
      client: 'loon',
      body,
      cards,
      githubMirrorUrl: '',
      loadSource: stub.loadSource,
    });

    expect(diagnostics).toEqual([]);
    expect(stub.calls).toEqual([]);
    expect(ctx.remoteRules.get(REMOTE_URL)).toEqual([{ type: 'DOMAIN-SUFFIX', value: 'cached.example.com' }]);
  });

  it('never falls back to upstream for a denied local source', async () => {
    const { body, cards } = inlinedPlan();
    const ctx: RemoteInlineContext = { remoteRules: new Map(), deniedRemoteUrls: new Set([REMOTE_URL]) };
    const stub = loaderStub({ rawContent: REMOTE_BODY });

    const diagnostics = await prepareRemoteInlineRules(env, ctx, {
      client: 'loon',
      body,
      cards,
      githubMirrorUrl: '',
      loadSource: stub.loadSource,
    });

    expect(stub.calls).toEqual([]);
    expect(ctx.remoteRules.size).toBe(0);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ url: REMOTE_URL, code: 'REMOTE_INLINE_ACCESS_DENIED', severity: 'error' });
    expect(remoteInlineReportItems(diagnostics)[0]).toMatchObject({ code: 'RULESET_ACCESS_DENIED', severity: 'error' });
  });

  it('reports a stale cached body but still inlines it', async () => {
    const { body, cards } = inlinedPlan();
    const ctx = emptyContext();
    const stub = loaderStub({
      rawContent: REMOTE_BODY,
      successAt: '2025-11-14T00:00:00.000Z',
      warnings: ['STALE_FALLBACK'],
      upstreamErrorCode: 'UPSTREAM_FAILED',
    });

    const diagnostics = await prepareRemoteInlineRules(env, ctx, {
      client: 'loon',
      body,
      cards,
      githubMirrorUrl: '',
      loadSource: stub.loadSource,
    });

    expect(diagnostics.map((item) => item.code)).toEqual(['REMOTE_INLINE_STALE_SOURCE']);
    expect(remoteInlineReportItems(diagnostics)[0]).toMatchObject({
      code: 'INLINE_PAYLOAD_UNAVAILABLE',
      severity: 'warning',
    });
    expect(ctx.remoteRules.get(REMOTE_URL)).toHaveLength(2);
  });

  it('keeps the expressible rules and warns about a partially translated source', async () => {
    const { body, cards } = inlinedPlan();
    const ctx = emptyContext();
    const stub = loaderStub({
      rawContent: [
        'DOMAIN-SUFFIX,ads.example.com',
        'AND,((DOMAIN-SUFFIX,a.example.com),(DOMAIN-SUFFIX,b.example.com))',
        '',
      ].join('\n'),
    });

    const diagnostics = await prepareRemoteInlineRules(env, ctx, {
      client: 'loon',
      body,
      cards,
      githubMirrorUrl: '',
      loadSource: stub.loadSource,
    });

    expect(ctx.remoteRules.get(REMOTE_URL)).toEqual([{ type: 'DOMAIN-SUFFIX', value: 'ads.example.com' }]);
    expect(diagnostics.some((item: RemoteInlineDiagnostic) => item.severity === 'warning')).toBe(true);
  });

  it('reports an unreachable upstream as an error instead of an empty silent inline', async () => {
    const { body, cards } = inlinedPlan();
    const ctx = emptyContext();
    const stub = loaderStub(new Error('boom'));

    const diagnostics = await prepareRemoteInlineRules(env, ctx, {
      client: 'loon',
      body,
      cards,
      githubMirrorUrl: '',
      loadSource: stub.loadSource,
    });

    expect(ctx.remoteRules.size).toBe(0);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ code: 'REMOTE_INLINE_UPSTREAM_UNAVAILABLE', severity: 'error' });
    expect(remoteInlineReportItems(diagnostics)[0]).toMatchObject({
      code: 'INLINE_PAYLOAD_UNAVAILABLE',
      severity: 'error',
    });
  });

  it('works for Quantumult X with the same original-URL key', async () => {
    const card = makeCard([
      { kind: 'remote', url: REMOTE_URL, behavior: 'domain', format: 'text' },
      localInlineMatcher,
    ]);
    const ctx = emptyContext();
    const stub = loaderStub({ rawContent: REMOTE_BODY });

    const diagnostics = await prepareRemoteInlineRules(env, ctx, {
      client: 'quantumult-x',
      body: makeBody(card),
      cards: new Map([[card.id, card]]),
      githubMirrorUrl: '',
      loadSource: stub.loadSource,
    });

    expect(diagnostics).toEqual([]);
    expect(stub.calls.map((call) => call.url)).toEqual([REMOTE_URL]);
    expect(ctx.remoteRules.get(REMOTE_URL)).toEqual([
      { type: 'DOMAIN-SUFFIX', value: 'ads.example.com' },
      { type: 'DOMAIN', value: 'ads.example.net' },
    ]);
  });
});

describe('remoteInlineReportItems', () => {
  it('maps dropped rules onto the existing UNSUPPORTED_RULE_TYPE vocabulary', () => {
    expect(
      remoteInlineReportItems([
        {
          url: REMOTE_URL,
          providerId: 'remote-ads-domain',
          code: 'REMOTE_INLINE_UNSUPPORTED_RULE',
          severity: 'warning',
          message: 'x',
        },
      ]),
    ).toEqual([
      {
        code: 'UNSUPPORTED_RULE_TYPE',
        severity: 'warning',
        message: 'x',
        location: { providerId: 'remote-ads-domain' },
      },
    ]);
  });

  it('de-duplicates identical diagnostics', () => {
    const diagnostics: RemoteInlineDiagnostic[] = [
      { url: REMOTE_URL, providerId: 'p1', code: 'REMOTE_INLINE_STALE_SOURCE', severity: 'warning', message: 'a' },
      { url: REMOTE_URL, providerId: 'p1', code: 'REMOTE_INLINE_STALE_SOURCE', severity: 'warning', message: 'b' },
    ];
    expect(remoteInlineReportItems(diagnostics)).toHaveLength(2);
    const items = mergeRemoteInlineReportItems([], diagnostics);
    expect(items).toHaveLength(1);
  });
});

describe('mergeRemoteInlineReportItems', () => {
  it('upgrades an existing warning in place and never downgrades an error', () => {
    const existing: CompatibilityItem[] = [
      {
        code: 'INLINE_PAYLOAD_UNAVAILABLE',
        severity: 'warning',
        message: 'placeholder',
        location: { providerId: 'p1' },
      },
    ];
    const merged = mergeRemoteInlineReportItems(existing, [
      {
        url: REMOTE_URL,
        providerId: 'p1',
        code: 'REMOTE_INLINE_UPSTREAM_UNAVAILABLE',
        severity: 'error',
        message: 'boom',
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ code: 'INLINE_PAYLOAD_UNAVAILABLE', severity: 'error', message: 'boom' });

    const errors: CompatibilityItem[] = [
      { code: 'INLINE_PAYLOAD_UNAVAILABLE', severity: 'error', message: 'boom', location: { providerId: 'p1' } },
    ];
    const mergedAgain = mergeRemoteInlineReportItems(errors, [
      { url: REMOTE_URL, providerId: 'p1', code: 'REMOTE_INLINE_STALE_SOURCE', severity: 'warning', message: 'stale' },
    ]);
    expect(mergedAgain).toHaveLength(1);
    expect(mergedAgain[0]?.severity).toBe('error');
  });
});
