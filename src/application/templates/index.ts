import { resolveGeoSources, type StarterTemplateTier } from '../../builtin';
import {
  loadEffectiveBuiltinModules,
  loadEffectiveBuiltinTemplates,
  resolveEffectiveStarterTemplate,
} from '../builtin-edits';
import {
  createRepositories,
  TEMPLATE_VERSION_RETENTION,
  type TemplateVersionRecord,
  type TemplateVersionSummary,
} from '../../data/repositories';
import { summarizeRulesetBehaviors } from '../../domain/formatters';
import { id, slugify } from '../../domain/rules/slug';
import { diffSnapshotObjects, summarizeChangedFields } from '../../domain/snapshots';
import {
  applyOverlay,
  buildDefaultIconPack,
  buildIconPackEntries,
  compileTemplate,
  importMihomoYaml,
  importSubconverterIni,
  lintTemplate,
  probeTemplate,
  rebaseOverlay,
  parseIconPackPayload,
  resolveIconPackOrder,
  resolveOverlayConflicts,
  resolveTemplateCards,
  validateModuleCombination,
  type CompiledConfigResult,
  type ConflictResolution,
  type EnhancementModule,
  type IconPackEntry,
  type ImportedTemplateResult,
  type ImportSourceFormat,
  type LintReport,
  type LintTemplateInput,
  type OverlayConflict,
  type ProbeRequestMeta,
  type ProbeResult,
  type ProbeRuleEntry,
  type RebaseDiff,
} from '../../domain/templates';
import { migrateTemplateBody, prepareTemplateBodyForStorage } from '../../domain/templates/pools';
import { safeFetchText } from '../../infrastructure/http/fetch';
import { rewriteGithubUrl } from '../../lib/github-mirror';
import {
  SUPPORTED_TEMPLATE_CLIENTS,
  TEMPLATE_CLIENTS,
  type OutputProfile,
  type TemplateClientId,
} from '../../shared/clients';
import { AppError } from '../../shared/errors';
import type { AppCard, RemoteRuleBehavior } from '../../shared/schemas/card';
import type {
  TemplateBaseKind,
  TemplateBody,
  TemplateGroupMode,
  TemplateOverlay,
  TemplateRecord,
} from '../../shared/schemas/template';
import type { Env } from '../../types';
import { loadCardLookup } from '../cards';
import { loadCatalogIndexMap } from '../catalog';
import { prepareTemplatePoolsForSave } from '../pools';
import { now } from '../rulesets';
import { recordSnapshot } from '../snapshots';

export const SUPPORTED_COMPILER_CLIENTS = new Set<TemplateClientId>(SUPPORTED_TEMPLATE_CLIENTS);

export type ListTemplatesOptions = {
  query?: string;
  cursor?: string;
  limit?: number;
};

export type ListTemplatesResult = {
  templates: TemplateRecord[];
  starters: readonly TemplateRecord[];
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
};

export type CreateTemplateInput = {
  name?: string;
  slug?: string;
  description?: string;
  starterTier?: StarterTemplateTier;
  groupMode?: TemplateGroupMode;
  output?: OutputProfile;
  baseKind?: TemplateBaseKind;
  baseSourceUrl?: string;
  baseBody?: TemplateBody;
  overlay?: TemplateOverlay;
  note?: string;
};

export type UpdateTemplateInput = {
  name?: string;
  slug?: string;
  description?: string;
  baseKind?: TemplateBaseKind;
  baseSourceUrl?: string | null;
  baseBody?: TemplateBody;
  overlay?: TemplateOverlay;
  note?: string;
};

export type ImportTemplateInput = {
  format: ImportSourceFormat;
  content?: string;
  sourceUrl?: string;
  name?: string;
  slug?: string;
  description?: string;
  save?: boolean;
  note?: string;
};

export type RebaseTemplateInput = {
  baseBody?: TemplateBody;
  format?: ImportSourceFormat;
  content?: string;
  sourceUrl?: string;
  resolutions?: ConflictResolution[];
  apply?: boolean;
  note?: string;
};

