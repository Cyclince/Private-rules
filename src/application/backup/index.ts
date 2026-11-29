import { asc } from 'drizzle-orm';
import { getRegisteredBuiltinPoolByKey, isBuiltinPoolRef, parseBuiltinPoolRef } from '../../builtin';
import { computeBuiltinFingerprint, parseSavedBuiltinBaseBody, tryGetRawBuiltinObject } from '../builtin-edits';
import {
  createRepositories,
  resolveSettingsPatch,
  serializeRuleOptions,
  serializeSettingsEntries,
} from '../../data/repositories';
import { appCards, builtinEdits, nodePools, publications, templates } from '../../data/schema';
import { applyBuiltinEditOps } from '../../domain/builtin-edits';
import { id, slugify } from '../../domain/rules/slug';
import { diffSnapshotObjects, encodeStructuredSummary } from '../../domain/snapshots';
import { applyOverlay } from '../../domain/templates/overlay';
import { resolvePoolsFromRefs, serializeTemplateBodyForStorage } from '../../domain/templates/pools';
import { AppError } from '../../shared/errors';
import {
  BACKUP_FORMAT_VERSION,
  backupSchema,
  describeIssues,
  type Backup,
  type BackupBuiltinEdit,
  type BackupCard,
  type BackupNodePool,
  type BackupPublication,
  type BackupSnapshot,
  type BackupTemplate,
} from '../../shared/schemas/backup';
import {
  BUILTIN_EDIT_KINDS,
  builtinEditOpSchema,
  type BuiltinEditKind,
  type BuiltinEditOp,
} from '../../shared/schemas/builtin-edit';
import { nodePoolBodySchema, type NodePoolRecord } from '../../shared/schemas/pool';
import {
  templateBodySchema,
  templateOverlaySchema,
  type NodePool,
  type TemplateOverlayOp,
} from '../../shared/schemas/template';
import type { TemplateClientId } from '../../shared/clients';
import type { Env } from '../../types';
import type { BackupRuleCategory, BackupRuleSource, RulesData } from '../../types/domain-rules';
import { getRulesData, getRulesOverview, normalizeUserAgent, now, sourceNameFromUrl } from '../rulesets';
import {
  buildCarriedSlotBindingStatements,
  collectSurvivingPublicationIds,
  loadPublicationSlotOwnedRows,
} from './slot-bindings';

export class BackupValidationError extends AppError {
  constructor(readonly problems: string[]) {
    super('BACKUP_INVALID', `备份 JSON 格式不正确：${problems.slice(0, 5).join('；')}`, { problems });
  }
}

export type ExportedBackup = {
  version: typeof BACKUP_FORMAT_VERSION;
  settings: RulesData['settings'];
  categories: BackupRuleCategory[];
  cards: BackupCard[];
  templates: BackupTemplate[];
  publications: BackupPublication[];
  nodePools: BackupNodePool[];
  builtinEdits: BackupBuiltinEdit[];
  snapshots?: BackupSnapshot[];
  updatedAt: string;
};

export type ExportBackupOptions = {
  includeSnapshots?: boolean;
};

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseJsonUnknown(raw: string, fallback: unknown = {}): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return fallback;
  }
}

function parseOverlayArray(raw: string): TemplateOverlayOp[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const result = templateOverlaySchema.safeParse(parsed);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}

function parseClientsArray(raw: string): TemplateClientId[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as TemplateClientId[]) : [];
  } catch {
    return [];
  }
}

/**
 * Exports a version-2 backup containing settings, rule sets (manual rules with
 * options + source definitions), app cards, current templates, publications,
 * node pools, builtin edits, and optionally snapshots when `includeSnapshots`
 * is true (never `node_bindings` or `node_snapshots`).
 */
