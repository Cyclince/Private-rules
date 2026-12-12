import { selectGeositeInlineNames } from '../remote-rulesets/remote-inline';
import { selectTemplateRuleOutput } from '../../domain/templates/rule-output';
import { resolveGeoSources } from '../../builtin/geo-sources';
import {
  createRepositories,
  type CustomNodeBindingRow,
  type CustomNodeRow,
  type NodeBindingRow,
} from '../../data/repositories';
import {
  parseNodeSubscription,
  parsedNodeToInlineProxy,
  type NodeParseReport,
  type ParsedNode,
} from '../../domain/nodes';
import { id, slugify } from '../../domain/rules/slug';
import {
  applyOverlay,
  compileTemplate,
  lintTemplate,
  type CompatibilityItem,
  type CompiledConfigResult,
  type CompiledNodeSlotBinding,
  type InlineProxyNode,
  type LintReport,
} from '../../domain/templates';
import { decryptNodeSecret, encryptNodeSecret, maskSubscriptionUrl } from '../../infrastructure/crypto/node-secrets';
import { createLogger } from '../../infrastructure/logging/logger';
import { resolveSessionSecret } from '../../lib/runtime-secrets';
import {
  parsePublicationFile,
  SUPPORTED_TEMPLATE_CLIENTS,
  TEMPLATE_CLIENTS,
  type OutputProfile,
  type TemplateClientId,
} from '../../shared/clients';
import { AppError } from '../../shared/errors';
import type { Publication, PublicationAccess } from '../../shared/schemas/publication';
import type { TemplateBody, TemplateRecord } from '../../shared/schemas/template';
import type { Env } from '../../types';
import { loadEffectiveBuiltinModules } from '../builtin-edits';
import { loadCardLookup } from '../cards';
import { loadCatalogIndexMap } from '../catalog';
import { customNodeAad } from '../custom-nodes';
import { reconcileRuleConversions } from '../../domain/templates/compilers/rule-conversions';
import {
  mergeGeositeInlineReportItems,
  mergeRemoteInlineReportItems,
  prepareRemoteInlineRules,
} from '../remote-rulesets';
import { isRulesetAuthorizedForAccess, now } from '../rulesets';
import { normalizeTemplateSnapshotBody } from '../snapshots';
import {
  buildRulesetCompileInputs,
  collectReferencedSources,
  doesRemoteSourceMatchUrl,
  loadCachedIconPackEntries,
  loadTemplateRulesetContext,
  prepareGeositeInlineRules,
  SUPPORTED_COMPILER_CLIENTS,
} from '../templates';
import {
  bindingAad,
  probeSubscriptionUrl,
  resolvePublicationSlotNodes,
  sanitizeNodeFetchErrorMessage,
  snapshotAad,
  type ProbeSubscriptionUrlResult,
  type ResolveSlotNodesOptions,
  type ResolvedSlotNodesResult,
} from './nodes';
import { validateSubscriptionUrl, validateSubscriptionUserAgent } from './subscription-url';

export {
  NODE_SNAPSHOT_TTL_MS,
  bindingAad,
  clearInFlightNodeFetches,
  fetchNodeSlotNames,
  looksLikeHtmlDocument,
  probeSubscriptionUrl,
  resolvePublicationSlotNodes,
  resolveSlotNodes,
  sanitizeNodeFetchErrorMessage,
  setNodeProbeFetchForTest,
  snapshotAad,
  type NodeProbeFetchOverrides,
  type NodeSlotPreviewResult,
  type ProbeSubscriptionUrlFailure,
  type ProbeSubscriptionUrlInput,
  type ProbeSubscriptionUrlOptions,
  type ProbeSubscriptionUrlResult,
  type ProbeSubscriptionUrlSuccess,
  type ResolveSlotNodesOptions,
  type ResolvedSlotNodesResult,
} from './nodes';

export { validateSubscriptionUrl, validateSubscriptionUserAgent } from './subscription-url';

const publicationLogger = createLogger({ component: 'publications' });

export type NodeBindingUsage = {
  uploadBytes: number | null;
  downloadBytes: number | null;
  totalBytes: number | null;
  expireAt: string | null;
  observedAt: string;
};

export type MaskedNodeBinding = {
  publicationId: string;
  slotId: string;
  maskedUrl: string;
  userAgent?: string;
  bound: true;
  needsRebind: boolean;
  lastFetchedAt?: string;
  lastStatus?: string;
  lastNodeCount?: number;
  /** Latest `subscription-userinfo` observation (traffic / expiry); absent until a fetch reports it. */
  usage?: NodeBindingUsage;
};

/**
 * One slot's custom-node references, mirrored for the admin detail payload.
 * Only stable node ids plus non-secret metadata (name / protocol / enabled)
 * leave the server: the raw share link stays encrypted in
 * `custom_nodes.uri_enc`, so a template body or a binding response can never
 * carry a node URI.
 */
export type PublicationCustomNodeBinding = {
  publicationId: string;
  slotId: string;
  kind: 'custom';
  count: number;
  nodeIds: string[];
  nodes: MaskedCustomNode[];
};

export type MaskedCustomNode = {
  nodeId: string;
  name: string;
  protocol: string;
  enabled: boolean;
  /** Protocol-only placeholder; never the plaintext share link. */
  maskedUri: string;
};

export type PublicationDetail = Publication & {
  templateName: string;
  templateSlug: string;
  templateCurrentVersion: number;
  effectiveVersion: number;
  effectiveOutput: OutputProfile;
  slots: TemplateBody['slots'];
  bindings: MaskedNodeBinding[];
  /** Custom-node references per slot (`kind: 'custom'`), never a share link. */
  customBindings: PublicationCustomNodeBinding[];
  sessionSecretConfigured: boolean;
};

export type ListPublicationsOptions = {
  query?: string;
  templateId?: string;
  cursor?: string;
  limit?: number;
};

export type ListPublicationsResult = {
  publications: PublicationDetail[];
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
  sessionSecretConfigured: boolean;
};

export type CreatePublicationInput = {
  slug: string;
  templateId: string;
  pinnedVersion?: number;
  pinnedSnapshotId?: string;
  clients: TemplateClientId[];
  access: PublicationAccess;
  output?: OutputProfile;
  experimentalFullConfig?: boolean;
  /** Inherit encrypted slot bindings (and cached snapshots) from sibling publications of the same template. */
  inheritSlotBindings?: boolean;
};

export type UpdatePublicationInput = {
  slug?: string;
  templateId?: string;
  pinnedVersion?: number | null;
  pinnedSnapshotId?: string | null;
  clients?: TemplateClientId[];
  access?: PublicationAccess;
  output?: OutputProfile | null;
  experimentalFullConfig?: boolean;
};

/**
 * Plaintext result of `revealNodeSlotBinding`. Returned only by the dedicated
 * reveal endpoint (admin cookie session); never part of list/detail payloads.
 */
export type RevealedNodeBinding = {
  publicationId: string;
  slotId: string;
  subscriptionUrl: string;
  userAgent?: string;
};

export type UpsertNodeBindingInput = {
  subscriptionUrl: string;
  userAgent?: string | null;
  /**
   * Opt-in pre-bind probe (design §14, D-02): when true the subscription URL is
   * fetched and parsed BEFORE it is encrypted and stored. Defaults to false so
   * offline / air-gapped bindings keep working exactly as before.
   */
  verify?: boolean;
};

export type PublicationCacheIdentity = {
  publicationId: string;
  slug: string;
  access: 'public' | 'token';
  tokenHash: string;
  templateId: string;
  templateVersion: number;
  pinnedSnapshotId?: string;
  client: TemplateClientId;
  output: OutputProfile;
  experimentalFullConfig?: boolean;
  bindingsVersion: string;
  depsVersion: string;
  /** Snapshot fingerprint for B-class deliveries (changes when snapshot refreshes or becomes stale). */
  snapshotsVersion?: string;
};

