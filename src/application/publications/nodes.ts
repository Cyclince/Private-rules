import { createRepositories, type NodeBindingRow, type NodeSnapshotRow } from '../../data/repositories';
import {
  SUBSCRIPTION_ALERT_KINDS,
  deriveUsagePeriodKey,
  evaluateUsageAlerts,
  fallbackPeriodKey,
  groupPreviewNodesByRegion,
  isNodeCountDrop,
  parseNodeSubscription,
  parseSubscriptionUserInfo,
  toNodePreview,
  type NodeParseReport,
  type NodePreviewItem,
  type ParsedNode,
  type SubscriptionAlertKind,
  type SubscriptionUsage,
} from '../../domain/nodes';
import { decryptNodeSecret, encryptNodeSecret, maskSubscriptionUrl } from '../../infrastructure/crypto/node-secrets';
import {
  DEFAULT_FETCH_MAX_BYTES,
  DEFAULT_FETCH_TIMEOUT_MS,
  safeFetchText,
  type DnsResolver,
} from '../../infrastructure/http/fetch';
import { createLogger, redactString } from '../../infrastructure/logging/logger';
import {
  dispatchSubscriptionAlerts,
  listSubscriptionAlertChats,
} from '../../integrations/telegram/services/subscription-alerts';
import { resolveSessionSecret } from '../../lib/runtime-secrets';
import { TEMPLATE_CLIENTS } from '../../shared/clients';
import { AppError } from '../../shared/errors';
import type { Env } from '../../types';
import {
  describeSubscriptionUrlRejection,
  validateSubscriptionUrl,
  validateSubscriptionUserAgent,
} from './subscription-url';

const nodeLogger = createLogger({ component: 'publications:nodes' });

export const NODE_SNAPSHOT_TTL_MS = 30 * 60 * 1000;

export function bindingAad(publicationId: string, slotId: string): string {
  return `publication:${publicationId}:slot:${slotId}`;
}

export function snapshotAad(publicationId: string, slotId: string): string {
  return `${bindingAad(publicationId, slotId)}:snapshot`;
}

type StoredFullSnapshotPayload = {
  v: 1;
  kind: 'full';
  nodes: ParsedNode[];
  report: NodeParseReport;
};

type StoredPreviewSnapshotPayload = {
  v: 1;
  kind: 'preview';
  nodes: NodePreviewItem[];
  report: NodeParseReport;
};

type StoredSnapshotPayload = StoredFullSnapshotPayload | StoredPreviewSnapshotPayload;

export type ResolveSlotNodesOptions = {
  /** Force an upstream refresh even if a non-expired cached snapshot exists. */
  forceRefresh?: boolean;
  /** Override snapshot TTL in milliseconds (defaults to 30 minutes). */
  ttlMs?: number;
  /** Maximum subscription entries to parse (defaults to parser default 1000). */
  maxEntries?: number;
  /** Fetch timeout in ms (defaults to 15s). */
  timeoutMs?: number;
  /** Fetch response byte cap (defaults to 20MB). */
  maxBytes?: number;
  /** Injectable clock for deterministic tests (defaults to `Date.now`). */
  now?: () => number;
  /** Injectable fetch implementation for tests. */
  fetchImpl?: typeof fetch;
  /** Injectable DNS resolver for tests. */
  resolveDns?: DnsResolver;
};

export type ResolvedSlotNodesResult = {
  publicationId: string;
  slotId: string;
  nodes: ParsedNode[];
  report: NodeParseReport;
  fetchedAt: string;
  expiresAt: string;
  stale: boolean;
  fromCache: boolean;
  staleReason?: string;
};

export type NodeSlotPreviewResult = {
  slotId: string;
  /** Plain node names list for UI badges & empty-group linting. */
  nodeNames: string[];
  /** Safe node summaries (name, protocol, regions, isInfo) — NEVER includes server/port/credentials. */
  nodes: NodePreviewItem[];
  /** Non-info node names grouped by detected ISO region code. */
  regions: Record<string, string[]>;
  count: number;
  fetchedAt: string;
  expiresAt: string;
  stale: boolean;
  fromCache: boolean;
  staleReason?: string;
  report: NodeParseReport;
};

