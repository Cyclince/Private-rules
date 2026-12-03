import { buildBuiltinPoolRefFromKey } from '../../builtin';
import { createRepositories, serializeCardBody, serializeNodePoolBody } from '../../data/repositories';
import { applyBuiltinEditOps } from '../../domain/builtin-edits';
import {
  diffSnapshotObjects,
  formatSnapshotSummary,
  type SnapshotLocale,
  type SnapshotObjectDiff,
} from '../../domain/snapshots';
import {
  applyOverlay,
  areTemplateBodiesSemanticallyEqual,
  computeOverlayFromBodies,
  computeRebaseDiff,
  isUpstreamTrackedTemplate,
  type RebaseDiff,
} from '../../domain/templates';
import {
  migrateTemplateBody,
  prepareTemplateBodyForStorage,
  serializeTemplateBodyForStorage,
} from '../../domain/templates/pools';
import { AppError } from '../../shared/errors';
import { builtinEditOpSchema, type BuiltinEditOp, type EditableBuiltinKind } from '../../shared/schemas/builtin-edit';
import { appCardBodySchema, catalogCategorySchema, type AppCard } from '../../shared/schemas/card';
import { nodePoolBodySchema } from '../../shared/schemas/pool';
import { settingsPatchSchema } from '../../shared/schemas/settings';
import type { SnapshotKind, SnapshotRecord, SnapshotSummary } from '../../shared/schemas/snapshot';
import { templateBodySchema, type NodePool, type TemplateBody } from '../../shared/schemas/template';
import type { Env } from '../../types';
import { getBackupData, importBackupWithMetadata, validateBackupPayload } from '../backup';
import {
  assertEditableBuiltinKind,
  buildBuiltinEditSnapshotBody,
  computeBuiltinFingerprint,
  getRawBuiltinObject,
  tryGetRawBuiltinObject,
} from '../builtin-edits';
import { poolSnapshotBody, prepareTemplatePoolsForSave } from '../pools';
import { syncTemplatesReferencingPool } from '../pools/sync';
import { now } from '../rulesets';
import {
  nextMonotonicTimestamp,
  persistTemplateStateWithAtomicSnapshot,
  requirePersistedUpdatedAt,
} from '../templates/save';
import { pruneSnapshotsForObject, recordSnapshot, type RecordSnapshotInput } from './record';

export { pruneSnapshotsForObject, recordSnapshot, type RecordSnapshotInput };

export type RestoreSnapshotResult = {
  restored: true;
  kind: SnapshotKind;
  objectId: string;
  snapshot: SnapshotRecord;
  preRestoreSnapshot: SnapshotRecord;
  resolvedBody?: TemplateBody;
  updatedTemplateIds?: string[];
  builtinEditKind?: EditableBuiltinKind;
};

export type SnapshotDiffResult = SnapshotObjectDiff & {
  snapshotId: string;
  against: string;
  kind: SnapshotKind;
  objectId: string;
  templateDiff?: RebaseDiff;
};

const FALLBACK_TEMPLATE_BODY: TemplateBody = {
  slots: [],
  pools: [],
  complexity: 'advanced',
  cards: [],
  groupMode: 'select',
  final: { kind: 'builtin', id: 'DIRECT' },
  output: 'full',
  dns: { mode: 'fake-ip' },
  modules: [],
};

export function normalizeTemplateSnapshotBody(raw: unknown, slug?: string): TemplateBody {
  const parsed = templateBodySchema.safeParse(raw);
  if (parsed.success) {
    return prepareTemplateBodyForStorage(parsed.data, { slug });
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return migrateTemplateBody({ ...FALLBACK_TEMPLATE_BODY, ...(raw as Partial<TemplateBody>) }, { slug });
  }
  throw new AppError('VALIDATION_FAILED', '快照中的模板内容格式无效，无法解析。');
}

function cardSnapshotBody(card: AppCard) {
  return {
    name: card.name,
    ...(card.icon !== undefined ? { icon: card.icon } : {}),
    category: card.category,
    stage: card.stage,
    group: card.group,
    matchers: card.matchers,
    ...(card.hidden !== undefined ? { hidden: card.hidden } : {}),
    ...(card.tier !== undefined ? { tier: card.tier } : {}),
    ...(card.parent !== undefined ? { parent: card.parent } : {}),
    ...(card.recommendedPools !== undefined ? { recommendedPools: card.recommendedPools } : {}),
    ...(card.starterTiers !== undefined ? { starterTiers: card.starterTiers } : {}),
    ...(card.description !== undefined ? { description: card.description } : {}),
  };
}