export async function getBackupData(env: Env, options: ExportBackupOptions = {}): Promise<ExportedBackup> {
  const includeSnapshots = Boolean(options.includeSnapshots);
  const repos = createRepositories(env.DB);
  const [data, cardRows, templateRows, publicationRows, poolRows, editRows] = await Promise.all([
    getRulesData(env),
    repos.db.select().from(appCards).orderBy(asc(appCards.createdAt)),
    repos.db.select().from(templates).orderBy(asc(templates.createdAt)),
    repos.db.select().from(publications).orderBy(asc(publications.createdAt)),
    repos.db.select().from(nodePools).orderBy(asc(nodePools.createdAt)),
    repos.db.select().from(builtinEdits).orderBy(asc(builtinEdits.kind), asc(builtinEdits.key)),
  ]);

  const referencedSnapshotIds = [
    ...new Set(
      publicationRows.map((row) => row.pinnedSnapshotId).filter((snapId): snapId is string => Boolean(snapId)),
    ),
  ];
  const snapshotRows = includeSnapshots
    ? await repos.snapshots.listAll()
    : referencedSnapshotIds.length > 0
      ? (await repos.snapshots.findByIds(referencedSnapshotIds)).filter((row) => row.kind === 'template')
      : undefined;

  const categories: BackupRuleCategory[] = data.categories.map((category) => {
    const {
      lastSyncedAt: _categoryLastSyncedAt,
      syncIntervalMinutes: _syncIntervalMinutes,
      sources,
      rules,
      ...categoryBackup
    } = category;
    return {
      ...categoryBackup,
      rules: rules.filter((rule) => !rule.sourceId),
      sources: sources?.map((source): BackupRuleSource => {
        const common = {
          sourceType: source.sourceType ?? 'url',
          enabled: source.enabled,
          syncIntervalMinutes: source.syncIntervalMinutes,
          ...(source.coverageDedup === false ? { coverageDedup: false } : {}),
        };
        if (common.sourceType === 'geosite') return { ...common, geositeName: source.geositeName };
        if (common.sourceType === 'geoip') return { ...common, geoipName: source.geoipName };
        return {
          ...common,
          url: source.url,
          userAgent: source.userAgent,
          ruleOptimization: source.ruleOptimization ?? 'none',
        };
      }),
    };
  });

  const cards: BackupCard[] = cardRows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    icon: row.icon ?? undefined,
    category: row.category as BackupCard['category'],
    body: parseJsonObject(row.body),
    origin: row.origin as BackupCard['origin'],
    forkedFrom: row.forkedFrom ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));

  const exportedTemplates: BackupTemplate[] = templateRows.map((row) => {
    const baseBody = parseJsonObject(row.baseBody);
    const output = baseBody.output === 'minimal' ? 'minimal' : baseBody.output === 'full' ? 'full' : undefined;
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description || undefined,
      baseKind: row.baseKind as BackupTemplate['baseKind'],
      baseSourceUrl: row.baseSourceUrl ?? undefined,
      baseBody,
      overlay: parseOverlayArray(row.overlay),
      output,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });

  const exportedPublications: BackupPublication[] = publicationRows.map((row) => ({
    id: row.id,
    slug: row.slug,
    templateId: row.templateId,
    pinnedVersion: row.pinnedVersion ?? undefined,
    ...(row.pinnedSnapshotId ? { pinnedSnapshotId: row.pinnedSnapshotId } : {}),
    clients: parseClientsArray(row.clients),
    access: row.access as BackupPublication['access'],
    output: row.output === 'full' || row.output === 'minimal' ? row.output : undefined,
    ...(row.experimentalFullConfig ? { experimentalFullConfig: true } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));

  const exportedNodePools: BackupNodePool[] = poolRows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    icon: row.icon ?? null,
    body: parseJsonObject(row.body),
    origin: 'user',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));

  const exportedBuiltinEdits: BackupBuiltinEdit[] = editRows.map((row) => {
    const parsedOps = parseJsonUnknown(row.ops, []);
    return {
      kind: row.kind as BackupBuiltinEdit['kind'],
      key: row.key,
      ops: Array.isArray(parsedOps) ? parsedOps : [],
      baseFingerprint: row.baseFingerprint,
      baseBody: parseJsonUnknown(row.baseBody, {}),
      updatedAt: row.updatedAt,
    };
  });

  const exportedSnapshots: BackupSnapshot[] | undefined = snapshotRows?.map((row) => ({
    id: row.id,
    kind: row.kind,
    objectId: row.objectId,
    createdAt: row.createdAt,
    reason: row.reason,
    summary: row.summary,
    body: row.body,
    pinned: row.pinned,
  }));

  return {
    version: BACKUP_FORMAT_VERSION,
    settings: data.settings,
    categories,
    cards,
    templates: exportedTemplates,
    publications: exportedPublications,
    nodePools: exportedNodePools,
    builtinEdits: exportedBuiltinEdits,
    ...(exportedSnapshots !== undefined ? { snapshots: exportedSnapshots } : {}),
    updatedAt: data.updatedAt,
  };
}

export type BackupValidationSummary = {
  valid: true;
  version: 1 | 2;
  categories: number;
  rules: number;
  sources: number;
  cards?: number;
  templates?: number;
  publications?: number;
  nodePools?: number;
  builtinEdits?: number;
  snapshots?: number;
  preservesExistingTemplatesAndCards: boolean;
};

export function validateBackupPayload(input: unknown): { parsed: Backup; summary: BackupValidationSummary } {
  const parsed = backupSchema.safeParse(input);
  if (!parsed.success) throw new BackupValidationError(describeIssues(parsed.error));
  const data = parsed.data;
  const rulesCount = data.categories.reduce((sum, category) => sum + category.rules.length, 0);
  const sourcesCount = data.categories.reduce((sum, category) => sum + category.sources.length, 0);
  const preservesExistingTemplatesAndCards =
    data.cards === undefined && data.templates === undefined && data.publications === undefined;

  return {
    parsed: data,
    summary: {
      valid: true,
      version: data.version ?? 1,
      categories: data.categories.length,
      rules: rulesCount,
      sources: sourcesCount,
      ...(data.cards !== undefined ? { cards: data.cards.length } : {}),
      ...(data.templates !== undefined ? { templates: data.templates.length } : {}),
      ...(data.publications !== undefined ? { publications: data.publications.length } : {}),
      ...(data.nodePools !== undefined ? { nodePools: data.nodePools.length } : {}),
      ...(data.builtinEdits !== undefined ? { builtinEdits: data.builtinEdits.length } : {}),
      ...(data.snapshots !== undefined ? { snapshots: data.snapshots.length } : {}),
      preservesExistingTemplatesAndCards,
    },
  };
}

