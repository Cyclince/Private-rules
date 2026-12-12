import { CLIENT_CAPABILITIES, type ClientCapabilities } from '../../domain/templates/capabilities';
import { emitsRulesForCardInTemplate } from '../../domain/templates/compilers/card-policy';
import type {
  RuleConversionEntry,
  RuleConversionMode,
  RuleConversionSourceKind,
} from '../../domain/templates/compilers/rule-conversions';
import type {
  CompatibilityItem,
  CompatibilityItemCode,
  CompatibilityReport,
  CompiledConfigResult,
} from '../../domain/templates/compilers/types';
import { resolveTemplateCards, type CardLookup } from '../../domain/templates/model';
import {
  EquivalentRulesetInputError,
  resolveEquivalentRuleset,
  type EquivalentRulesetFormat,
} from '../../domain/templates/ruleset-equivalents';
import {
  SUPPORTED_TEMPLATE_CLIENTS,
  TEMPLATE_CLIENTS,
  type NodeAccessClass,
  type TemplateClientId,
} from '../../shared/clients';
import { ERROR_CODES, type ErrorCode } from '../../shared/errors';
import type { RemoteRuleBehavior } from '../../shared/schemas/card';
import type { TemplateBody } from '../../shared/schemas/template';
import { ApiClientError } from './api';

export const MAX_PREVIEW_CONCURRENCY = 3;

export type TemplateSnapshotVersion = {
  templateId: string;
  updatedAt: string;
};

export type RemoteSourcePlanTag = 'native' | 'sibling' | 'hosted' | 'unsupported';

export type PlannedRemoteSourceDiff = {
  cardId: string;
  cardName: string;
  originalUrl: string;
  behavior: RemoteRuleBehavior;
  declaredFormat: EquivalentRulesetFormat;
  planTag: RemoteSourcePlanTag;
  targetUrl?: string;
  fallbackCandidateCount: number;
  note?: string;
  /** Always true: derived from pure URL/format planning, never from live HTTP fetch. */
  isPlannedOnly: true;
};

export type DiagnosticGroup = {
  errors: CompatibilityItem[];
  warnings: CompatibilityItem[];
  infos: CompatibilityItem[];
  nodeIssues: CompatibilityItem[];
  ruleIssues: CompatibilityItem[];
};

export type ClientCapabilitySnapshot = {
  geosite: ClientCapabilities['geosite'];
  geoip: ClientCapabilities['geoip'];
  logicalRules: boolean;
  remoteRuleset: boolean;
  inlineRuleset: boolean;
  remoteNodes: ClientCapabilities['remoteNodes'];
  supportedRemoteFormats: string[];
};

export type ClientConsistencySummary = {
  client: TemplateClientId;
  clientLabel: string;
  nodeAccess: NodeAccessClass;
  compileStatus: 'ok' | 'warning' | 'error';
  stats: CompatibilityReport['stats'];
  /**
   * True whenever any remote rule-provider, unknown binary `.mrs`, or unverified
   * external source is present. Never synthesize a fake percentage denominator.
   */
  upstreamTotalUnverified: boolean;
  hasUnboundNodeWarning: boolean;
  hasUnknownMrsWarning: boolean;
  diagnostics: DiagnosticGroup;
  plannedRemoteSources: PlannedRemoteSourceDiff[];
  ruleConversions: RuleConversionEntry[];
  capability: ClientCapabilitySnapshot;
};

export type ClientPreviewOutcome =
  | {
      status: 'success';
      client: TemplateClientId;
      summary: ClientConsistencySummary;
    }
  | {
      status: 'error';
      client: TemplateClientId;
      errorCode: ErrorCode;
    };

const NODE_ISSUE_CODES = new Set<CompatibilityItemCode>([
  'UNBOUND_NODE_SLOT',
  'STALE_NODE_SNAPSHOT',
  'SKIPPED_UNSUPPORTED_NODES',
  'MISSING_SLOT_REFERENCE',
  'EMPTY_POOL_FALLBACK_ALL',
]);

