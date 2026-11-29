import {
  applyEditableBuiltinTemplate,
  buildBuiltinPoolRefFromKey,
  getRegisteredBuiltinCard,
  getRegisteredBuiltinCards,
  getRegisteredBuiltinModule,
  getRegisteredBuiltinModules,
  getRegisteredBuiltinPoolByKey,
  getRegisteredBuiltinPoolEntries,
  getRegisteredBuiltinTemplateByKey,
  getRegisteredBuiltinTemplates,
  mergeModuleWithMetadata,
  normalizeStarterTier,
  starterTierToComplexity,
  toBuiltinModuleMetadata,
  toEditableBuiltinTemplate,
  type BuiltinPoolEntry,
  type StarterTemplateTier,
} from '../../builtin';
import { createRepositories, type BuiltinEditRecord } from '../../data/repositories';
import {
  applyBuiltinEditOps,
  canonicalBuiltinJson,
  describeOp,
  getOrphanedOpLabel,
  replayBuiltinEditOpsOnUpstream,
  summarizeBuiltinEditOps,
  type BuiltinEditLocale,
  type BuiltinEditOpStatus,
  type EditableBuiltinObject,
} from '../../domain/builtin-edits';
import { diffSnapshotObjects, type SnapshotObjectDiff } from '../../domain/snapshots';
import {
  computeRebaseDiff,
  getModuleParamDescriptors,
  type EnhancementModule,
  type ModuleParamFieldDescriptor,
  type RebaseDiff,
} from '../../domain/templates';
import type { OutputProfile } from '../../shared/clients';
import { AppError } from '../../shared/errors';
import {
  builtinEditKindSchema,
  builtinModuleMetadataSchema,
  builtinTemplateEditableSchema,
  type BuiltinEditOp,
  type BuiltinModuleMetadataRecord,
  type BuiltinTemplateEditable,
  type EditableBuiltinKind,
} from '../../shared/schemas/builtin-edit';
import { appCardSchema, type AppCard } from '../../shared/schemas/card';
import {
  nodePoolSchema,
  type ComplexityTier,
  type NodePool,
  type TemplateGroupMode,
  type TemplateRecord,
} from '../../shared/schemas/template';
import type { Env } from '../../types';
import { syncTemplatesReferencingPool } from '../pools/sync';
import { now } from '../rulesets';
import { recordSnapshot } from '../snapshots/record';

export type BuiltinEditUpstreamDiff = SnapshotObjectDiff & {
  templateDiff?: RebaseDiff;
};

export type BuiltinEditOpWithOrphaned = BuiltinEditOp & {
  orphaned: boolean;
};

export type BuiltinEditView<T = EditableBuiltinObject> = {
  kind: EditableBuiltinKind;
  key: string;
  edited: boolean;
  base: T;
  ops: BuiltinEditOpWithOrphaned[];
  effective: T;
  descriptions: string[];
  upstreamChanged: boolean;
  upstreamBase?: T;
  upstreamDiff?: BuiltinEditUpstreamDiff;
  updatedAt: string | null;
};

export type BuiltinEditMutationResult<T = EditableBuiltinObject> = BuiltinEditView<T> & {
  updatedTemplateIds: string[];
};

export type BuiltinEditResetResult<T = EditableBuiltinObject> = {
  reset: true;
  kind: EditableBuiltinKind;
  key: string;
  effective: T;
  updatedTemplateIds: string[];
};

export type BuiltinEditAdoptResult<T = EditableBuiltinObject> = BuiltinEditView<T> & {
  adopted: true;
  appliedOps: BuiltinEditOp[];
  orphanedOps: Array<{
    index: number;
    op: BuiltinEditOp;
    status: 'orphaned';
    reason: string;
    description: string;
  }>;
  opResults: BuiltinEditOpStatus[];
  updatedTemplateIds: string[];
};

