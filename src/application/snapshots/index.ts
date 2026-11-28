import { createRepositories, serializeCardBody, serializeNodePoolBody } from '../../data/repositories';
import { id } from '../../domain/rules/slug';
import { diffSnapshotObjects, planSnapshotPrune, type SnapshotObjectDiff } from '../../domain/snapshots';
import { applyOverlay, computeRebaseDiff, type RebaseDiff } from '../../domain/templates';
import {
  migrateTemplateBody,
  prepareTemplateBodyForStorage,
  serializeTemplateBodyForStorage,
} from '../../domain/templates/pools';
import { AppError } from '../../shared/errors';
import { appCardBodySchema, catalogCategorySchema, type AppCard } from '../../shared/schemas/card';
import { nodePoolBodySchema } from '../../shared/schemas/pool';
import { settingsPatchSchema } from '../../shared/schemas/settings';
import type { SnapshotKind, SnapshotReason, SnapshotRecord, SnapshotSummary } from '../../shared/schemas/snapshot';
import { templateBodySchema, type TemplateBody } from '../../shared/schemas/template';
import type { Env } from '../../types';
import { getBackupData, importBackupWithMetadata, validateBackupPayload } from '../backup';
import { poolSnapshotBody, prepareTemplatePoolsForSave, syncTemplatesReferencingPool } from '../pools';
import { now } from '../rulesets';

export type RecordSnapshotInput = {
  kind: SnapshotKind;
  objectId: string;
  reason: SnapshotReason;
  body: unknown;
  summary?: string;
  createdAt?: string;
  pinned?: boolean;
  pruneNow?: Date | string | number;
};

export type RestoreSnapshotResult = {
  restored: true;
  kind: SnapshotKind;
  objectId: string;
  snapshot: SnapshotRecord;
  preRestoreSnapshot: SnapshotRecord;
  resolvedBody?: TemplateBody;
  updatedTemplateIds?: string[];
};

export type SnapshotDiffResult = SnapshotObjectDiff & {
  snapshotId: string;
  against: string;
  kind: SnapshotKind;
  objectId: string;
  templateDiff?: RebaseDiff;
};

function serializeSnapshotBody(body: unknown): string {
  return typeof body === 'string' ? body : JSON.stringify(body ?? {});
}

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
  };
}

/**
 * Runs `planSnapshotPrune` for `(kind, objectId)` and deletes pruned rows.
 * Invoked after every snapshot write so per-object retention limits stay enforced.
 */
export async function pruneSnapshotsForObject(
  env: Env,
  kind: SnapshotKind,
  objectId: string,
  referenceNow: Date | string | number = now(),
): Promise<string[]> {
  const repos = createRepositories(env.DB);
  const [list, protectedIds] = await Promise.all([
    repos.snapshots.listForPrune(kind, objectId),
    kind === 'template' ? repos.publications.listPinnedSnapshotIds(objectId) : Promise.resolve([]),
  ]);
  const { deleteIds } = planSnapshotPrune(list, referenceNow, protectedIds);
  if (deleteIds.length > 0) {
    await repos.snapshots.deleteByIds(deleteIds);
  }
  return deleteIds;
}

export async function recordSnapshot(env: Env, input: RecordSnapshotInput): Promise<SnapshotRecord> {
  const repos = createRepositories(env.DB);
  const snapshotId = id('snap');
  const createdAt = input.createdAt ?? now();
  const bodyJson = serializeSnapshotBody(input.body);
  const summary = input.summary ?? '';
  const pinned = input.pinned ? 1 : 0;

  await repos.snapshots.insert({
    id: snapshotId,
    kind: input.kind,
    objectId: input.objectId,
    createdAt,
    reason: input.reason,
    summary,
    body: bodyJson,
    pinned,
  });

  await pruneSnapshotsForObject(env, input.kind, input.objectId, input.pruneNow ?? createdAt);

  const created = await repos.snapshots.findById(snapshotId);
  if (!created) {
    throw new AppError('INTERNAL', '写入快照后未能从数据库读取该快照记录。', {
      snapshotId,
      kind: input.kind,
      objectId: input.objectId,
    });
  }
  return created;
}