export type TemplateRulesetRuntimeContext = {
  rulesetRules: Map<string, ProbeRuleEntry[]>;
  rulesetBehaviors: Map<string, Partial<Record<RemoteRuleBehavior, number>>>;
  rulesetUpdatedAt: Map<string, string>;
};

const DEFAULT_BLANK_BODY: TemplateBody = {
  slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
  pools: [],
  complexity: 'advanced',
  cards: [],
  groupMode: 'select',
  final: { kind: 'builtin', id: 'DIRECT' },
  output: 'full',
  dns: { mode: 'fake-ip' },
  modules: [{ id: 'ip-no-resolve', enabled: true }],
};

function decodeOffsetCursor(raw?: string): number {
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new AppError('VALIDATION_FAILED', '分页游标无效。');
  }
  return parsed;
}

async function resolveUniqueTemplateSlug(
  env: Env,
  preferred: string,
  explicit: boolean,
  excludeTemplateId?: string,
): Promise<string> {
  const base = slugify(preferred).toLowerCase();
  const existing = await createRepositories(env.DB).templates.findBySlug(base);
  if (!existing || existing.id === excludeTemplateId) return base;
  if (explicit) {
    throw new AppError('CONFLICT', `模板标识 ${base} 已存在。`);
  }
  const all = await createRepositories(env.DB).templates.listAll();
  const taken = new Set(all.filter((item) => item.id !== excludeTemplateId).map((item) => item.slug.toLowerCase()));
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

function assertValidModuleCombination(body: TemplateBody, moduleRegistry?: readonly EnhancementModule[]): void {
  const validation = validateModuleCombination(body.modules, moduleRegistry);
  if (!validation.ok) {
    const summary = validation.errors.map((err) => err.message).join('；');
    throw new AppError('VALIDATION_FAILED', summary || '增强模块配置存在冲突。', {
      moduleErrors: validation.errors,
    });
  }
}

/**
 * Collects every `ruleset` ID referenced by the enabled cards of `body`.
 */
export function collectReferencedRulesetIds(body: TemplateBody, cards: Map<string, AppCard>): string[] {
  const resolved = resolveTemplateCards(body, cards);
  const ids = new Set<string>();
  for (const card of resolved.cards) {
    if (!card.enabled) continue;
    for (const matcher of card.effective.matchers) {
      if (matcher.kind === 'ruleset') {
        ids.add(matcher.ruleSetId);
      }
    }
  }
  return [...ids].sort();
}

/**
 * Loads rules, behavior breakdowns, and updatedAt timestamps ONLY for rulesets
 * actually referenced by `body` (no full-table scan).
 */
export async function loadTemplateRulesetContext(
  env: Env,
  body: TemplateBody,
  cards: Map<string, AppCard>,
): Promise<TemplateRulesetRuntimeContext> {
  const repos = createRepositories(env.DB);
  const referencedIds = collectReferencedRulesetIds(body, cards);
  const rulesetRules = new Map<string, ProbeRuleEntry[]>();
  const rulesetBehaviors = new Map<string, Partial<Record<RemoteRuleBehavior, number>>>();
  const rulesetUpdatedAt = new Map<string, string>();

  if (referencedIds.length === 0) {
    return { rulesetRules, rulesetBehaviors, rulesetUpdatedAt };
  }

  for (const ruleSetId of referencedIds) {
    const row = (await repos.rulesets.findById(ruleSetId)) ?? (await repos.rulesets.findBySlug(ruleSetId));
    if (!row) continue;
    rulesetUpdatedAt.set(ruleSetId, row.updatedAt);

    const [categoryRules, sources] = await Promise.all([
      repos.rules.listByCategory(row.id),
      repos.sources.listByCategory(row.id),
    ]);
    const disabledSourceIds = new Set(sources.filter((s) => !s.enabled).map((s) => s.id));
    const activeRules = categoryRules.filter(
      (rule) => rule.enabled && (!rule.sourceId || !disabledSourceIds.has(rule.sourceId)),
    );
    rulesetRules.set(
      ruleSetId,
      activeRules.map((rule) => ({
        type: rule.type,
        value: rule.value,
        ...(rule.options ? { options: rule.options } : {}),
      })),
    );
    rulesetBehaviors.set(ruleSetId, summarizeRulesetBehaviors(activeRules));
  }

  return { rulesetRules, rulesetBehaviors, rulesetUpdatedAt };
}

/**
 * Reads cached icon pack entries before compilation (never fetches on the request path).
 *
 * Packs are resolved in the configured priority order with disabled packs dropped (built-in
 * Qure / lige first, extension URLs after). Index matching is on by default and tags every
 * entry with its pack key so `recognizeGroupIcon` matches keywords across packs in priority
 * order; turning it off restores the 1.0.x precedence (extension packs, cached Qure, then the
 * built-in Qure fallback). The GitHub mirror URL applies to every icon URL.
 */
export async function loadCachedIconPackEntries(env: Env): Promise<IconPackEntry[]> {
  const repos = createRepositories(env.DB);
  const settings = await repos.settings.getAll();
  const order = resolveIconPackOrder(settings);
  const cached = new Map<string, IconPackEntry[]>();
  for (const pack of order) {
    if (!pack.sourceUrl) continue;
    const row = await repos.iconPacks.findByUrl(pack.sourceUrl);
    if (!row?.payload) continue;
    try {
      const entries = parseIconPackPayload(JSON.parse(row.payload));
      if (entries.length > 0) cached.set(pack.key, entries);
    } catch {
      // Ignore malformed cache rows; the built-in fallback below still applies.
    }
  }

  return buildIconPackEntries({
    order,
    cached,
    // Built-in QureColor fallback keeps icons working before the first cache refresh.
    defaultQureEntries: buildDefaultIconPack(),
    githubMirrorUrl: settings.githubMirrorUrl,
    indexMatching: settings.iconPackIndexMatching,
  });
}

export async function listTemplates(env: Env, options: ListTemplatesOptions = {}): Promise<ListTemplatesResult> {
  let list = await createRepositories(env.DB).templates.listAll();
  const query = options.query?.trim().toLowerCase();
  if (query) {
    list = list.filter(
      (item) =>
        item.id.toLowerCase().includes(query) ||
        item.slug.toLowerCase().includes(query) ||
        item.name.toLowerCase().includes(query) ||
        item.description.toLowerCase().includes(query),
    );
  }
  const total = list.length;
  const offset = decodeOffsetCursor(options.cursor);
  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 100), 200));
  const slice = list.slice(offset, offset + limit);
  const nextOffset = offset + slice.length;
  const hasMore = nextOffset < total;

  const { starters } = await loadEffectiveBuiltinTemplates(env);

  return {
    templates: slice,
    starters,
    total,
    nextCursor: hasMore ? String(nextOffset) : null,
    hasMore,
  };
}