const PROXY_URI_REDACT_PATTERN = /\b(?:ss|shadowsocks|vmess|vless|trojan|hysteria2|hy2|tuic|ssr):\/\/[^\s'"`<>)]+/gi;
const HTTP_URL_REDACT_PATTERN = /https?:\/\/[^\s'"`<>)]+/gi;

/**
 * Redacts subscription URLs (including full path and query), arbitrary HTTP(S)
 * URLs, proxy URIs, and secret key-value patterns from upstream error messages.
 */
export function sanitizeNodeFetchErrorMessage(rawMessage: string, secretUrl?: string): string {
  let sanitized = rawMessage;

  if (secretUrl) {
    const masked = maskSubscriptionUrl(secretUrl);
    sanitized = sanitized.split(secretUrl).join(masked);
    try {
      const parsed = new URL(secretUrl);
      const sensitiveTail = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (sensitiveTail.length >= 4 && sensitiveTail !== '/') {
        sanitized = sanitized.split(sensitiveTail).join('/***');
      }
      if (parsed.search && parsed.search.length >= 2) {
        sanitized = sanitized.split(parsed.search).join('?***');
      }
    } catch {
      // Ignore malformed secretUrl when redacting
    }
  }

  sanitized = sanitized.replace(HTTP_URL_REDACT_PATTERN, (match) => maskSubscriptionUrl(match));
  sanitized = sanitized.replace(PROXY_URI_REDACT_PATTERN, '[REDACTED_NODE_URI]');
  sanitized = redactString(sanitized);
  // eslint-disable-next-line no-control-regex
  sanitized = sanitized.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();

  if (!sanitized) return '拉取节点订阅失败。';
  return sanitized.length > 240 ? `${sanitized.slice(0, 237)}...` : sanitized;
}

function isStoredSnapshotPayload(value: unknown): value is StoredSnapshotPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.v !== 1) return false;
  if (record.kind !== 'full' && record.kind !== 'preview') return false;
  if (!Array.isArray(record.nodes)) return false;
  if (!record.report || typeof record.report !== 'object' || Array.isArray(record.report)) return false;
  return true;
}

async function tryDecryptSnapshotRow(
  row: NodeSnapshotRow | null,
  explicitSecret: string,
  publicationId: string,
  slotId: string,
): Promise<{ payload: StoredSnapshotPayload; fetchedAt: string; expiresAt: string } | null> {
  if (!row) return null;
  try {
    const rawJson = await decryptNodeSecret(row.nodesEnc, explicitSecret, snapshotAad(publicationId, slotId));
    const parsed = JSON.parse(rawJson) as unknown;
    if (!isStoredSnapshotPayload(parsed)) return null;
    return {
      payload: parsed,
      fetchedAt: row.fetchedAt,
      expiresAt: row.expiresAt,
    };
  } catch {
    return null;
  }
}

