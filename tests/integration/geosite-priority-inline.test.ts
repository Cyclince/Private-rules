import { describe, expect, it } from 'vitest';
import {
  loadMissingGeositeInlineRules,
  mergeGeositeInlineReportItems,
  needsInlineGeositeBody,
  type GeositeInlineDiagnostic,
  type GeositeInlineSourceLoader,
} from '../../src/application/remote-rulesets';
import type { RemoteRulesetSourceResult } from '../../src/application/remote-rulesets/source-cache';
import { prepareGeositeInlineRules } from '../../src/application/templates';
import type { CompatibilityItem } from '../../src/domain/templates/compilers/types';
import type { ProbeRuleEntry } from '../../src/domain/templates/probe';
import type { Env } from '../../src/types';

/**
 * Async GeoSite inline-body preparation (application compile-prep layer).
 *
 * The invariants pinned down here, in the order the card cares about:
 *
 * 1. `mergeGeositeInlineReportItems` must never let a compiler placeholder *warning* mask a fatal
 *    prep diagnosis. A full config whose "inlined" GeoSite body is a comment only is a failure, not
 *    an HTTP 200 success.
 * 2. The configured GitHub mirror is applied with `rewriteGithubUrl` *before* the fetch, so the
 *    mirror URL is its own cache identity and the raw GitHub URL stays cacheable when mirroring is
 *    turned off.
 * 3. Extra inline fetching is scoped to Loon / Quantumult X only. Surge / Shadowrocket never fetch,
 *    native-`GEOSITE` clients never fetch, and an unresolved client never means "fetch for
 *    everyone".
 * 4. A denied / private local source never reaches the public upstream body — not even when that
 *    source currently carries zero rules — and an existing self-built body is never replaced.
 *
 * Every case goes through the internal `loadSource` service seam or an early-return guard, never
 * through an HTTP request, so nothing here touches the network.
 */

const OPENAI_LIST = ['DOMAIN-SUFFIX,openai.com', 'DOMAIN,api.openai.com', 'DOMAIN-SUFFIX,openai.org', ''].join('\n');
const RAW_GEOSITE_URL = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/openai.list';
const JSDELIVR_GEOSITE_URL = 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geosite/openai.list';

/**
 * An `Env` that fails loudly when touched. Every case below is decided before any database or
 * network access happens, so reaching this object is a bug rather than a slow test.
 */
const untouchedEnv = {
  get DB(): never {
    throw new Error('GeoSite inline prep must not touch the database on this path.');
  },
} as unknown as Env;

function sourceResult(overrides: Partial<RemoteRulesetSourceResult> = {}): RemoteRulesetSourceResult {
  return {
    rawContent: OPENAI_LIST,
    format: 'text',
    sourceHash: 'a'.repeat(64),
    contentHash: 'b'.repeat(64),
    cacheStatus: 'MISS',
    successAt: '2025-01-01T00:00:00.000Z',
    expiresAt: '2025-01-01T12:00:00.000Z',
    warnings: [],
    ...overrides,
  };
}

/** Records every URL the prep layer hands to the source loader. */
function recordingLoader(
  respond: (context: {
    name: string;
    url: string;
  }) => RemoteRulesetSourceResult | Promise<RemoteRulesetSourceResult> = () => sourceResult(),
): { loader: GeositeInlineSourceLoader; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    loader: async (context) => {
      urls.push(context.url);
      return respond(context);
    },
  };
}

type PrepContext = Parameters<typeof prepareGeositeInlineRules>[1];

function prepContext(input: {
  referenced: string[];
  cached?: Record<string, ProbeRuleEntry[]>;
  denied?: string[];
  localEmpty?: string[];
}): PrepContext {
  return {
    rulesetRules: new Map(),
    rulesetBehaviors: new Map(),
    rulesetUpdatedAt: new Map(),
    rulesetSlugs: new Map(),
    missingRulesetIds: new Set<string>(),
    deniedRulesetIds: new Set<string>(),
    geositeRules: new Map(Object.entries(input.cached ?? {})),
    remoteRules: new Map(),
    deniedGeositeNames: new Set(input.denied ?? []),
    deniedRemoteUrls: new Set<string>(),
    referencedGeositeNames: input.referenced,
    ...(input.localEmpty ? { localEmptyGeositeNames: new Set(input.localEmpty) } : {}),
  } as unknown as PrepContext;
}

function localBody(): ProbeRuleEntry[] {
  return [{ type: 'DOMAIN-SUFFIX', value: 'openai.internal.example' }];
}

function unavailableDiagnostic(name = 'openai'): GeositeInlineDiagnostic {
  return {
    name,
    code: 'GEOSITE_INLINE_UPSTREAM_UNAVAILABLE',
    severity: 'error',
    message: 'GeoSite ' + name + ' upstream body could not be loaded.',
  };
}