export async function getTemplateById(
  env: Env,
  templateId: string,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  overlayConflicts: OverlayConflict[];
}> {
  const template = await createRepositories(env.DB).templates.findById(templateId);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const applied = applyOverlay(template.baseBody, template.overlay);
  return {
    template,
    resolvedBody: applied.resolved,
    overlayConflicts: applied.conflicts,
  };
}

export async function createTemplate(
  env: Env,
  input: CreateTemplateInput,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  version: number;
  overlayConflicts: OverlayConflict[];
  lint: LintReport;
}> {
  const [starter, { modules: effectiveModules }] = await Promise.all([
    input.starterTier
      ? resolveEffectiveStarterTemplate(env, input.starterTier, {
          groupMode: input.groupMode,
          output: input.output,
        })
      : Promise.resolve(undefined),
    loadEffectiveBuiltinModules(env),
  ]);

  const name = input.name?.trim() || starter?.name || '';
  if (!name) throw new AppError('VALIDATION_FAILED', '模板名称不能为空。');

  const description = input.description ?? starter?.description ?? '';
  const baseKind: TemplateBaseKind = input.baseKind ?? (starter ? 'builtin' : 'blank');
  const rawBaseBody: TemplateBody = structuredClone(input.baseBody ?? starter?.baseBody ?? DEFAULT_BLANK_BODY);
  if (input.groupMode) rawBaseBody.groupMode = input.groupMode;
  if (input.output) rawBaseBody.output = input.output;
  const timestamp = now();
  const slug = await resolveUniqueTemplateSlug(env, input.slug || starter?.slug || name, Boolean(input.slug));
  const baseBody = await prepareTemplatePoolsForSave(env, rawBaseBody, {
    hints: {
      starterTier: input.starterTier,
      slug,
    },
    timestamp,
  });
  const overlay: TemplateOverlay = input.overlay ?? [];

  const applied = applyOverlay(baseBody, overlay);
  assertValidModuleCombination(applied.resolved, effectiveModules);
  const resolvedBody = prepareTemplateBodyForStorage(applied.resolved, {
    starterTier: input.starterTier,
    slug,
  });

  const templateId = id('tpl');

  const repos = createRepositories(env.DB);
  await repos.templates.create({
    id: templateId,
    slug,
    name,
    description,
    baseKind,
    baseSourceUrl: input.baseSourceUrl ?? null,
    baseBody: JSON.stringify(baseBody),
    overlay: JSON.stringify(overlay),
    currentVersion: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  await recordSnapshot(env, {
    kind: 'template',
    objectId: templateId,
    reason: 'save',
    body: resolvedBody,
    summary: input.note?.trim() || '初始创建',
    createdAt: timestamp,
  });

  const template = await repos.templates.findById(templateId);
  if (!template) throw new AppError('INTERNAL', '创建模板失败。');

  const [cards, catalogIndex] = await Promise.all([loadCardLookup(env), loadCatalogIndexMap(env)]);
  const lint = lintTemplate({ body: resolvedBody, cards, catalogIndex });

  return {
    template,
    resolvedBody,
    version: 1,
    overlayConflicts: applied.conflicts,
    lint,
  };
}

export async function updateTemplate(
  env: Env,
  templateId: string,
  patch: UpdateTemplateInput,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  version: number;
  overlayConflicts: OverlayConflict[];
  lint: LintReport;
}> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  const nextSlug =
    patch.slug !== undefined && patch.slug.trim() !== existing.slug
      ? await resolveUniqueTemplateSlug(env, patch.slug, true, existing.id)
      : existing.slug;
  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  const nextDescription = patch.description !== undefined ? patch.description : existing.description;
  const nextBaseKind = patch.baseKind ?? existing.baseKind;
  const nextBaseSourceUrl =
    patch.baseSourceUrl === undefined ? (existing.baseSourceUrl ?? null) : patch.baseSourceUrl?.trim() || null;
  const timestamp = now();
  const nextBaseBody = patch.baseBody
    ? await prepareTemplatePoolsForSave(env, patch.baseBody, {
        existingBody: existing.baseBody,
        hints: { slug: nextSlug },
        timestamp,
      })
    : existing.baseBody;
  const nextOverlay = patch.overlay ?? existing.overlay;

  const applied = applyOverlay(nextBaseBody, nextOverlay);
  const { modules: effectiveModules } = await loadEffectiveBuiltinModules(env);
  assertValidModuleCombination(applied.resolved, effectiveModules);
  const nextResolvedBody = prepareTemplateBodyForStorage(applied.resolved, { slug: nextSlug });

  const previousResolvedBody = applyOverlay(existing.baseBody, existing.overlay).resolved;
  const changedFields = diffSnapshotObjects(previousResolvedBody, nextResolvedBody).changedFields;
  if (nextName !== existing.name) changedFields.unshift('name');
  if (nextDescription !== existing.description) changedFields.unshift('description');
  if (nextSlug !== existing.slug) changedFields.unshift('slug');

  await repos.templates.saveSnapshotState({
    id: existing.id,
    slug: nextSlug,
    name: nextName,
    description: nextDescription,
    baseKind: nextBaseKind,
    baseSourceUrl: nextBaseSourceUrl,
    baseBody: JSON.stringify(nextBaseBody),
    overlay: JSON.stringify(nextOverlay),
    updatedAt: timestamp,
  });

  await recordSnapshot(env, {
    kind: 'template',
    objectId: existing.id,
    reason: 'save',
    body: nextResolvedBody,
    summary: patch.note?.trim() || summarizeChangedFields(changedFields),
    createdAt: timestamp,
  });

  const template = await repos.templates.findById(existing.id);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  const [cards, catalogIndex] = await Promise.all([loadCardLookup(env), loadCatalogIndexMap(env)]);
  const lint = lintTemplate({
    body: nextResolvedBody,
    cards,
    previousBody: previousResolvedBody,
    catalogIndex,
  });

  return {
    template,
    resolvedBody: nextResolvedBody,
    version: template.currentVersion,
    overlayConflicts: applied.conflicts,
    lint,
  };
}

export async function deleteTemplate(env: Env, templateId: string): Promise<{ deletedId: string }> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  const refs = await repos.publications.listByTemplateId(existing.id);
  if (refs.length > 0) {
    throw new AppError('CONFLICT', '该模板仍被发布引用，请先删除或修改相关发布。', {
      publicationIds: refs.map((item) => item.id),
    });
  }
  await repos.templates.deleteById(existing.id);
  return { deletedId: existing.id };
}

