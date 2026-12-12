import {
  filterCommunityCatalog,
  getCommunityCatalogEntry,
  isLinkOnlyCommunityEntry,
  type CommunityCatalogCapability,
  type CommunityCatalogEntry,
  type CommunityCatalogImportEntry,
  type CommunityCatalogKind,
  type CommunityCatalogSource,
} from '../../builtin/community-catalog';
import { createRepositories } from '../../data/repositories';
import { id, slugify } from '../../domain/rules/slug';
import { diffSnapshotObjects } from '../../domain/snapshots';
import {
  alignImportedCardIdentities,
  applyOverlay,
  computeImportSourceKey,
  importMihomoYaml,
  importSubconverterIni,
  rebaseOverlay,
  remapTemplateBodyCardIds,
  resolveCardIdentityResolutions,
  resolveOverlayConflicts,
  resolveTemplateSourceKey,
  stampCardSourceIdentity,
  validateModuleCombination,
  type CardIdentityConflict,
  type CardIdentityResolution,
  type ConflictResolution,
  type ImportCompatibilityReport,
  type ImportSourceFormat,
  type ImportedTemplateResult,
  type OverlayConflict,
  type RebaseDiff,
} from '../../domain/templates';
import { buildTemplateCardMap } from '../../domain/templates/model';
import { migrateTemplateBody, prepareTemplateBodyForStorage } from '../../domain/templates/pools';
import { safeFetchText, type DnsResolver } from '../../infrastructure/http/fetch';
import { rewriteGithubUrl } from '../../lib/github-mirror';
import type { AppId } from '../../shared/apps';
import type {
  CommunityAssetKind,
  CommunityNativeTarget,
  CommunitySourceClass,
  CommunitySourceFormat,
} from '../../shared/community-template-catalog';
import { AppError } from '../../shared/errors';
import { importNativeRouting } from '../../domain/templates/importers/native-routing';
import { importNativeMihomo } from '../../domain/templates/importers/native-mihomo';
import { isNativeIniImportFormat } from '../../shared/template-import-formats';
import type {
  ComplexityTier,
  TemplateBody,
  TemplateGroupMode,
  TemplateOverlayOp,
  TemplateRecord,
  TemplateUpstreamMeta,
} from '../../shared/schemas/template';
import type { Env } from '../../types';
import { loadEffectiveBuiltinModules } from '../builtin-edits';
import { loadCardLookup } from '../cards';
import { prepareTemplatePoolsForSave } from '../pools';
import { now } from '../rulesets';
import { pruneSnapshotsForObject, serializeSnapshotBody, serializeSnapshotSummary } from '../snapshots/record';
import {
  assertTemplateExpectedUpdatedAt,
  nextMonotonicTimestamp,
  persistTemplateStateWithAtomicSnapshot,
  requirePersistedUpdatedAt,
} from './save';

const COMMUNITY_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const COMMUNITY_FETCH_MAX_REDIRECTS = 3;
const COMMUNITY_FETCH_TIMEOUT_MS = 15_000;

export type CommunityFetchOverrides = {
  fetchImpl?: typeof fetch;
  resolveDns?: DnsResolver;
};

const COMMUNITY_FETCH_OVERRIDES = new WeakMap<Env, CommunityFetchOverrides>();

/**
 * Registers an internal test-only fetch/DNS override for a given `Env` instance.
 * Never exposed to HTTP request parameters so SSRF protections cannot be bypassed.
 */
export function setCommunityFetchForTest(env: Env, overrides: CommunityFetchOverrides | null): void {
  if (!overrides) {
    COMMUNITY_FETCH_OVERRIDES.delete(env);
    return;
  }
  COMMUNITY_FETCH_OVERRIDES.set(env, overrides);
}