export type ResolvedPublicationDelivery =
  | { status: 'not_found'; message: string }
  | { status: 'unsupported_client'; client: TemplateClientId; message: string }
  | {
      status: 'ready';
      publication: Publication;
      template: TemplateRecord;
      templateVersion: number;
      generatedAt?: string;
      resolvedBody: TemplateBody;
      output: OutputProfile;
      client: TemplateClientId;
      bindingRows: NodeBindingRow[];
      /** Custom-node references of every slot (airport and custom never mix in one slot). */
      customBindingRows: CustomNodeBindingRow[];
      /** Referenced custom nodes that still exist in the library (disabled rows included, missing rows omitted). */
      customNodes: CustomNodeRow[];
      cacheIdentity: PublicationCacheIdentity;
      /** Pre-resolved encrypted node snapshots for B-class deliveries. */
      resolvedSnapshots?: Map<string, ResolvedSlotNodesResult>;
      /** Slot IDs whose resolved snapshot fell back to stale cached data. */
      staleSlotIds?: string[];
      /**
       * Plaintext subscriber token, present only for `token` deliveries. Used to build
       * token-hosted translation URLs; never logged and never part of the cache identity.
       */
      token?: string;
    };

function decodeOffsetCursor(raw?: string): number {
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new AppError('VALIDATION_FAILED', '分页游标无效。');
  }
  return parsed;
}

async function sha256Short(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 20);
}

/**
 * Runs the opt-in pre-bind probe (D-02) and converts every failure into a
 * `VALIDATION_FAILED` (400) so a bad binding is never persisted as "success".
 * Messages are already sanitized (no subscription URL, query secret, or node
 * credentials) by `probeSubscriptionUrl` / `sanitizeNodeFetchErrorMessage`.
 */
async function assertSubscriptionProbeOk(env: Env, subscriptionUrl: string, userAgent: string | null): Promise<void> {
  let probe: ProbeSubscriptionUrlResult;
  try {
    probe = await probeSubscriptionUrl(env, { subscriptionUrl, userAgent });
  } catch (error) {
    const message =
      error instanceof AppError
        ? error.message
        : sanitizeNodeFetchErrorMessage(error instanceof Error ? error.message : '拉取节点订阅失败。', subscriptionUrl);
    throw new AppError('VALIDATION_FAILED', `订阅试拉取失败：${message}`);
  }
  if (!probe.ok) {
    throw new AppError('VALIDATION_FAILED', probe.message);
  }
}

async function maskBindingRow(
  env: Env,
  row: NodeBindingRow,
  usageRow?: {
    uploadBytes: number | null;
    downloadBytes: number | null;
    totalBytes: number | null;
    expireAt: string | null;
    observedAt: string;
  } | null,
): Promise<MaskedNodeBinding> {
  const secret = await resolveSessionSecret(env);
  let maskedUrl = '***';
  let needsRebind = false;

  try {
    const plaintext = await decryptNodeSecret(
      row.subscriptionUrlEnc,
      secret,
      bindingAad(row.publicationId, row.slotId),
    );
    maskedUrl = maskSubscriptionUrl(plaintext);
  } catch {
    needsRebind = true;
  }

  return {
    publicationId: row.publicationId,
    slotId: row.slotId,
    maskedUrl,
    ...(row.userAgent ? { userAgent: row.userAgent } : {}),
    bound: true,
    needsRebind,
    ...(row.lastFetchedAt ? { lastFetchedAt: row.lastFetchedAt } : {}),
    ...(row.lastStatus ? { lastStatus: row.lastStatus } : {}),
    ...(row.lastNodeCount !== null && row.lastNodeCount !== undefined ? { lastNodeCount: row.lastNodeCount } : {}),
    ...(usageRow
      ? {
          usage: {
            uploadBytes: usageRow.uploadBytes,
            downloadBytes: usageRow.downloadBytes,
            totalBytes: usageRow.totalBytes,
            expireAt: usageRow.expireAt,
            observedAt: usageRow.observedAt,
          },
        }
      : {}),
  };
}

async function resolvePinnedSnapshotIdForWrite(
  env: Env,
  templateId: string,
  input: { pinnedSnapshotId?: string | null; pinnedVersion?: number | null },
): Promise<string | null> {
  const repos = createRepositories(env.DB);
  if (input.pinnedSnapshotId !== undefined) {
    if (input.pinnedSnapshotId === null) return null;
    const snap = await repos.snapshots.findById(input.pinnedSnapshotId);
    if (!snap || snap.kind !== 'template' || snap.objectId !== templateId) {
      throw new AppError('VALIDATION_FAILED', '指定的模板快照不存在或不属于当前模板。');
    }
    return snap.id;
  }

  if (input.pinnedVersion !== undefined) {
    if (input.pinnedVersion === null) return null;
    const legacySnapshotId = `tv:${templateId}:${input.pinnedVersion}`;
    const snap = await repos.snapshots.findById(legacySnapshotId);
    if (!snap || snap.kind !== 'template' || snap.objectId !== templateId) {
      throw new AppError('VALIDATION_FAILED', `指定的模板版本 v${input.pinnedVersion} 对应的快照不存在。`);
    }
    return snap.id;
  }

  return null;
}

/**
 * Resolves the exact template body a publication is compiled from: the pinned
 * timestamped snapshot when one is set, the legacy pinned version body when
 * `pinnedVersion` is used, or the live template body otherwise. Pinned lookups fail
 * closed (never fall back to the live template) so a delivery and the hosted-ruleset
 * allowlist always agree on the same body.
 */
export async function loadResolvedBodyForPublication(
  env: Env,
  template: TemplateRecord,
  publication: Pick<Publication, 'pinnedSnapshotId' | 'pinnedVersion'>,
): Promise<{ version: number; generatedAt?: string; resolvedBody: TemplateBody }> {
  const repos = createRepositories(env.DB);
  if (publication.pinnedSnapshotId) {
    const snap = await repos.snapshots.findById(publication.pinnedSnapshotId);
    if (!snap || snap.kind !== 'template' || snap.objectId !== template.id) {
      throw new AppError(
        'INTERNAL',
        `发布固定的模板快照 ${publication.pinnedSnapshotId} 不存在或已失效，拒绝回退到实时模板。`,
        { templateId: template.id, pinnedSnapshotId: publication.pinnedSnapshotId },
      );
    }
    return {
      version: template.currentVersion,
      generatedAt: snap.createdAt,
      resolvedBody: normalizeTemplateSnapshotBody(snap.body, template.slug),
    };
  }

  if (publication.pinnedVersion !== undefined) {
    const versionRow = await repos.templates.findVersion(template.id, publication.pinnedVersion);
    if (!versionRow) {
      throw new AppError('INTERNAL', `发布固定的模板版本 v${publication.pinnedVersion} 不存在，拒绝回退到实时模板。`, {
        templateId: template.id,
        pinnedVersion: publication.pinnedVersion,
      });
    }
    return {
      version: versionRow.version,
      generatedAt: versionRow.createdAt,
      resolvedBody: versionRow.resolvedBody,
    };
  }

  return {
    version: template.currentVersion,
    generatedAt: template.updatedAt,
    resolvedBody: applyOverlay(template.baseBody, template.overlay).resolved,
  };
}

/** Loads the referenced custom nodes and keeps only the ones still in the library. */
async function loadCustomNodeRows(
  findById: (nodeId: string) => Promise<CustomNodeRow | null>,
  nodeIds: readonly string[],
): Promise<CustomNodeRow[]> {
  const unique = [...new Set(nodeIds)];
  if (unique.length === 0) return [];
  const rows = await Promise.all(unique.map((nodeId) => findById(nodeId)));
  return rows.filter((row): row is CustomNodeRow => Boolean(row));
}