async function runImporter(
  format: ImportSourceFormat,
  content: string | undefined,
  sourceUrl: string | undefined,
  name?: string,
): Promise<ImportedTemplateResult> {
  let rawText = content;
  if (rawText === undefined || rawText.trim().length === 0) {
    if (!sourceUrl?.trim()) {
      throw new AppError('VALIDATION_FAILED', '请提供导入内容或上游地址。');
    }
    const fetched = await safeFetchText(sourceUrl.trim(), {
      headers: { accept: 'text/plain, text/yaml, application/x-yaml, */*' },
    });
    if (!fetched.ok) {
      throw new AppError('UPSTREAM_FAILED', `拉取上游模板失败（HTTP ${fetched.status}）。`);
    }
    rawText = fetched.text;
  }

  return format === 'acl4ssr-ini' ? importSubconverterIni(rawText, { name }) : importMihomoYaml(rawText, { name });
}

export async function importTemplate(
  env: Env,
  input: ImportTemplateInput,
): Promise<
  | { saved: false; imported: ImportedTemplateResult }
  | {
      saved: true;
      template: TemplateRecord;
      resolvedBody: TemplateBody;
      cards: AppCard[];
      report: ImportedTemplateResult['report'];
    }
> {
  const imported = await runImporter(input.format, input.content, input.sourceUrl, input.name);
  if (input.save === false) {
    return { saved: false, imported };
  }

  const repos = createRepositories(env.DB);
  const existingLookup = await loadCardLookup(env);
  const takenSlugs = new Set([...existingLookup.values()].map((c) => c.slug.toLowerCase()));
  const timestamp = now();
  const savedCards: AppCard[] = [];

  // Persist imported custom cards that do not already exist in the card library.
  for (const card of imported.cards) {
    if (existingLookup.has(card.id)) continue;
    let cardSlug = slugify(card.slug || card.name).toLowerCase();
    if (takenSlugs.has(cardSlug)) {
      let suffix = 2;
      while (takenSlugs.has(`${cardSlug}-${suffix}`)) suffix += 1;
      cardSlug = `${cardSlug}-${suffix}`;
    }
    takenSlugs.add(cardSlug);

    await repos.cards.create({
      id: card.id,
      slug: cardSlug,
      name: card.name,
      icon: card.icon ?? null,
      category: card.category,
      body: JSON.stringify({
        stage: card.stage,
        group: card.group,
        matchers: card.matchers,
        ...(card.hidden !== undefined ? { hidden: card.hidden } : {}),
      }),
      origin: 'user',
      forkedFrom: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const stored = await repos.cards.findById(card.id);
    if (stored) savedCards.push(stored);
  }

  const templateId = id('tpl');
  const templateName = input.name?.trim() || imported.name;
  const slug = await resolveUniqueTemplateSlug(env, input.slug || templateName, Boolean(input.slug));

  const storedImportedBody = await prepareTemplatePoolsForSave(env, imported.body, {
    hints: { slug },
    timestamp,
  });

  await repos.templates.create({
    id: templateId,
    slug,
    name: templateName,
    description: input.description ?? `导入自 ${input.format}`,
    baseKind: imported.baseKind,
    baseSourceUrl: input.sourceUrl?.trim() || null,
    baseBody: JSON.stringify(storedImportedBody),
    overlay: '[]',
    currentVersion: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  await recordSnapshot(env, {
    kind: 'template',
    objectId: templateId,
    reason: 'import',
    body: storedImportedBody,
    summary: input.note?.trim() || `导入 ${input.format}`,
    createdAt: timestamp,
  });

  const template = await repos.templates.findById(templateId);
  if (!template) throw new AppError('INTERNAL', '导入模板失败。');

  return {
    saved: true,
    template,
    resolvedBody: storedImportedBody,
    cards: savedCards,
    report: imported.report,
  };
}

export async function rebaseTemplate(
  env: Env,
  templateId: string,
  input: RebaseTemplateInput,
): Promise<
  | {
      applied: false;
      resolvedBody: TemplateBody;
      diff: RebaseDiff;
      conflicts: OverlayConflict[];
      hasConflicts: boolean;
    }
  | {
      applied: true;
      template: TemplateRecord;
      resolvedBody: TemplateBody;
      version: number;
      diff: RebaseDiff;
      conflicts: OverlayConflict[];
    }
> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  let newBaseBody = input.baseBody;
  let newBaseSourceUrl = input.sourceUrl?.trim() || existing.baseSourceUrl || null;
  if (!newBaseBody) {
    const format: ImportSourceFormat | undefined =
      input.format ??
      (existing.baseKind === 'acl4ssr-ini' || existing.baseKind === 'mihomo-yaml' ? existing.baseKind : undefined);
    if (!format) {
      throw new AppError('VALIDATION_FAILED', '请提供新的 baseBody 或指定导入格式（acl4ssr-ini / mihomo-yaml）。');
    }
    const imported = await runImporter(format, input.content, newBaseSourceUrl ?? undefined, existing.name);
    newBaseBody = imported.body;
    if (input.sourceUrl?.trim()) newBaseSourceUrl = input.sourceUrl.trim();
  }

  const normalizedBaseBody = migrateTemplateBody(newBaseBody, { slug: existing.slug });
  const rebaseResult = rebaseOverlay(existing.baseBody, normalizedBaseBody, existing.overlay);
  let nextOverlay = existing.overlay;
  let finalResolved = rebaseResult.resolved;
  let finalConflicts = rebaseResult.conflicts;

  if (input.resolutions && input.resolutions.length > 0) {
    nextOverlay = resolveOverlayConflicts(existing.overlay, input.resolutions);
    const appliedAfterResolve = applyOverlay(normalizedBaseBody, nextOverlay);
    finalResolved = appliedAfterResolve.resolved;
    finalConflicts = appliedAfterResolve.conflicts;
  }

  if (input.apply === false || (finalConflicts.length > 0 && (!input.resolutions || input.resolutions.length === 0))) {
    return {
      applied: false,
      resolvedBody: finalResolved,
      diff: rebaseResult.diff,
      conflicts: finalConflicts,
      hasConflicts: finalConflicts.length > 0,
    };
  }

  assertValidModuleCombination(finalResolved);
  const previousResolved = applyOverlay(existing.baseBody, existing.overlay).resolved;
  const timestamp = now();
  const storedBaseBody = await prepareTemplatePoolsForSave(env, normalizedBaseBody, {
    existingBody: existing.baseBody,
    hints: { slug: existing.slug },
    timestamp,
  });
  const storedResolvedBody = prepareTemplateBodyForStorage(applyOverlay(storedBaseBody, nextOverlay).resolved, {
    slug: existing.slug,
  });
  const changedFields = diffSnapshotObjects(previousResolved, storedResolvedBody).changedFields;

  await repos.templates.saveSnapshotState({
    id: existing.id,
    slug: existing.slug,
    name: existing.name,
    description: existing.description,
    baseKind: existing.baseKind,
    baseSourceUrl: newBaseSourceUrl,
    baseBody: JSON.stringify(storedBaseBody),
    overlay: JSON.stringify(nextOverlay),
    updatedAt: timestamp,
  });

  await recordSnapshot(env, {
    kind: 'template',
    objectId: existing.id,
    reason: 'save',
    body: storedResolvedBody,
    summary: input.note?.trim() || summarizeChangedFields(changedFields),
    createdAt: timestamp,
  });

  const template = await repos.templates.findById(existing.id);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  return {
    applied: true,
    template,
    resolvedBody: storedResolvedBody,
    version: template.currentVersion,
    diff: rebaseResult.diff,
    conflicts: finalConflicts,
  };
}

export async function listTemplateVersions(env: Env, templateId: string): Promise<TemplateVersionSummary[]> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  return repos.templates.listVersions(templateId, TEMPLATE_VERSION_RETENTION);
}

export async function getTemplateVersion(
  env: Env,
  templateId: string,
  version: number,
): Promise<TemplateVersionRecord> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const record = await repos.templates.findVersion(templateId, version);
  if (!record) throw new AppError('NOT_FOUND', `模板版本 v${version} 不存在。`);
  return record;
}

export async function restoreTemplateVersion(
  env: Env,
  templateId: string,
  version: number,
  note?: string,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  version: number;
  restoredFrom: number;
}> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const target = await repos.templates.findVersion(templateId, version);
  if (!target) throw new AppError('NOT_FOUND', `模板版本 v${version} 不存在。`);

  const currentResolved = applyOverlay(existing.baseBody, existing.overlay).resolved;
  const preRestoreTimestamp = now();
  await recordSnapshot(env, {
    kind: 'template',
    objectId: existing.id,
    reason: 'save',
    body: currentResolved,
    summary: '还原前自动保存',
    createdAt: preRestoreTimestamp,
  });

  const timestamp = now();
  const restoredBody = await prepareTemplatePoolsForSave(env, target.resolvedBody, {
    existingBody: existing.baseBody,
    hints: { slug: existing.slug },
    timestamp,
    preserveSnapshotPoolContent: true,
  });

  await repos.templates.saveSnapshotState({
    id: existing.id,
    slug: existing.slug,
    name: existing.name,
    description: existing.description,
    baseKind: existing.baseKind,
    baseSourceUrl: existing.baseSourceUrl ?? null,
    baseBody: JSON.stringify(restoredBody),
    overlay: '[]',
    updatedAt: timestamp,
  });

  await recordSnapshot(env, {
    kind: 'template',
    objectId: existing.id,
    reason: 'restore',
    body: restoredBody,
    summary: note?.trim() || `还原自 ${target.createdAt}`,
    createdAt: timestamp,
  });

  const template = await repos.templates.findById(existing.id);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  return {
    template,
    resolvedBody: restoredBody,
    version: template.currentVersion,
    restoredFrom: version,
  };
}