export async function listSnapshots(env: Env, kind: SnapshotKind, objectId: string): Promise<SnapshotSummary[]> {
  return createRepositories(env.DB).snapshots.listByObject(kind, objectId);
}

export async function pinSnapshot(env: Env, snapshotId: string, pinned: boolean): Promise<SnapshotSummary> {
  const repos = createRepositories(env.DB);
  const existing = await repos.snapshots.findById(snapshotId);
  if (!existing) throw new AppError('NOT_FOUND', '快照不存在。');
  const updated = await repos.snapshots.setPinned(snapshotId, pinned);
  if (!updated) throw new AppError('NOT_FOUND', '快照不存在或已被清理。');
  const { body: _body, ...summary } = existing;
  return {
    ...summary,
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
  if (kind === 'settings') {
    if (objectId === 'backup') {
      return { body: await getBackupData(env, { includeSnapshots: false }) };
    }
    return { body: await repos.settings.getAll() };
  }
  throw new AppError('VALIDATION_FAILED', `暂不支持该类型快照的当前状态读取：${kind}`);
}

export async function restoreSnapshot(env: Env, snapshotId: string): Promise<RestoreSnapshotResult> {
  const repos = createRepositories(env.DB);
  const target = await repos.snapshots.findById(snapshotId);
  if (!target) throw new AppError('NOT_FOUND', '快照不存在。');

  const timestamp = now();

  if (target.kind === 'template') {
    const existing = await repos.templates.findById(target.objectId);
    if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

    const currentResolved = applyOverlay(existing.baseBody, existing.overlay).resolved;
    const preRestoreSnapshot = await recordSnapshot(env, {
      kind: 'template',
      objectId: existing.id,
      reason: 'save',
      body: currentResolved,
      summary: '还原前自动保存',
      createdAt: timestamp,
    });

    const normalizedTarget = normalizeTemplateSnapshotBody(target.body, existing.slug);
    const restoreTimestamp = now();
    const restoredBody = await prepareTemplatePoolsForSave(env, normalizedTarget, {
      existingBody: existing.baseBody,
      hints: { slug: existing.slug },
      timestamp: restoreTimestamp,
    });
    const storedBodyJson = serializeTemplateBodyForStorage(restoredBody, { slug: existing.slug });

    await repos.templates.saveSnapshotState({
      id: existing.id,
      slug: existing.slug,
      name: existing.name,
      description: existing.description,
      baseKind: existing.baseKind,
      baseSourceUrl: existing.baseSourceUrl ?? null,
      baseBody: storedBodyJson,
      overlay: '[]',
      updatedAt: restoreTimestamp,
    });

    const restoredSnapshot = await recordSnapshot(env, {
      kind: 'template',
      objectId: existing.id,
      reason: 'restore',
      body: restoredBody,
      summary: `还原自 ${target.createdAt}`,
      createdAt: restoreTimestamp,
    });

    return {
      restored: true,
      kind: 'template',
      objectId: existing.id,
      snapshot: restoredSnapshot,
      preRestoreSnapshot,
      resolvedBody: restoredBody,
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
      summary: '还原前自动保存',
      createdAt: timestamp,
    });

    const raw = (target.body && typeof target.body === 'object' ? target.body : {}) as Record<string, unknown>;
    const parsedBody = appCardBodySchema.safeParse({
      stage: raw.stage ?? existing.stage,
      group: raw.group ?? existing.group,
      matchers: raw.matchers ?? existing.matchers,
      ...(raw.hidden !== undefined ? { hidden: raw.hidden } : {}),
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
      summary: `还原自 ${target.createdAt}`,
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
      summary: '还原前自动保存',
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
      summary: `还原自 ${target.createdAt}`,
      createdAt: restoreTimestamp,
    });

    const { updatedTemplateIds } = await syncTemplatesReferencingPool(env, updatedPool, {
      snapshotSummary: `节点池「${updatedPool.name}」已还原`,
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
        summary: `还原自 ${target.createdAt}`,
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
      summary: '还原前自动保存',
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
      summary: `还原自 ${target.createdAt}`,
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