function getFetchOverrides(env: Env, overrides?: CommunityFetchOverrides): CommunityFetchOverrides {
  const registered = COMMUNITY_FETCH_OVERRIDES.get(env);
  return {
    fetchImpl: overrides?.fetchImpl ?? registered?.fetchImpl,
    resolveDns: overrides?.resolveDns ?? registered?.resolveDns,
  };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function resolveUniqueCommunitySlug(env: Env, preferred: string, explicit: boolean): Promise<string> {
  const base = slugify(preferred).toLowerCase() || `tpl-${id('c').slice(-6)}`;
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findBySlug(base);
  if (!existing) return base;
  if (explicit) {
    throw new AppError('CONFLICT', `模板标识 ${base} 已存在。`);
  }
  const all = await repos.templates.listAll();
  const taken = new Set(all.map((item) => item.slug.toLowerCase()));
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

function inferFormatFromUrl(rawUrl: string): ImportSourceFormat | undefined {
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    if (pathname.endsWith('.ini')) return 'acl4ssr-ini';
    if (pathname.endsWith('.yaml') || pathname.endsWith('.yml')) return 'mihomo-yaml';
  } catch {
    return undefined;
  }
  return undefined;
}

type ResolvedCommunitySource = {
  catalogEntry?: CommunityCatalogImportEntry;
  sourceUrl: string;
  format: ImportSourceFormat;
  sourceName: string;
  author?: string;
  repoUrl?: string;
  license?: string;
};

function resolveCommunitySourceInput(input: {
  catalogId?: string;
  url?: string;
  format?: ImportSourceFormat;
}): ResolvedCommunitySource {
  const catalogId = input.catalogId?.trim();
  const customUrl = input.url?.trim();

  if (catalogId) {
    const entry = getCommunityCatalogEntry(catalogId);
    if (!entry) {
      throw new AppError('NOT_FOUND', `未找到社区模板目录项：${catalogId}`);
    }
    if (isLinkOnlyCommunityEntry(entry)) {
      throw new AppError(
        'COMMUNITY_LINK_ONLY',
        '该社区模板仅提供上游仓库浏览链接，不支持服务端自动拉取，请前往上游仓库手动查看。',
        {
          catalogId: entry.id,
          browseUrl: entry.browseUrl,
          repositoryUrl: entry.repositoryUrl,
          spdx: entry.spdx,
        },
      );
    }
    return {
      catalogEntry: entry,
      sourceUrl: entry.rawUrl,
      format: entry.format,
      sourceName: entry.name,
      author: entry.author,
      repoUrl: entry.repositoryUrl,
      license: entry.spdx,
    };
  }

  if (!customUrl) {
    throw new AppError('VALIDATION_FAILED', '请提供 catalogId 或上游模板 url。');
  }

  const format = input.format ?? inferFormatFromUrl(customUrl);
  if (!format) {
    throw new AppError(
      'VALIDATION_FAILED',
      '无法从 URL 推断模板格式，请显式指定 format（acl4ssr-ini / mihomo-yaml）。',
    );
  }

  let derivedName = '自定义社区模板';
  try {
    const pathname = new URL(customUrl).pathname;
    const filename = pathname.split('/').filter(Boolean).pop();
    if (filename) derivedName = filename.replace(/\.(ini|ya?ml)$/i, '') || derivedName;
  } catch {
    // URL validation happens in safeFetchText
  }

  return {
    sourceUrl: customUrl,
    format,
    sourceName: derivedName,
  };
}

function trackedCommunitySource(template: TemplateRecord, writing: boolean): string {
  const meta = template.upstreamMeta;
  if (!meta) throw new AppError('VALIDATION_FAILED', '模板没有可检查的上游。');
  if (!template.baseBody.importOrigin?.familyId || !meta.catalogId) return meta.sourceUrl;
  const entry = getCommunityCatalogEntry(meta.catalogId);
  if (!entry || entry.kind !== 'import' || !entry.meta.canPreview || (writing && !entry.meta.canCreate)) {
    throw new AppError('VALIDATION_FAILED', '该原生来源已停止相应的预览或同步操作。');
  }
  if (
    entry.format !== meta.format ||
    entry.meta.variantId !== template.baseBody.importOrigin.variantId ||
    entry.spdx !== meta.license
  ) {
    throw new AppError('VALIDATION_FAILED', '上游变体、格式或许可发生变化，需要重新审核。');
  }
  return entry.rawUrl;
}

async function fetchCommunityText(
  env: Env,
  sourceUrl: string,
  options?: { etag?: string; overrides?: CommunityFetchOverrides },
): Promise<{
  status: number;
  ok: boolean;
  text: string;
  etag?: string;
  fetchedUrl: string;
}> {
  const repos = createRepositories(env.DB);
  const settings = await repos.settings.getAll();
  const rewrittenUrl = settings.githubMirrorUrl ? rewriteGithubUrl(sourceUrl, settings.githubMirrorUrl) : sourceUrl;
  const fetchOverrides = getFetchOverrides(env, options?.overrides);
  const headers: Record<string, string> = {
    accept: 'text/plain, text/yaml, application/x-yaml, */*',
  };
  if (options?.etag) {
    headers['if-none-match'] = options.etag;
  }

  const result = await safeFetchText(rewrittenUrl, {
    headers,
    maxBytes: COMMUNITY_FETCH_MAX_BYTES,
    maxRedirects: COMMUNITY_FETCH_MAX_REDIRECTS,
    timeoutMs: COMMUNITY_FETCH_TIMEOUT_MS,
    fetchImpl: fetchOverrides.fetchImpl,
    resolveDns: fetchOverrides.resolveDns,
  });

  return {
    status: result.status,
    ok: result.ok,
    text: result.text,
    etag: result.headers.get('etag') ?? undefined,
    fetchedUrl: result.url,
  };
}

function parseCommunityContent(
  format: ImportSourceFormat,
  text: string,
  name?: string,
  native = false,
): ImportedTemplateResult {
  if (isNativeIniImportFormat(format)) return importNativeRouting(format, text, { name });
  if (native && format === 'mihomo-yaml') return importNativeMihomo(text, { name });
  return format === 'acl4ssr-ini' ? importSubconverterIni(text, { name }) : importMihomoYaml(text, { name });
}

/**
 * C4: re-aligns a freshly parsed upstream body with the template's stored groups.
 *
 * A group that already existed keeps its local id (matched by sourceKey + native id, else by a
 * unique original name), so overlays, `cardRef`, `PolicyRef.cardId`, `ruleOnly.targetCardId`
 * and `pool.members` are all remapped in one deterministic pass and reordering never renumbers
 * groups. Groups already present upstream are not merged across sources: same-name groups from a
 * different sourceKey stay distinct. Unresolved ambiguities are returned, never silently applied.
 */
/**
 * Keeps a caller-supplied card id out of an error message beyond a short printable label.
 * Identity errors never echo anything from the fetched upstream document.
 */
function sanitizeCardIdForError(cardId: string): string {
  const cleaned = cardId.replace(/[^\w.:@-]/g, '').slice(0, 64);
  return cleaned || '(empty)';
}

function buildAlignedCandidateBaseBody(
  existing: TemplateRecord,
  imported: ImportedTemplateResult,
  contentHash?: string,
): { body: TemplateBody; identityConflicts: CardIdentityConflict[] } {
  const sourceKey = resolveTemplateSourceKey(existing);
  const stampedCards = stampCardSourceIdentity(imported.cards, {
    sourceKey,
    nativeIds: imported.cardNativeIds,
  });
  const aligned = alignImportedCardIdentities({
    previousBody: existing.baseBody,
    nextBody: {
      ...imported.body,
      embeddedCards: stampedCards,
      ...(existing.baseBody.importOrigin
        ? {
            importOrigin: {
              ...existing.baseBody.importOrigin,
              ...(imported.body.importOrigin ?? {}),
              sourceKey,
              name: existing.baseBody.importOrigin.name,
              ...(contentHash && imported.report.native ? { contentHash } : {}),
              ...(existing.baseBody.importOrigin.familyId && existing.upstreamMeta?.catalogId
                ? (() => {
                    const entry = getCommunityCatalogEntry(existing.upstreamMeta.catalogId);
                    return entry?.meta.reviewedRevision
                      ? { revision: entry.meta.reviewedRevision, sourceClass: entry.meta.sourceClass }
                      : {};
                  })()
                : {}),
            },
          }
        : {}),
    },
    sourceKey,
  });
  return {
    body: migrateTemplateBody(aligned.body, { slug: existing.slug }),
    identityConflicts: aligned.alignment.conflicts,
  };
}

export type ListCommunityCatalogInput = {
  source?: CommunityCatalogSource;
  tier?: ComplexityTier;
  mode?: TemplateGroupMode;
  kind?: CommunityCatalogKind;
  app?: AppId;
  target?: CommunityNativeTarget;
  assetKind?: CommunityAssetKind;
  sourceClass?: CommunitySourceClass;
  format?: CommunitySourceFormat;
  capability?: CommunityCatalogCapability;
};

export function listCommunityCatalog(input: ListCommunityCatalogInput = {}): {
  items: CommunityCatalogEntry[];
  total: number;
} {
  let items = filterCommunityCatalog({
    source: input.source,
    tier: input.tier,
    kind: input.kind,
    app: input.app,
    target: input.target,
    assetKind: input.assetKind,
    sourceClass: input.sourceClass,
    format: input.format,
    capability: input.capability,
  });
  if (input.mode !== undefined) {
    items = items.filter((entry) => entry.groupMode === input.mode);
  }
  return {
    items,
    total: items.length,
  };
}

export type PreviewCommunityTemplateInput = {
  catalogId?: string;
  url?: string;
  format?: ImportSourceFormat;
};

export type CommunityPreviewResult = {
  catalogEntry?: CommunityCatalogImportEntry;
  source: {
    sourceName: string;
    author?: string;
    repoUrl?: string;
    license?: string;
    format: ImportSourceFormat;
    sourceUrl: string;
    fetchedUrl: string;
    etag?: string;
    contentHash: string;
  };
  summary: {
    name: string;
    groupCount: number;
    totalCardCount: number;
    ruleSourceCount: number;
    poolCount: number;
    emojiPrefix: boolean;
    groups: Array<{
      id: string;
      name: string;
      type: string;
      stage: string;
      matcherCount: number;
    }>;
    pools: Array<{
      id: string;
      name: string;
      kind: string;
      region?: string;
    }>;
  };
  report: ImportCompatibilityReport;
};

export async function previewCommunityTemplate(
  env: Env,
  input: PreviewCommunityTemplateInput,
  overrides?: CommunityFetchOverrides,
): Promise<CommunityPreviewResult> {
  const source = resolveCommunitySourceInput(input);
  const fetched = await fetchCommunityText(env, source.sourceUrl, { overrides });
  if (fetched.status !== 200) {
    throw new AppError('UPSTREAM_FAILED', `拉取社区模板失败（HTTP ${fetched.status}）。`, {
      status: fetched.status,
    });
  }

  const contentHash = await sha256Hex(fetched.text);
  if (source.catalogEntry?.meta.contentHash && source.catalogEntry.meta.contentHash !== contentHash) {
    throw new AppError('CONFLICT', '下载内容与已审核的文件摘要不符。');
  }
  const imported = parseCommunityContent(
    source.format,
    fetched.text,
    source.sourceName,
    source.catalogEntry?.source === 'native-community',
  );
  const visibleGroups = imported.cards.filter((card) => !card.ruleOnly);

  return {
    ...(source.catalogEntry ? { catalogEntry: source.catalogEntry } : {}),
    source: {
      sourceName: source.sourceName,
      ...(source.author ? { author: source.author } : {}),
      ...(source.repoUrl ? { repoUrl: source.repoUrl } : {}),
      ...(source.license ? { license: source.license } : {}),
      format: source.format,
      sourceUrl: source.sourceUrl,
      fetchedUrl: fetched.fetchedUrl,
      ...(fetched.etag ? { etag: fetched.etag } : {}),
      contentHash,
    },
    summary: {
      name: imported.name,
      groupCount: visibleGroups.length,
      totalCardCount: imported.cards.length,
      ruleSourceCount: imported.report.importedMatchers,
      poolCount: (imported.body.pools ?? []).length,
      emojiPrefix: Boolean(imported.body.emojiPrefix),
      groups: visibleGroups.map((card) => ({
        id: card.id,
        name: card.name,
        type: card.group.surgeSmart ? 'smart' : card.group.type,
        stage: card.stage,
        matcherCount: card.matchers.length,
      })),
      pools: (imported.body.pools ?? []).map((pool) => ({
        id: pool.id,
        name: pool.name,
        kind: pool.kind,
        ...(pool.region ? { region: pool.region } : {}),
      })),
    },
    report: imported.report,
  };
}

export type CreateTemplateFromCommunityInput = {
  catalogId?: string;
  url?: string;
  format?: ImportSourceFormat;
  expectedContentHash?: string;
  name?: string;
  slug?: string;
  description?: string;
  note?: string;
};

export async function createTemplateFromCommunity(
  env: Env,
  input: CreateTemplateFromCommunityInput,
  overrides?: CommunityFetchOverrides,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  report: ImportCompatibilityReport;
}> {
  const source = resolveCommunitySourceInput(input);
  if (source.catalogEntry && !source.catalogEntry.meta.canCreate) {
    throw new AppError('VALIDATION_FAILED', '该原生文件目前仅开放预览，尚未通过创建验证。');
  }
  const fetched = await fetchCommunityText(env, source.sourceUrl, { overrides });
  if (fetched.status !== 200) {
    throw new AppError('UPSTREAM_FAILED', `拉取社区模板失败（HTTP ${fetched.status}）。`, {
      status: fetched.status,
    });
  }

  const contentHash = await sha256Hex(fetched.text);
  if (source.catalogEntry?.meta.contentHash && source.catalogEntry.meta.contentHash !== contentHash) {
    throw new AppError('CONFLICT', '下载内容与已审核的文件摘要不符。');
  }
  if (
    (isNativeIniImportFormat(source.format) || source.catalogEntry?.source === 'native-community') &&
    input.expectedContentHash !== contentHash
  ) {
    throw new AppError('CONFLICT', '原生文件与已预览内容不一致，请重新预览。');
  }
  const templateName = input.name?.trim() || source.sourceName;
  const imported = parseCommunityContent(
    source.format,
    fetched.text,
    templateName,
    source.catalogEntry?.source === 'native-community',
  );
  const blocking = imported.report.items.filter((item) => item.severity === 'block');
  if (blocking.length) throw new AppError('VALIDATION_FAILED', '原生文件有未解决的路由问题。', { items: blocking });
  const timestamp = now();
  const templateId = id('tpl');
  const slug = await resolveUniqueCommunitySlug(env, input.slug || templateName, Boolean(input.slug));

  // Keep community cards isolated inside `baseBody.embeddedCards` instead of polluting global `app_cards`.
  // C4: stamp each group with its source identity so a later sync can re-align by identity.
  const templateSourceKey =
    computeImportSourceKey({ sourceId: source.catalogEntry?.id, sourceUrl: source.sourceUrl }) ?? `tpl:${templateId}`;
  const importedCards = stampCardSourceIdentity(imported.cards, {
    sourceKey: templateSourceKey,
    nativeIds: imported.cardNativeIds,
  });
  const bodyWithEmbedded: TemplateBody = {
    ...imported.body,
    embeddedCards: importedCards,
    ...(source.catalogEntry?.source === 'native-community'
      ? {
          importOrigin: {
            sourceKey: templateSourceKey,
            name: source.sourceName,
            format: source.format,
            familyId: source.catalogEntry.meta.familyId,
            variantId: source.catalogEntry.meta.variantId,
            sourceClass: source.catalogEntry.meta.sourceClass,
            contentHash,
            ...(source.catalogEntry.meta.reviewedRevision
              ? { revision: source.catalogEntry.meta.reviewedRevision }
              : {}),
          },
        }
      : {}),
  };
  const storedBaseBody = await prepareTemplatePoolsForSave(env, bodyWithEmbedded, {
    hints: { slug },
    timestamp,
  });

  const upstreamMeta: TemplateUpstreamMeta = {
    ...(source.catalogEntry ? { catalogId: source.catalogEntry.id } : {}),
    sourceName: source.sourceName,
    ...(source.author ? { author: source.author } : {}),
    ...(source.repoUrl ? { repoUrl: source.repoUrl } : {}),
    ...(source.license ? { license: source.license } : {}),
    format: source.format,
    sourceUrl: source.sourceUrl,
    ...(fetched.etag ? { etag: fetched.etag } : {}),
    contentHash,
    lastCheckedAt: timestamp,
    lastSyncedAt: timestamp,
    lastSyncStatus: 'ok',
    hasUpdate: false,
  };

  const repos = createRepositories(env.DB);
  const snapshotId = id('snap');
  const snapshotSummary = serializeSnapshotSummary(
    input.note?.trim() || {
      key: 'i18n',
      zhCN: `从社区模板创建：${source.sourceName}`,
      zhTW: `從社群範本建立：${source.sourceName}`,
      en: `Created from community template: ${source.sourceName}`,
    },
  );
  const snapshotStmt = repos.snapshots.buildInsertStatement({
    id: snapshotId,
    kind: 'template',
    objectId: templateId,
    createdAt: timestamp,
    reason: 'import',
    summary: snapshotSummary,
    body: serializeSnapshotBody(storedBaseBody),
    pinned: 0,
  });

  await repos.templates.createWithSnapshot(
    {
      id: templateId,
      slug,
      name: templateName,
      description:
        input.description ??
        (source.catalogEntry ? `${source.catalogEntry.name} (${source.catalogEntry.spdx})` : `导入自 ${source.format}`),
      baseKind: imported.baseKind,
      baseSourceUrl: source.sourceUrl,
      upstreamMeta: JSON.stringify(upstreamMeta),
      baseBody: JSON.stringify(storedBaseBody),
      overlay: '[]',
      currentVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    snapshotStmt,
  );
  await pruneSnapshotsForObject(env, 'template', templateId, timestamp);

  const template = await repos.templates.findById(templateId);
  if (!template) throw new AppError('INTERNAL', '创建社区模板失败。');

  return {
    template,
    resolvedBody: storedBaseBody,
    report: imported.report,
  };
}

export type CheckUpstreamResult =
  | {
      status: 'up-to-date';
      hasUpdate: false;
      upstreamMeta: TemplateUpstreamMeta;
    }
  | {
      status: 'update-available';
      hasUpdate: true;
      templateUpdatedAt: string;
      upstreamMeta: TemplateUpstreamMeta;
      diff: RebaseDiff;
      conflicts: OverlayConflict[];
      hasConflicts: boolean;
      resolvedBody: TemplateBody;
      report: ImportCompatibilityReport;
      /** C4: group-identity ambiguities that a sync would have to resolve explicitly. */
      identityConflicts: CardIdentityConflict[];
    }
  | {
      status: 'error';
      hasUpdate: boolean;
      errorCode: string;
      upstreamMeta: TemplateUpstreamMeta;
    };

async function persistUpstreamMetaIfUnchanged(
  repos: ReturnType<typeof createRepositories>,
  templateId: string,
  upstreamMeta: TemplateUpstreamMeta,
  expectedUpdatedAt: string,
): Promise<void> {
  const applied = await repos.templates.updateUpstreamMeta(templateId, upstreamMeta, expectedUpdatedAt);
  if (!applied) {
    throw new AppError('TEMPLATE_CONFLICT', '模板已被其他操作更新，请刷新后重试。');
  }
}

export async function checkTemplateUpstream(
  env: Env,
  templateId: string,
  overrides?: CommunityFetchOverrides,
): Promise<CheckUpstreamResult> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const persistedUpdatedAt = requirePersistedUpdatedAt(existing);

  const meta = existing.upstreamMeta;
  if (!meta?.sourceUrl) {
    throw new AppError('VALIDATION_FAILED', '该模板未关联上游社区源。');
  }

  const timestamp = now();

  let fetched: Awaited<ReturnType<typeof fetchCommunityText>>;
  let sourceUrl = meta.sourceUrl;
  try {
    sourceUrl = trackedCommunitySource(existing, false);
    fetched = await fetchCommunityText(env, sourceUrl, {
      etag: sourceUrl === meta.sourceUrl ? meta.etag : undefined,
      overrides,
    });
  } catch (err) {
    const errorCode = err instanceof AppError ? err.code : 'UPSTREAM_FAILED';
    const errorMeta: TemplateUpstreamMeta = {
      ...meta,
      lastCheckedAt: timestamp,
      lastSyncStatus: 'error',
      lastSyncErrorCode: errorCode,
    };
    await persistUpstreamMetaIfUnchanged(repos, existing.id, errorMeta, persistedUpdatedAt);
    return {
      status: 'error',
      hasUpdate: Boolean(meta.hasUpdate),
      errorCode,
      upstreamMeta: errorMeta,
    };
  }

  if (fetched.status === 304 && meta.etag) {
    const upToDateMeta: TemplateUpstreamMeta = {
      ...meta,
      lastCheckedAt: timestamp,
      lastSyncStatus: 'up-to-date',
      lastSyncErrorCode: undefined,
      hasUpdate: false,
    };
    await persistUpstreamMetaIfUnchanged(repos, existing.id, upToDateMeta, persistedUpdatedAt);
    return {
      status: 'up-to-date',
      hasUpdate: false,
      upstreamMeta: upToDateMeta,
    };
  }

  if (fetched.status !== 200) {
    const errorCode = `UPSTREAM_HTTP_${fetched.status}`;
    const errorMeta: TemplateUpstreamMeta = {
      ...meta,
      lastCheckedAt: timestamp,
      lastSyncStatus: 'error',
      lastSyncErrorCode: errorCode,
    };
    await persistUpstreamMetaIfUnchanged(repos, existing.id, errorMeta, persistedUpdatedAt);
    return {
      status: 'error',
      hasUpdate: Boolean(meta.hasUpdate),
      errorCode,
      upstreamMeta: errorMeta,
    };
  }

  const nextHash = await sha256Hex(fetched.text);
  const reviewedHash =
    existing.baseBody.importOrigin?.familyId && meta.catalogId
      ? getCommunityCatalogEntry(meta.catalogId)?.meta.contentHash
      : undefined;
  if (reviewedHash && nextHash !== reviewedHash) {
    return { status: 'error', hasUpdate: Boolean(meta.hasUpdate), errorCode: 'CONFLICT', upstreamMeta: meta };
  }
  if (meta.contentHash && nextHash === meta.contentHash) {
    const upToDateMeta: TemplateUpstreamMeta = {
      ...meta,
      ...(fetched.etag ? { etag: fetched.etag } : {}),
      lastCheckedAt: timestamp,
      lastSyncStatus: 'up-to-date',
      lastSyncErrorCode: undefined,
      hasUpdate: false,
    };
    await persistUpstreamMetaIfUnchanged(repos, existing.id, upToDateMeta, persistedUpdatedAt);
    return {
      status: 'up-to-date',
      hasUpdate: false,
      upstreamMeta: upToDateMeta,
    };
  }

  let imported: ImportedTemplateResult;
  let rebaseResult: ReturnType<typeof rebaseOverlay>;
  let identityConflicts: CardIdentityConflict[] = [];
  try {
    imported = parseCommunityContent(
      meta.format,
      fetched.text,
      existing.name,
      meta.catalogId ? getCommunityCatalogEntry(meta.catalogId)?.source === 'native-community' : false,
    );
    const alignedCandidate = buildAlignedCandidateBaseBody(existing, imported, nextHash);
    identityConflicts = alignedCandidate.identityConflicts;
    rebaseResult = rebaseOverlay(existing.baseBody, alignedCandidate.body, existing.overlay);
  } catch (err) {
    const errorCode = err instanceof AppError ? err.code : 'UPSTREAM_PARSE_FAILED';
    const errorMeta: TemplateUpstreamMeta = {
      ...meta,
      lastCheckedAt: timestamp,
      lastSyncStatus: 'error',
      lastSyncErrorCode: errorCode,
    };
    await persistUpstreamMetaIfUnchanged(repos, existing.id, errorMeta, persistedUpdatedAt);
    return {
      status: 'error',
      hasUpdate: Boolean(meta.hasUpdate),
      errorCode,
      upstreamMeta: errorMeta,
    };
  }

  const updateMeta: TemplateUpstreamMeta = {
    ...meta,
    lastCheckedAt: timestamp,
    lastSyncStatus: 'ok',
    lastSyncErrorCode: undefined,
    hasUpdate: true,
  };
  await persistUpstreamMetaIfUnchanged(repos, existing.id, updateMeta, persistedUpdatedAt);

  return {
    status: 'update-available',
    hasUpdate: true,
    templateUpdatedAt: persistedUpdatedAt,
    upstreamMeta: updateMeta,
    diff: rebaseResult.diff,
    conflicts: rebaseResult.conflicts,
    // An unresolved group identity blocks a sync just like an overlay conflict does.
    hasConflicts: rebaseResult.hasConflicts || identityConflicts.length > 0,
    resolvedBody: rebaseResult.resolved,
    report: imported.report,
    identityConflicts,
  };
}

export type SyncUpstreamInput = {
  resolutions?: ConflictResolution[];
  /**
   * C4: explicit user decisions for the ambiguous group identities reported by
   * `checkTemplateUpstream`. Each `importedCardId` must take part in a *current*
   * `identityConflicts` entry; `targetCardId: null` keeps the group as a new one.
   */
  identityResolutions?: CardIdentityResolution[];
  note?: string;
  expectedUpdatedAt?: string;
};

export type SyncUpstreamResult =
  | {
      applied: false;
      resolvedBody: TemplateBody;
      diff: RebaseDiff;
      conflicts: OverlayConflict[];
      hasConflicts: true;
      /** C4: ambiguous group identities that blocked the sync; nothing was repointed. */
      identityConflicts?: CardIdentityConflict[];
    }
  | {
      applied: true;
      template: TemplateRecord;
      resolvedBody: TemplateBody;
      diff: RebaseDiff;
      conflicts: OverlayConflict[];
      upstreamMeta: TemplateUpstreamMeta;
    };

export async function syncTemplateUpstream(
  env: Env,
  templateId: string,
  input: SyncUpstreamInput = {},
  overrides?: CommunityFetchOverrides,
): Promise<SyncUpstreamResult> {
  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const persistedUpdatedAt = assertTemplateExpectedUpdatedAt(existing, input.expectedUpdatedAt);

  const meta = existing.upstreamMeta;
  if (!meta?.sourceUrl) {
    throw new AppError('VALIDATION_FAILED', '该模板未关联上游社区源。');
  }

  const sourceUrl = trackedCommunitySource(existing, true);
  const fetched = await fetchCommunityText(env, sourceUrl, { overrides });
  if (fetched.status !== 200) {
    throw new AppError('UPSTREAM_FAILED', `拉取上游社区模板失败（HTTP ${fetched.status}）。`, {
      status: fetched.status,
    });
  }

  const nextHash = await sha256Hex(fetched.text);
  const entry = meta.catalogId ? getCommunityCatalogEntry(meta.catalogId) : undefined;
  if (existing.baseBody.importOrigin?.familyId && entry?.meta.contentHash && entry.meta.contentHash !== nextHash) {
    throw new AppError('CONFLICT', '上游正文与已审核的文件摘要不符。');
  }
  const imported = parseCommunityContent(
    meta.format,
    fetched.text,
    existing.name,
    entry?.source === 'native-community',
  );
  const blocked = imported.report.items.filter((item) => item.severity === 'block');
  if (blocked.length) throw new AppError('VALIDATION_FAILED', '上游原生配置有未解决的路由问题。', { items: blocked });
  const alignedCandidate = buildAlignedCandidateBaseBody(existing, imported, nextHash);

  // C4: apply the user's explicit identity decisions *before* the overlay is rebased, so the overlay
  // ops, `pool.members`, `final` and every `ruleOnly.targetCardId` see the final group ids in the
  // same change. Nothing is inferred here: `resolveCardIdentityResolutions` accepts a decision only
  // for an imported group of a current conflict and only a stored candidate target, and the actual
  // rewrite goes through the same deterministic `remapTemplateBodyCardIds` pass as an import.
  const identityResolution = resolveCardIdentityResolutions({
    conflicts: alignedCandidate.identityConflicts,
    resolutions: input.identityResolutions,
    storedCards: existing.baseBody.embeddedCards ?? [],
    bodyCardIds: [
      ...(alignedCandidate.body.embeddedCards ?? []).map((card) => card.id),
      ...alignedCandidate.body.cards.map((ref) => ref.cardId),
    ],
    sourceKey: resolveTemplateSourceKey(existing),
  });
  if (!identityResolution.ok) {
    const summary = identityResolution.errors
      .slice(0, 5)
      .map((error) => `${error.reason}:${sanitizeCardIdForError(error.importedCardId)}`)
      .join(', ');
    throw new AppError('VALIDATION_FAILED', `身份冲突解决参数无效（${summary}）。`, {
      identityResolutionErrors: identityResolution.errors,
    });
  }
  const identityMapping = identityResolution.mapping;
  const hasIdentityMapping = Object.keys(identityMapping).length > 0;
  const normalizedBaseBody = hasIdentityMapping
    ? remapTemplateBodyCardIds(alignedCandidate.body, identityMapping)
    : alignedCandidate.body;
  if (
    hasIdentityMapping &&
    (normalizedBaseBody.embeddedCards ?? []).some((card) => identityMapping[card.id] !== undefined)
  ) {
    // Defensive: the remap pass refuses to collapse two groups onto one id. It must never fall back
    // to the untouched body while the conflicts are reported as resolved.
    throw new AppError('INTERNAL', '身份映射未能应用，已中止本次同步。');
  }
  // Only conflicts that still involve an undecided imported group keep blocking the sync.
  const identityConflicts = identityResolution.conflicts;

  const rebaseResult = rebaseOverlay(existing.baseBody, normalizedBaseBody, existing.overlay);
  let nextOverlay = existing.overlay;
  let finalResolved = rebaseResult.resolved;
  let finalConflicts = rebaseResult.conflicts;

  if (input.resolutions && input.resolutions.length > 0) {
    const seenIndices = new Set<number>();
    const keptOriginalIndices = new Set<number>();
    const retargetedOriginalIndices = new Set<number>();
    for (const resolution of input.resolutions) {
      if (
        !Number.isInteger(resolution.opIndex) ||
        resolution.opIndex < 0 ||
        resolution.opIndex >= existing.overlay.length
      ) {
        throw new AppError('VALIDATION_FAILED', `冲突解决下标 ${resolution.opIndex} 超出当前 overlay 范围。`);
      }
      if (seenIndices.has(resolution.opIndex)) {
        throw new AppError('VALIDATION_FAILED', `冲突解决下标 ${resolution.opIndex} 存在重复。`);
      }
      seenIndices.add(resolution.opIndex);
      if (resolution.action === 'keep') {
        keptOriginalIndices.add(resolution.opIndex);
      } else if (resolution.action === 'retarget') {
        retargetedOriginalIndices.add(resolution.opIndex);
      }
    }

    const survivingOriginalIndices: number[] = [];
    const resolutionByIdx = new Map(input.resolutions.map((r) => [r.opIndex, r]));
    existing.overlay.forEach((_, origIdx) => {
      const decision = resolutionByIdx.get(origIdx);
      if (!decision || decision.action !== 'drop') {
        survivingOriginalIndices.push(origIdx);
      }
    });

    nextOverlay = resolveOverlayConflicts(existing.overlay, input.resolutions);
    const rebasedAfterResolve = rebaseOverlay(existing.baseBody, normalizedBaseBody, nextOverlay);
    finalResolved = rebasedAfterResolve.resolved;

    // Only an explicit `keep` on `UPSTREAM_MODIFIED` / `ANCHOR_MISSING` / `INVALID_REFERENCE`
    // clears that conflict; `TARGET_MISSING`, `DUPLICATE_ADD`, unresolved indices, and invalid
    // `retarget` replacements must remain blocking conflicts.
    finalConflicts = rebasedAfterResolve.conflicts.filter((conflict) => {
      const origIdx = survivingOriginalIndices[conflict.opIndex];
      if (
        origIdx !== undefined &&
        keptOriginalIndices.has(origIdx) &&
        !retargetedOriginalIndices.has(origIdx) &&
        (conflict.reason === 'UPSTREAM_MODIFIED' ||
          conflict.reason === 'ANCHOR_MISSING' ||
          conflict.reason === 'INVALID_REFERENCE')
      ) {
        return false;
      }
      return true;
    });
  }

  if (finalConflicts.length > 0 || identityConflicts.length > 0) {
    // Keep the local bindings untouched and report the ambiguity explicitly instead of
    // pretending the sync completed.
    return {
      applied: false,
      resolvedBody: finalResolved,
      diff: rebaseResult.diff,
      conflicts: finalConflicts,
      hasConflicts: true,
      ...(identityConflicts.length > 0 ? { identityConflicts } : {}),
    };
  }

  const { modules: effectiveModules } = await loadEffectiveBuiltinModules(env);
  const moduleValidation = validateModuleCombination(finalResolved.modules, effectiveModules);
  if (!moduleValidation.ok) {
    const summary = moduleValidation.errors.map((err) => err.message).join('；');
    throw new AppError('VALIDATION_FAILED', summary || '增强模块配置存在冲突。', {
      moduleErrors: moduleValidation.errors,
    });
  }

  const timestamp = nextMonotonicTimestamp(persistedUpdatedAt);
  const storedBaseBody = await prepareTemplatePoolsForSave(env, normalizedBaseBody, {
    existingBody: existing.baseBody,
    hints: { slug: existing.slug },
    timestamp,
  });
  const storedResolvedBody = prepareTemplateBodyForStorage(applyOverlay(storedBaseBody, nextOverlay).resolved, {
    slug: existing.slug,
  });

  const nextMeta: TemplateUpstreamMeta = {
    ...meta,
    sourceUrl,
    ...(existing.baseBody.importOrigin?.familyId ? { etag: fetched.etag } : fetched.etag ? { etag: fetched.etag } : {}),
    contentHash: nextHash,
    lastCheckedAt: timestamp,
    lastSyncedAt: timestamp,
    lastSyncStatus: 'ok',
    lastSyncErrorCode: undefined,
    hasUpdate: false,
  };

  await persistTemplateStateWithAtomicSnapshot(env, {
    id: existing.id,
    slug: existing.slug,
    name: existing.name,
    description: existing.description,
    baseKind: existing.baseKind,
    baseSourceUrl: existing.baseBody.importOrigin?.familyId ? sourceUrl : (existing.baseSourceUrl ?? meta.sourceUrl),
    upstreamMeta: JSON.stringify(nextMeta),
    baseBody: JSON.stringify(storedBaseBody),
    overlay: JSON.stringify(nextOverlay),
    updatedAt: timestamp,
    expectedUpdatedAt: persistedUpdatedAt,
    snapshotBody: storedResolvedBody,
    snapshotSummary: input.note?.trim() || {
      key: 'i18n',
      zhCN: `同步上游更新：${meta.sourceName}`,
      zhTW: `同步上游更新：${meta.sourceName}`,
      en: `Synced upstream update: ${meta.sourceName}`,
    },
  });

  const updated = await repos.templates.findById(existing.id);
  if (!updated) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  return {
    applied: true,
    template: updated,
    resolvedBody: storedResolvedBody,
    diff: rebaseResult.diff,
    conflicts: finalConflicts,
    upstreamMeta: nextMeta,
  };
}

export type ModificationKind =
  'card' | 'pool' | 'regionGroup' | 'slot' | 'routing' | 'dns' | 'module' | 'patch' | 'output' | 'other';

export type TemplateModificationItem = {
  opIndex: number;
  op: TemplateOverlayOp['op'];
  kind: ModificationKind;
  targetId: string;
  i18nKey: string;
  params: Record<string, unknown>;
};

function describeOverlayOp(
  op: TemplateOverlayOp,
  opIndex: number,
  cardNameById: ReadonlyMap<string, string>,
  poolNameById: ReadonlyMap<string, string>,
): TemplateModificationItem {
  switch (op.op) {
    case 'addCard':
      return {
        opIndex,
        op: op.op,
        kind: 'card',
        targetId: op.cardId,
        i18nKey: 'modifications.cardAdded',
        params: {
          cardId: op.cardId,
          cardName: op.embeddedCard?.name ?? cardNameById.get(op.cardId) ?? op.cardId,
          enabled: op.enabled ?? true,
          ...(op.afterCardId ? { afterCardId: op.afterCardId } : {}),
          ...(op.beforeCardId ? { beforeCardId: op.beforeCardId } : {}),
        },
      };
    case 'removeCard':
      return {
        opIndex,
        op: op.op,
        kind: 'card',
        targetId: op.cardId,
        i18nKey: 'modifications.cardRemoved',
        params: {
          cardId: op.cardId,
          cardName: cardNameById.get(op.cardId) ?? op.cardId,
        },
      };
    case 'moveCard':
      return {
        opIndex,
        op: op.op,
        kind: 'card',
        targetId: op.cardId,
        i18nKey: 'modifications.cardMoved',
        params: {
          cardId: op.cardId,
          cardName: cardNameById.get(op.cardId) ?? op.cardId,
          ...(op.toIndex !== undefined ? { toIndex: op.toIndex } : {}),
          ...(op.afterCardId ? { afterCardId: op.afterCardId } : {}),
          ...(op.beforeCardId ? { beforeCardId: op.beforeCardId } : {}),
        },
      };
    case 'setCardEnabled':
      return {
        opIndex,
        op: op.op,
        kind: 'card',
        targetId: op.cardId,
        i18nKey: op.enabled ? 'modifications.cardEnabled' : 'modifications.cardDisabled',
        params: {
          cardId: op.cardId,
          cardName: cardNameById.get(op.cardId) ?? op.cardId,
          enabled: op.enabled,
        },
      };
    case 'setCardOverride':
      return {
        opIndex,
        op: op.op,
        kind: 'card',
        targetId: op.cardId,
        i18nKey: op.overrides === null ? 'modifications.cardOverrideCleared' : 'modifications.cardOverridden',
        params: {
          cardId: op.cardId,
          cardName: op.overrides?.name ?? cardNameById.get(op.cardId) ?? op.cardId,
        },
      };
    case 'addPool':
      return {
        opIndex,
        op: op.op,
        kind: 'pool',
        targetId: op.pool.id,
        i18nKey: 'modifications.poolAdded',
        params: { poolId: op.pool.id, poolName: op.pool.name },
      };
    case 'removePool':
      return {
        opIndex,
        op: op.op,
        kind: 'pool',
        targetId: op.poolId,
        i18nKey: 'modifications.poolRemoved',
        params: { poolId: op.poolId, poolName: poolNameById.get(op.poolId) ?? op.poolId },
      };
    case 'updatePool':
      return {
        opIndex,
        op: op.op,
        kind: 'pool',
        targetId: op.poolId,
        i18nKey: 'modifications.poolUpdated',
        params: { poolId: op.poolId, poolName: op.patch.name ?? poolNameById.get(op.poolId) ?? op.poolId },
      };
    case 'addRegionGroup':
      return {
        opIndex,
        op: op.op,
        kind: 'regionGroup',
        targetId: op.regionGroup.id,
        i18nKey: 'modifications.regionGroupAdded',
        params: { regionGroupId: op.regionGroup.id, name: op.regionGroup.name },
      };
    case 'removeRegionGroup':
      return {
        opIndex,
        op: op.op,
        kind: 'regionGroup',
        targetId: op.regionGroupId,
        i18nKey: 'modifications.regionGroupRemoved',
        params: { regionGroupId: op.regionGroupId },
      };
    case 'updateRegionGroup':
      return {
        opIndex,
        op: op.op,
        kind: 'regionGroup',
        targetId: op.regionGroupId,
        i18nKey: 'modifications.regionGroupUpdated',
        params: { regionGroupId: op.regionGroupId },
      };
    case 'addSlot':
      return {
        opIndex,
        op: op.op,
        kind: 'slot',
        targetId: op.slot.id,
        i18nKey: 'modifications.slotAdded',
        params: { slotId: op.slot.id, name: op.slot.name },
      };
    case 'removeSlot':
      return {
        opIndex,
        op: op.op,
        kind: 'slot',
        targetId: op.slotId,
        i18nKey: 'modifications.slotRemoved',
        params: { slotId: op.slotId },
      };
    case 'updateSlot':
      return {
        opIndex,
        op: op.op,
        kind: 'slot',
        targetId: op.slotId,
        i18nKey: 'modifications.slotUpdated',
        params: { slotId: op.slotId },
      };
    case 'setGroupMode':
      return {
        opIndex,
        op: op.op,
        kind: 'routing',
        targetId: 'groupMode',
        i18nKey: 'modifications.groupModeSet',
        params: { groupMode: op.groupMode },
      };
    case 'setEmojiPrefix':
      return {
        opIndex,
        op: op.op,
        kind: 'routing',
        targetId: 'emojiPrefix',
        i18nKey: 'modifications.emojiPrefixSet',
        params: { emojiPrefix: op.emojiPrefix },
      };
    case 'setComplexity':
      return {
        opIndex,
        op: op.op,
        kind: 'routing',
        targetId: 'complexity',
        i18nKey: 'modifications.complexitySet',
        params: { complexity: op.complexity },
      };
    case 'setCombineMode':
      return {
        opIndex,
        op: op.op,
        kind: 'routing',
        targetId: 'combineMode',
        i18nKey: 'modifications.combineModeSet',
        params: { combineMode: op.combineMode },
      };
    case 'setFinal':
      return {
        opIndex,
        op: op.op,
        kind: 'routing',
        targetId: 'final',
        i18nKey: 'modifications.finalSet',
        params: { final: op.final },
      };
    case 'setRuleOutput':
      return {
        opIndex,
        op: op.op,
        kind: 'routing',
        targetId: 'ruleOutput',
        i18nKey: 'modifications.ruleOutputSet',
        params: {},
      };
    case 'setLegacyGeodata':
      return {
        opIndex,
        op: op.op,
        kind: 'routing',
        targetId: 'legacyGeodata',
        i18nKey: 'modifications.legacyGeodataSet',
        params: { legacyGeodata: op.legacyGeodata },
      };
    case 'setOutput':
      return {
        opIndex,
        op: op.op,
        kind: 'output',
        targetId: 'output',
        i18nKey: 'modifications.outputSet',
        params: { output: op.output },
      };
    case 'setDns':
      return {
        opIndex,
        op: op.op,
        kind: 'dns',
        targetId: 'dns',
        i18nKey: 'modifications.dnsSet',
        params: { mode: op.dns.mode },
      };
    case 'setGeneral':
      return {
        opIndex,
        op: op.op,
        kind: 'other',
        targetId: 'general',
        i18nKey: op.general === null ? 'modifications.generalCleared' : 'modifications.generalSet',
        params: {},
      };
    case 'setModule':
      return {
        opIndex,
        op: op.op,
        kind: 'module',
        targetId: op.moduleId,
        i18nKey: op.enabled ? 'modifications.moduleEnabled' : 'modifications.moduleDisabled',
        params: { moduleId: op.moduleId, enabled: op.enabled },
      };
    case 'setPatch':
      return {
        opIndex,
        op: op.op,
        kind: 'patch',
        targetId: op.client,
        i18nKey: op.patch === null ? 'modifications.patchCleared' : 'modifications.patchSet',
        params: { client: op.client },
      };
    case 'setWizardMeta':
      return {
        opIndex,
        op: op.op,
        kind: 'other',
        targetId: 'wizardMeta',
        i18nKey: op.wizardMeta === null ? 'modifications.wizardMetaCleared' : 'modifications.wizardMetaUpdated',
        params: {},
      };
    case 'setManualCardOrder':
      return {
        opIndex,
        op: op.op,
        kind: 'routing',
        targetId: 'manualCardOrder',
        i18nKey: 'modifications.manualCardOrderSet',
        params: { manualCardOrder: op.manualCardOrder },
      };
    case 'setSubscriptionPreviews':
      return {
        opIndex,
        op: op.op,
        kind: 'other',
        targetId: 'subscriptionPreviews',
        i18nKey:
          op.subscriptionPreviews === null
            ? 'modifications.subscriptionPreviewsCleared'
            : 'modifications.subscriptionPreviewsUpdated',
        params: {},
      };
  }
}

export async function listTemplateModifications(
  env: Env,
  templateId: string,
): Promise<{
  templateId: string;
  total: number;
  modifications: TemplateModificationItem[];
}> {
  const repos = createRepositories(env.DB);
  const template = await repos.templates.findById(templateId);
  if (!template) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  const globalCards = await loadCardLookup(env, template.baseBody);
  const cardMap = buildTemplateCardMap(template.baseBody, globalCards);
  const cardNameById = new Map<string, string>();
  for (const [cardId, card] of cardMap) {
    cardNameById.set(cardId, card.name);
  }
  for (const op of template.overlay) {
    if (op.op === 'addCard' && op.embeddedCard && !cardNameById.has(op.cardId)) {
      cardNameById.set(op.cardId, op.embeddedCard.name);
    }
  }
  const poolNameById = new Map<string, string>();
  for (const pool of template.baseBody.pools ?? []) {
    poolNameById.set(pool.id, pool.name);
  }

  const modifications = template.overlay.map((op, idx) => describeOverlayOp(op, idx, cardNameById, poolNameById));

  return {
    templateId: template.id,
    total: modifications.length,
    modifications,
  };
}

export async function revertTemplateModification(
  env: Env,
  templateId: string,
  opIndex: number,
  expectedUpdatedAt?: string,
): Promise<{
  template: TemplateRecord;
  resolvedBody: TemplateBody;
  removedOpIndex: number;
  remainingCount: number;
  overlayConflicts: OverlayConflict[];
}> {
  if (!Number.isInteger(opIndex) || opIndex < 0) {
    throw new AppError('VALIDATION_FAILED', '二改操作下标必须为非负整数。');
  }

  const repos = createRepositories(env.DB);
  const existing = await repos.templates.findById(templateId);
  if (!existing) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');
  const persistedUpdatedAt = assertTemplateExpectedUpdatedAt(existing, expectedUpdatedAt);

  if (opIndex >= existing.overlay.length) {
    throw new AppError('NOT_FOUND', `未找到下标为 ${opIndex} 的二改操作。`);
  }

  const nextOverlay = existing.overlay.filter((_, idx) => idx !== opIndex);
  const applied = applyOverlay(existing.baseBody, nextOverlay);
  const { modules: effectiveModules } = await loadEffectiveBuiltinModules(env);
  const moduleValidation = validateModuleCombination(applied.resolved.modules, effectiveModules);
  if (!moduleValidation.ok) {
    const summary = moduleValidation.errors.map((err) => err.message).join('；');
    throw new AppError('VALIDATION_FAILED', summary || '撤销后增强模块配置存在冲突。', {
      moduleErrors: moduleValidation.errors,
    });
  }

  const timestamp = nextMonotonicTimestamp(persistedUpdatedAt);
  const previousResolved = applyOverlay(existing.baseBody, existing.overlay).resolved;
  const nextResolved = prepareTemplateBodyForStorage(applied.resolved, { slug: existing.slug });
  const changedFields = diffSnapshotObjects(previousResolved, nextResolved).changedFields;

  await persistTemplateStateWithAtomicSnapshot(env, {
    id: existing.id,
    slug: existing.slug,
    name: existing.name,
    description: existing.description,
    baseKind: existing.baseKind,
    baseSourceUrl: existing.baseSourceUrl ?? null,
    baseBody: JSON.stringify(existing.baseBody),
    overlay: JSON.stringify(nextOverlay),
    updatedAt: timestamp,
    expectedUpdatedAt: persistedUpdatedAt,
    snapshotBody: nextResolved,
    snapshotSummary: { key: 'changedFields', fields: changedFields },
  });

  const updated = await repos.templates.findById(existing.id);
  if (!updated) throw new AppError('TEMPLATE_NOT_FOUND', '模板不存在。');

  return {
    template: updated,
    resolvedBody: nextResolved,
    removedOpIndex: opIndex,
    remainingCount: nextOverlay.length,
    overlayConflicts: applied.conflicts,
  };
}