/**
 * Groups slot references into the admin-facing shape. Ordering is the persisted
 * `position`, i.e. exactly the order the compiler emits the nodes in.
 */
function groupCustomNodeBindings(
  publicationId: string,
  rows: readonly CustomNodeBindingRow[],
  nodeById: ReadonlyMap<string, CustomNodeRow>,
): PublicationCustomNodeBinding[] {
  const slotOrder: string[] = [];
  const bySlot = new Map<string, CustomNodeBindingRow[]>();
  for (const row of rows) {
    const bucket = bySlot.get(row.slotId);
    if (bucket) {
      bucket.push(row);
    } else {
      bySlot.set(row.slotId, [row]);
      slotOrder.push(row.slotId);
    }
  }
  return slotOrder.map((slotId) => {
    const ordered = [...(bySlot.get(slotId) ?? [])].sort((a, b) => a.position - b.position);
    const nodeIds = ordered.map((row) => row.nodeId);
    const nodes: MaskedCustomNode[] = [];
    for (const nodeId of nodeIds) {
      const node = nodeById.get(nodeId);
      if (!node) continue;
      nodes.push({
        nodeId: node.id,
        name: node.name,
        protocol: node.protocol,
        enabled: node.enabled === 1,
        maskedUri: `${node.protocol}://***`,
      });
    }
    return {
      publicationId,
      slotId,
      kind: 'custom' as const,
      count: nodeIds.length,
      nodeIds,
      nodes,
    };
  });
}

/** Hard upper bound of custom nodes bound to one slot (mirrors the write API). */
export const MAX_CUSTOM_NODES_PER_SLOT = 100;

type ResolvedCustomSlotNodes = {
  slotId: string;
  nodes: ParsedNode[];
  items: CompatibilityItem[];
};

/**
 * Parser-derived report for a custom-node slot. Custom nodes are parsed once at
 * bind time, so there is nothing skipped here: the numbers describe exactly the
 * nodes that made it into the compiled output.
 */
function customNodeParseReport(nodes: readonly ParsedNode[]): NodeParseReport {
  const protocolCounts: Partial<Record<ParsedNode['type'], number>> = {};
  for (const node of nodes) {
    protocolCounts[node.type] = (protocolCounts[node.type] ?? 0) + 1;
  }
  return {
    format: 'uri-list',
    totalEntries: nodes.length,
    parsedCount: nodes.length,
    skippedCount: 0,
    truncated: false,
    truncatedCount: 0,
    protocolCounts,
    unsupportedProtocols: {},
    malformedCount: 0,
    skipped: [],
  };
}

/**
 * Decrypts and parses the custom nodes bound to each slot.
 *
 * The plaintext share link never leaves this function: nothing returned here
 * (or stored in a report item) can carry a node URI. A referenced node that was
 * deleted, disabled, or can no longer be decrypted is skipped with an explicit
 * diagnostic — a custom slot never falls back to the airport subscription of
 * another slot.
 */
async function resolveCustomSlotNodes(
  env: Env,
  rows: readonly CustomNodeBindingRow[],
  nodeById: ReadonlyMap<string, CustomNodeRow>,
  slotNameById: ReadonlyMap<string, string>,
): Promise<Map<string, ResolvedCustomSlotNodes>> {
  const result = new Map<string, ResolvedCustomSlotNodes>();
  if (rows.length === 0) return result;

  const secret = await resolveSessionSecret(env);

  const slotOrder: string[] = [];
  const bySlot = new Map<string, CustomNodeBindingRow[]>();
  for (const row of rows) {
    const bucket = bySlot.get(row.slotId);
    if (bucket) {
      bucket.push(row);
    } else {
      bySlot.set(row.slotId, [row]);
      slotOrder.push(row.slotId);
    }
  }

  for (const slotId of slotOrder) {
    const slotName = slotNameById.get(slotId) ?? slotId;
    const entry: ResolvedCustomSlotNodes = { slotId, nodes: [], items: [] };
    result.set(slotId, entry);

    const ordered = [...(bySlot.get(slotId) ?? [])].sort((a, b) => a.position - b.position);
    for (const row of ordered) {
      const node = nodeById.get(row.nodeId);
      if (!node) {
        entry.items.push({
          code: 'SKIPPED_UNSUPPORTED_NODES',
          severity: 'error',
          message: `节点槽位「${slotName}」引用的自定义节点 ${row.nodeId} 已不存在，已跳过该节点（不会回退到机场订阅）。`,
          location: { slotId },
        });
        continue;
      }
      if (node.enabled !== 1) {
        entry.items.push({
          code: 'SKIPPED_UNSUPPORTED_NODES',
          severity: 'warning',
          message: `自定义节点「${node.name}」已禁用，节点槽位「${slotName}」编译时跳过该节点（不会回退到机场订阅）。`,
          location: { slotId },
        });
        continue;
      }

      let parsedNode: ParsedNode | undefined;
      try {
        const plaintext = await decryptNodeSecret(node.uriEnc, secret, customNodeAad(node.id));
        const parsed = parseNodeSubscription(plaintext);
        parsedNode = parsed.nodes.length === 1 ? parsed.nodes[0] : undefined;
      } catch {
        parsedNode = undefined;
      }
      if (!parsedNode) {
        entry.items.push({
          code: 'SKIPPED_UNSUPPORTED_NODES',
          severity: 'error',
          message: `自定义节点「${node.name}」无法解密或解析，节点槽位「${slotName}」编译时跳过该节点。`,
          location: { slotId },
        });
        continue;
      }
      entry.nodes.push({ ...parsedNode, name: node.name });
    }
  }

  return result;
}

async function buildPublicationDetail(
  env: Env,
  publication: Publication,
  template: TemplateRecord,
): Promise<PublicationDetail> {
  const repos = createRepositories(env.DB);
  const [{ version, resolvedBody }, bindingRows, usageRows, customBindingRows] = await Promise.all([
    loadResolvedBodyForPublication(env, template, publication),
    repos.nodeBindings.listByPublication(publication.id),
    repos.subscriptionUsage.listByPublication(publication.id),
    repos.customNodeBindings.listByPublication(publication.id),
  ]);
  const usageBySlot = new Map(usageRows.map((row) => [row.slotId, row]));
  const bindings = await Promise.all(bindingRows.map((row) => maskBindingRow(env, row, usageBySlot.get(row.slotId))));
  const customNodes = await loadCustomNodeRows(
    (nodeId) => repos.customNodes.findById(nodeId),
    customBindingRows.map((row) => row.nodeId),
  );
  const customBindings = groupCustomNodeBindings(
    publication.id,
    customBindingRows,
    new Map(customNodes.map((node) => [node.id, node])),
  );
  const sessionSecretConfigured = true;

  return {
    ...publication,
    templateName: template.name,
    templateSlug: template.slug,
    templateCurrentVersion: template.currentVersion,
    effectiveVersion: version,
    effectiveOutput: publication.output ?? resolvedBody.output,
    slots: resolvedBody.slots,
    bindings,
    customBindings,
    sessionSecretConfigured,
  };
}