export async function lintTemplateById(
  env: Env,
  templateId: string,
  input: {
    body?: TemplateBody;
    overlay?: TemplateOverlay;
    previousBody?: TemplateBody;
    previousCards?: LintTemplateInput['previousCards'];
    clients?: TemplateClientId[];
    nodeNamesBySlot?: Record<string, string[]>;
    nodeNames?: string[];
    sampleTargets?: string[];
  } = {},
): Promise<{ report: LintReport }> {
  const { template, resolvedBody } = await getTemplateById(env, templateId);
  const effectiveBody = input.body
    ? input.overlay
      ? applyOverlay(input.body, input.overlay).resolved
      : input.body
    : input.overlay
      ? applyOverlay(template.baseBody, input.overlay).resolved
      : resolvedBody;

  const [cards, catalogIndex] = await Promise.all([loadCardLookup(env), loadCatalogIndexMap(env)]);
  const rulesetCtx = await loadTemplateRulesetContext(env, effectiveBody, cards);

  const report = lintTemplate({
    body: effectiveBody,
    cards,
    previousBody: input.previousBody,
    previousCards: input.previousCards,
    clients: input.clients,
    nodeNamesBySlot: input.nodeNamesBySlot,
    nodeNames: input.nodeNames,
    caches: {
      rulesetRules: rulesetCtx.rulesetRules,
      catalogIndex,
    },
    catalogIndex,
    sampleTargets: input.sampleTargets,
  });

  return { report };
}