export type ImportBackupOptions = {
  preserveSettingsBackupSnapshots?: boolean;
  beforeRestoreSummary?: string;
};

type PreparedNodePoolForImport = {
  id: string;
  slug: string;
  name: string;
  icon: string | null;
  bodyJson: string;
  origin: 'user';
  createdAt: string;
  updatedAt: string;
  record: NodePoolRecord;
};

type PreparedTemplateForImport = {
  templateId: string;
  slug: string;
  name: string;
  description: string;
  baseKind: BackupTemplate['baseKind'];
  baseSourceUrl: string | null;
  storedBaseBodyJson: string;
  storedResolvedBodyJson: string;
  parsedResolvedBody: unknown;
  overlayJson: string;
  createdAt: string;
  updatedAt: string;
};

type PreparedSnapshotForImport = {
  id: string;
  kind: BackupSnapshot['kind'];
  objectId: string;
  createdAt: string;
  reason: BackupSnapshot['reason'];
  summary: string;
  bodyJson: string;
  parsedBody: unknown;
  pinned: 0 | 1;
};

/**
 * Restores a backup atomically in a single DB batch (zero pollution on
 * validation or constraint error) and returns overview + the created
 * `before-restore-backup` snapshot ID.
 */
export async function importBackupWithMetadata(
  env: Env,
  input: unknown,
  options: ImportBackupOptions = {},
): Promise<{ overview: RulesData; beforeRestoreSnapshotId: string }> {
  const { parsed: data, summary } = validateBackupPayload(input);
  const timestamp = now();
  const repos = createRepositories(env.DB);
  const [preImportRawBackup, existingTemplates, existingPublications, existingNodePools, existingSlotOwnedRows] =
    await Promise.all([
      getBackupData(env, { includeSnapshots: false }),
      repos.templates.listAll(),
      repos.publications.listAll(),
      repos.nodePools.listAll(),
      // Only needed when publications are replaced: their bindings are never exported,
      // so they must be carried over explicitly (see `./slot-bindings`).
      data.publications !== undefined ? loadPublicationSlotOwnedRows(env.DB) : Promise.resolve(undefined),
    ]);
  const preImportBackup: ExportedBackup = {
    ...preImportRawBackup,
    ...(preImportRawBackup.snapshots
      ? { snapshots: preImportRawBackup.snapshots.filter((snap) => snap.kind === 'template') }
      : {}),
  };
  const settings = resolveSettingsPatch(await repos.settings.getAll(), data.settings);

  // 1. Precompute imported nodePools, templates & snapshots so ALL references
  //    (poolRefs + publication pins) are validated atomically BEFORE any DB write.
  const willReplaceNodePools = data.nodePools !== undefined || !summary.preservesExistingTemplatesAndCards;
  const preparedNodePools: PreparedNodePoolForImport[] = [];
  const postImportNodePoolById = new Map<string, NodePoolRecord>();

  if (willReplaceNodePools) {
    for (const pool of data.nodePools ?? []) {
      const poolId = pool.id || id('pool');
      const createdAt = pool.createdAt ?? timestamp;
      const updatedAt = pool.updatedAt ?? timestamp;
      const parsedPoolBody = nodePoolBodySchema.safeParse(pool.body);
      const record: NodePoolRecord = parsedPoolBody.success
        ? {
            id: poolId,
            slug: pool.slug,
            name: pool.name,
            ...(pool.icon ? { icon: pool.icon } : {}),
            ...parsedPoolBody.data,
            origin: 'user',
            createdAt,
            updatedAt,
          }
        : {
            id: poolId,
            slug: pool.slug,
            name: pool.name,
            ...(pool.icon ? { icon: pool.icon } : {}),
            sources: 'all',
            kind: 'all',
            type: 'url-test',
            hidden: true,
            origin: 'user',
            createdAt,
            updatedAt,
          };
      preparedNodePools.push({
        id: poolId,
        slug: pool.slug,
        name: pool.name,
        icon: pool.icon ?? null,
        bodyJson: JSON.stringify(pool.body),
        origin: 'user',
        createdAt,
        updatedAt,
        record,
      });
      postImportNodePoolById.set(poolId, record);
    }
  } else {
    for (const pool of existingNodePools) {
      postImportNodePoolById.set(pool.id, pool);
    }
  }

  const builtinEditProblems: string[] = [];
  const effectiveImportedBuiltinPools = new Map<string, NodePool>();
  const supportedBuiltinKinds = new Set<string>(BUILTIN_EDIT_KINDS);
  if (data.builtinEdits !== undefined) {
    for (const edit of data.builtinEdits) {
      if (!supportedBuiltinKinds.has(edit.kind)) {
        builtinEditProblems.push(`内置改动 ${edit.kind}:${edit.key} 暂不支持导入`);
        continue;
      }
      const kind = edit.kind as BuiltinEditKind;
      const currentBase = tryGetRawBuiltinObject(kind, edit.key);
      if (!currentBase) {
        builtinEditProblems.push(`内置改动引用了不存在的内置对象 ${edit.kind}:${edit.key}`);
        continue;
      }
      const parsedOps: BuiltinEditOp[] = [];
      let opsSchemaOk = true;
      for (let i = 0; i < edit.ops.length; i += 1) {
        const opCheck = builtinEditOpSchema.safeParse(edit.ops[i]);
        if (!opCheck.success) {
          builtinEditProblems.push(`内置改动 ${edit.kind}:${edit.key} 的第 ${i + 1} 条操作格式无效`);
          opsSchemaOk = false;
          break;
        }
        parsedOps.push(opCheck.data);
      }
      if (!opsSchemaOk) continue;

      const currentFingerprint = await computeBuiltinFingerprint(currentBase);
      const savedBase =
        edit.baseFingerprint !== currentFingerprint ? parseSavedBuiltinBaseBody(kind, edit.baseBody) : undefined;
      const baseForValidation = savedBase ?? currentBase;
      const applied = applyBuiltinEditOps(kind, baseForValidation, parsedOps);
      if (!applied.ok) {
        builtinEditProblems.push(
          `内置改动 ${edit.kind}:${edit.key} 无法应用：${applied.errors[0]?.message ?? '操作无效'}`,
        );
        continue;
      }
      if (kind === 'pool') {
        effectiveImportedBuiltinPools.set(edit.key, applied.resolved as NodePool);
      }
    }
  } else if (summary.preservesExistingTemplatesAndCards) {
    const existingEdits = await repos.builtinEdits.listByKind('pool');
    for (const edit of existingEdits) {
      const currentBase = getRegisteredBuiltinPoolByKey(edit.key);
      if (!currentBase) continue;
      const currentFingerprint = await computeBuiltinFingerprint(currentBase);
      const savedBase =
        edit.ops.length > 0 && edit.baseFingerprint !== currentFingerprint
          ? parseSavedBuiltinBaseBody<NodePool>('pool', edit.baseBody)
          : undefined;
      const activeBase = savedBase ?? currentBase;
      const applied = applyBuiltinEditOps('pool', activeBase, edit.ops);
      effectiveImportedBuiltinPools.set(edit.key, applied.ok ? applied.resolved : activeBase);
    }
  }

  const lookupEffectiveBuiltinPool = (key: string): NodePool | undefined =>
    effectiveImportedBuiltinPools.get(key) ?? getRegisteredBuiltinPoolByKey(key);

  const poolRefProblems: string[] = [];
  const preparedTemplates: PreparedTemplateForImport[] = [];
  const preparedTemplateById = new Map<string, PreparedTemplateForImport>();

  if (data.templates !== undefined) {
    for (const template of data.templates) {
      const templateId = template.id || id('tpl');
      const createdAt = template.createdAt ?? timestamp;
      const updatedAt = template.updatedAt ?? timestamp;
      const baseBody =
        template.output && !('output' in template.baseBody)
          ? { ...template.baseBody, output: template.output }
          : template.baseBody;
      const parsedBody = templateBodySchema.safeParse(baseBody);

      let effectiveBaseBody = parsedBody.success ? parsedBody.data : baseBody;
      if (parsedBody.success && parsedBody.data.poolRefs) {
        let refsValid = true;
        for (const ref of parsedBody.data.poolRefs) {
          if (isBuiltinPoolRef(ref)) {
            const key = parseBuiltinPoolRef(ref);
            if (!key || !getRegisteredBuiltinPoolByKey(key)) {
              poolRefProblems.push(`模板 ${template.slug} 引用了不存在的内置节点池 ${ref}`);
              refsValid = false;
            }
          } else if (!postImportNodePoolById.has(ref)) {
            poolRefProblems.push(`模板 ${template.slug} 引用了不存在的节点池 ${ref}`);
            refsValid = false;
          }
        }
        if (refsValid) {
          effectiveBaseBody = {
            ...parsedBody.data,
            pools: resolvePoolsFromRefs({
              poolRefs: parsedBody.data.poolRefs,
              poolLocalIds: parsedBody.data.poolLocalIds,
              customPoolsById: postImportNodePoolById,
              fallbackInlinePools: parsedBody.data.pools,
              lookupBuiltinPool: lookupEffectiveBuiltinPool,
            }),
          };
        }
      }

      const resolvedBody = parsedBody.success
        ? applyOverlay(effectiveBaseBody as ReturnType<typeof templateBodySchema.parse>, template.overlay).resolved
        : effectiveBaseBody;
      const storedBaseBodyJson = parsedBody.success
        ? serializeTemplateBodyForStorage(effectiveBaseBody as ReturnType<typeof templateBodySchema.parse>, {
            slug: template.slug,
          })
        : JSON.stringify(effectiveBaseBody);
      const storedResolvedBodyJson = parsedBody.success
        ? serializeTemplateBodyForStorage(resolvedBody as ReturnType<typeof templateBodySchema.parse>, {
            slug: template.slug,
          })
        : JSON.stringify(resolvedBody);

      const entry: PreparedTemplateForImport = {
        templateId,
        slug: template.slug,
        name: template.name,
        description: template.description ?? '',
        baseKind: template.baseKind,
        baseSourceUrl: template.baseSourceUrl ?? null,
        storedBaseBodyJson,
        storedResolvedBodyJson,
        parsedResolvedBody: parseJsonUnknown(storedResolvedBodyJson, resolvedBody),
        overlayJson: JSON.stringify(template.overlay),
        createdAt,
        updatedAt,
      };
      preparedTemplates.push(entry);
      preparedTemplateById.set(templateId, entry);
    }
  } else {
    for (const tpl of existingTemplates) {
      if (willReplaceNodePools && tpl.baseBody.poolRefs) {
        for (const ref of tpl.baseBody.poolRefs) {
          if (!isBuiltinPoolRef(ref) && !postImportNodePoolById.has(ref)) {
            poolRefProblems.push(`现有模板 ${tpl.slug} 引用的节点池 ${ref} 不在新导入的节点池集合中`);
          }
        }
      }
      const resolved = applyOverlay(tpl.baseBody, tpl.overlay).resolved;
      const storedResolvedBodyJson = serializeTemplateBodyForStorage(resolved, { slug: tpl.slug });
      preparedTemplateById.set(tpl.id, {
        templateId: tpl.id,
        slug: tpl.slug,
        name: tpl.name,
        description: tpl.description,
        baseKind: tpl.baseKind,
        baseSourceUrl: tpl.baseSourceUrl ?? null,
        storedBaseBodyJson: JSON.stringify(tpl.baseBody),
        storedResolvedBodyJson,
        parsedResolvedBody: resolved,
        overlayJson: JSON.stringify(tpl.overlay),
        createdAt: tpl.createdAt ?? timestamp,
        updatedAt: tpl.updatedAt ?? timestamp,
      });
    }
  }

  const preparedSnapshots: PreparedSnapshotForImport[] = [];
  const postImportSnapshotsById = new Map<string, PreparedSnapshotForImport>();
  if (data.snapshots !== undefined) {
    for (const snap of data.snapshots) {
      const snapId = snap.id || id('snap');
      const bodyJson = typeof snap.body === 'string' ? snap.body : JSON.stringify(snap.body ?? {});
      const parsedBody = typeof snap.body === 'string' ? parseJsonUnknown(snap.body, {}) : snap.body;
      const entry: PreparedSnapshotForImport = {
        id: snapId,
        kind: snap.kind,
        objectId: snap.objectId,
        createdAt: snap.createdAt,
        reason: snap.reason,
        summary: snap.summary,
        bodyJson,
        parsedBody,
        pinned: snap.pinned ? 1 : 0,
      };
      preparedSnapshots.push(entry);
      postImportSnapshotsById.set(snapId, entry);
    }
  } else {
    const existingSnapshots = await repos.snapshots.listAll();
    for (const snap of existingSnapshots) {
      postImportSnapshotsById.set(snap.id, {
        id: snap.id,
        kind: snap.kind,
        objectId: snap.objectId,
        createdAt: snap.createdAt,
        reason: snap.reason,
        summary: snap.summary,
        bodyJson: JSON.stringify(snap.body ?? {}),
        parsedBody: snap.body,
        pinned: snap.pinned ? 1 : 0,
      });
    }
  }

  // Decide which imported templates need a synthetic `'import'` snapshot representing their current resolved state
  // (created if `data.snapshots` lacks any snapshot matching that template's current body, or if needed for beta.3 `pinnedVersion === 1`).
  const importSnapshotByTemplateId = new Map<string, PreparedSnapshotForImport>();
  if (data.templates !== undefined) {
    const importedSnapsForTemplate = new Map<string, PreparedSnapshotForImport[]>();
    for (const snap of data.snapshots !== undefined ? preparedSnapshots : []) {
      if (snap.kind !== 'template') continue;
      const bucket = importedSnapsForTemplate.get(snap.objectId) ?? [];
      bucket.push(snap);
      importedSnapsForTemplate.set(snap.objectId, bucket);
    }
    for (const tpl of preparedTemplates) {
      const candidates = importedSnapsForTemplate.get(tpl.templateId) ?? [];
      const hasCurrentMatch = candidates.some((snap) => {
        if (!snap.parsedBody || typeof snap.parsedBody !== 'object' || Array.isArray(snap.parsedBody)) return false;
        if (!tpl.parsedResolvedBody || typeof tpl.parsedResolvedBody !== 'object') return false;
        return !diffSnapshotObjects(snap.parsedBody, tpl.parsedResolvedBody).hasChanges;
      });
      if (!hasCurrentMatch) {
        const importSnap: PreparedSnapshotForImport = {
          id: id('snap'),
          kind: 'template',
          objectId: tpl.templateId,
          createdAt: tpl.createdAt,
          reason: 'import',
          summary: encodeStructuredSummary({ key: 'imported' }),
          bodyJson: tpl.storedResolvedBodyJson,
          parsedBody: tpl.parsedResolvedBody,
          pinned: 0,
        };
        importSnapshotByTemplateId.set(tpl.templateId, importSnap);
        postImportSnapshotsById.set(importSnap.id, importSnap);
      }
    }
  }

  // Validate ALL publication template and pin references before modifying the database.
  const pinProblems: string[] = [];
  const resolvedPublicationPins: Array<{
    pubId: string;
    pinnedSnapshotId: string | null;
    pinnedVersion: number | null;
    source: BackupPublication;
  }> = [];

  if (data.publications !== undefined) {
    for (const publication of data.publications) {
      const pubId = publication.id || id('pub');
      if (!preparedTemplateById.has(publication.templateId)) {
        pinProblems.push(`发布 ${publication.slug} 引用的模板 ${publication.templateId} 不存在`);
        continue;
      }

      if (publication.pinnedSnapshotId) {
        const snap = postImportSnapshotsById.get(publication.pinnedSnapshotId);
        if (!snap || snap.kind !== 'template' || snap.objectId !== publication.templateId) {
          pinProblems.push(
            `发布 ${publication.slug} 固定的快照 ${publication.pinnedSnapshotId} 不存在、类型错误或不属于目标模板`,
          );
          continue;
        }
        resolvedPublicationPins.push({
          pubId,
          pinnedSnapshotId: snap.id,
          pinnedVersion: null,
          source: publication,
        });
      } else if (publication.pinnedVersion !== undefined) {
        const tvId = `tv:${publication.templateId}:${publication.pinnedVersion}`;
        const tvSnap = postImportSnapshotsById.get(tvId);
        if (tvSnap && tvSnap.kind === 'template' && tvSnap.objectId === publication.templateId) {
          resolvedPublicationPins.push({
            pubId,
            pinnedSnapshotId: tvSnap.id,
            pinnedVersion: null,
            source: publication,
          });
        } else if (publication.pinnedVersion === 1 && data.templates !== undefined) {
          // Beta.3 single-version template compatibility: convert `pinnedVersion = 1` to explicit immutable snapshot.
          let targetSnap = importSnapshotByTemplateId.get(publication.templateId);
          if (!targetSnap) {
            const matchingImported = [...postImportSnapshotsById.values()].find(
              (s) => s.kind === 'template' && s.objectId === publication.templateId,
            );
            targetSnap = matchingImported;
          }
          if (!targetSnap) {
            pinProblems.push(`发布 ${publication.slug} 的旧版本 v1 无法定位到对应模板快照`);
            continue;
          }
          resolvedPublicationPins.push({
            pubId,
            pinnedSnapshotId: targetSnap.id,
            pinnedVersion: null,
            source: publication,
          });
        } else {
          pinProblems.push(
            `发布 ${publication.slug} 固定的历史版本 v${publication.pinnedVersion} 在当前备份中缺少对应快照，无法还原`,
          );
        }
      } else {
        resolvedPublicationPins.push({
          pubId,
          pinnedSnapshotId: null,
          pinnedVersion: null,
          source: publication,
        });
      }
    }
  } else if (data.snapshots !== undefined && data.templates === undefined) {
    // Existing publications stay intact; ensure replaced snapshots don't break their `pinnedSnapshotId` FK.
    for (const existingPub of existingPublications) {
      if (existingPub.pinnedSnapshotId && !postImportSnapshotsById.has(existingPub.pinnedSnapshotId)) {
        pinProblems.push(
          `现有发布 ${existingPub.slug} 引用的快照 ${existingPub.pinnedSnapshotId} 不在新导入的快照集合中`,
        );
      }
    }
  }

  const allValidationProblems = [...builtinEditProblems, ...poolRefProblems, ...pinProblems];
  if (allValidationProblems.length > 0) {
    throw new BackupValidationError(allValidationProblems);
  }

  // `DELETE FROM publications` below cascades into node_bindings / node_snapshots /
  // node_subscription_usage / node_subscription_alerts, but the backup JSON never
  // contains them (encrypted, write-only). Re-attach the existing rows to the
  // publications the import re-creates with the same ID; publications dropped by
  // the backup keep losing their bindings with their row.
  const survivingPublicationIds = existingSlotOwnedRows
    ? collectSurvivingPublicationIds(
        existingPublications,
        resolvedPublicationPins.map((entry) => ({ targetId: entry.pubId, sourceId: entry.source.id })),
      )
    : new Set<string>();

  const statements = [
    ...serializeSettingsEntries(settings).map((entry) =>
      env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(entry.key, entry.value),
    ),
    env.DB.prepare('DELETE FROM rules'),
    env.DB.prepare('DELETE FROM category_sources'),
    env.DB.prepare('DELETE FROM categories'),
  ];

  // Clear dependent tables BEFORE `snapshots` / `templates` so `ON DELETE RESTRICT` FKs never block batch deletes.
  if (data.templates !== undefined || data.publications !== undefined) {
    statements.push(env.DB.prepare('DELETE FROM publications'));
  }
  if (data.snapshots !== undefined) {
    statements.push(
      options.preserveSettingsBackupSnapshots
        ? env.DB.prepare("DELETE FROM snapshots WHERE NOT (kind = 'settings' AND object_id = 'backup')")
        : env.DB.prepare('DELETE FROM snapshots'),
    );
  }

  for (const [index, category] of data.categories.entries()) {
    const categoryId = category.id || id('cat');
    statements.push(
      env.DB.prepare(
        'INSERT INTO categories (id, name, slug, icon, description, note, sort_order, enabled, public_links_enabled, token_links_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        categoryId,
        category.name,
        category.slug || slugify(category.name),
        category.icon ?? category.name.slice(0, 2).toUpperCase(),
        category.description ?? '',
        category.note ?? '',
        category.sortOrder ?? index,
        category.enabled === false ? 0 : 1,
        category.tokenLinksEnabled === false && category.publicLinksEnabled !== false ? 1 : 0,
        category.tokenLinksEnabled === false ? 0 : 1,
        category.createdAt ?? timestamp,
        category.updatedAt ?? timestamp,
      ),
    );

    for (const [sourceIndex, source] of category.sources.entries()) {
      const sourceType = source.sourceType;
      const sourceUrl =
        source.url ||
        (sourceType === 'geosite' && source.geositeName
          ? `https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/${encodeURIComponent(source.geositeName)}`
          : sourceType === 'geoip' && source.geoipName
            ? `https://raw.githubusercontent.com/Loyalsoldier/geoip/release/text/${encodeURIComponent(source.geoipName)}.txt`
            : '');
      const sourceName =
        source.name ||
        (sourceType === 'geosite' && source.geositeName
          ? `GeoSite · ${source.geositeName}`
          : sourceType === 'geoip' && source.geoipName
            ? `GeoIP · ${source.geoipName}`
            : sourceNameFromUrl(sourceUrl, `来源 ${sourceIndex + 1}`));
      const isLegacyBackup = (data.version ?? 1) < 2;
      const coverageDedupFlag =
        source.coverageDedup !== undefined ? (source.coverageDedup ? 1 : 0) : isLegacyBackup ? 0 : 1;
      statements.push(
        env.DB.prepare(
          'INSERT INTO category_sources (id, category_id, name, url, enabled, last_synced_at, last_status, last_count, last_original_count, last_error, sync_interval_minutes, user_agent, source_type, geosite_name, geoip_name, rule_optimization, coverage_dedup, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(
          source.id || id('src'),
          categoryId,
          sourceName,
          sourceUrl,
          source.enabled === false ? 0 : 1,
          source.lastSyncedAt ?? null,
          source.lastStatus ?? 'pending',
          source.lastCount ?? 0,
          source.lastOriginalCount ?? source.lastCount ?? 0,
          source.lastError ?? null,
          source.syncIntervalMinutes ?? category.syncIntervalMinutes ?? 60,
          normalizeUserAgent(source.userAgent),
          sourceType,
          source.geositeName ?? null,
          source.geoipName ?? null,
          sourceType === 'url' ? (source.ruleOptimization ?? 'none') : 'none',
          coverageDedupFlag,
          category.createdAt ?? timestamp,
          category.updatedAt ?? timestamp,
        ),
      );
    }

    for (const [ruleIndex, rule] of category.rules.entries()) {
      statements.push(
        env.DB.prepare(
          'INSERT OR IGNORE INTO rules (id, category_id, value, type, display_type, options, note, enabled, sort_order, source_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(
          rule.id || id('rule'),
          categoryId,
          rule.value,
          rule.type,
          rule.displayType ?? '',
          serializeRuleOptions(rule.options),
          rule.note ?? '',
          rule.enabled ? 1 : 0,
          rule.sortOrder ?? ruleIndex,
          rule.sourceId ?? null,
          rule.createdAt ?? timestamp,
          rule.updatedAt ?? timestamp,
        ),
      );
    }
  }

  // Restore 1.1.0 cards / templates ONLY when present in backup
  if (data.cards !== undefined) {
    statements.push(env.DB.prepare('DELETE FROM app_cards'));
    for (const card of data.cards) {
      statements.push(
        env.DB.prepare(
          'INSERT INTO app_cards (id, slug, name, icon, category, body, origin, forked_from, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(
          card.id || id('card'),
          card.slug,
          card.name,
          card.icon ?? null,
          card.category,
          JSON.stringify(card.body),
          card.origin ?? 'user',
          card.forkedFrom ?? null,
          card.createdAt ?? timestamp,
          card.updatedAt ?? timestamp,
        ),
      );
    }
  }

  if (data.templates !== undefined) {
    statements.push(env.DB.prepare('DELETE FROM templates'));
    for (const template of preparedTemplates) {
      statements.push(
        env.DB.prepare(
          'INSERT INTO templates (id, slug, name, description, base_kind, base_source_url, base_body, overlay, current_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
        ).bind(
          template.templateId,
          template.slug,
          template.name,
          template.description,
          template.baseKind,
          template.baseSourceUrl,
          template.storedBaseBodyJson,
          template.overlayJson,
          template.createdAt,
          template.updatedAt,
        ),
      );
    }
  }

  // Insert snapshots + synthetic `'import'` template snapshots AFTER `DELETE FROM snapshots` and BEFORE `publications`!
  if (data.snapshots !== undefined) {
    for (const snap of preparedSnapshots) {
      if (options.preserveSettingsBackupSnapshots && snap.kind === 'settings' && snap.objectId === 'backup') {
        continue;
      }
      statements.push(
        repos.snapshots.buildInsertStatement({
          id: snap.id,
          kind: snap.kind,
          objectId: snap.objectId,
          createdAt: snap.createdAt,
          reason: snap.reason,
          summary: snap.summary,
          body: snap.bodyJson,
          pinned: snap.pinned,
        }),
      );
    }
  }
  for (const importSnap of importSnapshotByTemplateId.values()) {
    statements.push(
      repos.snapshots.buildInsertStatement({
        id: importSnap.id,
        kind: importSnap.kind,
        objectId: importSnap.objectId,
        createdAt: importSnap.createdAt,
        reason: importSnap.reason,
        summary: importSnap.summary,
        body: importSnap.bodyJson,
        pinned: importSnap.pinned,
      }),
    );
  }

  if (data.publications !== undefined) {
    for (const entry of resolvedPublicationPins) {
      const publication = entry.source;
      statements.push(
        env.DB.prepare(
          'INSERT INTO publications (id, slug, template_id, pinned_version, pinned_snapshot_id, clients, access, output, experimental_full_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(
          entry.pubId,
          publication.slug,
          publication.templateId,
          entry.pinnedVersion,
          entry.pinnedSnapshotId,
          JSON.stringify(publication.clients),
          publication.access,
          publication.output ?? null,
          publication.experimentalFullConfig ? 1 : 0,
          publication.createdAt ?? timestamp,
          publication.updatedAt ?? timestamp,
        ),
      );
    }
  }

  if (existingSlotOwnedRows && survivingPublicationIds.size > 0) {
    statements.push(...buildCarriedSlotBindingStatements(env.DB, existingSlotOwnedRows, survivingPublicationIds));
  }

  // Restore nodePools & builtinEdits when provided, or treat missing as empty on full v2 restores.
  if (willReplaceNodePools) {
    statements.push(env.DB.prepare('DELETE FROM node_pools'));
    for (const pool of preparedNodePools) {
      statements.push(
        env.DB.prepare(
          'INSERT INTO node_pools (id, slug, name, icon, body, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(pool.id, pool.slug, pool.name, pool.icon, pool.bodyJson, pool.origin, pool.createdAt, pool.updatedAt),
      );
    }
  }

  if (data.builtinEdits !== undefined || !summary.preservesExistingTemplatesAndCards) {
    statements.push(env.DB.prepare('DELETE FROM builtin_edits'));
    for (const edit of data.builtinEdits ?? []) {
      statements.push(
        env.DB.prepare(
          'INSERT INTO builtin_edits (kind, key, ops, base_fingerprint, base_body, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        ).bind(
          edit.kind,
          edit.key,
          JSON.stringify(edit.ops),
          edit.baseFingerprint,
          JSON.stringify(edit.baseBody),
          edit.updatedAt ?? timestamp,
        ),
      );
    }
  }

  // Always record a `before-restore-backup` snapshot capturing the state prior to restore.
  const beforeRestoreSnapshotId = id('snap');
  statements.push(
    repos.snapshots.buildInsertStatement({
      id: beforeRestoreSnapshotId,
      kind: 'settings',
      objectId: 'backup',
      createdAt: timestamp,
      reason: 'before-restore-backup',
      summary: options.beforeRestoreSummary ?? encodeStructuredSummary({ key: 'beforeRestoreBackup' }),
      body: JSON.stringify(preImportBackup),
      pinned: 0,
    }),
  );
  if (data.templates !== undefined) {
    for (const existingTpl of existingTemplates) {
      const resolved = applyOverlay(existingTpl.baseBody, existingTpl.overlay).resolved;
      statements.push(
        repos.snapshots.buildInsertStatement({
          id: id('snap'),
          kind: 'template',
          objectId: existingTpl.id,
          createdAt: timestamp,
          reason: 'before-restore-backup',
          summary: encodeStructuredSummary({ key: 'beforeRestoreBackup' }),
          body: serializeTemplateBodyForStorage(resolved, { slug: existingTpl.slug }),
          pinned: 0,
        }),
      );
    }
  }

  await env.DB.batch(statements);
  return {
    overview: await getRulesOverview(env),
    beforeRestoreSnapshotId,
  };
}

/**
 * Restores a backup atomically in a single DB batch (zero pollution on
 * validation or constraint error). Importing a 1.0.x backup (without `cards`,
 * `templates`, or `publications`) only overwrites rule sets and settings while
 * preserving existing app cards, templates, and publications (design §4.1, §17.1).
 */
export async function importRulesData(env: Env, input: unknown): Promise<RulesData> {
  const { overview } = await importBackupWithMetadata(env, input);
  return overview;
}