export async function listPublications(
  env: Env,
  options: ListPublicationsOptions = {},
): Promise<ListPublicationsResult> {
  const repos = createRepositories(env.DB);
  const [allPubs, allTemplates] = await Promise.all([repos.publications.listAll(), repos.templates.listAll()]);
  const templateById = new Map(allTemplates.map((tpl) => [tpl.id, tpl]));

  let filtered = allPubs;
  if (options.templateId) {
    filtered = filtered.filter((pub) => pub.templateId === options.templateId);
  }
  const query = options.query?.trim().toLowerCase();
  if (query) {
    filtered = filtered.filter((pub) => {
      const tpl = templateById.get(pub.templateId);
      return (
        pub.id.toLowerCase().includes(query) ||
        pub.slug.toLowerCase().includes(query) ||
        (tpl?.name.toLowerCase().includes(query) ?? false) ||
        (tpl?.slug.toLowerCase().includes(query) ?? false)
      );
    });
  }

  const total = filtered.length;
  const offset = decodeOffsetCursor(options.cursor);
  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 100), 200));
  const slice = filtered.slice(offset, offset + limit);
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < total;

  const details: PublicationDetail[] = [];
  for (const pub of slice) {
    const template = templateById.get(pub.templateId);
    if (!template) continue;
    details.push(await buildPublicationDetail(env, pub, template));
  }

  return {
    publications: details,
    total,
    nextCursor: hasMore ? String(nextOffset) : null,
    hasMore,
    sessionSecretConfigured: true,
  };
}

export async function getPublicationById(env: Env, publicationId: string): Promise<PublicationDetail> {
  const repos = createRepositories(env.DB);
  const publication = await repos.publications.findById(publicationId);
  if (!publication) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');
  const template = await repos.templates.findById(publication.templateId);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '关联模板不存在。');
  return buildPublicationDetail(env, publication, template);
}

export async function createPublication(
  env: Env,
  input: CreatePublicationInput,
): Promise<{ publication: PublicationDetail; lint: LintReport }> {
  const repos = createRepositories(env.DB);
  const template = await repos.templates.findById(input.templateId);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '关联模板不存在。');

  const normalizedSlug = slugify(input.slug).toLowerCase();
  const duplicate = await repos.publications.findBySlug(normalizedSlug);
  if (duplicate) {
    throw new AppError('CONFLICT', `发布标识 ${normalizedSlug} 已存在。`);
  }

  const pinnedSnapshotId =
    input.pinnedSnapshotId !== undefined || input.pinnedVersion !== undefined
      ? await resolvePinnedSnapshotIdForWrite(env, template.id, {
          pinnedSnapshotId: input.pinnedSnapshotId,
          pinnedVersion: input.pinnedVersion,
        })
      : null;

  const pubId = id('pub');
  const timestamp = now();
  const uniqueClients = [...new Set(input.clients)];

  await repos.publications.create({
    id: pubId,
    slug: normalizedSlug,
    templateId: template.id,
    pinnedVersion: null,
    pinnedSnapshotId,
    clients: JSON.stringify(uniqueClients),
    access: input.access,
    output: input.output ?? null,
    experimentalFullConfig: input.experimentalFullConfig ? 1 : 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  if (input.inheritSlotBindings !== false && input.access !== 'public') {
    const { resolvedBody } = await loadResolvedBodyForPublication(env, template, {
      pinnedSnapshotId: pinnedSnapshotId ?? undefined,
    });
    const activeSlotIds = new Set(resolvedBody.slots.map((slot) => slot.id));
    const siblings = (await repos.publications.listAll()).filter(
      (pub) => pub.templateId === template.id && pub.id !== pubId,
    );
    const inheritedBySlot = new Map<string, NodeBindingRow>();
    for (const sibling of siblings) {
      const siblingBindings = await repos.nodeBindings.listByPublication(sibling.id);
      for (const row of siblingBindings) {
        if (!activeSlotIds.has(row.slotId)) continue;
        if (!inheritedBySlot.has(row.slotId)) {
          inheritedBySlot.set(row.slotId, row);
        }
      }
    }

    if (inheritedBySlot.size > 0) {
      const secret = await resolveSessionSecret(env);
      for (const [slotId, sourceRow] of inheritedBySlot.entries()) {
        try {
          const plaintextUrl = await decryptNodeSecret(
            sourceRow.subscriptionUrlEnc,
            secret,
            bindingAad(sourceRow.publicationId, slotId),
          );
          const reEncryptedUrl = await encryptNodeSecret(plaintextUrl, secret, bindingAad(pubId, slotId));
          await repos.nodeBindings.upsert(
            {
              publicationId: pubId,
              slotId,
              subscriptionUrlEnc: reEncryptedUrl,
              userAgent: sourceRow.userAgent ?? null,
            },
            timestamp,
          );
          if (sourceRow.lastFetchedAt || sourceRow.lastStatus || sourceRow.lastNodeCount !== null) {
            await repos.nodeBindings.recordFetchMetadata(pubId, slotId, {
              lastFetchedAt: sourceRow.lastFetchedAt ?? timestamp,
              lastStatus: sourceRow.lastStatus ?? 'ok',
              lastNodeCount: sourceRow.lastNodeCount ?? null,
            });
          }
          const sourceSnapshot = await repos.nodeBindings.findNodeSnapshot(sourceRow.publicationId, slotId);
          if (sourceSnapshot) {
            const plaintextSnap = await decryptNodeSecret(
              sourceSnapshot.nodesEnc,
              secret,
              snapshotAad(sourceRow.publicationId, slotId),
            );
            const reEncryptedSnap = await encryptNodeSecret(plaintextSnap, secret, snapshotAad(pubId, slotId));
            await repos.nodeBindings.upsertNodeSnapshot({
              publicationId: pubId,
              slotId,
              nodesEnc: reEncryptedSnap,
              fetchedAt: sourceSnapshot.fetchedAt,
              expiresAt: sourceSnapshot.expiresAt,
            });
          }
        } catch {
          // Skip unreadable sibling binding (e.g. rotated key requiring rebind)
        }
      }
    }
  }

  const created = await repos.publications.findById(pubId);
  if (!created) throw new AppError('INTERNAL', '创建发布配置失败。');

  const { resolvedBody } = await loadResolvedBodyForPublication(env, template, created);
  const [cards, catalogIndex] = await Promise.all([loadCardLookup(env, resolvedBody), loadCatalogIndexMap(env)]);
  const lint = lintTemplate({ body: resolvedBody, cards, clients: uniqueClients, catalogIndex });

  return {
    publication: await buildPublicationDetail(env, created, template),
    lint,
  };
}

export async function updatePublication(
  env: Env,
  publicationId: string,
  patch: UpdatePublicationInput,
): Promise<{ publication: PublicationDetail; previousSlug: string; lint: LintReport }> {
  const repos = createRepositories(env.DB);
  const existing = await repos.publications.findById(publicationId);
  if (!existing) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');

  const nextTemplateId = patch.templateId ?? existing.templateId;
  const template = await repos.templates.findById(nextTemplateId);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '关联模板不存在。');

  let nextSlug = existing.slug;
  if (patch.slug !== undefined) {
    const candidate = slugify(patch.slug).toLowerCase();
    if (candidate !== existing.slug) {
      const duplicate = await repos.publications.findBySlug(candidate);
      if (duplicate && duplicate.id !== existing.id) {
        throw new AppError('CONFLICT', `发布标识 ${candidate} 已存在。`);
      }
      nextSlug = candidate;
    }
  }

  let nextPinnedSnapshotId: string | null = existing.pinnedSnapshotId ?? null;
  if (patch.pinnedSnapshotId !== undefined || patch.pinnedVersion !== undefined) {
    nextPinnedSnapshotId = await resolvePinnedSnapshotIdForWrite(env, template.id, {
      pinnedSnapshotId: patch.pinnedSnapshotId,
      pinnedVersion: patch.pinnedVersion,
    });
  } else if (nextPinnedSnapshotId !== null && nextTemplateId !== existing.templateId) {
    const snap = await repos.snapshots.findById(nextPinnedSnapshotId);
    if (!snap || snap.kind !== 'template' || snap.objectId !== template.id) {
      throw new AppError('VALIDATION_FAILED', '原固定的模板快照不属于目标模板，请先取消固定或重新选择快照。');
    }
  }

  const nextClients = patch.clients ? [...new Set(patch.clients)] : existing.clients;
  const nextAccess = patch.access ?? existing.access;
  if (nextAccess === 'public') {
    const [existingBindings, existingCustomBindings] = await Promise.all([
      repos.nodeBindings.listByPublication(existing.id),
      repos.customNodeBindings.listByPublication(existing.id),
    ]);
    if (existingBindings.length > 0) {
      throw new AppError(
        'VALIDATION_FAILED',
        '该发布已绑定节点订阅地址，为避免订阅地址明文泄露，访问方式只能为 token 或 disabled；如需公开访问请先移除所有节点绑定。',
      );
    }
    if (existingCustomBindings.length > 0) {
      throw new AppError(
        'VALIDATION_FAILED',
        '该发布已绑定自定义节点，为避免节点服务器信息泄露，访问方式只能为 token 或 disabled；如需公开访问请先移除所有自定义节点绑定。',
      );
    }
  }
  const nextOutput = patch.output === undefined ? (existing.output ?? null) : patch.output;
  const nextExperimentalFullConfig =
    patch.experimentalFullConfig === undefined ? existing.experimentalFullConfig : patch.experimentalFullConfig;
  const timestamp = now();

  const shouldClearLegacyPinnedVersion =
    nextPinnedSnapshotId === null &&
    existing.pinnedVersion !== undefined &&
    (patch.pinnedSnapshotId === null || patch.pinnedVersion === null);

  await repos.publications.update(existing.id, {
    slug: nextSlug,
    templateId: template.id,
    ...(shouldClearLegacyPinnedVersion ? { pinnedVersion: null } : {}),
    pinnedSnapshotId: nextPinnedSnapshotId,
    clients: JSON.stringify(nextClients),
    access: nextAccess,
    output: nextOutput,
    experimentalFullConfig: nextExperimentalFullConfig ? 1 : 0,
    updatedAt: timestamp,
  });

  const updated = await repos.publications.findById(existing.id);
  if (!updated) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');

  const { resolvedBody } = await loadResolvedBodyForPublication(env, template, updated);
  const [cards, catalogIndex] = await Promise.all([loadCardLookup(env, resolvedBody), loadCatalogIndexMap(env)]);
  const lint = lintTemplate({ body: resolvedBody, cards, clients: nextClients, catalogIndex });

  return {
    publication: await buildPublicationDetail(env, updated, template),
    previousSlug: existing.slug,
    lint,
  };
}