export async function probeTemplateById(
  env: Env,
  templateId: string,
  input: {
    target: string;
    meta?: ProbeRequestMeta;
    body?: TemplateBody;
    overlay?: TemplateOverlay;
  },
): Promise<{ result: ProbeResult }> {
  const { template, resolvedBody } = await getTemplateById(env, templateId);
  const effectiveBody = input.body
    ? input.overlay
      ? applyOverlay(input.body, input.overlay).resolved
      : input.body
    : input.overlay
      ? applyOverlay(template.baseBody, input.overlay).resolved
      : resolvedBody;

  const [cards, catalogIndex] = await Promise.all([loadCardLookup(env), loadCatalogIndexMap(env)]);
  const rulesetCtx = await loadTemplateRulesetContext(env, effectiveBody, cards);

  const result = probeTemplate({
    target: input.target,
    body: effectiveBody,
    cards,
    meta: input.meta,
    caches: {
      rulesetRules: rulesetCtx.rulesetRules,
      catalogIndex,
    },
  });

  return { result };
}

export async function previewTemplateById(
  env: Env,
  templateId: string,
  options: {
    client: TemplateClientId;
    output?: OutputProfile;
    body?: TemplateBody;
    overlay?: TemplateOverlay;
    baseUrl?: string;
    experimentalFullConfig?: boolean;
  },
): Promise<CompiledConfigResult> {
  if (!SUPPORTED_COMPILER_CLIENTS.has(options.client)) {
    const supportedLabels = SUPPORTED_TEMPLATE_CLIENTS.map((id) => TEMPLATE_CLIENTS[id].label).join(' / ');
    throw new AppError(
      'NOT_FOUND',
      `客户端 ${TEMPLATE_CLIENTS[options.client].label} 尚未支持编译预览，当前仅支持 ${supportedLabels}。`,
      { client: options.client, supportedClients: [...SUPPORTED_COMPILER_CLIENTS] },
    );
  }

  const { template, resolvedBody } = await getTemplateById(env, templateId);
  const effectiveBody = options.body
    ? options.overlay
      ? applyOverlay(options.body, options.overlay).resolved
      : options.body
    : options.overlay
      ? applyOverlay(template.baseBody, options.overlay).resolved
      : resolvedBody;

  const [cards, catalogIndex, iconPack, settings, { modules: effectiveModules }] = await Promise.all([
    loadCardLookup(env),
    loadCatalogIndexMap(env),
    loadCachedIconPackEntries(env),
    createRepositories(env.DB).settings.getAll(),
    loadEffectiveBuiltinModules(env),
  ]);
  const rulesetCtx = await loadTemplateRulesetContext(env, effectiveBody, cards);

  return compileTemplate(options.client, {
    body: effectiveBody,
    cards,
    templateName: template.name,
    generatedAt: template.updatedAt,
    output: options.output ?? effectiveBody.output,
    catalogIndex,
    rulesetBehaviors: rulesetCtx.rulesetBehaviors,
    baseUrl: options.baseUrl,
    iconPack,
    githubMirrorUrl: settings.githubMirrorUrl || undefined,
    geoSources: resolveGeoSources(settings),
    experimentalFullConfig: options.experimentalFullConfig,
    moduleRegistry: effectiveModules,
  });
}

export {
  previewSubscription,
  quickCreateTemplate,
  type PreviewSubscriptionBatchItemResult,
  type PreviewSubscriptionBatchResult,
  type PreviewSubscriptionOptions,
  type PreviewSubscriptionRegionStat,
  type PreviewSubscriptionResult,
  type QuickCreatePublicationLink,
  type QuickCreateSubscriptionSummary,
  type QuickCreateTemplateOptions,
  type QuickCreateTemplateResult,
  type QuickCreateTemplateServiceInput,
} from './quick-create';
export {
  getSimpleTemplateView,
  patchSimpleTemplateView,
  type SimpleTemplateNodeRegionStat,
  type SimpleTemplateNodesView,
  type SimpleTemplateOutputItem,
  type SimpleTemplateOutputLink,
  type SimpleTemplateSubscriptionItem,
  type SimpleTemplateView,
  type SimpleTemplateViewOptions,
} from './simple-view';