describe('mergeGeositeInlineReportItems', () => {
  it('promotes a compiler placeholder warning to an error instead of suppressing the fatal diagnosis', () => {
    const items: CompatibilityItem[] = [
      {
        code: 'INLINE_PAYLOAD_UNAVAILABLE',
        severity: 'warning',
        message: '# Inlined Remote Required geosite-openai',
        location: { providerId: 'geosite-openai' },
      },
    ];

    const merged = mergeGeositeInlineReportItems(items, [unavailableDiagnostic()]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.code).toBe('INLINE_PAYLOAD_UNAVAILABLE');
    // The whole point: a response that only carries a comment must not stay a warning.
    expect(merged[0]?.severity).toBe('error');
    expect(merged[0]?.message).toBe(unavailableDiagnostic().message);
    // The compiler's own location wins so existing report grouping keeps working.
    expect(merged[0]?.location?.providerId).toBe('geosite-openai');
  });

  it('never downgrades an existing error and never duplicates it', () => {
    const items: CompatibilityItem[] = [
      {
        code: 'INLINE_PAYLOAD_UNAVAILABLE',
        severity: 'error',
        message: 'already fatal',
        location: { providerId: 'geosite-hosted:openai' },
      },
    ];

    mergeGeositeInlineReportItems(items, [unavailableDiagnostic()]);

    expect(items).toHaveLength(1);
    expect(items[0]?.severity).toBe('error');
    expect(items[0]?.message).toBe('already fatal');
  });

  it('keeps an unrelated GeoSite placeholder untouched while upgrading the failing one', () => {
    const items: CompatibilityItem[] = [
      {
        code: 'INLINE_PAYLOAD_UNAVAILABLE',
        severity: 'warning',
        message: 'placeholder telegram',
        location: { providerId: 'geosite-telegram' },
      },
      {
        code: 'INLINE_PAYLOAD_UNAVAILABLE',
        severity: 'warning',
        message: 'placeholder openai',
        location: { providerId: 'geosite-openai' },
      },
    ];

    mergeGeositeInlineReportItems(items, [unavailableDiagnostic()]);

    expect(items).toHaveLength(2);
    expect(items.find((item) => item.location?.providerId === 'geosite-telegram')?.severity).toBe('warning');
    expect(items.find((item) => item.location?.providerId === 'geosite-openai')?.severity).toBe('error');
  });

  it('is idempotent across the preview and publication merge', () => {
    const first = mergeGeositeInlineReportItems([], [unavailableDiagnostic()]);
    const firstLength = first.length;
    const second = mergeGeositeInlineReportItems(first, [unavailableDiagnostic()]);

    expect(second).toHaveLength(firstLength);
    expect(second.every((item) => item.severity === 'error')).toBe(true);
  });

  it('keeps a stale body visible as a PARTIAL_GEOSITE_SUPPORT warning', () => {
    const items: CompatibilityItem[] = [];

    mergeGeositeInlineReportItems(items, [
      { name: 'openai', code: 'GEOSITE_INLINE_STALE_SOURCE', severity: 'warning', message: 'stale body' },
    ]);

    expect(items).toEqual([
      {
        code: 'PARTIAL_GEOSITE_SUPPORT',
        severity: 'warning',
        message: 'stale body',
        location: { providerId: 'geosite-hosted:openai' },
      },
    ]);
  });

  it('does not invent items when there is nothing to merge', () => {
    const items: CompatibilityItem[] = [
      { code: 'PARTIAL_GEOSITE_SUPPORT', severity: 'warning', message: 'kept', location: {} },
    ];

    expect(mergeGeositeInlineReportItems(items, [])).toHaveLength(1);
    expect(mergeGeositeInlineReportItems(items, undefined)).toHaveLength(1);
  });
});

describe('needsInlineGeositeBody', () => {
  it('materialises a body only for the local-first rule engines', () => {
    expect(needsInlineGeositeBody('loon')).toBe(true);
    expect(needsInlineGeositeBody('quantumult-x')).toBe(true);
  });

  it('never fetches for clients that do not consume an inline GeoSite block', () => {
    for (const client of ['surge', 'shadowrocket', 'mihomo', 'stash', 'sing-box'] as const) {
      expect(needsInlineGeositeBody(client)).toBe(false);
    }
  });

  it('treats an unknown client as "no inline GeoSite block"', () => {
    expect(needsInlineGeositeBody(undefined)).toBe(false);
  });
});