export async function deletePublication(env: Env, publicationId: string): Promise<{ deletedId: string; slug: string }> {
  const repos = createRepositories(env.DB);
  const existing = await repos.publications.findById(publicationId);
  if (!existing) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');
  await repos.publications.deleteById(existing.id);
  return { deletedId: existing.id, slug: existing.slug };
}

/**
 * Encrypts and stores a node slot subscription URL using HKDF + AES-256-GCM
 * derived from `SESSION_SECRET` (explicit env var or auto-generated key).
 * Write-only: returns ONLY the masked URL, never plaintext or ciphertext.
 */
export async function upsertNodeSlotBinding(
  env: Env,
  publicationId: string,
  slotId: string,
  input: UpsertNodeBindingInput,
): Promise<{ binding: MaskedNodeBinding; publicationSlug: string }> {
  const repos = createRepositories(env.DB);
  const publication = await repos.publications.findById(publicationId);
  if (!publication) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');

  if (publication.access === 'public') {
    throw new AppError(
      'VALIDATION_FAILED',
      '公开访问（public）的发布禁止绑定节点订阅地址，以免配置文件泄露明文地址；请先将访问方式切换为 token 或 disabled。',
    );
  }

  const secret = await resolveSessionSecret(env);

  const template = await repos.templates.findById(publication.templateId);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '关联模板不存在。');

  const { resolvedBody } = await loadResolvedBodyForPublication(env, template, publication);
  const slotExists = resolvedBody.slots.some((slot) => slot.id === slotId);
  if (!slotExists) {
    throw new AppError('VALIDATION_FAILED', `模板中不存在节点槽位 ${slotId}。`);
  }

  const cleanUrl = validateSubscriptionUrl(input.subscriptionUrl);
  const cleanUserAgent = validateSubscriptionUserAgent(input.userAgent);

  // D-02: opt-in probe. Reject (400, nothing persisted) when the upstream is
  // unreachable, returns a web page, or yields zero proxy nodes.
  if (input.verify) {
    await assertSubscriptionProbeOk(env, cleanUrl, cleanUserAgent);
  }

  const encrypted = await encryptNodeSecret(cleanUrl, secret, bindingAad(publication.id, slotId));
  const timestamp = now();

  await repos.nodeBindings.upsert(
    {
      publicationId: publication.id,
      slotId,
      subscriptionUrlEnc: encrypted,
      userAgent: cleanUserAgent,
    },
    timestamp,
  );

  publicationLogger.info('updated encrypted node slot binding', {
    publicationId: publication.id,
    slotId,
    maskedHost: maskSubscriptionUrl(cleanUrl),
    hasUserAgent: Boolean(cleanUserAgent),
  });

  const savedRow = await repos.nodeBindings.findBySlot(publication.id, slotId);
  if (!savedRow) throw new AppError('INTERNAL', '保存节点槽位绑定失败。');

  return {
    binding: await maskBindingRow(env, savedRow),
    publicationSlug: publication.slug,
  };
}

/** Input of the custom-node binding write (ids only — never a share link). */
export type BindCustomNodesInput = {
  nodeIds: string[];
};

export type CustomNodeSlotBindingResult = {
  publicationId: string;
  publicationSlug: string;
  slotId: string;
  binding: PublicationCustomNodeBinding;
};

/** Trims, drops empties and de-duplicates submitted node ids, keeping the first occurrence order. */
function dedupeCustomNodeIds(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of raw) {
    const nodeId = value.trim();
    if (!nodeId) {
      throw new AppError('VALIDATION_FAILED', '自定义节点 ID 不能为空。');
    }
    if (seen.has(nodeId)) continue;
    seen.add(nodeId);
    result.push(nodeId);
  }
  return result;
}

/**
 * Binds 1–100 (de-duplicated) custom nodes to one fixed template slot.
 *
 * Only stable node ids are persisted: the raw share link stays encrypted in
 * `custom_nodes.uri_enc`, so neither the template body nor the response can carry
 * a node URI. The write owns the slot — the airport binding, node snapshot and
 * traffic cache of the same slot are cleared in the same batch.
 */