export async function computeBuiltinFingerprint(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalBuiltinJson(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function assertEditableBuiltinKind(rawKind: string): EditableBuiltinKind {
  const parsed = builtinEditKindSchema.safeParse(rawKind);
  if (parsed.success) {
    return parsed.data;
  }
  throw new AppError('VALIDATION_FAILED', '暂不支持该类型的内置改动。');
}

export function tryGetRawBuiltinObject(kind: EditableBuiltinKind, key: string): EditableBuiltinObject | undefined {
  switch (kind) {
    case 'pool':
      return getRegisteredBuiltinPoolByKey(key);
    case 'card':
      return getRegisteredBuiltinCard(key);
    case 'module': {
      const mod = getRegisteredBuiltinModule(key);
      return mod ? toBuiltinModuleMetadata(mod) : undefined;
    }
    case 'template': {
      const tpl = getRegisteredBuiltinTemplateByKey(key);
      return tpl ? toEditableBuiltinTemplate(tpl) : undefined;
    }
  }
}

export function getRawBuiltinObject(kind: EditableBuiltinKind, key: string): EditableBuiltinObject {
  const found = tryGetRawBuiltinObject(kind, key);
  if (found) return found;
  switch (kind) {
    case 'pool':
      throw new AppError('NOT_FOUND', `内置节点池「${key}」不存在。`);
    case 'card':
      throw new AppError('CARD_NOT_FOUND', `内置策略组「${key}」不存在。`);
    case 'module':
      throw new AppError('NOT_FOUND', `内置增强模块「${key}」不存在。`);
    case 'template':
      throw new AppError('TEMPLATE_NOT_FOUND', `内置预设模板「${key}」不存在。`);
  }
}

export function parseSavedBuiltinBaseBody<T extends EditableBuiltinObject>(
  kind: EditableBuiltinKind,
  rawBody: unknown,
): T | undefined {
  switch (kind) {
    case 'pool': {
      const res = nodePoolSchema.safeParse(rawBody);
      return res.success ? (res.data as T) : undefined;
    }
    case 'card': {
      const res = appCardSchema.safeParse(rawBody);
      return res.success ? (res.data as T) : undefined;
    }
    case 'module': {
      const res = builtinModuleMetadataSchema.safeParse(rawBody);
      return res.success ? (res.data as T) : undefined;
    }
    case 'template': {
      const res = builtinTemplateEditableSchema.safeParse(rawBody);
      return res.success ? (res.data as T) : undefined;
    }
  }
}

async function resolveBaseForEdit<T extends EditableBuiltinObject>(
  kind: EditableBuiltinKind,
  currentBase: T,
  existing: BuiltinEditRecord | null | undefined,
): Promise<{
  activeBase: T;
  currentBase: T;
  currentFingerprint: string;
  upstreamChanged: boolean;
}> {
  const currentFingerprint = await computeBuiltinFingerprint(currentBase);
  if (!existing || existing.ops.length === 0) {
    return {
      activeBase: structuredClone(currentBase),
      currentBase,
      currentFingerprint,
      upstreamChanged: false,
    };
  }
  if (existing.baseFingerprint === currentFingerprint) {
    return {
      activeBase: structuredClone(currentBase),
      currentBase,
      currentFingerprint,
      upstreamChanged: false,
    };
  }
  const savedBase = parseSavedBuiltinBaseBody<T>(kind, existing.baseBody);
  return {
    activeBase: savedBase ? structuredClone(savedBase) : structuredClone(currentBase),
    currentBase,
    currentFingerprint,
    upstreamChanged: true,
  };
}

export function builtinEditSnapshotObjectId(kind: EditableBuiltinKind, key: string): string {
  return `${kind}:${key}`;
}

export function buildBuiltinEditSnapshotBody(params: {
  kind: EditableBuiltinKind;
  key: string;
  ops: readonly BuiltinEditOp[];
  baseFingerprint: string;
  baseBody: unknown;
  effective: unknown;
}) {
  return {
    kind: params.kind,
    key: params.key,
    ops: [...params.ops],
    baseFingerprint: params.baseFingerprint,
    baseBody: params.baseBody,
    effective: params.effective,
  };
}

/**
 * Loads all built-in static pools with `builtin_edits(kind='pool')` applied.
 * Un-adopted upstream upgrades preserve the saved `base_body` snapshot so resolved output stays stable.
 */
export async function loadEffectiveBuiltinPools(env: Env): Promise<{
  entries: BuiltinPoolEntry[];
  pools: NodePool[];
  byKey: Map<string, NodePool>;
  editedKeys: Set<string>;
  updatedAtByKey: Map<string, string>;
}> {
  const edits = await createRepositories(env.DB).builtinEdits.listByKind('pool');
  const editByKey = new Map<string, BuiltinEditRecord>(edits.map((e) => [e.key, e]));
  const entries: BuiltinPoolEntry[] = [];
  const pools: NodePool[] = [];
  const byKey = new Map<string, NodePool>();
  const editedKeys = new Set<string>();
  const updatedAtByKey = new Map<string, string>();

  for (const entry of getRegisteredBuiltinPoolEntries()) {
    const edit = editByKey.get(entry.key);
    let effective = structuredClone(entry.pool);
    if (edit && edit.ops.length > 0) {
      const { activeBase } = await resolveBaseForEdit('pool', entry.pool, edit);
      const applied = applyBuiltinEditOps('pool', activeBase, edit.ops);
      effective = applied.ok ? applied.resolved : activeBase;
      editedKeys.add(entry.key);
      updatedAtByKey.set(entry.key, edit.updatedAt);
    }
    entries.push({ key: entry.key, ref: entry.ref, pool: effective });
    pools.push(effective);
    byKey.set(entry.key, effective);
  }

  return { entries, pools, byKey, editedKeys, updatedAtByKey };
}

/**
 * Loads all built-in app cards with `builtin_edits(kind='card')` applied.
 */
export async function loadEffectiveBuiltinCards(env: Env): Promise<{
  cards: AppCard[];
  byId: Map<string, AppCard>;
  editedKeys: Set<string>;
  updatedAtByKey: Map<string, string>;
}> {
  const edits = await createRepositories(env.DB).builtinEdits.listByKind('card');
  const editByKey = new Map<string, BuiltinEditRecord>(edits.map((e) => [e.key, e]));
  const cards: AppCard[] = [];
  const byId = new Map<string, AppCard>();
  const editedKeys = new Set<string>();
  const updatedAtByKey = new Map<string, string>();

  for (const card of getRegisteredBuiltinCards()) {
    const edit = editByKey.get(card.id);
    let effective = structuredClone(card);
    if (edit && edit.ops.length > 0) {
      const { activeBase } = await resolveBaseForEdit('card', card, edit);
      const applied = applyBuiltinEditOps('card', activeBase, edit.ops);
      effective = applied.ok ? applied.resolved : activeBase;
      editedKeys.add(card.id);
      updatedAtByKey.set(card.id, edit.updatedAt);
    }
    cards.push(effective);
    byId.set(card.id, effective);
  }

  return { cards, byId, editedKeys, updatedAtByKey };
}

/**
 * Loads all built-in enhancement modules with `builtin_edits(kind='module')` applied.
 */
export async function loadEffectiveBuiltinModules(env: Env): Promise<{
  modules: EnhancementModule[];
  metadataById: Map<string, BuiltinModuleMetadataRecord>;
  editedKeys: Set<string>;
  updatedAtByKey: Map<string, string>;
}> {
  const edits = await createRepositories(env.DB).builtinEdits.listByKind('module');
  const editByKey = new Map<string, BuiltinEditRecord>(edits.map((e) => [e.key, e]));
  const modules: EnhancementModule[] = [];
  const metadataById = new Map<string, BuiltinModuleMetadataRecord>();
  const editedKeys = new Set<string>();
  const updatedAtByKey = new Map<string, string>();

  for (const mod of getRegisteredBuiltinModules()) {
    const rawMeta = toBuiltinModuleMetadata(mod);
    const edit = editByKey.get(mod.id);
    let effectiveMeta = rawMeta;
    if (edit && edit.ops.length > 0) {
      const { activeBase } = await resolveBaseForEdit('module', rawMeta, edit);
      const applied = applyBuiltinEditOps('module', activeBase, edit.ops);
      effectiveMeta = applied.ok ? applied.resolved : activeBase;
      editedKeys.add(mod.id);
      updatedAtByKey.set(mod.id, edit.updatedAt);
    }
    modules.push(mergeModuleWithMetadata(mod, effectiveMeta));
    metadataById.set(mod.id, effectiveMeta);
  }

  return { modules, metadataById, editedKeys, updatedAtByKey };
}

export type ModuleApiItem = BuiltinModuleMetadataRecord & {
  edited: boolean;
  updatedAt: string | null;
  paramsSchema: ModuleParamFieldDescriptor[];
};

/**
 * Lists all built-in enhancement modules overlaid by `builtin_edits(kind='module')`,
 * along with `edited` flag and structured parameter descriptors (`paramsSchema`).
 */
export async function listModules(env: Env): Promise<{ modules: ModuleApiItem[] }> {
  const { modules, metadataById, editedKeys, updatedAtByKey } = await loadEffectiveBuiltinModules(env);
  const items: ModuleApiItem[] = modules.map((mod) => {
    const meta = metadataById.get(mod.id) ?? toBuiltinModuleMetadata(mod);
    return {
      ...meta,
      params: meta.params ?? {},
      edited: editedKeys.has(mod.id),
      updatedAt: updatedAtByKey.get(mod.id) ?? null,
      paramsSchema: [...getModuleParamDescriptors(mod.id)],
    };
  });
  return { modules: items };
}

const MAIN_STARTER_SLUGS = new Set(['starter-less', 'starter-recommended', 'starter-all']);

/**
 * Loads all built-in starter templates with `builtin_edits(kind='template')` applied.
 */
export async function loadEffectiveBuiltinTemplates(env: Env): Promise<{
  templates: TemplateRecord[];
  starters: TemplateRecord[];
  bySlug: Map<string, TemplateRecord>;
  editedKeys: Set<string>;
  updatedAtByKey: Map<string, string>;
}> {
  const edits = await createRepositories(env.DB).builtinEdits.listByKind('template');
  const editByKey = new Map<string, BuiltinEditRecord>(edits.map((e) => [e.key, e]));
  const templates: TemplateRecord[] = [];
  const starters: TemplateRecord[] = [];
  const bySlug = new Map<string, TemplateRecord>();
  const editedKeys = new Set<string>();
  const updatedAtByKey = new Map<string, string>();

  for (const tpl of getRegisteredBuiltinTemplates()) {
    const edit = editByKey.get(tpl.slug);
    let effective = structuredClone(tpl);
    if (edit && edit.ops.length > 0) {
      const editableBase = toEditableBuiltinTemplate(tpl);
      const { activeBase } = await resolveBaseForEdit('template', editableBase, edit);
      const applied = applyBuiltinEditOps('template', activeBase, edit.ops);
      effective = applyEditableBuiltinTemplate(tpl, applied.ok ? applied.resolved : activeBase);
      editedKeys.add(tpl.slug);
      updatedAtByKey.set(tpl.slug, edit.updatedAt);
    }
    templates.push(effective);
    if (MAIN_STARTER_SLUGS.has(effective.slug)) {
      starters.push(effective);
    }
    bySlug.set(effective.slug, effective);
  }

  return { templates, starters, bySlug, editedKeys, updatedAtByKey };
}

/**
 * Resolves a starter template by tier (`less` | `recommended` | `all` | legacy aliases)
 * with any persisted `builtin_edits(kind='template')` applied first.
 */
export async function resolveEffectiveStarterTemplate(
  env: Env,
  tier: StarterTemplateTier,
  options?: { groupMode?: TemplateGroupMode; output?: OutputProfile },
): Promise<TemplateRecord> {
  const canonical = normalizeStarterTier(tier);
  const targetSlug = `starter-${canonical}`;
  const { bySlug } = await loadEffectiveBuiltinTemplates(env);
  const found = bySlug.get(targetSlug);
  if (!found) {
    throw new AppError('TEMPLATE_NOT_FOUND', `内置预设模板「${targetSlug}」不存在。`);
  }
  const cloned = structuredClone(found);
  if (options?.groupMode || options?.output) {
    const effectiveMode = options.groupMode ?? cloned.baseBody.groupMode;
    const effectiveOutput = options.output ?? cloned.baseBody.output;
    cloned.baseBody.groupMode = effectiveMode;
    cloned.baseBody.output = effectiveOutput;
    const complexity = starterTierToComplexity(tier);
    if (complexity === 'advanced' || complexity === 'pro') {
      cloned.baseBody.complexity = complexity;
    }
  }
  return cloned;
}

/**
 * Resolves a complexity-tier base template (`simple` | `advanced` | `pro`)
 * with `builtin_edits(kind='template')` applied.
 */
export async function resolveEffectiveComplexityStarterTemplate(
  env: Env,
  complexity: ComplexityTier,
): Promise<TemplateRecord> {
  const slug =
    complexity === 'simple' ? 'starter-simple' : complexity === 'pro' ? 'starter-all' : 'starter-recommended';
  const { bySlug } = await loadEffectiveBuiltinTemplates(env);
  const found = bySlug.get(slug);
  if (!found) {
    throw new AppError('TEMPLATE_NOT_FOUND', `内置预设模板「${slug}」不存在。`);
  }
  return structuredClone(found);
}

function buildUpstreamDiff(
  kind: EditableBuiltinKind,
  oldBase: EditableBuiltinObject,
  newBase: EditableBuiltinObject,
): BuiltinEditUpstreamDiff {
  const objDiff = diffSnapshotObjects(oldBase, newBase);
  if (kind === 'template') {
    const oldTpl = oldBase as BuiltinTemplateEditable;
    const newTpl = newBase as BuiltinTemplateEditable;
    return {
      ...objDiff,
      templateDiff: computeRebaseDiff(oldTpl.baseBody, newTpl.baseBody),
    };
  }
  return objDiff;
}

function assembleBuiltinEditView<T extends EditableBuiltinObject>(params: {
  kind: EditableBuiltinKind;
  key: string;
  base: T;
  ops: readonly BuiltinEditOp[];
  locale: BuiltinEditLocale;
  upstreamChanged: boolean;
  currentBase?: T;
  updatedAt: string | null;
}): BuiltinEditView<T> {
  const applied = params.ops.length > 0 ? applyBuiltinEditOps(params.kind, params.base, params.ops) : null;
  const effective = applied && applied.ok ? applied.resolved : structuredClone(params.base);
  const orphanedByIndex =
    params.upstreamChanged && params.currentBase && params.ops.length > 0
      ? new Map(
          replayBuiltinEditOpsOnUpstream(params.kind, params.currentBase, params.ops).opResults.map((item) => [
            item.index,
            item.status === 'orphaned',
          ]),
        )
      : null;

  return {
    kind: params.kind,
    key: params.key,
    edited: params.ops.length > 0,
    base: params.base,
    ops: params.ops.map((op, index) => ({
      ...op,
      orphaned: orphanedByIndex?.get(index) ?? false,
    })),
    effective,
    descriptions: params.ops.map((op) => describeOp(op, params.base, params.locale)),
    upstreamChanged: params.upstreamChanged,
    ...(params.upstreamChanged && params.currentBase
      ? {
          upstreamBase: params.currentBase,
          upstreamDiff: buildUpstreamDiff(params.kind, params.base, params.currentBase),
        }
      : {}),
    updatedAt: params.updatedAt,
  };
}

export async function getBuiltinEdit(
  env: Env,
  rawKind: string,
  key: string,
  locale: BuiltinEditLocale = 'zh-CN',
): Promise<BuiltinEditView> {
  const kind = assertEditableBuiltinKind(rawKind);
  const rawCurrentBase = getRawBuiltinObject(kind, key);
  const existing = await createRepositories(env.DB).builtinEdits.find(kind, key);
  const { activeBase, currentBase, upstreamChanged } = await resolveBaseForEdit(kind, rawCurrentBase, existing);
  const ops = existing?.ops ?? [];
  return assembleBuiltinEditView({
    kind,
    key,
    base: activeBase,
    ops,
    locale,
    upstreamChanged,
    currentBase,
    updatedAt: existing?.updatedAt ?? null,
  });
}

export async function applyAndSaveBuiltinEditOps(
  env: Env,
  rawKind: string,
  key: string,
  ops: readonly BuiltinEditOp[],
  options: { locale?: BuiltinEditLocale; timestamp?: string } = {},
): Promise<BuiltinEditMutationResult> {
  const kind = assertEditableBuiltinKind(rawKind);
  const rawCurrentBase = getRawBuiltinObject(kind, key);
  const repos = createRepositories(env.DB);
  const existing = await repos.builtinEdits.find(kind, key);
  const { activeBase, currentBase, currentFingerprint, upstreamChanged } = await resolveBaseForEdit(
    kind,
    rawCurrentBase,
    existing,
  );

  const applied = applyBuiltinEditOps(kind, activeBase, ops);
  if (!applied.ok) {
    throw new AppError('VALIDATION_FAILED', applied.errors[0]?.message ?? '改动操作无效。', {
      errors: applied.errors,
    });
  }

  const savedBaseFingerprint = upstreamChanged && existing ? existing.baseFingerprint : currentFingerprint;
  const preTimestamp = options.timestamp ?? now();
  const postTimestamp = now();
  const objectId = builtinEditSnapshotObjectId(kind, key);

  const prevOps = existing?.ops ?? [];
  const prevApplied = prevOps.length > 0 ? applyBuiltinEditOps(kind, activeBase, prevOps) : null;
  const prevEffective = prevApplied && prevApplied.ok ? prevApplied.resolved : structuredClone(activeBase);

  // Snapshot BEFORE writing builtin_edits
  await recordSnapshot(env, {
    kind: 'builtin-edit',
    objectId,
    reason: 'save',
    body: buildBuiltinEditSnapshotBody({
      kind,
      key,
      ops: prevOps,
      baseFingerprint: existing?.baseFingerprint ?? savedBaseFingerprint,
      baseBody: existing?.baseBody ?? activeBase,
      effective: prevEffective,
    }),
    summary: prevOps.length === 0 ? { key: 'beforeBuiltinDefault' } : { key: 'beforeBuiltinEdit' },
    createdAt: preTimestamp,
  });

  if (ops.length === 0) {
    await repos.builtinEdits.delete(kind, key);
  } else {
    await repos.builtinEdits.upsert({
      kind,
      key,
      ops: JSON.stringify(ops),
      baseFingerprint: savedBaseFingerprint,
      baseBody: JSON.stringify(activeBase),
      updatedAt: postTimestamp,
    });
  }

  // Snapshot AFTER writing builtin_edits
  const effectiveAfterSave = ops.length === 0 ? structuredClone(currentBase) : applied.resolved;
  const summaryBase = ops.length === 0 ? currentBase : activeBase;
  await recordSnapshot(env, {
    kind: 'builtin-edit',
    objectId,
    reason: 'save',
    body: buildBuiltinEditSnapshotBody({
      kind,
      key,
      ops,
      baseFingerprint: ops.length === 0 ? currentFingerprint : savedBaseFingerprint,
      baseBody: ops.length === 0 ? currentBase : activeBase,
      effective: effectiveAfterSave,
    }),
    summary: {
      key: 'i18n',
      zhCN: summarizeBuiltinEditOps(ops, summaryBase, 'zh-CN'),
      zhTW: summarizeBuiltinEditOps(ops, summaryBase, 'zh-TW'),
      en: summarizeBuiltinEditOps(ops, summaryBase, 'en'),
    },
    createdAt: postTimestamp,
  });

  let updatedTemplateIds: string[] = [];
  if (kind === 'pool') {
    const effectivePool = effectiveAfterSave as NodePool;
    const syncRes = await syncTemplatesReferencingPool(env, buildBuiltinPoolRefFromKey(key), {
      snapshotSummary: { key: 'builtinPoolModified', poolName: effectivePool.name },
      timestamp: postTimestamp,
    });
    updatedTemplateIds = syncRes.updatedTemplateIds;
  }

  const nextUpstreamChanged = ops.length > 0 ? upstreamChanged : false;
  const view = assembleBuiltinEditView({
    kind,
    key,
    base: ops.length === 0 ? currentBase : activeBase,
    ops,
    locale: options.locale ?? 'zh-CN',
    upstreamChanged: nextUpstreamChanged,
    currentBase,
    updatedAt: ops.length > 0 ? postTimestamp : null,
  });

  return {
    ...view,
    updatedTemplateIds,
  };
}

export async function revertBuiltinEditOp(
  env: Env,
  rawKind: string,
  key: string,
  index: number,
  locale: BuiltinEditLocale = 'zh-CN',
): Promise<BuiltinEditMutationResult> {
  const kind = assertEditableBuiltinKind(rawKind);
  const rawCurrentBase = getRawBuiltinObject(kind, key);
  const existing = await createRepositories(env.DB).builtinEdits.find(kind, key);
  const { activeBase } = await resolveBaseForEdit(kind, rawCurrentBase, existing);
  const currentOps = existing?.ops ?? [];
  if (index < 0 || index >= currentOps.length) {
    throw new AppError('VALIDATION_FAILED', `改动索引 ${index} 不存在。`);
  }

  const nextOps = currentOps.filter((_, i) => i !== index);
  const replay = applyBuiltinEditOps(kind, activeBase, nextOps);
  if (!replay.ok) {
    throw new AppError('VALIDATION_FAILED', '撤销该条改动后，后续改动无法生效，请先撤销依赖它的改动。', {
      errors: replay.errors,
    });
  }

  return applyAndSaveBuiltinEditOps(env, kind, key, nextOps, { locale });
}

export async function deleteBuiltinEdit(env: Env, rawKind: string, key: string): Promise<BuiltinEditResetResult> {
  const kind = assertEditableBuiltinKind(rawKind);
  const rawCurrentBase = getRawBuiltinObject(kind, key);
  const repos = createRepositories(env.DB);
  const existing = await repos.builtinEdits.find(kind, key);
  const { activeBase, currentBase, currentFingerprint } = await resolveBaseForEdit(kind, rawCurrentBase, existing);
  const timestamp = now();
  const objectId = builtinEditSnapshotObjectId(kind, key);

  const prevOps = existing?.ops ?? [];
  const prevApplied = prevOps.length > 0 ? applyBuiltinEditOps(kind, activeBase, prevOps) : null;
  const prevEffective = prevApplied && prevApplied.ok ? prevApplied.resolved : structuredClone(activeBase);

  // Record a snapshot before deleting the builtin_edits row so reset is reversible.
  await recordSnapshot(env, {
    kind: 'builtin-edit',
    objectId,
    reason: 'save',
    body: buildBuiltinEditSnapshotBody({
      kind,
      key,
      ops: prevOps,
      baseFingerprint: existing?.baseFingerprint ?? currentFingerprint,
      baseBody: existing?.baseBody ?? activeBase,
      effective: prevEffective,
    }),
    summary: { key: 'beforeResetDefault' },
    createdAt: timestamp,
  });

  if (existing) {
    await repos.builtinEdits.delete(kind, key);
  }

  let updatedTemplateIds: string[] = [];
  if (kind === 'pool') {
    const pool = currentBase as NodePool;
    const syncRes = await syncTemplatesReferencingPool(env, buildBuiltinPoolRefFromKey(key), {
      snapshotSummary: {
        key: 'i18n',
        zhCN: `内置节点池「${pool.name}」已恢复默认`,
        zhTW: `內建節點池「${pool.name}」已恢復預設`,
        en: `Built-in pool "${pool.name}" reset to defaults`,
      },
      timestamp,
    });
    updatedTemplateIds = syncRes.updatedTemplateIds;
  }

  return {
    reset: true,
    kind,
    key,
    effective: structuredClone(currentBase),
    updatedTemplateIds,
  };
}

/**
 * Adopts the latest upstream built-in definition for `(kind, key)`:
 * - Replays surviving user edits against the new built-in base
 * - Marks ops whose targets no longer exist as `status: 'orphaned'` with plain UI reason
 * - Records both pre-adopt and post-adopt `builtin-edit` snapshots
 * - Updates `base_fingerprint`, `base_body`, and `ops` to surviving ops
 */
export async function adoptUpstreamBuiltinEdit(
  env: Env,
  rawKind: string,
  key: string,
  locale: BuiltinEditLocale = 'zh-CN',
): Promise<BuiltinEditAdoptResult> {
  const kind = assertEditableBuiltinKind(rawKind);
  const newBase = getRawBuiltinObject(kind, key);
  const repos = createRepositories(env.DB);
  const existing = await repos.builtinEdits.find(kind, key);
  const newFingerprint = await computeBuiltinFingerprint(newBase);
  const { activeBase: prevBase } = await resolveBaseForEdit(kind, newBase, existing);
  const prevOps = existing?.ops ?? [];
  const prevApplied = prevOps.length > 0 ? applyBuiltinEditOps(kind, prevBase, prevOps) : null;
  const prevEffective = prevApplied && prevApplied.ok ? prevApplied.resolved : structuredClone(prevBase);

  const preTimestamp = now();
  const postTimestamp = now();
  const objectId = builtinEditSnapshotObjectId(kind, key);

  // Snapshot BEFORE adopting upstream built-in
  await recordSnapshot(env, {
    kind: 'builtin-edit',
    objectId,
    reason: 'save',
    body: buildBuiltinEditSnapshotBody({
      kind,
      key,
      ops: prevOps,
      baseFingerprint: existing?.baseFingerprint ?? newFingerprint,
      baseBody: existing?.baseBody ?? prevBase,
      effective: prevEffective,
    }),
    summary: { key: 'beforeAdoptUpstream' },
    createdAt: preTimestamp,
  });

  const replay = replayBuiltinEditOpsOnUpstream(kind, newBase, prevOps);
  const orphanedLabel = getOrphanedOpLabel(locale);
  const localizedOpResults: BuiltinEditOpStatus[] = replay.opResults.map((item) =>
    item.status === 'orphaned' ? { ...item, error: orphanedLabel } : item,
  );
  const orphanedOps = replay.orphanedOps.map((item) => ({
    index: item.index,
    op: item.op,
    status: 'orphaned' as const,
    reason: orphanedLabel,
    description: describeOp(item.op, prevBase, locale),
  }));

  if (replay.survivingOps.length === 0) {
    if (existing) {
      await repos.builtinEdits.delete(kind, key);
    }
  } else {
    await repos.builtinEdits.upsert({
      kind,
      key,
      ops: JSON.stringify(replay.survivingOps),
      baseFingerprint: newFingerprint,
      baseBody: JSON.stringify(newBase),
      updatedAt: postTimestamp,
    });
  }

  // Snapshot AFTER adopting upstream built-in
  await recordSnapshot(env, {
    kind: 'builtin-edit',
    objectId,
    reason: 'save',
    body: buildBuiltinEditSnapshotBody({
      kind,
      key,
      ops: replay.survivingOps,
      baseFingerprint: newFingerprint,
      baseBody: newBase,
      effective: replay.resolved,
    }),
    summary:
      replay.survivingOps.length === 0
        ? { key: 'adoptedUpstreamDefault' }
        : {
            key: 'i18n',
            zhCN: summarizeBuiltinEditOps(replay.survivingOps, newBase, 'zh-CN'),
            zhTW: summarizeBuiltinEditOps(replay.survivingOps, newBase, 'zh-TW'),
            en: summarizeBuiltinEditOps(replay.survivingOps, newBase, 'en'),
          },
    createdAt: postTimestamp,
  });

  let updatedTemplateIds: string[] = [];
  if (kind === 'pool') {
    const resolvedPool = replay.resolved as NodePool;
    const syncRes = await syncTemplatesReferencingPool(env, buildBuiltinPoolRefFromKey(key), {
      snapshotSummary: { key: 'builtinPoolUpdatedUpstream', poolName: resolvedPool.name },
      timestamp: postTimestamp,
    });
    updatedTemplateIds = syncRes.updatedTemplateIds;
  }

  const view = assembleBuiltinEditView({
    kind,
    key,
    base: newBase,
    ops: replay.survivingOps,
    locale,
    upstreamChanged: false,
    updatedAt: replay.survivingOps.length > 0 ? postTimestamp : null,
  });

  return {
    ...view,
    adopted: true,
    appliedOps: replay.appliedOps,
    orphanedOps,
    opResults: localizedOpResults,
    updatedTemplateIds,
  };
}