describe('prepareGeositeInlineRules zero-fetch guards', () => {
  it('does not fetch for mihomo, which keeps native GEOSITE', async () => {
    const ctx = prepContext({ referenced: ['openai'] });

    const diagnostics = await prepareGeositeInlineRules(untouchedEnv, ctx, { client: 'mihomo' });

    expect(diagnostics).toEqual([]);
    expect(ctx.geositeRules.size).toBe(0);
  });

  it('does not fetch for Surge / Shadowrocket', async () => {
    for (const client of ['surge', 'shadowrocket'] as const) {
      const ctx = prepContext({ referenced: ['openai'] });
      const diagnostics = await prepareGeositeInlineRules(untouchedEnv, ctx, { client });
      expect(diagnostics).toEqual([]);
      expect(ctx.geositeRules.size).toBe(0);
    }
  });

  it('does not fetch when no client was resolved', async () => {
    const ctx = prepContext({ referenced: ['openai'] });

    const diagnostics = await prepareGeositeInlineRules(untouchedEnv, ctx, {});

    expect(diagnostics).toEqual([]);
    expect(ctx.geositeRules.size).toBe(0);
  });

  it('never falls back to the public body for a denied or private local name', async () => {
    const ctx = prepContext({ referenced: ['openai'], denied: ['openai'] });

    const diagnostics = await prepareGeositeInlineRules(untouchedEnv, ctx, { client: 'loon' });

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      name: 'openai',
      code: 'GEOSITE_INLINE_ACCESS_DENIED',
      severity: 'error',
    });
    expect(ctx.geositeRules.has('openai')).toBe(false);
  });

  it('never overwrites an existing local self-built body', async () => {
    const local = localBody();
    const ctx = prepContext({ referenced: ['openai'], cached: { openai: local } });

    const diagnostics = await prepareGeositeInlineRules(untouchedEnv, ctx, { client: 'quantumult-x' });

    expect(diagnostics).toEqual([]);
    expect(ctx.geositeRules.get('openai')).toBe(local);
  });
});