export async function bindCustomNodesToSlot(
  env: Env,
  publicationId: string,
  slotId: string,
  input: BindCustomNodesInput,
): Promise<CustomNodeSlotBindingResult> {
  const repos = createRepositories(env.DB);
  const publication = await repos.publications.findById(publicationId);
  if (!publication) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');

  const nodeIds = dedupeCustomNodeIds(input.nodeIds);
  if (nodeIds.length === 0) {
    throw new AppError('VALIDATION_FAILED', '请至少选择一个自定义节点。');
  }
  if (nodeIds.length > MAX_CUSTOM_NODES_PER_SLOT) {
    throw new AppError('VALIDATION_FAILED', `单个节点槽位最多绑定 ${MAX_CUSTOM_NODES_PER_SLOT} 个自定义节点。`);
  }

  if (publication.access === 'public') {
    throw new AppError(
      'VALIDATION_FAILED',
      '公开访问（public）的发布禁止绑定自定义节点，以免配置文件泄露节点服务器信息；请先将访问方式切换为 token 或 disabled。',
    );
  }

  const template = await repos.templates.findById(publication.templateId);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '关联模板不存在。');

  const { resolvedBody } = await loadResolvedBodyForPublication(env, template, publication);
  if (!resolvedBody.slots.some((slot) => slot.id === slotId)) {
    throw new AppError('VALIDATION_FAILED', `模板中不存在节点槽位 ${slotId}。`);
  }

  const nodeRows = await Promise.all(nodeIds.map((nodeId) => repos.customNodes.findById(nodeId)));
  const nodeById = new Map<string, CustomNodeRow>();
  for (const [index, row] of nodeRows.entries()) {
    const nodeId = nodeIds[index];
    if (!row) {
      throw new AppError('VALIDATION_FAILED', `自定义节点 ${nodeId} 不存在。`);
    }
    if (row.enabled !== 1) {
      throw new AppError('VALIDATION_FAILED', `自定义节点「${row.name}」已禁用，无法绑定到发布。`);
    }
    nodeById.set(row.id, row);
  }

  await repos.customNodeBindings.replaceSlot({ publicationId: publication.id, slotId, nodeIds }, now());

  publicationLogger.info('bound custom nodes to node slot', {
    publicationId: publication.id,
    slotId,
    nodeCount: nodeIds.length,
  });

  const savedRows = await repos.customNodeBindings.listByPublication(publication.id);
  const binding = groupCustomNodeBindings(publication.id, savedRows, nodeById).find((entry) => entry.slotId === slotId);
  if (!binding) throw new AppError('INTERNAL', '保存自定义节点绑定失败。');

  return {
    publicationId: publication.id,
    publicationSlug: publication.slug,
    slotId,
    binding,
  };
}

/** Removes every custom-node reference of one slot (and its stale snapshot/caches). */
export async function clearCustomNodesForSlot(
  env: Env,
  publicationId: string,
  slotId: string,
): Promise<{ publicationId: string; publicationSlug: string; slotId: string }> {
  const repos = createRepositories(env.DB);
  const publication = await repos.publications.findById(publicationId);
  if (!publication) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');

  await repos.customNodeBindings.deleteBySlot(publication.id, slotId, now());
  publicationLogger.info('cleared custom node slot binding', {
    publicationId: publication.id,
    slotId,
  });

  return {
    publicationId: publication.id,
    publicationSlug: publication.slug,
    slotId,
  };
}

export async function deleteNodeSlotBinding(
  env: Env,
  publicationId: string,
  slotId: string,
): Promise<{ publicationId: string; publicationSlug: string; slotId: string }> {
  const repos = createRepositories(env.DB);
  const publication = await repos.publications.findById(publicationId);
  if (!publication) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');

  await repos.nodeBindings.deleteBySlot(publication.id, slotId, now());
  publicationLogger.info('deleted node slot binding', {
    publicationId: publication.id,
    slotId,
  });

  return {
    publicationId: publication.id,
    publicationSlug: publication.slug,
    slotId,
  };
}

/**
 * Reveals the plaintext subscription URL of one existing node binding.
 *
 * Deliberately a separate, opt-in entry point: every list / detail response keeps
 * returning only `maskedUrl`, and plaintext never enters logs, audits, or backups.
 * The ciphertext is decrypted with the same HKDF/AES-256-GCM path and the same
 * `bindingAad(publicationId, slotId)` AAD as the write side, so a row written under
 * a different AAD or a rotated `SESSION_SECRET` fails closed: the caller receives
 * the same sanitized "rebind required" outcome as `needsRebind`, never ciphertext,
 * key material, or the AAD itself.
 */
export async function revealNodeSlotBinding(
  env: Env,
  publicationId: string,
  slotId: string,
): Promise<RevealedNodeBinding> {
  const repos = createRepositories(env.DB);
  const publication = await repos.publications.findById(publicationId);
  if (!publication) throw new AppError('PUBLICATION_NOT_FOUND', '发布配置不存在。');

  const template = await repos.templates.findById(publication.templateId);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '关联模板不存在。');

  const { resolvedBody } = await loadResolvedBodyForPublication(env, template, publication);
  if (!resolvedBody.slots.some((slot) => slot.id === slotId)) {
    throw new AppError('VALIDATION_FAILED', `模板中不存在节点槽位 ${slotId}。`);
  }

  const row = await repos.nodeBindings.findBySlot(publication.id, slotId);
  if (!row) throw new AppError('NOT_FOUND', `节点槽位 ${slotId} 尚未绑定订阅地址。`);

  const secret = await resolveSessionSecret(env);
  let plaintext: string;
  try {
    plaintext = await decryptNodeSecret(row.subscriptionUrlEnc, secret, bindingAad(publication.id, slotId));
  } catch {
    publicationLogger.warn('failed to reveal encrypted node slot binding', {
      publicationId: publication.id,
      slotId,
      needsRebind: true,
    });
    throw new AppError('VALIDATION_FAILED', '该订阅地址无法解密（可能更换过 SESSION_SECRET），请重新绑定。', {
      needsRebind: true,
    });
  }

  // The plaintext URL is a credential: log only its mask, never the value.
  publicationLogger.info('revealed encrypted node slot binding', {
    publicationId: publication.id,
    slotId,
    maskedHost: maskSubscriptionUrl(plaintext),
    hasUserAgent: Boolean(row.userAgent),
  });

  return {
    publicationId: publication.id,
    slotId,
    subscriptionUrl: plaintext,
    ...(row.userAgent ? { userAgent: row.userAgent } : {}),
  };
}

/**
 * Resolves publication metadata and constructs the exact cache identity WITHOUT
 * decrypting node secrets or compiling the configuration (fast path for cache
 * hits and ETag/304 responses).
 */