const UNKNOWN_MRS_CODES = new Set<CompatibilityItemCode>(['UNSUPPORTED_BINARY_RULESET']);

/**
 * Redacts a URL down to `origin + /...` (or `origin/` for root URLs), stripping
 * userinfo, path segments that may contain tokens, arbitrary query parameters, and fragments.
 */
export function redactUrlForDisplay(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '[unsupported-url]';
    }
    const hasPathOrQuery =
      (parsed.pathname !== '' && parsed.pathname !== '/') || parsed.search !== '' || parsed.hash !== '';
    return hasPathOrQuery ? `${parsed.origin}/...` : `${parsed.origin}/`;
  } catch {
    return '[invalid-url]';
  }
}

/**
 * Sanitizes any HTTP(S) URLs embedded inside diagnostic messages or notes.
 */
export function redactUrlsInMessage(message: string): string {
  return message.replace(/https?:\/\/[^\s)>"'\],;]+/gi, (match) => redactUrlForDisplay(match));
}

function sanitizeCompatibilityItem(item: CompatibilityItem): CompatibilityItem {
  return {
    ...item,
    message: redactUrlsInMessage(item.message),
  };
}

export function groupCompatibilityDiagnostics(items: readonly CompatibilityItem[]): DiagnosticGroup {
  const errors: CompatibilityItem[] = [];
  const warnings: CompatibilityItem[] = [];
  const infos: CompatibilityItem[] = [];
  const nodeIssues: CompatibilityItem[] = [];
  const ruleIssues: CompatibilityItem[] = [];

  for (const rawItem of items) {
    const item = sanitizeCompatibilityItem(rawItem);
    if (item.severity === 'error') {
      errors.push(item);
    } else if (item.severity === 'warning') {
      warnings.push(item);
    } else {
      infos.push(item);
    }

    if (NODE_ISSUE_CODES.has(item.code)) {
      nodeIssues.push(item);
    } else {
      ruleIssues.push(item);
    }
  }

  return { errors, warnings, infos, nodeIssues, ruleIssues };
}

function inferRemoteFormat(url: string, declared?: EquivalentRulesetFormat): EquivalentRulesetFormat {
  if (declared) return declared;
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith('.mrs')) return 'mrs';
    if (pathname.endsWith('.srs')) return 'srs';
    if (pathname.endsWith('.yaml') || pathname.endsWith('.yml')) return 'yaml';
  } catch {
    // Fall back to text when URL is malformed; resolveEquivalentRuleset will reject cleanly.
  }
  return 'text';
}

/**
 * Computes pure, zero-network planned source labels ("native", "sibling", "hosted", "unsupported")
 * for rule-emitting cards with remote matchers on the given target client.
 * Uses `emitsRulesForCardInTemplate` so normal hidden cards and fragments whose main target is
 * disabled/missing are excluded.
 */