function parseBuiltinEditObjectId(objectId: string): { kind: EditableBuiltinKind; key: string } {
  const sep = objectId.indexOf(':');
  if (sep <= 0 || sep === objectId.length - 1) {
    throw new AppError('VALIDATION_FAILED', `内置改动快照对象 ID 无效：${objectId}`);
  }
  const rawKind = objectId.slice(0, sep);
  const key = objectId.slice(sep + 1);
  return { kind: assertEditableBuiltinKind(rawKind), key };
}

export async function listSnapshots(
  env: Env,
  kind: SnapshotKind,
  objectId: string,
  locale: SnapshotLocale = 'zh-CN',
): Promise<SnapshotSummary[]> {
  const rows = await createRepositories(env.DB).snapshots.listByObject(kind, objectId);
  return rows.map((row) => ({
    ...row,
    summary: formatSnapshotSummary(row.summary, locale),
  }));
}

export async function pinSnapshot(
  env: Env,
  snapshotId: string,
  pinned: boolean,
  locale: SnapshotLocale = 'zh-CN',
): Promise<SnapshotSummary> {
  const repos = createRepositories(env.DB);
  const existing = await repos.snapshots.findById(snapshotId);
  if (!existing) throw new AppError('NOT_FOUND', '快照不存在。');
  const updated = await repos.snapshots.setPinned(snapshotId, pinned);
  if (!updated) throw new AppError('NOT_FOUND', '快照不存在或已被清理。');
  const { body: _body, ...summary } = existing;
  return {
    ...summary,
    summary: formatSnapshotSummary(existing.summary, locale),
    pinned,
  };
}

async function loadCurrentObjectBody(
  env: Env,
  kind: SnapshotKind,
  objectId: string,
): Promise<{ body: unknown; slug?: string }> {
  const repos = createRepositories(env.DB);
  if (kind === 'template') {
    const template = await repos.templates.findById(objectId);
    if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
    return {
      body: applyOverlay(template.baseBody, template.overlay).resolved,
      slug: template.slug,
    };
  }
  if (kind === 'card') {
    const card = await repos.cards.findById(objectId);
    if (!card) throw new AppError('CARD_NOT_FOUND', '策略组不存在。');
    return { body: cardSnapshotBody(card) };
  }
  if (kind === 'pool') {
    const pool = await repos.nodePools.findById(objectId);
    if (!pool) throw new AppError('NOT_FOUND', '节点池不存在。');
    return { body: poolSnapshotBody(pool) };
  }
  if (kind === 'builtin-edit') {
    const parsed = parseBuiltinEditObjectId(objectId);
    const base = getRawBuiltinObject(parsed.kind, parsed.key);
    const existing = await repos.builtinEdits.find(parsed.kind, parsed.key);
    const ops = existing?.ops ?? [];
    const effective = ops.length > 0 ? applyBuiltinEditOps(parsed.kind, base, ops).resolved : structuredClone(base);
    const baseFingerprint = existing?.baseFingerprint ?? (await computeBuiltinFingerprint(base));
    return {
      body: buildBuiltinEditSnapshotBody({
        kind: parsed.kind,
        key: parsed.key,
        ops,
        baseFingerprint,
        baseBody: existing?.baseBody ?? base,
        effective,
      }),
    };
  }
  if (kind === 'settings') {
    if (objectId === 'backup') {
      return { body: await getBackupData(env, { includeSnapshots: false }) };
    }
    return { body: await repos.settings.getAll() };
  }
  throw new AppError('VALIDATION_FAILED', `暂不支持该类型快照的当前状态读取：${kind}`);
}

export async function restoreSnapshot(
  env: Env,
  snapshotId: string,
  locale: SnapshotLocale = 'zh-CN',
): Promise<RestoreSnapshotResult> {
  const result = await restoreSnapshotInternal(env, snapshotId);
  const repos = createRepositories(env.DB);
  const [rawSnapshot, rawPreRestore] = await Promise.all([
    repos.snapshots.findById(result.snapshot.id),
    repos.snapshots.findById(result.preRestoreSnapshot.id),
  ]);
  return {
    ...result,
    snapshot: {
      ...result.snapshot,
      summary: formatSnapshotSummary(rawSnapshot?.summary ?? result.snapshot.summary, locale),
    },
    preRestoreSnapshot: {
      ...result.preRestoreSnapshot,
      summary: formatSnapshotSummary(rawPreRestore?.summary ?? result.preRestoreSnapshot.summary, locale),
    },
  };
}