export async function resolvePublicationDelivery(
  env: Env,
  params: {
    slug: string;
    file: string;
    access: 'public' | 'token';
    token?: string;
    baseUrl: string;
    nodeResolveOptions?: ResolveSlotNodesOptions;
  },
): Promise<ResolvedPublicationDelivery> {
  const client = parsePublicationFile(params.file);
  if (!client) {
    return { status: 'not_found', message: '订阅文件不存在。' };
  }
  if (!SUPPORTED_COMPILER_CLIENTS.has(client)) {
    const supportedFiles = SUPPORTED_TEMPLATE_CLIENTS.map((id) => TEMPLATE_CLIENTS[id].fileName).join(' / ');
    return {
      status: 'unsupported_client',
      client,
      message: `客户端 ${TEMPLATE_CLIENTS[client].label}（${params.file}）尚未支持，当前版本仅支持 ${supportedFiles}。`,
    };
  }

  const repos = createRepositories(env.DB);
  const publication = await repos.publications.findBySlug(params.slug.toLowerCase());
  if (!publication || publication.access === 'disabled' || publication.access !== params.access) {
    return { status: 'not_found', message: '发布订阅不存在或未启用。' };
  }
  if (!publication.clients.includes(client)) {
    return { status: 'not_found', message: '该发布未启用此客户端输出。' };
  }

  const template = await repos.templates.findById(publication.templateId);
  if (!template) {
    return { status: 'not_found', message: '关联模板不存在。' };
  }

  const [
    { version: templateVersion, generatedAt, resolvedBody },
    bindingRows,
    customBindingRows,
    customCardTimestamps,
  ] = await Promise.all([
    loadResolvedBodyForPublication(env, template, publication),
    repos.nodeBindings.listByPublication(publication.id),
    repos.customNodeBindings.listByPublication(publication.id),
    repos.cards.listUpdatedTimestamps(),
  ]);
  const cards = await loadCardLookup(env, resolvedBody);

  // Defense-in-depth: never serve a public publication that carries node references of any
  // kind — an airport subscription URL or a custom node share link would leak (design §14).
  if (params.access === 'public' && (bindingRows.length > 0 || customBindingRows.length > 0)) {
    publicationLogger.warn('blocked public publication delivery with node bindings', {
      publicationId: publication.id,
      slug: publication.slug,
      bindingCount: bindingRows.length,
      customBindingCount: customBindingRows.length,
    });
    return { status: 'not_found', message: '发布订阅不存在或未启用。' };
  }

  // Referenced custom nodes are loaded here so their metadata participates in the cache
  // fingerprint (a library edit or disable must invalidate the publication cache).
  const customNodes = await loadCustomNodeRows(
    (nodeId) => repos.customNodes.findById(nodeId),
    customBindingRows.map((row) => row.nodeId),
  );

  const output: OutputProfile = publication.output ?? resolvedBody.output;

  // Bindings fingerprint hashes ciphertext + UA (changes on every write because AES-GCM uses a fresh IV)
  const bindingsMaterial = bindingRows
    .map((row) => `${row.slotId}\0${row.subscriptionUrlEnc}\0${row.userAgent ?? ''}`)
    .join('\n');
  const bindingsVersion = await sha256Short(bindingsMaterial || 'no-bindings');

  // Referenced rulesets + cached GeoSite/remote sources + custom cards timestamps
  const [settings, allBuiltinEdits, catalogIndex, { modules: effectiveModules }] = await Promise.all([
    repos.settings.getAll(),
    repos.builtinEdits.listAll(),
    loadCatalogIndexMap(env),
    loadEffectiveBuiltinModules(env),
  ]);
  const ruleOutputBody = selectTemplateRuleOutput(resolvedBody, client).body;
  const referencedSources = collectReferencedSources(ruleOutputBody, cards, catalogIndex, {
    client,
    moduleRegistry: effectiveModules,
  });
  const rulesetStampParts: string[] = [];
  for (const ruleSetId of referencedSources.rulesetIds) {
    const row = (await repos.rulesets.findById(ruleSetId)) ?? (await repos.rulesets.findBySlug(ruleSetId));
    rulesetStampParts.push(
      row
        ? `${ruleSetId}:${row.updatedAt}:${row.enabled}:${row.publicLinksEnabled}:${row.tokenLinksEnabled}:${row.slug}:${isRulesetAuthorizedForAccess(row, params.access) ? 'ok' : 'denied'}`
        : `${ruleSetId}:missing`,
    );
  }
  const sourceStampParts: string[] = [];
  if (referencedSources.geositeNames.length > 0 || referencedSources.remoteUrls.length > 0) {
    const [allRulesets, allSources] = await Promise.all([repos.rulesets.listAll(), repos.sources.listAll()]);
    const catById = new Map(allRulesets.map((r) => [r.id, r]));
    const geoSet = new Set(referencedSources.geositeNames);
    const mirrorUrl = settings.githubMirrorUrl || '';
    for (const s of allSources) {
      const geoMatch = s.sourceType === 'geosite' && s.geositeName && geoSet.has(s.geositeName.trim().toLowerCase());
      const urlMatch =
        s.sourceType === 'url' &&
        referencedSources.remoteUrls.some((remoteUrl) => doesRemoteSourceMatchUrl(s, remoteUrl, mirrorUrl));
      if (!geoMatch && !urlMatch) continue;
      const cat = catById.get(s.categoryId);
      sourceStampParts.push(
        `src:${s.id}:${s.enabled}:${s.url.trim()}:${s.lastSyncedAt ?? ''}:${s.lastStatus}:${s.lastCount}:${cat ? `${cat.updatedAt}:${cat.enabled}:${cat.publicLinksEnabled}:${cat.tokenLinksEnabled}:${cat.slug}:${isRulesetAuthorizedForAccess(cat, params.access) ? 'ok' : 'denied'}` : 'missing'}`,
      );
    }
    for (const geoName of referencedSources.geositeNames) {
      const fallback = allRulesets.find((r) => r.slug.toLowerCase() === `geosite-${geoName}`);
      if (fallback) {
        sourceStampParts.push(
          `geosite-cat:${fallback.id}:${fallback.updatedAt}:${fallback.enabled}:${fallback.publicLinksEnabled}:${fallback.tokenLinksEnabled}:${fallback.slug}:${isRulesetAuthorizedForAccess(fallback, params.access) ? 'ok' : 'denied'}`,
        );
      }
    }
  }
  const cardStampMap = new Map(customCardTimestamps.map((c) => [c.id, c.updatedAt]));
  const usedCardStamps = resolvedBody.cards
    .filter((ref) => ref.enabled && cardStampMap.has(ref.cardId))
    .map((ref) => `${ref.cardId}:${cardStampMap.get(ref.cardId)}`);

  // Custom node references: slot + position (output order) + library metadata. A URI is never
  // part of the fingerprint material, only the stable node id and its cache-relevant stamps.
  const customNodeById = new Map(customNodes.map((node) => [node.id, node]));
  const customNodeStampParts = customBindingRows.map((row) => {
    const node = customNodeById.get(row.nodeId);
    return node
      ? `cnode:${row.slotId}:${row.position}:${node.id}:${node.enabled}:${node.updatedAt}`
      : `cnode:${row.slotId}:${row.position}:${row.nodeId}:missing`;
  });

  const builtinEditStamps = allBuiltinEdits.map((e) => `${e.kind}:${e.key}:${e.updatedAt}`);
  const depsMaterial = [
    params.baseUrl,
    publication.updatedAt ?? '',
    generatedAt ?? template.updatedAt ?? '',
    settings.githubMirrorUrl ?? '',
    settings.customIconPackUrls.join(','),
    settings.iconPackLastUpdatedAt ?? '',
    ...builtinEditStamps,
    ...usedCardStamps,
    ...rulesetStampParts,
    ...sourceStampParts,
    ...customNodeStampParts,
  ].join('|');
  const depsVersion = await sha256Short(depsMaterial);
  const tokenHash = params.access === 'token' && params.token ? await sha256Short(params.token) : 'public';

  let resolvedSnapshots: Map<string, ResolvedSlotNodesResult> | undefined;
  let staleSlotIds: string[] | undefined;
  let snapshotsVersion: string | undefined;

  if (TEMPLATE_CLIENTS[client].nodeAccess === 'B' && bindingRows.length > 0) {
    resolvedSnapshots = await resolvePublicationSlotNodes(env, publication.id, params.nodeResolveOptions);
    const staleIds: string[] = [];
    const snapMaterial: string[] = [];
    for (const row of bindingRows) {
      const snap = resolvedSnapshots.get(row.slotId);
      if (snap) {
        if (snap.stale) staleIds.push(row.slotId);
        snapMaterial.push(`${row.slotId}\0${snap.fetchedAt}\0${snap.stale ? 'stale' : 'fresh'}\0${snap.nodes.length}`);
      }
    }
    staleSlotIds = staleIds;
    snapshotsVersion = await sha256Short(snapMaterial.join('\n') || 'no-snapshots');
  }

  return {
    status: 'ready',
    publication,
    template,
    templateVersion,
    ...(generatedAt ? { generatedAt } : {}),
    resolvedBody,
    output,
    client,
    bindingRows,
    customBindingRows,
    customNodes,
    ...(resolvedSnapshots ? { resolvedSnapshots } : {}),
    ...(staleSlotIds ? { staleSlotIds } : {}),
    ...(params.access === 'token' && params.token ? { token: params.token } : {}),
    cacheIdentity: {
      publicationId: publication.id,
      slug: publication.slug,
      access: params.access,
      tokenHash,
      templateId: template.id,
      templateVersion,
      ...(publication.pinnedSnapshotId ? { pinnedSnapshotId: publication.pinnedSnapshotId } : {}),
      client,
      output,
      experimentalFullConfig: publication.experimentalFullConfig,
      bindingsVersion,
      depsVersion,
      ...(snapshotsVersion ? { snapshotsVersion } : {}),
    },
  };
}

