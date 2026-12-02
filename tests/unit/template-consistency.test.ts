import { describe, expect, it } from 'vitest';
import type { CompiledConfigResult, CompatibilityItem } from '../../src/domain/templates/compilers/types';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody } from '../../src/shared/schemas/template';
import { SUPPORTED_TEMPLATE_CLIENTS, type TemplateClientId } from '../../src/shared/clients';
import {
  MAX_PREVIEW_CONCURRENCY,
  groupCompatibilityDiagnostics,
  planTemplateRemoteSourcesForClient,
  redactUrlForDisplay,
  redactUrlsInMessage,
  runConcurrentPreviewBatch,
  summarizeClientConsistency,
  type TemplateSnapshotVersion,
} from '../../src/web/lib/template-consistency';

function makePreview(
  client: TemplateClientId,
  overrides?: {
    items?: CompatibilityItem[];
    stats?: Partial<CompiledConfigResult['report']['stats']>;
  },
): CompiledConfigResult {
  return {
    client,
    output: 'full',
    contentType: 'text/plain; charset=utf-8',
    extension: '.conf',
    content: `# ${client}`,
    report: {
      client,
      output: 'full',
      items: overrides?.items ?? [],
      stats: {
        proxyProviders: 1,
        inlineProxies: 0,
        proxyGroups: 4,
        ruleProviders: 0,
        rules: 12,
        skippedRules: 0,
        appliedModules: [],
        skippedModules: [],
        ...overrides?.stats,
      },
    },
  };
}

function makeCard(id: string, name: string, matchers: AppCard['matchers'], extra?: Partial<AppCard>): AppCard {
  return {
    id,
    name,
    category: 'other',
    stage: 'proxy-service',
    origin: 'user',
    group: {
      type: 'select',
      candidates: [{ kind: 'builtin', id: 'DIRECT' }],
    },
    matchers,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  };
}

function makeBody(cards: Array<{ cardId: string; enabled: boolean }>, embeddedCards: AppCard[] = []): TemplateBody {
  return {
    version: 1,
    complexity: 'advanced',
    groupMode: 'select',
    emojiPrefix: true,
    output: 'full',
    dns: { mode: 'fake-ip' },
    slots: [],
    pools: [],
    regionGroups: [],
    cards,
    embeddedCards,
    final: { kind: 'builtin', id: 'DIRECT' },
    modules: [],
  };
}