async function restoreSnapshotInternal(env: Env, snapshotId: string): Promise<RestoreSnapshotResult> {
  const repos = createRepositories(env.DB);
  const target = await repos.snapshots.findById(snapshotId);
  if (!target) throw new AppError('NOT_FOUND', '快照不存在。');

  const timestamp = now();

  if (target.kind === 'template') {
    const existing = await repos.templates.findById(target.objectId);
    if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
    const persistedUpdatedAt = requirePersistedUpdatedAt(existing);

    const currentResolved = applyOverlay(existing.baseBody, existing.overlay).resolved;
    const preRestoreSnapshot = await recordSnapshot(env, {
      kind: 'template',
      objectId: existing.id,
      reason: 'save',
      body: currentResolved,
      summary: { key: 'beforeRestore' },
      createdAt: timestamp,
    });

    const normalizedTarget = normalizeTemplateSnapshotBody(target.body, existing.slug);
    const restoreTimestamp = nextMonotonicTimestamp(persistedUpdatedAt);

    let nextBaseBody: TemplateBody;
    let nextOverlay = existing.overlay;
    let finalResolvedBody: TemplateBody;

    if (isUpstreamTrackedTemplate(existing)) {
      const candidateOverlay = computeOverlayFromBodies(existing.baseBody, normalizedTarget);
      const replayed = applyOverlay(existing.baseBody, candidateOverlay);
      if (replayed.conflicts.length === 0 && areTemplateBodiesSemanticallyEqual(replayed.resolved, normalizedTarget)) {
        nextBaseBody = existing.baseBody;
        nextOverlay = candidateOverlay;
        finalResolvedBody = replayed.resolved;
      } else {
        const fallbackBody = await prepareTemplatePoolsForSave(env, normalizedTarget, {
          existingBody: existing.baseBody,
          hints: { slug: existing.slug },
          timestamp: restoreTimestamp,
          preserveSnapshotPoolContent: true,
        });
        nextBaseBody = fallbackBody;
        nextOverlay = [];
        finalResolvedBody = fallbackBody;
      }
    } else {
      const restoredBody = await prepareTemplatePoolsForSave(env, normalizedTarget, {
        existingBody: existing.baseBody,
        hints: { slug: existing.slug },
        timestamp: restoreTimestamp,
        preserveSnapshotPoolContent: true,
      });
      nextBaseBody = restoredBody;
      nextOverlay = [];
      finalResolvedBody = restoredBody;
    }

    const storedBodyJson = serializeTemplateBodyForStorage(nextBaseBody, { slug: existing.slug });
    const { snapshotId: restoredSnapshotId } = await persistTemplateStateWithAtomicSnapshot(env, {
      id: existing.id,
      slug: existing.slug,
      name: existing.name,
      description: existing.description,
      baseKind: existing.baseKind,
      baseSourceUrl: existing.baseSourceUrl ?? null,
      baseBody: storedBodyJson,
      overlay: JSON.stringify(nextOverlay),
      updatedAt: restoreTimestamp,
      expectedUpdatedAt: persistedUpdatedAt,
      snapshotBody: finalResolvedBody,
      snapshotSummary: { key: 'restoredFrom', timestamp: target.createdAt },
      snapshotReason: 'restore',
    });

    const restoredSnapshot = (await repos.snapshots.findById(restoredSnapshotId)) ?? {
      id: restoredSnapshotId,
      kind: 'template',
      objectId: existing.id,
      createdAt: restoreTimestamp,
      reason: 'restore',
      summary: `已从 ${target.createdAt} 还原`,
      body: finalResolvedBody,
      pinned: false,
    };

    return {
      restored: true,
      kind: 'template',
      objectId: existing.id,
      snapshot: restoredSnapshot,
      preRestoreSnapshot,
      resolvedBody: finalResolvedBody,
    };
  }

  if (target.kind === 'card') {
    const existing = await repos.cards.findById(target.objectId);
    if (!existing) throw new AppError('CARD_NOT_FOUND', '策略组不存在。');

    const preRestoreSnapshot = await recordSnapshot(env, {
      kind: 'card',
      objectId: existing.id,
      reason: 'save',
      body: cardSnapshotBody(existing),
      summary: { key: 'beforeRestore' },
      createdAt: timestamp,
    });

    const raw = (target.body && typeof target.body === 'object' ? target.body : {}) as Record<string, unknown>;
    const parsedBody = appCardBodySchema.safeParse({
      stage: raw.stage ?? existing.stage,
      group: raw.group ?? existing.group,
      matchers: raw.matchers ?? existing.matchers,
      ...(raw.hidden !== undefined ? { hidden: raw.hidden } : {}),
      ...(raw.tier !== undefined ? { tier: raw.tier } : {}),
      ...(raw.parent !== undefined ? { parent: raw.parent } : {}),
      ...(raw.recommendedPools !== undefined ? { recommendedPools: raw.recommendedPools } : {}),
      ...(raw.starterTiers !== undefined ? { starterTiers: raw.starterTiers } : {}),
      ...(raw.description !== undefined ? { description: raw.description } : {}),
    });
    if (!parsedBody.success) {
      throw new AppError('VALIDATION_FAILED', '快照中的策略组内容无效。');
    }
    const nextCategory = catalogCategorySchema.safeParse(raw.category);
    const nextName = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : existing.name;
    const nextIcon = typeof raw.icon === 'string' ? raw.icon : raw.icon === null ? null : (existing.icon ?? null);
    const restoreTimestamp = now();

    await repos.cards.update(existing.id, {
      name: nextName,
      icon: nextIcon,
      category: nextCategory.success ? nextCategory.data : existing.category,
      body: serializeCardBody(parsedBody.data),
      updatedAt: restoreTimestamp,
    });

    const updatedCard = await repos.cards.findById(existing.id);
    const restoredBody = updatedCard ? cardSnapshotBody(updatedCard) : target.body;
    const restoredSnapshot = await recordSnapshot(env, {
      kind: 'card',
      objectId: existing.id,
      reason: 'restore',
      body: restoredBody,
      summary: { key: 'restoredFrom', timestamp: target.createdAt },
      createdAt: restoreTimestamp,
    });

    return {
      restored: true,
      kind: 'card',
      objectId: existing.id,
      snapshot: restoredSnapshot,
      preRestoreSnapshot,
    };
  }

  if (target.kind === 'pool') {
    const existing = await repos.nodePools.findById(target.objectId);
    if (!existing) throw new AppError('NOT_FOUND', '节点池不存在。');

    const preRestoreSnapshot = await recordSnapshot(env, {
      kind: 'pool',
      objectId: existing.id,
      reason: 'save',
      body: poolSnapshotBody(existing),
      summary: { key: 'beforeRestore' },
      createdAt: timestamp,
    });

    const raw = (target.body && typeof target.body === 'object' ? target.body : {}) as Record<string, unknown>;
    const parsedBody = nodePoolBodySchema.safeParse({
      sources: raw.sources ?? existing.sources,
      ...(raw.include !== undefined ? { include: raw.include } : {}),
      ...(raw.exclude !== undefined ? { exclude: raw.exclude } : {}),
      ...(raw.region !== undefined ? { region: raw.region } : {}),
      kind: raw.kind ?? existing.kind,
      type: raw.type ?? existing.type,
      ...(raw.members !== undefined ? { members: raw.members } : {}),
      ...(raw.test !== undefined ? { test: raw.test } : {}),
      hidden: raw.hidden ?? existing.hidden,
    });
    if (!parsedBody.success) {
      throw new AppError('VALIDATION_FAILED', '快照中的节点池内容无效。');
    }
    const nextName = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : existing.name;
    const nextIcon =
      typeof raw.icon === 'string' && raw.icon.trim()
        ? raw.icon.trim()
        : raw.icon === null || raw.icon === undefined
          ? null
          : (existing.icon ?? null);
    const restoreTimestamp = now();

    await repos.nodePools.update(existing.id, {
      name: nextName,
      icon: nextIcon,
      body: serializeNodePoolBody(parsedBody.data),
      updatedAt: restoreTimestamp,
    });

    const updatedPool = await repos.nodePools.findById(existing.id);
    if (!updatedPool) throw new AppError('NOT_FOUND', '节点池不存在。');

    const restoredBody = poolSnapshotBody(updatedPool);
    const restoredSnapshot = await recordSnapshot(env, {
      kind: 'pool',
      objectId: existing.id,
      reason: 'restore',
      body: restoredBody,
      summary: { key: 'restoredFrom', timestamp: target.createdAt },
      createdAt: restoreTimestamp,
    });

    const { updatedTemplateIds } = await syncTemplatesReferencingPool(env, updatedPool, {
      snapshotSummary: {
        key: 'i18n',
        zhCN: `节点池「${updatedPool.name}」已还原`,
        zhTW: `節點池「${updatedPool.name}」已還原`,
        en: `Restored node pool "${updatedPool.name}"`,
      },
      snapshotReason: 'restore',
      timestamp: restoreTimestamp,
    });

    return {
      restored: true,
      kind: 'pool',
      objectId: existing.id,
      snapshot: restoredSnapshot,
      preRestoreSnapshot,
      updatedTemplateIds,
    };
  }

  if (target.kind === 'builtin-edit') {
    const parsed = parseBuiltinEditObjectId(target.objectId);
    const base = tryGetRawBuiltinObject(parsed.kind, parsed.key);
    if (!base) {
      throw new AppError('NOT_FOUND', `内置对象 ${target.objectId} 不存在。`);
    }

    const raw = (target.body && typeof target.body === 'object' ? target.body : {}) as Record<string, unknown>;
    const rawOps = Array.isArray(raw.ops) ? raw.ops : [];
    const nextOps: BuiltinEditOp[] = [];
    for (const item of rawOps) {
      const checked = builtinEditOpSchema.safeParse(item);
      if (!checked.success) {
        throw new AppError('VALIDATION_FAILED', '快照中的内置改动操作无效。');
      }
      nextOps.push(checked.data);
    }

    const applied = applyBuiltinEditOps(parsed.kind, base, nextOps);
    if (!applied.ok) {
      throw new AppError('VALIDATION_FAILED', applied.errors[0]?.message ?? '快照中的内置改动无法应用。');
    }

    const existing = await repos.builtinEdits.find(parsed.kind, parsed.key);
    const currentOps = existing?.ops ?? [];
    const currentEffective =
      currentOps.length > 0 ? applyBuiltinEditOps(parsed.kind, base, currentOps).resolved : structuredClone(base);
    const baseFingerprint = await computeBuiltinFingerprint(base);

    const preRestoreSnapshot = await recordSnapshot(env, {
      kind: 'builtin-edit',
      objectId: target.objectId,
      reason: 'save',
      body: buildBuiltinEditSnapshotBody({
        kind: parsed.kind,
        key: parsed.key,
        ops: currentOps,
        baseFingerprint: existing?.baseFingerprint ?? baseFingerprint,
        baseBody: existing?.baseBody ?? base,
        effective: currentEffective,
      }),
      summary: { key: 'beforeRestore' },
      createdAt: timestamp,
    });

    const restoreTimestamp = now();
    if (nextOps.length === 0) {
      await repos.builtinEdits.delete(parsed.kind, parsed.key);
    } else {
      await repos.builtinEdits.upsert({
        kind: parsed.kind,
        key: parsed.key,
        ops: JSON.stringify(nextOps),
        baseFingerprint,
        baseBody: JSON.stringify(base),
        updatedAt: restoreTimestamp,
      });
    }

    const restoredSnapshot = await recordSnapshot(env, {
      kind: 'builtin-edit',
      objectId: target.objectId,
      reason: 'restore',
      body: buildBuiltinEditSnapshotBody({
        kind: parsed.kind,
        key: parsed.key,
        ops: nextOps,
        baseFingerprint,
        baseBody: base,
        effective: applied.resolved,
      }),
      summary: { key: 'restoredFrom', timestamp: target.createdAt },
      createdAt: restoreTimestamp,
    });

    let updatedTemplateIds: string[] = [];
    if (parsed.kind === 'pool') {
      const resolvedPool = applied.resolved as NodePool;
      const syncRes = await syncTemplatesReferencingPool(env, buildBuiltinPoolRefFromKey(parsed.key), {
        snapshotSummary: {
          key: 'i18n',
          zhCN: `内置节点池「${resolvedPool.name}」已还原`,
          zhTW: `內建節點池「${resolvedPool.name}」已還原`,
          en: `Restored built-in pool "${resolvedPool.name}"`,
        },
        snapshotReason: 'restore',
        timestamp: restoreTimestamp,
      });
      updatedTemplateIds = syncRes.updatedTemplateIds;
    }

    return {
      restored: true,
      kind: 'builtin-edit',
      objectId: target.objectId,
      snapshot: restoredSnapshot,
      preRestoreSnapshot,
      updatedTemplateIds,
      builtinEditKind: parsed.kind,
    };
  }

  if (target.kind === 'settings') {
    if (target.objectId === 'backup') {
      validateBackupPayload(target.body);
      const { beforeRestoreSnapshotId } = await importBackupWithMetadata(env, target.body, {
        preserveSettingsBackupSnapshots: true,
        beforeRestoreSummary: '还原前自动保存',
      });
      const preRestoreSnapshot = await repos.snapshots.findById(beforeRestoreSnapshotId);
      if (!preRestoreSnapshot) {
        throw new AppError('INTERNAL', '还原备份前未能读取自动保存的撤销快照。', { beforeRestoreSnapshotId });
      }
      const restoredBackup = await getBackupData(env, { includeSnapshots: false });
      const restoredSnapshot = await recordSnapshot(env, {
        kind: 'settings',
        objectId: 'backup',
        reason: 'restore',
        body: restoredBackup,
        summary: { key: 'restoredFrom', timestamp: target.createdAt },
        createdAt: now(),
      });
      return {
        restored: true,
        kind: 'settings',
        objectId: 'backup',
        snapshot: restoredSnapshot,
        preRestoreSnapshot,
      };
    }

    const currentSettings = await repos.settings.getAll();
    const preRestoreSnapshot = await recordSnapshot(env, {
      kind: 'settings',
      objectId: target.objectId,
      reason: 'save',
      body: currentSettings,
      summary: { key: 'beforeRestore' },
      createdAt: timestamp,
    });

    const parsedPatch = settingsPatchSchema.safeParse(target.body);
    if (!parsedPatch.success) {
      throw new AppError('VALIDATION_FAILED', '快照中的设置内容无效。');
    }
    const nextSettings = await repos.settings.save(parsedPatch.data);
    const restoredSnapshot = await recordSnapshot(env, {
      kind: 'settings',
      objectId: target.objectId,
      reason: 'restore',
      body: nextSettings,
      summary: { key: 'restoredFrom', timestamp: target.createdAt },
      createdAt: now(),
    });

    return {
      restored: true,
      kind: 'settings',
      objectId: target.objectId,
      snapshot: restoredSnapshot,
      preRestoreSnapshot,
    };
  }

  throw new AppError('VALIDATION_FAILED', `暂不支持还原该类型快照：${target.kind}`);
}