/**
 * Compiles a ready publication delivery on cache miss:
 * - A-class clients: decrypts bound subscription URLs in-memory only (never logged).
 * - B-class clients (e.g. sing-box): uses encrypted parsed node snapshots from `nodes.ts`
 *   and passes stale/parse metadata into the compiler compatibility report.
 */
export async function compilePublicationDelivery(
  env: Env,
  delivery: Extract<ResolvedPublicationDelivery, { status: 'ready' }>,
  baseUrl: string,
  nodeResolveOptions?: ResolveSlotNodesOptions,
  includeManualRuleReferences = false,
): Promise<CompiledConfigResult> {
  const slotBindings = new Map<string, CompiledNodeSlotBinding>();

  if (delivery.bindingRows.length > 0) {
    if (TEMPLATE_CLIENTS[delivery.client].nodeAccess === 'B') {
      const snapshots =
        delivery.resolvedSnapshots ??
        (await resolvePublicationSlotNodes(env, delivery.publication.id, nodeResolveOptions));
      for (const row of delivery.bindingRows) {
        const snap = snapshots.get(row.slotId);
        if (!snap) continue;
        slotBindings.set(row.slotId, {
          kind: 'snapshot',
          nodes: snap.nodes,
          report: snap.report,
          stale: snap.stale,
          staleReason: snap.staleReason,
          fetchedAt: snap.fetchedAt,
          expiresAt: snap.expiresAt,
        });
      }
    } else if (TEMPLATE_CLIENTS[delivery.client].nodeAccess === 'A') {
      const secret = await resolveSessionSecret(env);
      for (const row of delivery.bindingRows) {
        const decryptedUrl = await decryptNodeSecret(
          row.subscriptionUrlEnc,
          secret,
          bindingAad(row.publicationId, row.slotId),
        );
        slotBindings.set(row.slotId, {
          kind: 'http',
          url: decryptedUrl,
          ...(row.userAgent ? { userAgent: row.userAgent } : {}),
        });
      }
    }
  }

  // Custom node slots. The repository keeps a slot single-kind, so the loop above never produced a
  // binding for these slot ids. A-class clients serialize the decrypted nodes as inline proxies,
  // B-class reuses the parsed-node snapshot delivery, C-class has no usable node serializer yet and
  // must therefore report an explicit diagnostic instead of an empty (but "successful") slot.
  const customItems: CompatibilityItem[] = [];
  const customSlotNameById = new Map(delivery.resolvedBody.slots.map((slot) => [slot.id, slot.name]));
  const customSlots = await resolveCustomSlotNodes(
    env,
    delivery.customBindingRows,
    new Map(delivery.customNodes.map((node) => [node.id, node])),
    customSlotNameById,
  );
  if (customSlots.size > 0) {
    const nodeAccess = TEMPLATE_CLIENTS[delivery.client].nodeAccess;
    for (const [slotId, entry] of customSlots) {
      const slotName = customSlotNameById.get(slotId) ?? slotId;
      customItems.push(...entry.items);
      if (entry.nodes.length === 0) continue;

      if (nodeAccess === 'B') {
        slotBindings.set(slotId, {
          kind: 'snapshot',
          nodes: entry.nodes,
          report: customNodeParseReport(entry.nodes),
        });
        continue;
      }

      if (nodeAccess === 'A') {
        const proxies: InlineProxyNode[] = [];
        for (const node of entry.nodes) {
          const conversion = parsedNodeToInlineProxy(node, node.name);
          if (conversion.ok) {
            proxies.push(conversion.proxy as InlineProxyNode);
          } else {
            customItems.push({
              code: 'UNSUPPORTED_CLIENT_FEATURE',
              severity: 'error',
              message: conversion.reason,
              location: { slotId },
            });
          }
        }
        if (proxies.length > 0) slotBindings.set(slotId, { kind: 'inline', proxies });
        continue;
      }

      customItems.push({
        code: 'UNSUPPORTED_CLIENT_FEATURE',
        severity: 'error',
        message: `客户端 ${TEMPLATE_CLIENTS[delivery.client].label} 暂不支持输出自定义节点（节点槽位「${slotName}」），本次未生成该槽位的任何节点配置；请改用 mihomo、Stash、Surge 或 sing-box 输出。`,
        location: { slotId },
      });
    }
  }

  const selected = selectTemplateRuleOutput(delivery.resolvedBody, delivery.client);
  const [cards, catalogIndex, iconPack, settings, { modules: effectiveModules }] = await Promise.all([
    loadCardLookup(env, selected.body),
    loadCatalogIndexMap(env),
    loadCachedIconPackEntries(env),
    createRepositories(env.DB).settings.getAll(),
    loadEffectiveBuiltinModules(env),
  ]);
  const rulesetCtx = await loadTemplateRulesetContext(env, selected.body, cards, {
    access: delivery.cacheIdentity.access,
    catalogIndex,
    client: delivery.client,
    moduleRegistry: effectiveModules,
  });
  // Identical prep path as the admin preview, so a publication never depends on a manual
  // "规则" page sync to produce the inline GeoSite body for local-first clients.
  const geositeDiagnostics = await prepareGeositeInlineRules(env, rulesetCtx, {
    client: delivery.client,
    ...(selected.profile === 'url-rulesets'
      ? {
          requiredNames: selectGeositeInlineNames({
            body: selected.body,
            client: delivery.client,
            cards,
            catalogIndex,
            moduleRegistry: effectiveModules,
          }),
        }
      : {}),
    githubMirrorUrl: settings.githubMirrorUrl || '',
  });
  // A publication must never depend on a manual "规则" page sync to inline a remote ruleset that the
  // planner ordered before the local rules (Loon / Quantumult X local-first priority).
  const remoteDiagnostics = await prepareRemoteInlineRules(env, rulesetCtx, {
    client: delivery.client,
    body: selected.body,
    cards,
    catalogIndex,
    rulesetBehaviors: rulesetCtx.rulesetBehaviors,
    rulesetSlugs: rulesetCtx.rulesetSlugs,
    baseUrl,
    access: delivery.cacheIdentity.access,
    ...(delivery.token ? { token: delivery.token } : {}),
    moduleRegistry: effectiveModules,
    githubMirrorUrl: settings.githubMirrorUrl || '',
  });

  const compiled = compileTemplate(delivery.client, {
    body: selected.body,
    includeManualRuleReferences,
    cards,
    templateName: delivery.template.name,
    generatedAt: delivery.generatedAt ?? delivery.template.updatedAt,
    output: delivery.output,
    catalogIndex,
    ...buildRulesetCompileInputs(rulesetCtx),
    baseUrl,
    access: delivery.cacheIdentity.access,
    ...(delivery.token ? { token: delivery.token } : {}),
    slotBindings,
    iconPack,
    githubMirrorUrl: settings.githubMirrorUrl || undefined,
    geoSources: resolveGeoSources(settings),
    experimentalFullConfig: delivery.publication.experimentalFullConfig,
    moduleRegistry: effectiveModules,
  });
  compiled.report.items.push(...selected.items);
  if (customItems.length > 0) compiled.report.items.push(...customItems);
  mergeGeositeInlineReportItems(compiled.report.items, geositeDiagnostics);
  mergeRemoteInlineReportItems(compiled.report.items, remoteDiagnostics);
  reconcileRuleConversions(compiled.report);
  return compiled;
}