describe('loadMissingGeositeInlineRules source handling', () => {
  it('applies the configured GitHub mirror before the fetch', async () => {
    const { loader, urls } = recordingLoader();

    const prepared = await loadMissingGeositeInlineRules(untouchedEnv, ['openai'], {
      githubMirrorUrl: 'https://cdn.jsdelivr.net',
      loadSource: loader,
    });

    expect(urls).toEqual([JSDELIVR_GEOSITE_URL]);
    expect(urls[0]).not.toBe(RAW_GEOSITE_URL);
    expect(prepared.rules.get('openai')).toContainEqual({ type: 'DOMAIN-SUFFIX', value: 'openai.com' });
    expect(prepared.rules.get('openai')).toContainEqual({ type: 'DOMAIN', value: 'api.openai.com' });
    expect(prepared.diagnostics).toEqual([]);
  });

  it('keeps the raw upstream URL as its own cache identity when mirroring is off', async () => {
    const { loader, urls } = recordingLoader();

    await loadMissingGeositeInlineRules(untouchedEnv, ['openai'], { githubMirrorUrl: '', loadSource: loader });

    expect(urls).toEqual([RAW_GEOSITE_URL]);
  });

  it('resolves the same source identity and the same typed body on a repeated prep', async () => {
    const { loader, urls } = recordingLoader();
    const options = { githubMirrorUrl: 'https://cdn.jsdelivr.net', loadSource: loader };

    const first = await loadMissingGeositeInlineRules(untouchedEnv, ['openai'], options);
    const second = await loadMissingGeositeInlineRules(untouchedEnv, ['openai'], options);

    // The caller always asks for the same identity. Reuse across compiles is owned by the source
    // cache (12h TTL, single-flight per database), which the seam deliberately bypasses; what this
    // pins down is that a second compile asks for the exact same URL and gets the same body back.
    expect(urls).toEqual([JSDELIVR_GEOSITE_URL, JSDELIVR_GEOSITE_URL]);
    expect([...(second.rules.get('openai') ?? [])]).toEqual([...(first.rules.get('openai') ?? [])]);
    expect(second.diagnostics).toEqual([]);
  });

  it('reports an unavailable upstream body as a fatal diagnostic with no rules', async () => {
    const prepared = await loadMissingGeositeInlineRules(untouchedEnv, ['openai'], {
      githubMirrorUrl: '',
      loadSource: async () => {
        throw new Error('upstream exploded');
      },
    });

    expect(prepared.rules.size).toBe(0);
    expect(prepared.diagnostics).toHaveLength(1);
    expect(prepared.diagnostics[0]?.code).toBe('GEOSITE_INLINE_UPSTREAM_UNAVAILABLE');
    expect(prepared.diagnostics[0]?.severity).toBe('error');
    expect(mergeGeositeInlineReportItems([], prepared.diagnostics)[0]?.severity).toBe('error');
  });

  it('keeps a stale success as a warning and never invents a new success timestamp', async () => {
    const prepared = await loadMissingGeositeInlineRules(untouchedEnv, ['openai'], {
      githubMirrorUrl: '',
      loadSource: async () =>
        sourceResult({ cacheStatus: 'STALE', warnings: ['STALE_FALLBACK'], upstreamErrorCode: 'UPSTREAM_HTTP_ERROR' }),
    });

    expect(prepared.rules.get('openai')?.length).toBeGreaterThan(0);
    const stale = prepared.diagnostics.find((item) => item.code === 'GEOSITE_INLINE_STALE_SOURCE');
    expect(stale?.severity).toBe('warning');
    // The cache timestamp is reported as-is: a failed retry must not move it forward.
    expect(stale?.message).toContain('2025-01-01T00:00:00.000Z');
    expect(stale?.message).toContain('UPSTREAM_HTTP_ERROR');
    expect(mergeGeositeInlineReportItems([], prepared.diagnostics)[0]?.code).toBe('PARTIAL_GEOSITE_SUPPORT');
  });

  it('explains why the upstream body replaced an empty local source', async () => {
    const prepared = await loadMissingGeositeInlineRules(untouchedEnv, ['openai'], {
      githubMirrorUrl: '',
      localEmptyNames: new Set(['openai']),
      loadSource: async () => sourceResult(),
    });

    expect(prepared.diagnostics.map((item) => item.code)).toContain('GEOSITE_INLINE_LOCAL_EMPTY_FALLBACK');
  });

  it('refuses a name that could smuggle a path into the upstream URL', async () => {
    const { loader, urls } = recordingLoader();

    const prepared = await loadMissingGeositeInlineRules(untouchedEnv, ['../etc/passwd'], {
      githubMirrorUrl: '',
      loadSource: loader,
    });

    expect(urls).toEqual([]);
    expect(prepared.rules.size).toBe(0);
    expect(prepared.diagnostics[0]?.code).toBe('GEOSITE_INLINE_UNSAFE_NAME');
    expect(mergeGeositeInlineReportItems([], prepared.diagnostics)[0]?.severity).toBe('error');
  });

  it('reports an unsupported upstream line instead of silently dropping it', async () => {
    const prepared = await loadMissingGeositeInlineRules(untouchedEnv, ['openai'], {
      githubMirrorUrl: '',
      loadSource: async () =>
        sourceResult({ rawContent: ['DOMAIN-SUFFIX,openai.com', 'PROCESS-NAME,ChatGPT', ''].join('\n') }),
    });

    // The expressible line still lands in the inline body.
    expect(prepared.rules.get('openai')).toContainEqual({ type: 'DOMAIN-SUFFIX', value: 'openai.com' });
    // The line we cannot inline is reported: either the translator drops it (partial source) or it
    // survives as a non-domain sing-box rule we refuse to inline. Both are structured warnings.
    const codes = prepared.diagnostics.map((item) => item.code);
    expect(
      codes.some((code) => code === 'GEOSITE_INLINE_UNSUPPORTED_RULE' || code === 'GEOSITE_INLINE_PARTIAL_SOURCE'),
    ).toBe(true);
    expect(mergeGeositeInlineReportItems([], prepared.diagnostics).map((item) => item.code)).toContain(
      'PARTIAL_GEOSITE_SUPPORT',
    );
  });

  it('returns an error diagnostic when the body has no inlinable domain rule', async () => {
    const prepared = await loadMissingGeositeInlineRules(untouchedEnv, ['openai'], {
      githubMirrorUrl: '',
      loadSource: async () => sourceResult({ rawContent: ['# nothing here', ''].join('\n') }),
    });

    expect(prepared.rules.size).toBe(0);
    expect(prepared.diagnostics[0]?.severity).toBe('error');
    expect(prepared.diagnostics[0]?.code).toBe('GEOSITE_INLINE_UPSTREAM_UNAVAILABLE');
  });

  it('returns names in a deterministic order regardless of fetch completion', async () => {
    const prepared = await loadMissingGeositeInlineRules(untouchedEnv, ['zeta', 'alpha'], {
      githubMirrorUrl: '',
      loadSource: async ({ name }) => sourceResult({ rawContent: 'DOMAIN-SUFFIX,' + name + '.example' }),
    });

    expect([...prepared.rules.keys()]).toEqual(['alpha', 'zeta']);
  });

  it('clamps concurrency to the documented ceiling without changing the result', async () => {
    let inFlight = 0;
    let peak = 0;
    const names = ['a-one', 'b-two', 'c-three', 'd-four', 'e-five', 'f-six', 'g-seven', 'h-eight'];

    const prepared = await loadMissingGeositeInlineRules(untouchedEnv, names, {
      githubMirrorUrl: '',
      concurrency: 64,
      loadSource: async ({ name }) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return sourceResult({ rawContent: 'DOMAIN-SUFFIX,' + name + '.example' });
      },
    });

    expect(peak).toBeLessThanOrEqual(6);
    expect([...prepared.rules.keys()]).toEqual([...names].sort());
  });
});