export type DiffSnapshotOptions = {
  rejectSettings?: boolean;
};

export async function diffSnapshot(
  env: Env,
  snapshotId: string,
  against = 'current',
  options: DiffSnapshotOptions = {},
): Promise<SnapshotDiffResult> {
  const repos = createRepositories(env.DB);
  const target = await repos.snapshots.findById(snapshotId);
  const other = !against || against === 'current' ? null : await repos.snapshots.findById(against);

  if (options.rejectSettings && (target?.kind === 'settings' || other?.kind === 'settings')) {
    throw new AppError('FORBIDDEN', 'Telegram 会话不允许读取或对比设置及完整备份历史。');
  }

  if (!target) throw new AppError('NOT_FOUND', '快照不存在。');

  let rightBody: unknown;
  let slug: string | undefined;
  if (!against || against === 'current') {
    const current = await loadCurrentObjectBody(env, target.kind, target.objectId);
    rightBody = current.body;
    slug = current.slug;
  } else {
    if (!other) throw new AppError('NOT_FOUND', '对比的目标快照不存在。');
    if (other.kind !== target.kind || other.objectId !== target.objectId) {
      throw new AppError('VALIDATION_FAILED', '只能对比同一对象的快照。');
    }
    rightBody = other.body;
  }

  let leftForDiff = target.body;
  let rightForDiff = rightBody;
  let templateDiff: RebaseDiff | undefined;

  if (target.kind === 'template') {
    try {
      const leftTemplate = normalizeTemplateSnapshotBody(target.body, slug);
      const rightTemplate = normalizeTemplateSnapshotBody(rightBody, slug);
      leftForDiff = leftTemplate;
      rightForDiff = rightTemplate;
      templateDiff = computeRebaseDiff(leftTemplate, rightTemplate);
    } catch {
      // Fall back to raw JSON diff when a legacy snapshot cannot parse as TemplateBody.
    }
  }

  const objectDiff = diffSnapshotObjects(leftForDiff, rightForDiff);
  return {
    snapshotId: target.id,
    against: against || 'current',
    kind: target.kind,
    objectId: target.objectId,
    ...objectDiff,
    ...(templateDiff ? { templateDiff } : {}),
  };
}