function isSnapshotFresh(expiresAt: string, nowMs: number): boolean {
  const expiresMs = Date.parse(expiresAt);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

function projectSnapshotToPreview(
  slotId: string,
  payload: StoredSnapshotPayload,
  meta: { fetchedAt: string; expiresAt: string; stale: boolean; fromCache: boolean; staleReason?: string },
): NodeSlotPreviewResult {
  const previewNodes: NodePreviewItem[] = payload.kind === 'full' ? payload.nodes.map(toNodePreview) : payload.nodes;
  return {
    slotId,
    nodeNames: previewNodes.map((item) => item.name),
    nodes: previewNodes,
    regions: groupPreviewNodesByRegion(previewNodes),
    count: previewNodes.length,
    fetchedAt: meta.fetchedAt,
    expiresAt: meta.expiresAt,
    stale: meta.stale,
    fromCache: meta.fromCache,
    ...(meta.staleReason ? { staleReason: meta.staleReason } : {}),
    report: payload.report,
  };
}

// Single-flight deduplication keyed per DatabasePort instance + publicationId + slotId + kind
const dbInstanceIds = new WeakMap<object, number>();
let nextDbInstanceId = 1;

function getDbInstanceId(db: object): number {
  let existing = dbInstanceIds.get(db);
  if (existing === undefined) {
    existing = nextDbInstanceId;
    nextDbInstanceId += 1;
    dbInstanceIds.set(db, existing);
  }
  return existing;
}

type InFlightEntry =
  | { kind: 'full'; promise: Promise<ResolvedSlotNodesResult> }
  | { kind: 'preview'; promise: Promise<NodeSlotPreviewResult> };

const inFlightFetches = new Map<string, InFlightEntry>();

function makeFlightKey(db: object, publicationId: string, slotId: string, kind: 'full' | 'preview'): string {
  return `${getDbInstanceId(db)}\0${publicationId}\0${slotId}\0${kind}`;
}

/** Clears in-flight deduplication state (primarily useful for test teardown). */
export function clearInFlightNodeFetches(): void {
  inFlightFetches.clear();
}

async function fetchAndParseBinding(
  binding: NodeBindingRow,
  explicitSecret: string,
  options: ResolveSlotNodesOptions,
): Promise<{ nodes: ParsedNode[]; report: NodeParseReport; usage: SubscriptionUsage | null }> {
  const subscriptionUrl = await decryptNodeSecret(
    binding.subscriptionUrlEnc,
    explicitSecret,
    bindingAad(binding.publicationId, binding.slotId),
  );

  try {
    const response = await safeFetchText(subscriptionUrl, {
      headers: {
        ...(binding.userAgent ? { 'user-agent': binding.userAgent } : {}),
        accept: 'text/yaml, text/plain, */*',
      },
      timeoutMs: options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
      maxBytes: options.maxBytes ?? DEFAULT_FETCH_MAX_BYTES,
      fetchImpl: options.fetchImpl,
      resolveDns: options.resolveDns,
    });

    if (!response.ok) {
      throw new AppError('UPSTREAM_FAILED', `拉取节点订阅失败（HTTP ${response.status}）。`, {
        httpStatus: response.status,
      });
    }

    const parsed = parseNodeSubscription(response.text, { maxEntries: options.maxEntries });
    // Best-effort traffic / expiry header (design §C.2). A malformed header never blocks nodes.
    const usage = parseSubscriptionUserInfo(response.headers.get('subscription-userinfo'));
    return { ...parsed, usage };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : '拉取节点订阅失败。';
    const sanitized = sanitizeNodeFetchErrorMessage(rawMessage, subscriptionUrl);
    if (error instanceof AppError) {
      const statusDetail =
        error.details && typeof error.details === 'object' && 'httpStatus' in error.details
          ? { httpStatus: (error.details as { httpStatus?: unknown }).httpStatus }
          : undefined;
      throw new AppError(error.code, sanitized, statusDetail);
    }
    throw new AppError('UPSTREAM_FAILED', sanitized);
  }
}

function deriveFailureStatus(error: unknown): string {
  if (
    error instanceof AppError &&
    error.details &&
    typeof error.details === 'object' &&
    'httpStatus' in error.details
  ) {
    const status = (error.details as { httpStatus?: unknown }).httpStatus;
    if (typeof status === 'number') return `http_${status}`;
  }
  return 'error';
}

type UsagePublication = { id: string; slug: string; templateId: string };

function usageFromRow(
  row: {
    uploadBytes: number | null;
    downloadBytes: number | null;
    totalBytes: number | null;
    expireAt: string | null;
  } | null,
): SubscriptionUsage | null {
  if (!row) return null;
  return {
    uploadBytes: row.uploadBytes,
    downloadBytes: row.downloadBytes,
    totalBytes: row.totalBytes,
    expireAt: row.expireAt,
  };
}

/** Human label for messages: template name + slot name, falling back to the slug. */
async function resolveSlotLabel(env: Env, publication: UsagePublication, slotId: string): Promise<string> {
  try {
    const repos = createRepositories(env.DB);
    const template = await repos.templates.findById(publication.templateId);
    if (!template) return publication.slug;
    const slot = template.baseBody.slots.find((entry) => entry.id === slotId);
    return slot?.name ? `${template.name} · ${slot.name}` : template.name;
  } catch {
    return publication.slug;
  }
}

/**
 * Stores the latest `subscription-userinfo` observation (a re-fetchable cache) and
 * sends traffic / expiry / node-drop alerts at most once per billing period.
 * Never throws: a cache or notification failure must not break node retrieval.
 */
async function recordSubscriptionUsageAndAlerts(
  env: Env,
  context: {
    publication: UsagePublication;
    slotId: string;
    previousNodeCount: number | null;
    nodeCount: number;
  },
  usage: SubscriptionUsage | null,
  observedAt: string,
): Promise<void> {
  try {
    const repos = createRepositories(env.DB);
    const previous = await repos.subscriptionUsage.findBySlot(context.publication.id, context.slotId);
    let periodKey = previous?.periodKey || fallbackPeriodKey(Date.parse(observedAt));
    if (usage) {
      periodKey = deriveUsagePeriodKey(previous, usage, observedAt);
      await repos.subscriptionUsage.record({
        publicationId: context.publication.id,
        slotId: context.slotId,
        uploadBytes: usage.uploadBytes,
        downloadBytes: usage.downloadBytes,
        totalBytes: usage.totalBytes,
        expireAt: usage.expireAt,
        periodKey,
        observedAt,
      });
    }

    const nodeDrop = isNodeCountDrop(context.previousNodeCount, context.nodeCount);
    // A node-count drop is worth an alert even when the airport sends no usage header.
    if (!usage && !nodeDrop) return;
    if ((await listSubscriptionAlertChats(env)).length === 0) return;
    const handled = await repos.subscriptionUsage.listAlertKinds(context.publication.id, context.slotId, periodKey);
    const alreadyHandled = new Set(
      [...handled].filter((kind): kind is SubscriptionAlertKind =>
        (SUBSCRIPTION_ALERT_KINDS as readonly string[]).includes(kind),
      ),
    );
    const evaluation = evaluateUsageAlerts({
      usage,
      nowMs: Date.parse(observedAt),
      alreadyHandled,
      nodeDrop,
    });
    if (evaluation.reached.length === 0) return;

    const claimed = await repos.subscriptionUsage.claimAlerts({
      publicationId: context.publication.id,
      slotId: context.slotId,
      periodKey,
      kinds: evaluation.reached,
      sentAt: observedAt,
    });
    const claimedSet = new Set(claimed);
    const alerts = evaluation.send.filter((kind) => claimedSet.has(kind));
    if (alerts.length === 0) return;

    await dispatchSubscriptionAlerts(env, {
      publicationId: context.publication.id,
      slotId: context.slotId,
      label: await resolveSlotLabel(env, context.publication, context.slotId),
      usage,
      alerts,
      previousNodeCount: context.previousNodeCount,
      nodeCount: context.nodeCount,
      observedAt,
    });
  } catch (error) {
    nodeLogger.warn('failed to record airport subscription usage', {
      publicationId: context.publication.id,
      slotId: context.slotId,
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
}

/**
 * Notifies about a failed subscription fetch at most once per billing period.
 * The reason is already sanitized by the caller (no URL or token).
 */
async function notifySubscriptionFetchFailure(
  env: Env,
  publication: UsagePublication,
  slotId: string,
  reason: string,
  observedAt: string,
): Promise<void> {
  try {
    if ((await listSubscriptionAlertChats(env)).length === 0) return;
    const repos = createRepositories(env.DB);
    const previous = await repos.subscriptionUsage.findBySlot(publication.id, slotId);
    const periodKey = previous?.periodKey || fallbackPeriodKey(Date.parse(observedAt));
    const handled = await repos.subscriptionUsage.listAlertKinds(publication.id, slotId, periodKey);
    if (handled.has('sync_failed')) return;
    const claimed = await repos.subscriptionUsage.claimAlerts({
      publicationId: publication.id,
      slotId,
      periodKey,
      kinds: ['sync_failed'],
      sentAt: observedAt,
    });
    if (!claimed.includes('sync_failed')) return;
    await dispatchSubscriptionAlerts(env, {
      publicationId: publication.id,
      slotId,
      label: await resolveSlotLabel(env, publication, slotId),
      usage: usageFromRow(previous),
      alerts: ['sync_failed'],
      reason,
      observedAt,
    });
  } catch (error) {
    nodeLogger.warn('failed to notify airport subscription failure', {
      publicationId: publication.id,
      slotId,
      reason: error instanceof Error ? error.message : 'unknown',
    });
  }
}

async function executeResolveFullSlotNodes(
  env: Env,
  explicitSecret: string,
  publicationId: string,
  slotId: string,
  options: ResolveSlotNodesOptions,
): Promise<ResolvedSlotNodesResult> {
  const repos = createRepositories(env.DB);
  const publication = await repos.publications.findById(publicationId);
  if (!publication) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');

  const binding = await repos.nodeBindings.findBySlot(publication.id, slotId);
  if (!binding) throw new AppError('NOT_FOUND', `节点槽位 ${slotId} 尚未绑定订阅地址。`);

  const nowMs = (options.now ?? Date.now)();
  const ttlMs = options.ttlMs ?? NODE_SNAPSHOT_TTL_MS;

  const existingRow = await repos.nodeSnapshots.findBySlot(publication.id, slotId);
  const existing = await tryDecryptSnapshotRow(existingRow, explicitSecret, publication.id, slotId);
  const previousFull = existing && existing.payload.kind === 'full' ? existing : null;

  if (!options.forceRefresh && previousFull && isSnapshotFresh(previousFull.expiresAt, nowMs)) {
    return {
      publicationId: publication.id,
      slotId,
      nodes: (previousFull.payload as StoredFullSnapshotPayload).nodes,
      report: previousFull.payload.report,
      fetchedAt: previousFull.fetchedAt,
      expiresAt: previousFull.expiresAt,
      stale: false,
      fromCache: true,
    };
  }

  const attemptIso = new Date(nowMs).toISOString();

  try {
    const parsed = await fetchAndParseBinding(binding, explicitSecret, options);
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const payload: StoredFullSnapshotPayload = {
      v: 1,
      kind: 'full',
      nodes: parsed.nodes,
      report: parsed.report,
    };
    const nodesEnc = await encryptNodeSecret(
      JSON.stringify(payload),
      explicitSecret,
      snapshotAad(publication.id, slotId),
    );

    await repos.nodeSnapshots.upsert({
      publicationId: publication.id,
      slotId,
      nodesEnc,
      fetchedAt: attemptIso,
      expiresAt,
    });
    await repos.nodeBindings.recordFetchMetadata(publication.id, slotId, {
      lastFetchedAt: attemptIso,
      lastStatus: 'ok',
      lastNodeCount: parsed.nodes.length,
    });
    await recordSubscriptionUsageAndAlerts(
      env,
      {
        publication,
        slotId,
        previousNodeCount: binding.lastNodeCount ?? null,
        nodeCount: parsed.nodes.length,
      },
      parsed.usage,
      attemptIso,
    );

    nodeLogger.info('refreshed encrypted node snapshot', {
      publicationId: publication.id,
      slotId,
      format: parsed.report.format,
      nodeCount: parsed.nodes.length,
      skippedCount: parsed.report.skippedCount,
      truncated: parsed.report.truncated,
    });

    return {
      publicationId: publication.id,
      slotId,
      nodes: parsed.nodes,
      report: parsed.report,
      fetchedAt: attemptIso,
      expiresAt,
      stale: false,
      fromCache: false,
    };
  } catch (error) {
    const reason = error instanceof AppError ? error.message : sanitizeNodeFetchErrorMessage('拉取节点订阅失败。');

    if (previousFull) {
      const fullPayload = previousFull.payload as StoredFullSnapshotPayload;
      await repos.nodeBindings.recordFetchMetadata(publication.id, slotId, {
        lastFetchedAt: attemptIso,
        lastStatus: 'stale',
        lastNodeCount: fullPayload.nodes.length,
      });
      await notifySubscriptionFetchFailure(env, publication, slotId, reason, attemptIso);
      nodeLogger.warn('node snapshot refresh failed; serving stale snapshot', {
        publicationId: publication.id,
        slotId,
        staleFallback: true,
        cachedNodeCount: fullPayload.nodes.length,
        reason,
      });
      return {
        publicationId: publication.id,
        slotId,
        nodes: fullPayload.nodes,
        report: fullPayload.report,
        fetchedAt: previousFull.fetchedAt,
        expiresAt: previousFull.expiresAt,
        stale: true,
        fromCache: true,
        staleReason: reason,
      };
    }

    await repos.nodeBindings.recordFetchMetadata(publication.id, slotId, {
      lastFetchedAt: attemptIso,
      lastStatus: deriveFailureStatus(error),
      lastNodeCount: binding.lastNodeCount ?? null,
    });
    await notifySubscriptionFetchFailure(env, publication, slotId, reason, attemptIso);
    nodeLogger.warn('node snapshot fetch failed without fallback', {
      publicationId: publication.id,
      slotId,
      staleFallback: false,
      reason,
    });

    if (error instanceof AppError) throw error;
    throw new AppError('UPSTREAM_FAILED', reason);
  }
}

async function executeFetchPreviewSlotNodes(
  env: Env,
  explicitSecret: string,
  publicationId: string,
  slotId: string,
  options: ResolveSlotNodesOptions,
): Promise<NodeSlotPreviewResult> {
  const repos = createRepositories(env.DB);
  const publication = await repos.publications.findById(publicationId);
  if (!publication) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');

  const binding = await repos.nodeBindings.findBySlot(publication.id, slotId);
  if (!binding) throw new AppError('NOT_FOUND', `节点槽位 ${slotId} 尚未绑定订阅地址。`);

  // If the publication includes any B-class client (e.g. sing-box), reuse the full
  // snapshot pipeline and project down to safe preview fields.
  const usesClassB = publication.clients.some((client) => TEMPLATE_CLIENTS[client]?.nodeAccess === 'B');
  if (usesClassB) {
    const resolved = await resolveSlotNodes(env, publication.id, slotId, options);
    return projectSnapshotToPreview(
      slotId,
      { v: 1, kind: 'full', nodes: resolved.nodes, report: resolved.report },
      {
        fetchedAt: resolved.fetchedAt,
        expiresAt: resolved.expiresAt,
        stale: resolved.stale,
        fromCache: resolved.fromCache,
        staleReason: resolved.staleReason,
      },
    );
  }

  const nowMs = (options.now ?? Date.now)();
  const ttlMs = options.ttlMs ?? NODE_SNAPSHOT_TTL_MS;

  const existingRow = await repos.nodeSnapshots.findBySlot(publication.id, slotId);
  const existing = await tryDecryptSnapshotRow(existingRow, explicitSecret, publication.id, slotId);

  if (!options.forceRefresh && existing && isSnapshotFresh(existing.expiresAt, nowMs)) {
    return projectSnapshotToPreview(slotId, existing.payload, {
      fetchedAt: existing.fetchedAt,
      expiresAt: existing.expiresAt,
      stale: false,
      fromCache: true,
    });
  }

  const attemptIso = new Date(nowMs).toISOString();

  try {
    const parsed = await fetchAndParseBinding(binding, explicitSecret, options);
    const previewNodes = parsed.nodes.map(toNodePreview);
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    // Design §11.4: for A/C-only publications, persist ONLY encrypted preview metadata (no credentials).
    const payload: StoredPreviewSnapshotPayload = {
      v: 1,
      kind: 'preview',
      nodes: previewNodes,
      report: parsed.report,
    };
    const nodesEnc = await encryptNodeSecret(
      JSON.stringify(payload),
      explicitSecret,
      snapshotAad(publication.id, slotId),
    );

    await repos.nodeSnapshots.upsert({
      publicationId: publication.id,
      slotId,
      nodesEnc,
      fetchedAt: attemptIso,
      expiresAt,
    });
    await repos.nodeBindings.recordFetchMetadata(publication.id, slotId, {
      lastFetchedAt: attemptIso,
      lastStatus: 'ok',
      lastNodeCount: previewNodes.length,
    });
    await recordSubscriptionUsageAndAlerts(
      env,
      {
        publication,
        slotId,
        previousNodeCount: binding.lastNodeCount ?? null,
        nodeCount: previewNodes.length,
      },
      parsed.usage,
      attemptIso,
    );

    nodeLogger.info('fetched node name preview', {
      publicationId: publication.id,
      slotId,
      format: parsed.report.format,
      nodeCount: previewNodes.length,
      skippedCount: parsed.report.skippedCount,
      truncated: parsed.report.truncated,
    });

    return projectSnapshotToPreview(slotId, payload, {
      fetchedAt: attemptIso,
      expiresAt,
      stale: false,
      fromCache: false,
    });
  } catch (error) {
    const reason = error instanceof AppError ? error.message : sanitizeNodeFetchErrorMessage('拉取节点订阅失败。');

    if (existing) {
      const cachedCount = existing.payload.nodes.length;
      await repos.nodeBindings.recordFetchMetadata(publication.id, slotId, {
        lastFetchedAt: attemptIso,
        lastStatus: 'stale',
        lastNodeCount: cachedCount,
      });
      await notifySubscriptionFetchFailure(env, publication, slotId, reason, attemptIso);
      nodeLogger.warn('node preview fetch failed; serving stale snapshot', {
        publicationId: publication.id,
        slotId,
        staleFallback: true,
        cachedNodeCount: cachedCount,
        reason,
      });
      return projectSnapshotToPreview(slotId, existing.payload, {
        fetchedAt: existing.fetchedAt,
        expiresAt: existing.expiresAt,
        stale: true,
        fromCache: true,
        staleReason: reason,
      });
    }

    await repos.nodeBindings.recordFetchMetadata(publication.id, slotId, {
      lastFetchedAt: attemptIso,
      lastStatus: deriveFailureStatus(error),
      lastNodeCount: binding.lastNodeCount ?? null,
    });
    await notifySubscriptionFetchFailure(env, publication, slotId, reason, attemptIso);
    nodeLogger.warn('failed to fetch node name preview', {
      publicationId: publication.id,
      slotId,
      staleFallback: false,
      reason,
    });

    if (error instanceof AppError) throw error;
    throw new AppError('UPSTREAM_FAILED', reason);
  }
}

/**
 * Resolves parsed B-class proxy nodes for a single bound publication slot:
 * - Decrypts the bound subscription URL with configured or auto-generated `SESSION_SECRET`
 * - Uses 30-minute encrypted `node_snapshots` cache
 * - Deduplicates concurrent fetches for the same `(db, publicationId, slotId)`
 * - Falls back to the previous encrypted snapshot with `stale: true` on upstream failure
 */
export async function resolveSlotNodes(
  env: Env,
  publicationId: string,
  slotId: string,
  options: ResolveSlotNodesOptions = {},
): Promise<ResolvedSlotNodesResult> {
  const secret = await resolveSessionSecret(env);
  const key = makeFlightKey(env.DB, publicationId, slotId, 'full');
  const existing = inFlightFetches.get(key);
  if (existing && existing.kind === 'full') {
    return existing.promise;
  }

  const promise = executeResolveFullSlotNodes(env, secret, publicationId, slotId, options).finally(() => {
    const current = inFlightFetches.get(key);
    if (current?.promise === promise) {
      inFlightFetches.delete(key);
    }
  });

  inFlightFetches.set(key, { kind: 'full', promise });
  return promise;
}

/**
 * Resolves all bound slots of a publication in parallel (each slot deduplicated
 * independently) for B-class client compilation.
 */
export async function resolvePublicationSlotNodes(
  env: Env,
  publicationId: string,
  options: ResolveSlotNodesOptions = {},
): Promise<Map<string, ResolvedSlotNodesResult>> {
  const repos = createRepositories(env.DB);
  const bindings = await repos.nodeBindings.listByPublication(publicationId);
  const entries = await Promise.all(
    bindings.map(async (binding) => {
      const resolved = await resolveSlotNodes(env, publicationId, binding.slotId, options);
      return [binding.slotId, resolved] as const;
    }),
  );
  return new Map(entries);
}

/**
 * Fetches safe node preview metadata (name, protocol, region classification) for
 * the publication UI and empty-group checks (design §11.4). Never returns server
 * addresses, ports, passwords, UUIDs, TLS keys, or subscription URLs.
 */
export async function fetchNodeSlotNames(
  env: Env,
  publicationId: string,
  slotId: string,
  options: ResolveSlotNodesOptions = {},
): Promise<NodeSlotPreviewResult> {
  const secret = await resolveSessionSecret(env);

  // If a full B-class fetch for the same slot is already in flight, coalesce onto it
  const fullKey = makeFlightKey(env.DB, publicationId, slotId, 'full');
  const fullInFlight = inFlightFetches.get(fullKey);
  if (fullInFlight && fullInFlight.kind === 'full') {
    const resolved = await fullInFlight.promise;
    return projectSnapshotToPreview(
      slotId,
      { v: 1, kind: 'full', nodes: resolved.nodes, report: resolved.report },
      {
        fetchedAt: resolved.fetchedAt,
        expiresAt: resolved.expiresAt,
        stale: resolved.stale,
        fromCache: resolved.fromCache,
        staleReason: resolved.staleReason,
      },
    );
  }

  const previewKey = makeFlightKey(env.DB, publicationId, slotId, 'preview');
  const existing = inFlightFetches.get(previewKey);
  if (existing && existing.kind === 'preview') {
    return existing.promise;
  }

  const promise = executeFetchPreviewSlotNodes(env, secret, publicationId, slotId, options).finally(() => {
    const current = inFlightFetches.get(previewKey);
    if (current?.promise === promise) {
      inFlightFetches.delete(previewKey);
    }
  });

  inFlightFetches.set(previewKey, { kind: 'preview', promise });
  return promise;
}

/**
 * Safe, credential-free summary of a subscription URL probe (D-02).
 * Carries node names / protocol / region tallies only — never a node server,
 * port, password, UUID, TLS key, or the probed subscription URL itself.
 */
export type ProbeSubscriptionUrlSuccess = {
  ok: true;
  nodeCount: number;
  regions: Record<string, string[]>;
  sampleNames: string[];
  format: NodeParseReport['format'];
  fetchedAt: string;
};

export type ProbeSubscriptionUrlFailure = {
  ok: false;
  code: 'NO_VALID_NODES';
  nodeCount: 0;
  regions: Record<string, string[]>;
  sampleNames: string[];
  reason: 'html_page' | 'no_nodes';
  message: string;
};

export type ProbeSubscriptionUrlResult = ProbeSubscriptionUrlSuccess | ProbeSubscriptionUrlFailure;

export type ProbeSubscriptionUrlInput = {
  subscriptionUrl: string;
  userAgent?: string | null;
};

export type ProbeSubscriptionUrlOptions = {
  /** Fetch timeout in ms (defaults to 15s). */
  timeoutMs?: number;
  /** Fetch response byte cap (defaults to 20MB). */
  maxBytes?: number;
  /** Maximum subscription entries to parse (defaults to parser default 1000). */
  maxEntries?: number;
  /** Injectable clock for deterministic tests (defaults to `Date.now`). */
  now?: () => number;
  /** Test seam: injected fetch implementation. Never derived from HTTP request parameters. */
  fetchImpl?: typeof fetch;
  /** Test seam: injected DNS resolver. Never derived from HTTP request parameters. */
  resolveDns?: DnsResolver;
};

const PROBE_SAMPLE_NAME_LIMIT = 5;
const PROBE_HTML_DOCUMENT_PATTERN = /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i;
const NO_VALID_NODES_MESSAGE =
  '该链接不是有效的代理节点订阅（未解析到可用节点），请填写机场提供的 Clash / V2Ray 订阅地址。';
const HTML_PAGE_MESSAGE = '该链接返回的是网页 HTML 页面而不是节点订阅内容，请填写机场提供的订阅地址。';

/**
 * In-process fetch / DNS override for the probe path only (integration-test seam).
 *
 * Keyed by the `Env` object and deliberately NOT readable from HTTP request data: a
 * request can never choose its own transport, so this seam cannot become an SSRF
 * bypass. Mirrors the `WeakMap`-scoped override used by the community ruleset fetchers.
 */
export type NodeProbeFetchOverrides = {
  fetchImpl?: typeof fetch;
  resolveDns?: DnsResolver;
};

const nodeProbeFetchOverrides = new WeakMap<object, NodeProbeFetchOverrides>();

/** Installs (or, with `null`, removes) the in-process probe transport override for `env`. */
export function setNodeProbeFetchForTest(env: Env, overrides: NodeProbeFetchOverrides | null): void {
  if (overrides === null) {
    nodeProbeFetchOverrides.delete(env);
    return;
  }
  nodeProbeFetchOverrides.set(env, overrides);
}

/**
 * Detects a web page response, distinguishing it from YAML / base64 / URI-list
 * subscription payloads. Only the first 2KB is inspected.
 */
export function looksLikeHtmlDocument(text: string): boolean {
  const head = text.slice(0, 2048);
  if (!head.trim()) return false;
  return PROBE_HTML_DOCUMENT_PATTERN.test(head);
}

/**
 * Fetches and parses a (not yet stored) subscription URL so the UI can verify a
 * link before it is saved (design §14, D-02).
 *
 * - URL policy: `validateSubscriptionUrl` (protocol, embedded credentials, loopback /
 *   private / link-local / cloud-metadata host literals, fake-ip range preserved)
 * - Fetch: `safeFetchText` (DNS re-validation, redirects forbidden, timeout + byte cap)
 * - Parse: `parseNodeSubscription`
 *
 * Upstream / network / timeout / SSRF failures throw `AppError` with a message
 * sanitized by `sanitizeNodeFetchErrorMessage` (never the URL, a query secret, or
 * node credentials). Web pages and payloads without any proxy node return
 * `{ ok: false, code: 'NO_VALID_NODES', ... }` instead of throwing.
 */
export async function probeSubscriptionUrl(
  env: Env,
  input: ProbeSubscriptionUrlInput,
  options: ProbeSubscriptionUrlOptions = {},
): Promise<ProbeSubscriptionUrlResult> {
  // Per-environment transport override (tests only; never derived from request parameters).
  const overrides = nodeProbeFetchOverrides.get(env);
  const subscriptionUrl = validateSubscriptionUrl(input.subscriptionUrl);
  const userAgent = validateSubscriptionUserAgent(input.userAgent);
  const fetchedAt = new Date((options.now ?? Date.now)()).toISOString();

  let response: Awaited<ReturnType<typeof safeFetchText>>;
  try {
    response = await safeFetchText(subscriptionUrl, {
      headers: {
        ...(userAgent ? { 'user-agent': userAgent } : {}),
        accept: 'text/yaml, text/plain, */*',
      },
      timeoutMs: options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
      maxBytes: options.maxBytes ?? DEFAULT_FETCH_MAX_BYTES,
      fetchImpl: options.fetchImpl ?? overrides?.fetchImpl,
      resolveDns: options.resolveDns ?? overrides?.resolveDns,
    });
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : '拉取节点订阅失败。';
    if (error instanceof AppError) {
      // Policy rejections (for example a hostname that only resolves to a private address)
      // get subscription wording; every other message is scrubbed of the URL and secrets.
      const message =
        error.code === 'VALIDATION_FAILED'
          ? describeSubscriptionUrlRejection(error)
          : sanitizeNodeFetchErrorMessage(rawMessage, subscriptionUrl);
      throw new AppError(error.code, message, error.details);
    }
    throw new AppError('UPSTREAM_FAILED', sanitizeNodeFetchErrorMessage(rawMessage, subscriptionUrl));
  }

  if (!response.ok) {
    throw new AppError(
      'UPSTREAM_FAILED',
      sanitizeNodeFetchErrorMessage(`拉取节点订阅失败（HTTP ${response.status}）。`, subscriptionUrl),
      { httpStatus: response.status },
    );
  }

  if (looksLikeHtmlDocument(response.text)) {
    return {
      ok: false,
      code: 'NO_VALID_NODES',
      nodeCount: 0,
      regions: {},
      sampleNames: [],
      reason: 'html_page',
      message: HTML_PAGE_MESSAGE,
    };
  }

  const parsed = parseNodeSubscription(response.text, { maxEntries: options.maxEntries });
  const previewNodes: NodePreviewItem[] = parsed.nodes.map(toNodePreview);
  const proxyNodes = previewNodes.filter((node) => !node.isInfo);
  if (proxyNodes.length === 0) {
    return {
      ok: false,
      code: 'NO_VALID_NODES',
      nodeCount: 0,
      regions: {},
      sampleNames: [],
      reason: 'no_nodes',
      message: NO_VALID_NODES_MESSAGE,
    };
  }

  return {
    ok: true,
    nodeCount: proxyNodes.length,
    regions: groupPreviewNodesByRegion(proxyNodes),
    sampleNames: proxyNodes.slice(0, PROBE_SAMPLE_NAME_LIMIT).map((node) => node.name),
    format: parsed.report.format,
    fetchedAt,
  };
}