export function planTemplateRemoteSourcesForClient(
  body: TemplateBody | null | undefined,
  cards: CardLookup,
  client: TemplateClientId,
): PlannedRemoteSourceDiff[] {
  if (!body) return [];
  const resolved = resolveTemplateCards(body, cards);
  const plans: PlannedRemoteSourceDiff[] = [];

  for (const card of resolved.cards) {
    if (!emitsRulesForCardInTemplate(card, resolved.cards)) continue;
    for (const matcher of card.effective.matchers) {
      if (matcher.kind !== 'remote') continue;
      const declaredFormat = inferRemoteFormat(matcher.url, matcher.format);
      const safeOriginalUrl = redactUrlForDisplay(matcher.url);

      try {
        const resolution = resolveEquivalentRuleset({
          url: matcher.url,
          behavior: matcher.behavior,
          format: declaredFormat,
          targetClient: client,
        });

        if (resolution.kind === 'direct') {
          plans.push({
            cardId: card.cardId,
            cardName: card.effective.name,
            originalUrl: safeOriginalUrl,
            behavior: matcher.behavior,
            declaredFormat,
            planTag: resolution.mappedFrom ? 'sibling' : 'native',
            targetUrl: redactUrlForDisplay(resolution.url),
            fallbackCandidateCount: 0,
            note: resolution.note ? redactUrlsInMessage(resolution.note) : undefined,
            isPlannedOnly: true,
          });
        } else if (resolution.kind === 'translate') {
          plans.push({
            cardId: card.cardId,
            cardName: card.effective.name,
            originalUrl: safeOriginalUrl,
            behavior: matcher.behavior,
            declaredFormat,
            planTag: 'hosted',
            targetUrl: redactUrlForDisplay(resolution.sourceUrl),
            fallbackCandidateCount: 0,
            note: resolution.note ? redactUrlsInMessage(resolution.note) : undefined,
            isPlannedOnly: true,
          });
        } else {
          plans.push({
            cardId: card.cardId,
            cardName: card.effective.name,
            originalUrl: safeOriginalUrl,
            behavior: matcher.behavior,
            declaredFormat,
            planTag: 'unsupported',
            fallbackCandidateCount: resolution.fallbackProbeUrls.length,
            note: redactUrlsInMessage(resolution.warning),
            isPlannedOnly: true,
          });
        }
      } catch (err) {
        const note = err instanceof EquivalentRulesetInputError ? redactUrlsInMessage(err.message) : undefined;
        plans.push({
          cardId: card.cardId,
          cardName: card.effective.name,
          originalUrl: safeOriginalUrl,
          behavior: matcher.behavior,
          declaredFormat,
          planTag: 'unsupported',
          fallbackCandidateCount: 0,
          note,
          isPlannedOnly: true,
        });
      }
    }
  }

  return plans;
}

const VALID_CONVERSION_SOURCES = new Set<RuleConversionSourceKind>([
  'geoip',
  'geosite',
  'local-ruleset',
  'url-ruleset',
  'inline-rule',
]);

const VALID_CONVERSION_MODES = new Set<RuleConversionMode>(['native', 'remote-reference', 'inline', 'unavailable']);

/**
 * Normalizes `report.ruleConversions` with safe fallbacks for legacy reports where
 * `ruleConversions` or optional entry fields may be absent, and redacts any accidental URLs.
 */
export function normalizeRuleConversions(
  entries?: readonly Partial<RuleConversionEntry>[] | null,
): RuleConversionEntry[] {
  if (!Array.isArray(entries)) return [];
  const result: RuleConversionEntry[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const raw = entries[i];
    if (!raw || typeof raw !== 'object') continue;
    const source: RuleConversionSourceKind =
      raw.source && VALID_CONVERSION_SOURCES.has(raw.source) ? raw.source : 'url-ruleset';
    const mode: RuleConversionMode = raw.mode && VALID_CONVERSION_MODES.has(raw.mode) ? raw.mode : 'unavailable';
    const action =
      typeof raw.action === 'string' && raw.action.trim() ? redactUrlsInMessage(raw.action.trim()) : undefined;
    const targetFormat =
      typeof raw.targetFormat === 'string' && raw.targetFormat.trim() ? raw.targetFormat.trim() : undefined;
    const geoName = typeof raw.geoName === 'string' && raw.geoName.trim() ? raw.geoName.trim() : undefined;
    const providerId = typeof raw.providerId === 'string' && raw.providerId.trim() ? raw.providerId.trim() : undefined;
    const diagnosticCodes = Array.isArray(raw.diagnosticCodes)
      ? raw.diagnosticCodes.filter((c: unknown): c is CompatibilityItemCode => typeof c === 'string' && c.length > 0)
      : undefined;

    result.push({
      cardId: typeof raw.cardId === 'string' && raw.cardId.trim() ? raw.cardId.trim() : `entry-${i}`,
      matcherIndex: typeof raw.matcherIndex === 'number' && Number.isFinite(raw.matcherIndex) ? raw.matcherIndex : i,
      ...(providerId ? { providerId } : {}),
      source,
      mode,
      ...(action ? { action } : {}),
      ...(targetFormat ? { targetFormat } : {}),
      ...(geoName ? { geoName } : {}),
      ...(diagnosticCodes && diagnosticCodes.length > 0 ? { diagnosticCodes } : {}),
    });
  }
  return result;
}