describe('template consistency helpers', () => {
  it('groups errors, warnings, infos and separates node binding issues from rule/syntax issues', () => {
    const grouped = groupCompatibilityDiagnostics([
      { code: 'UNBOUND_NODE_SLOT', severity: 'warning', message: 'Slot main is unbound' },
      { code: 'UNSUPPORTED_RULE_TYPE', severity: 'warning', message: 'PROCESS-NAME skipped' },
      { code: 'RULESET_ACCESS_DENIED', severity: 'error', message: 'Private ruleset denied' },
      {
        code: 'MODULE_NOTE',
        severity: 'info',
        message: 'See https://example.com/sub/private-token?unknown_param=secret_val&token=secret123',
      },
    ]);

    expect(grouped.errors).toHaveLength(1);
    expect(grouped.warnings).toHaveLength(2);
    expect(grouped.infos).toHaveLength(1);
    expect(grouped.nodeIssues.map((i) => i.code)).toEqual(['UNBOUND_NODE_SLOT']);
    expect(grouped.ruleIssues.map((i) => i.code)).toEqual([
      'UNSUPPORTED_RULE_TYPE',
      'RULESET_ACCESS_DENIED',
      'MODULE_NOTE',
    ]);
    expect(grouped.infos[0].message).toBe('See https://example.com/...');
    expect(grouped.infos[0].message).not.toContain('private-token');
    expect(grouped.infos[0].message).not.toContain('unknown_param');
    expect(grouped.infos[0].message).not.toContain('secret_val');
    expect(grouped.infos[0].message).not.toContain('secret123');
  });

  it('redacts credentials, path tokens, and arbitrary query params from URLs', () => {
    const redacted = redactUrlForDisplay(
      'https://user:pass@example.com/sub/private-token/rules.yaml?custom_key=custom_secret&branch=main',
    );
    expect(redacted).toBe('https://example.com/...');
    expect(redacted).not.toContain('user');
    expect(redacted).not.toContain('pass');
    expect(redacted).not.toContain('private-token');
    expect(redacted).not.toContain('custom_key');
    expect(redacted).not.toContain('custom_secret');
    expect(redacted).not.toContain('branch');

    expect(redactUrlForDisplay('https://example.com/')).toBe('https://example.com/');
    expect(redactUrlForDisplay('not-a-url')).toBe('[invalid-url]');
    expect(redactUrlsInMessage('Failed fetching https://u:p@sub.test/sub/secret-path?foo=bar')).toBe(
      'Failed fetching https://sub.test/...',
    );
  });

  it('marks upstream total unverified whenever ruleProviders > 0 or unknown .mrs is present without inventing percentages', () => {
    const summaryWithProviders = summarizeClientConsistency(
      makePreview('surge', {
        stats: { rules: 10, skippedRules: 0, ruleProviders: 3 },
      }),
    );
    expect(summaryWithProviders.upstreamTotalUnverified).toBe(true);
    expect(summaryWithProviders.nodeAccess).toBe('A');
    expect(JSON.stringify(summaryWithProviders)).not.toContain('%');

    const summaryWithUnknownMrs = summarizeClientConsistency(
      makePreview('loon', {
        items: [{ code: 'UNSUPPORTED_BINARY_RULESET', severity: 'warning', message: 'Binary .mrs skipped' }],
        stats: { rules: 5, skippedRules: 1, ruleProviders: 0 },
      }),
    );
    expect(summaryWithUnknownMrs.upstreamTotalUnverified).toBe(true);
    expect(summaryWithUnknownMrs.hasUnknownMrsWarning).toBe(true);
    expect(summaryWithUnknownMrs.compileStatus).toBe('warning');
    expect(summaryWithUnknownMrs.nodeAccess).toBe('C');
  });

  it('plans remote matcher labels via emitsRulesForCardInTemplate and redacts URLs', () => {
    const aetherMrsCard = makeCard('card-aether', 'Aether Direct', [
      {
        kind: 'remote',
        url: 'https://raw.githubusercontent.com/Aethersailor/Custom_OpenClash_Rules/main/rule/Custom_Direct_Domain.mrs?custom_q=leak_val',
        behavior: 'domain',
        format: 'mrs',
      },
    ]);
    const unknownMrsCard = makeCard('card-unknown', 'Unknown MRS', [
      {
        kind: 'remote',
        url: 'https://example.com/sub/private-token/unknown.mrs?k=v',
        behavior: 'domain',
        format: 'mrs',
      },
    ]);
    const hiddenNonRuleOnlyCard = makeCard(
      'card-hidden',
      'Hidden Auxiliary',
      [
        {
          kind: 'remote',
          url: 'https://example.com/hidden.list',
          behavior: 'classical',
          format: 'text',
        },
      ],
      { hidden: true },
    );
    const disabledTargetMain = makeCard('card-main-disabled', 'Disabled Main', []);
    const orphanFragment = makeCard(
      'card-frag-disabled-target',
      'Fragment Disabled Target',
      [
        {
          kind: 'remote',
          url: 'https://example.com/disabled-target.list',
          behavior: 'classical',
          format: 'text',
        },
      ],
      { hidden: true, ruleOnly: true, targetCardId: 'card-main-disabled' },
    );
    const activeFragment = makeCard(
      'card-frag-active',
      'Fragment Active Target',
      [
        {
          kind: 'remote',
          url: 'https://example.com/active-fragment.list',
          behavior: 'classical',
          format: 'text',
        },
      ],
      { hidden: true, ruleOnly: true, targetCardId: 'card-aether' },
    );

    const body = makeBody(
      [
        { cardId: 'card-aether', enabled: true },
        { cardId: 'card-unknown', enabled: true },
        { cardId: 'card-hidden', enabled: true },
        { cardId: 'card-main-disabled', enabled: false },
        { cardId: 'card-frag-disabled-target', enabled: true },
        { cardId: 'card-frag-active', enabled: true },
      ],
      [aetherMrsCard, unknownMrsCard, hiddenNonRuleOnlyCard, disabledTargetMain, orphanFragment, activeFragment],
    );
    const cardMap = new Map<string, AppCard>();

    const mihomoPlans = planTemplateRemoteSourcesForClient(body, cardMap, 'mihomo');
    expect(mihomoPlans.map((p) => p.cardId)).toEqual(['card-aether', 'card-unknown', 'card-frag-active']);
    expect(mihomoPlans.map((p) => p.planTag)).toEqual(['native', 'native', 'hosted']);
    expect(mihomoPlans[0].originalUrl).toBe('https://raw.githubusercontent.com/...');
    expect(mihomoPlans[1].originalUrl).toBe('https://example.com/...');
    expect(JSON.stringify(mihomoPlans)).not.toContain('private-token');
    expect(JSON.stringify(mihomoPlans)).not.toContain('leak_val');
    expect(mihomoPlans.every((p) => p.isPlannedOnly)).toBe(true);

    const stashPlans = planTemplateRemoteSourcesForClient(body, cardMap, 'stash');
    expect(stashPlans.map((p) => p.planTag)).toEqual(['sibling', 'unsupported', 'hosted']);
    expect(stashPlans[1].fallbackCandidateCount).toBeGreaterThan(0);

    const qxPlans = planTemplateRemoteSourcesForClient(body, cardMap, 'quantumult-x');
    expect(qxPlans.map((p) => p.planTag)).toEqual(['hosted', 'unsupported', 'hosted']);
  });

  it('clamps concurrent preview requests to at most 3', async () => {
    let inFlight = 0;
    let maxObserved = 0;
    const version: TemplateSnapshotVersion = { templateId: 'tpl-1', updatedAt: '2026-12-03T00:00:00.000Z' };

    const result = await runConcurrentPreviewBatch({
      clients: SUPPORTED_TEMPLATE_CLIENTS,
      version,
      getCurrentVersion: () => version,
      concurrency: 10,
      fetcher: async (client) => {
        inFlight += 1;
        maxObserved = Math.max(maxObserved, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        return makePreview(client);
      },
    });

    expect(maxObserved).toBeLessThanOrEqual(MAX_PREVIEW_CONCURRENCY);
    expect(maxObserved).toBe(3);
    expect(result.abortedOrStale).toBe(false);
    expect(result.outcomes).toHaveLength(SUPPORTED_TEMPLATE_CLIENTS.length);
  });

  it('discards stale results when templateId or updatedAt changes mid-flight', async () => {
    let activeVersion: TemplateSnapshotVersion = {
      templateId: 'tpl-1',
      updatedAt: '2026-12-03T00:00:00.000Z',
    };
    const recordedClients: TemplateClientId[] = [];
    let callCount = 0;

    const result = await runConcurrentPreviewBatch({
      clients: ['mihomo', 'stash', 'surge', 'sing-box'],
      version: { ...activeVersion },
      getCurrentVersion: () => activeVersion,
      concurrency: 2,
      fetcher: async (client) => {
        const myCall = ++callCount;
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (myCall === 1) {
          // Simulate template updatedAt changing while requests are in flight.
          activeVersion = {
            templateId: 'tpl-1',
            updatedAt: '2026-12-03T00:05:00.000Z',
          };
        }
        return makePreview(client);
      },
      onClientResult: (outcome) => {
        recordedClients.push(outcome.client);
      },
    });

    expect(result.abortedOrStale).toBe(true);
    expect(recordedClients).toEqual([]);
    expect(result.outcomes).toEqual([]);
  });
});