export type ClientRequestSequencer = {
  next: (client: TemplateClientId) => { seq: number; client: TemplateClientId };
  isLatest: (seq: number, client: TemplateClientId) => boolean;
};

/**
 * Tracks monotonically increasing client-selection request sequence numbers so a late
 * response from an earlier client selection never overwrites a newer selection.
 */
export function createClientRequestSequencer(): ClientRequestSequencer {
  let latestSeq = 0;
  let latestClient: TemplateClientId | null = null;
  return {
    next(client) {
      latestSeq += 1;
      latestClient = client;
      return { seq: latestSeq, client };
    },
    isLatest(seq, client) {
      return seq === latestSeq && client === latestClient;
    },
  };
}

export function buildClientCapabilitySnapshot(client: TemplateClientId): ClientCapabilitySnapshot {
  const caps = CLIENT_CAPABILITIES[client];
  return {
    geosite: caps.geosite,
    geoip: caps.geoip,
    logicalRules: caps.logicalRules,
    remoteRuleset: caps.remoteRuleset,
    inlineRuleset: caps.inlineRuleset,
    remoteNodes: caps.remoteNodes,
    supportedRemoteFormats: [...caps.supportedRemoteFormats],
  };
}

/**
 * Aggregates a compiled preview response into a truthful consistency summary.
 * Never fabricates a coverage percentage when upstream rule totals are unverified.
 */
export function summarizeClientConsistency(
  preview: CompiledConfigResult,
  options?: {
    body?: TemplateBody | null;
    cards?: CardLookup;
  },
): ClientConsistencySummary {
  const client = preview.client;
  const meta = TEMPLATE_CLIENTS[client];
  const diagnostics = groupCompatibilityDiagnostics(preview.report.items);
  const plannedRemoteSources =
    options?.body && options?.cards ? planTemplateRemoteSourcesForClient(options.body, options.cards, client) : [];

  const hasUnknownMrsWarning =
    preview.report.items.some((item) => UNKNOWN_MRS_CODES.has(item.code)) ||
    plannedRemoteSources.some((plan) => plan.planTag === 'unsupported' && plan.declaredFormat === 'mrs');

  const hasUnboundNodeWarning = diagnostics.nodeIssues.some(
    (item) => item.code === 'UNBOUND_NODE_SLOT' || item.code === 'STALE_NODE_SNAPSHOT',
  );

  const hasUnverifiedRemoteSource =
    preview.report.stats.ruleProviders > 0 ||
    plannedRemoteSources.length > 0 ||
    hasUnknownMrsWarning ||
    preview.report.items.some(
      (item) => item.code === 'INLINE_PAYLOAD_UNAVAILABLE' || item.code === 'HOSTED_TRANSLATION_UNAVAILABLE',
    );

  const compileStatus: ClientConsistencySummary['compileStatus'] =
    diagnostics.errors.length > 0
      ? 'error'
      : diagnostics.warnings.length > 0 || preview.report.stats.skippedRules > 0 || hasUnknownMrsWarning
        ? 'warning'
        : 'ok';

  return {
    client,
    clientLabel: meta.label,
    nodeAccess: meta.nodeAccess,
    compileStatus,
    stats: { ...preview.report.stats },
    upstreamTotalUnverified: hasUnverifiedRemoteSource,
    hasUnboundNodeWarning,
    hasUnknownMrsWarning,
    diagnostics,
    plannedRemoteSources,
    ruleConversions: normalizeRuleConversions(preview.report.ruleConversions),
    capability: buildClientCapabilitySnapshot(client),
  };
}

export function isSameTemplateVersion(
  a: TemplateSnapshotVersion | null | undefined,
  b: TemplateSnapshotVersion | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a.templateId === b.templateId && a.updatedAt === b.updatedAt;
}

export function extractErrorCode(error: unknown): ErrorCode {
  if (error instanceof ApiClientError) {
    return error.code;
  }
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof (error as { code: unknown }).code === 'string' &&
    Object.prototype.hasOwnProperty.call(ERROR_CODES, (error as { code: string }).code)
  ) {
    return (error as { code: ErrorCode }).code;
  }
  return 'INTERNAL';
}

export type PreviewFetcher = (client: TemplateClientId, signal: AbortSignal) => Promise<CompiledConfigResult>;

export type RunPreviewBatchOptions = {
  clients?: readonly TemplateClientId[];
  version: TemplateSnapshotVersion;
  getCurrentVersion: () => TemplateSnapshotVersion | null;
  fetcher: PreviewFetcher;
  body?: TemplateBody | null;
  cards?: CardLookup;
  concurrency?: number;
  signal?: AbortSignal;
  onClientStart?: (client: TemplateClientId, version: TemplateSnapshotVersion) => void;
  onClientResult?: (outcome: ClientPreviewOutcome, version: TemplateSnapshotVersion) => void;
};

export type RunPreviewBatchResult = {
  version: TemplateSnapshotVersion;
  abortedOrStale: boolean;
  outcomes: ClientPreviewOutcome[];
};

/**
 * Runs preview requests across target clients with concurrency clamped to at most 3
 * and discards any result whose templateId/updatedAt no longer matches `getCurrentVersion()`.
 */
export async function runConcurrentPreviewBatch(options: RunPreviewBatchOptions): Promise<RunPreviewBatchResult> {
  const clients = options.clients ?? SUPPORTED_TEMPLATE_CLIENTS;
  const requestedConcurrency = options.concurrency ?? MAX_PREVIEW_CONCURRENCY;
  const effectiveConcurrency = Math.max(1, Math.min(Math.floor(requestedConcurrency), MAX_PREVIEW_CONCURRENCY));

  const outcomes: ClientPreviewOutcome[] = [];
  let nextIndex = 0;
  let abortedOrStale = false;

  const isStillValid = (): boolean => {
    if (options.signal?.aborted) return false;
    return isSameTemplateVersion(options.version, options.getCurrentVersion());
  };

  const worker = async () => {
    while (true) {
      if (!isStillValid()) {
        abortedOrStale = true;
        return;
      }
      const index = nextIndex;
      nextIndex += 1;
      if (index >= clients.length) return;

      const client = clients[index];
      options.onClientStart?.(client, options.version);

      const controller = new AbortController();
      const onParentAbort = () => controller.abort();
      options.signal?.addEventListener('abort', onParentAbort, { once: true });

      try {
        const preview = await options.fetcher(client, controller.signal);
        if (!isStillValid()) {
          abortedOrStale = true;
          return;
        }
        const outcome: ClientPreviewOutcome = {
          status: 'success',
          client,
          summary: summarizeClientConsistency(preview, {
            body: options.body,
            cards: options.cards,
          }),
        };
        outcomes.push(outcome);
        options.onClientResult?.(outcome, options.version);
      } catch (err) {
        if (!isStillValid()) {
          abortedOrStale = true;
          return;
        }
        const outcome: ClientPreviewOutcome = {
          status: 'error',
          client,
          errorCode: extractErrorCode(err),
        };
        outcomes.push(outcome);
        options.onClientResult?.(outcome, options.version);
      } finally {
        options.signal?.removeEventListener('abort', onParentAbort);
      }
    }
  };

  const workerCount = Math.min(effectiveConcurrency, Math.max(clients.length, 1));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (!isStillValid()) {
    abortedOrStale = true;
  }

  return {
    version: options.version,
    abortedOrStale,
    outcomes,
  };
}
