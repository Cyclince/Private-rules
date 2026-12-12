import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listSnapshots, restoreSnapshot } from '../../src/application/snapshots';
import {
  checkTemplateUpstream,
  createTemplate,
  createTemplateFromCommunity,
  getTemplateById,
  importTemplate,
  rebaseTemplate,
  setCommunityFetchForTest,
  syncTemplateUpstream,
  updateTemplate,
} from '../../src/application/templates';
import { createRepositories } from '../../src/data/repositories';
import {
  alignImportedCardIdentities,
  alignImportedCards,
  computeImportSourceKey,
  remapTemplateBodyCardIds,
  resolveCardIdentityResolutions,
  type CardIdentityConflict,
  type CardIdentityResolution,
} from '../../src/domain/templates';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody, TemplateOverlay } from '../../src/shared/schemas/template';
import type { Env } from '../../src/types';

// ---------------------------------------------------------------------------
// Inline fixtures (no external fetching, no real upstream sources)
// ---------------------------------------------------------------------------

/** Two templates that share the same *group names* but carry different rules. */
const YAML_A = [
  'proxy-groups:',
  '  - name: 🚀 节点选择',
  '    id: g-select',
  '    type: select',
  '    proxies: [DIRECT]',
  '  - name: 🤖 AI',
  '    id: g-ai',
  '    type: select',
  '    proxies: [🚀 节点选择]',
  '  - name: 🎮 游戏',
  '    id: g-game',
  '    type: select',
  '    proxies: [🚀 节点选择]',
  'rules:',
  '  - DOMAIN-SUFFIX,openai.com,🤖 AI',
  '  - DOMAIN-SUFFIX,steam.com,🎮 游戏',
  '  - MATCH,🚀 节点选择',
].join('\n');

const YAML_B = [
  'proxy-groups:',
  '  - name: 🚀 节点选择',
  '    id: g-select',
  '    type: select',
  '    proxies: [DIRECT]',
  '  - name: 🤖 AI',
  '    id: g-ai',
  '    type: select',
  '    proxies: [🚀 节点选择]',
  '  - name: 🎮 游戏',
  '    id: g-game',
  '    type: select',
  '    proxies: [🚀 节点选择]',
  'rules:',
  '  - DOMAIN-SUFFIX,claude.ai,🤖 AI',
  '  - DOMAIN-SUFFIX,steam.com,🎮 游戏',
  '  - MATCH,🚀 节点选择',
].join('\n');

/** Same groups + same native ids, only the declaration order changed. */
const YAML_A_REORDERED = [
  'proxy-groups:',
  '  - name: 🎮 游戏',
  '    id: g-game',
  '    type: select',
  '    proxies: [🚀 节点选择]',
  '  - name: 🤖 AI',
  '    id: g-ai',
  '    type: select',
  '    proxies: [🚀 节点选择]',
  '  - name: 🚀 节点选择',
  '    id: g-select',
  '    type: select',
  '    proxies: [DIRECT]',
  'rules:',
  '  - DOMAIN-SUFFIX,steam.com,🎮 游戏',
  '  - DOMAIN-SUFFIX,openai.com,🤖 AI',
  '  - MATCH,🚀 节点选择',
].join('\n');

/** Renames the AI group but keeps its native id, so the mapping is conclusive. */
const YAML_A_RENAMED = [
  'proxy-groups:',
  '  - name: 🚀 节点选择',
  '    id: g-select',
  '    type: select',
  '    proxies: [DIRECT]',
  '  - name: 🧠 AI 专用',
  '    id: g-ai',
  '    type: select',
  '    proxies: [🚀 节点选择]',
  '  - name: 🎮 游戏',
  '    id: g-game',
  '    type: select',
  '    proxies: [🚀 节点选择]',
  'rules:',
  '  - DOMAIN-SUFFIX,openai.com,🧠 AI 专用',
  '  - DOMAIN-SUFFIX,steam.com,🎮 游戏',
  '  - MATCH,🚀 节点选择',
].join('\n');

/** Two source groups that (wrongly) declare the same native id. */
const YAML_DUP_NATIVE_V1 = [
  'proxy-groups:',
  '  - name: 🚀 节点选择',
  '    id: g-select',
  '    type: select',
  '    proxies: [DIRECT]',
  '  - name: 🅰️ 甲组',
  '    id: g-dup',
  '    type: select',
  '    proxies: [DIRECT]',
  '  - name: 🅱️ 乙组',
  '    id: g-dup',
  '    type: select',
  '    proxies: [DIRECT]',
  'rules:',
  '  - MATCH,🚀 节点选择',
].join('\n');

/** Adds a third group that also claims the duplicated native id → no conclusive mapping. */
const YAML_DUP_NATIVE_V2 = [
  'proxy-groups:',
  '  - name: 🚀 节点选择',
  '    id: g-select',
  '    type: select',
  '    proxies: [DIRECT]',
  '  - name: 🅰️ 甲组',
  '    id: g-dup',
  '    type: select',
  '    proxies: [DIRECT]',
  '  - name: 🅱️ 乙组',
  '    id: g-dup',
  '    type: select',
  '    proxies: [DIRECT]',
  '  - name: 🆑 丙组',
  '    id: g-dup',
  '    type: select',
  '    proxies: [DIRECT]',
  'rules:',
  '  - MATCH,🚀 节点选择',
].join('\n');

const SAMPLE_INI_V1 = [
  '[custom]',
  'ruleset=🎯 全球直连,https://example.com/direct.list',
  'ruleset=🤖 AI,https://example.com/ai-v1.list',
  'ruleset=🎮 游戏,https://example.com/game-v1.list',
  'ruleset=🐟 漏网之鱼,[]FINAL',
  'custom_proxy_group=🚀 节点选择`select`[]♻️ 自动选择`[]DIRECT',
  'custom_proxy_group=♻️ 自动选择`url-test`.*`https://www.gstatic.com/generate_204`300,,50',
  'custom_proxy_group=🎯 全球直连`select`[]DIRECT',
  'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🎮 游戏`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
].join('\n');

const SAMPLE_INI_V2 = [
  '[custom]',
  'ruleset=🎯 全球直连,https://example.com/direct.list',
  'ruleset=🤖 AI,https://example.com/ai-v2.list',
  'ruleset=🎮 游戏,https://example.com/game-v1.list',
  'ruleset=🎬 流媒体,https://example.com/media-v2.list',
  'ruleset=🐟 漏网之鱼,[]FINAL',
  'custom_proxy_group=🚀 节点选择`select`[]♻️ 自动选择`[]DIRECT',
  'custom_proxy_group=♻️ 自动选择`url-test`.*`https://www.gstatic.com/generate_204`300,,50',
  'custom_proxy_group=🎯 全球直连`select`[]DIRECT',
  'custom_proxy_group=🤖 AI`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🎮 游戏`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🎬 流媒体`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
].join('\n');

/** Renames the AI group without any native id → no conclusive mapping, the user has to decide. */
const SAMPLE_INI_V3_AI_RENAMED = [
  '[custom]',
  'ruleset=🎯 全球直连,https://example.com/direct.list',
  'ruleset=🧠 AI 专用,https://example.com/ai-v1.list',
  'ruleset=🎮 游戏,https://example.com/game-v1.list',
  'ruleset=🐟 漏网之鱼,[]FINAL',
  'custom_proxy_group=🚀 节点选择`select`[]♻️ 自动选择`[]DIRECT',
  'custom_proxy_group=♻️ 自动选择`url-test`.*`https://www.gstatic.com/generate_204`300,,50',
  'custom_proxy_group=🎯 全球直连`select`[]DIRECT',
  'custom_proxy_group=🧠 AI 专用`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🎮 游戏`select`[]🚀 节点选择`[]DIRECT',
  'custom_proxy_group=🐟 漏网之鱼`select`[]🚀 节点选择`[]DIRECT',
].join('\n');

type Harness = {
  env: Env;
  adapter: SqliteDatabaseAdapter;
  cleanup: () => Promise<void>;
};

async function createHarness(): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'private-rules-c4-'));
  const adapter = new SqliteDatabaseAdapter(join(dir, 'test.db'));
  await migrateSqliteDatabase(adapter);

  const env: Env = {
    DB: adapter,
    ASSETS: { fetch: async () => new Response('<html></html>') },
    ADMIN_PASSWORD: 'admin-password',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    BASE_URL: 'https://rules.example.com',
    RUNTIME: 'node',
  };

  return {
    env,
    adapter,
    cleanup: async () => {
      setCommunityFetchForTest(env, null);
      adapter.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

function card(overrides: Partial<AppCard> & { id: string; sourceIdentity?: AppCard['sourceIdentity'] }): AppCard {
  const { id: cardId, ...rest } = overrides;
  return {
    id: cardId,
    slug: cardId,
    name: cardId,
    icon: '🤖',
    category: 'other',
    stage: 'app',
    origin: 'user',
    group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
    matchers: [],
    ...rest,
  } as unknown as AppCard;
}

function sourceIdentity(sourceKey: string, originalName: string, nativeId?: string) {
  return { sourceKey, originalName, ...(nativeId ? { nativeId } : {}) };
}

describe('C4 — external template group identity & import isolation', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('keeps same-name groups private to each imported template and never touches the global card library', async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    const sourceUrlA = 'https://templates.example.com/a.yaml?token=SECRET-TOKEN';
    const first = await importTemplate(h.env, {
      format: 'mihomo-yaml',
      content: YAML_A,
      sourceUrl: sourceUrlA,
      name: 'External A',
    });
    const second = await importTemplate(h.env, {
      format: 'mihomo-yaml',
      content: YAML_B,
      sourceUrl: 'https://templates.example.com/b.yaml',
      name: 'External B',
    });
    if (!first.saved || !second.saved) throw new Error('expected both imports to be saved');

    // 1. No global app_cards rows: the external groups live in the template's own base body.
    const globalCards = await createRepositories(h.env.DB).cards.listAll();
    expect(globalCards).toHaveLength(0);
    expect(await createRepositories(h.env.DB).templates.listAll()).toHaveLength(2);

    const keyA = computeImportSourceKey({ sourceUrl: sourceUrlA })!;
    const keyB = computeImportSourceKey({ sourceUrl: 'https://templates.example.com/b.yaml' })!;
    expect(keyA).toMatch(/^url:/);
    expect(keyA).not.toBe(keyB);
    // Credentials never leak into the identity key nor into the provenance block.
    expect(computeImportSourceKey({ sourceUrl: 'https://templates.example.com/a.yaml?token=OTHER' })).toBe(keyA);
    expect(JSON.stringify(first.template.baseBody.importOrigin)).not.toContain('SECRET');

    expect(first.template.baseBody.importOrigin).toMatchObject({ sourceKey: keyA, format: 'mihomo-yaml' });
    expect(first.template.baseBody.importOrigin?.name).toBeTruthy();

    // 2. Every imported group carries the source identity (with the format's native id).
    const embeddedA = first.template.baseBody.embeddedCards ?? [];
    expect(embeddedA.length).toBeGreaterThanOrEqual(3);
    expect(embeddedA.every((c) => c.sourceIdentity?.sourceKey === keyA)).toBe(true);
    const aiA = embeddedA.find((c) => c.name === 'AI')!;
    expect(aiA.sourceIdentity).toMatchObject({ sourceKey: keyA, nativeId: 'g-ai', originalName: '🤖 AI' });

    // 3. Each template renders its own private rules — same name, different source, no merge.
    const resolvedA = (await getTemplateById(h.env, first.template.id)).resolvedBody;
    const resolvedB = (await getTemplateById(h.env, second.template.id)).resolvedBody;
    const aiResolvedA = resolvedA.embeddedCards!.find((c) => c.id === aiA.id)!;
    const aiResolvedB = resolvedB.embeddedCards!.find((c) => c.name === 'AI')!;
    expect(JSON.stringify(aiResolvedA.matchers)).toContain('openai.com');
    expect(JSON.stringify(aiResolvedA.matchers)).not.toContain('claude.ai');
    expect(JSON.stringify(aiResolvedB.matchers)).toContain('claude.ai');
    expect(JSON.stringify(aiResolvedB.matchers)).not.toContain('openai.com');
    expect(resolvedB.embeddedCards!.find((c) => c.name === 'AI')!.sourceIdentity?.sourceKey).toBe(keyB);
  });

  it('keeps group ids stable across a reorder and follows a rename through the native id', async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    const imported = await importTemplate(h.env, { format: 'mihomo-yaml', content: YAML_A, name: 'Reorder' });
    if (!imported.saved) throw new Error('expected the import to be saved');
    const templateId = imported.template.id;
    const beforeIds = (imported.template.baseBody.embeddedCards ?? []).map((c) => c.id).sort();
    const aiBefore = (imported.template.baseBody.embeddedCards ?? []).find((c) => c.name === 'AI')!;
    expect(aiBefore.sourceIdentity?.nativeId).toBe('g-ai');

    // 1. A pure reorder never renumbers anything and never reports an identity conflict.
    const reordered = await rebaseTemplate(h.env, templateId, { content: YAML_A_REORDERED });
    expect(reordered.applied).toBe(true);
    expect(reordered.identityConflicts ?? []).toHaveLength(0);
    const afterReorderIds = (reordered.applied ? (reordered.template.baseBody.embeddedCards ?? []) : []).map(
      (c) => c.id,
    );
    expect([...afterReorderIds].sort()).toEqual(beforeIds);
    expect(afterReorderIds[0]).toBe(
      (reordered.applied ? (reordered.template.baseBody.embeddedCards ?? []) : []).find((c) => c.name === '游戏')!.id,
    );
    expect(
      (reordered.applied ? (reordered.template.baseBody.embeddedCards ?? []) : []).find((c) => c.name === 'AI')!.id,
    ).toBe(aiBefore.id);

    // 2. A rename with a conclusive native id keeps the stored id (and therefore every reference).
    const renamed = await rebaseTemplate(h.env, templateId, { content: YAML_A_RENAMED });
    expect(renamed.applied).toBe(true);
    expect(renamed.identityConflicts ?? []).toHaveLength(0);
    if (!renamed.applied) throw new Error('expected the rename rebase to apply');
    const renamedCards = renamed.template.baseBody.embeddedCards ?? [];
    expect([...renamedCards.map((c) => c.id)].sort()).toEqual(beforeIds);
    const aiAfter = renamedCards.find((c) => c.sourceIdentity?.nativeId === 'g-ai')!;
    expect(aiAfter.id).toBe(aiBefore.id);
    expect(aiAfter.name).toBe('AI 专用');
    expect(aiAfter.sourceIdentity?.originalName).toBe('🧠 AI 专用');
    // The card order reference still points at the same (kept) id.
    expect(renamed.template.baseBody.cards.some((ref) => ref.cardId === aiBefore.id)).toBe(true);
    expect(JSON.stringify(renamed.resolvedBody.embeddedCards?.find((c) => c.id === aiBefore.id)?.matchers)).toContain(
      'openai.com',
    );

    // 3. User edits on the kept id still apply.
    const overlay: TemplateOverlay = [{ op: 'setCardEnabled', cardId: aiBefore.id, enabled: false }];
    const patched = await updateTemplate(h.env, templateId, { overlay });
    expect(patched.resolvedBody.cards.find((ref) => ref.cardId === aiBefore.id)?.enabled).toBe(false);
  });

  it('reports an ambiguous native id instead of repointing references', async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    const imported = await importTemplate(h.env, { format: 'mihomo-yaml', content: YAML_DUP_NATIVE_V1, name: 'Dup' });
    if (!imported.saved) throw new Error('expected the import to be saved');
    const templateId = imported.template.id;
    const storedIds = (imported.template.baseBody.embeddedCards ?? []).map((c) => c.id);

    const result = await rebaseTemplate(h.env, templateId, { content: YAML_DUP_NATIVE_V2 });
    expect(result.applied).toBe(false);
    expect(result.hasConflicts).toBe(true);
    const conflicts = (result as { identityConflicts?: unknown[] }).identityConflicts ?? [];
    expect(conflicts.length).toBeGreaterThan(0);
    expect((conflicts[0] as { reason: string }).reason).toBe('ambiguous-native-id');

    // Nothing was persisted: the stored body and its ids are untouched.
    const after = await createRepositories(h.env.DB).templates.findById(templateId);
    expect((after?.baseBody.embeddedCards ?? []).map((c) => c.id)).toEqual(storedIds);
  });

  it('alignImportedCards maps only conclusive identities and surfaces every ambiguity', () => {
    const key = 'url:test';

    // 1. A reorder is not an ambiguity: stored ids already exist, so nothing is remapped.
    const reorder = alignImportedCards({
      previous: [
        card({ id: 'ai', sourceIdentity: sourceIdentity(key, 'AI', 'n1') }),
        card({ id: 'game', sourceIdentity: sourceIdentity(key, 'GAME', 'n2') }),
      ],
      next: [
        card({ id: 'game', sourceIdentity: sourceIdentity(key, 'GAME', 'n2') }),
        card({ id: 'ai', sourceIdentity: sourceIdentity(key, 'AI', 'n1') }),
      ],
      sourceKey: key,
    });
    expect(reorder.conflicts).toHaveLength(0);
    expect(reorder.mapping).toEqual({});

    // 2. A rename is conclusive through the native id.
    const renamed = alignImportedCards({
      previous: [card({ id: 'ai', sourceIdentity: sourceIdentity(key, 'AI', 'n1') })],
      next: [card({ id: 'ai-pro', sourceIdentity: sourceIdentity(key, 'AI PRO', 'n1') })],
      sourceKey: key,
    });
    expect(renamed.mapping).toEqual({ 'ai-pro': 'ai' });
    expect(renamed.conflicts).toHaveLength(0);

    // 3. Duplicate original names without a native id cannot be resolved silently.
    const duplicate = alignImportedCards({
      previous: [
        card({ id: 'ai-1', sourceIdentity: sourceIdentity(key, '🤖 AI') }),
        card({ id: 'ai-2', sourceIdentity: sourceIdentity(key, '🤖 AI') }),
      ],
      next: [
        card({ id: 'ai-1', sourceIdentity: sourceIdentity(key, '🤖 AI') }),
        card({ id: 'ai-3', sourceIdentity: sourceIdentity(key, '🤖 AI') }),
      ],
      sourceKey: key,
    });
    expect(duplicate.mapping).toEqual({});
    expect(duplicate.conflicts).toHaveLength(1);
    expect(duplicate.conflicts[0].reason).toBe('ambiguous-duplicate-name');
    expect(duplicate.conflicts[0].candidateCardIds.sort()).toEqual(['ai-1', 'ai-2']);

    // 4. Two different groups may never be pointed at one stored group.
    const collision = alignImportedCards({
      previous: [card({ id: 'a', sourceIdentity: sourceIdentity(key, 'A') })],
      next: [
        card({ id: 'x', sourceIdentity: sourceIdentity(key, 'A') }),
        card({ id: 'y', sourceIdentity: sourceIdentity(key, 'A') }),
      ],
      sourceKey: key,
    });
    expect(collision.mapping).toEqual({});
    expect(collision.conflicts.map((c) => c.reason)).toContain('ambiguous-rename');
  });

  it('prefers the native id over a local id that merely looks like another stored group', () => {
    const key = 'url:test';

    // The new group's *local* id equals one of the stored ids, but its native id belongs to a
    // different stored group. The name-derived id must never win over the native id.
    const aligned = alignImportedCards({
      previous: [
        card({ id: 'tree', sourceIdentity: sourceIdentity(key, '🌲 树', 'n-tree') }),
        card({ id: 'other', sourceIdentity: sourceIdentity(key, '📦 其他', 'n-other') }),
      ],
      next: [card({ id: 'tree', sourceIdentity: sourceIdentity(key, '📦 其他', 'n-other') })],
      sourceKey: key,
    });

    expect(aligned.mapping).toEqual({ tree: 'other' });
    expect(aligned.conflicts).toHaveLength(0);
    // Self-maps are not reported as a mapping, so only the real move counts.
    expect(aligned.matchedCount).toBe(1);
  });

  it('reports a native id that two new groups both claim', () => {
    const key = 'url:test';

    const aligned = alignImportedCards({
      previous: [card({ id: 'dup', sourceIdentity: sourceIdentity(key, '🧩 重复', 'n-dup') })],
      next: [
        card({ id: 'a', sourceIdentity: sourceIdentity(key, '🧩 重复', 'n-dup') }),
        card({ id: 'b', sourceIdentity: sourceIdentity(key, '🧩 重复', 'n-dup') }),
      ],
      sourceKey: key,
    });

    expect(aligned.mapping).toEqual({});
    expect(aligned.conflicts).toHaveLength(1);
    expect(aligned.conflicts[0].reason).toBe('ambiguous-native-id');
    expect(aligned.conflicts[0].importedCardIds.sort()).toEqual(['a', 'b']);
    expect(aligned.conflicts[0].candidateCardIds).toEqual(['dup']);
  });

  it('reports a collision between a self-mapped group and another group aimed at the same id', () => {
    const key = 'url:test';

    // `media` keeps its id (native id match) while `media-new` resolves to `media` by name:
    // letting both through would make the remap pass drop one of them silently.
    const aligned = alignImportedCards({
      previous: [card({ id: 'media', sourceIdentity: sourceIdentity(key, '🎬 流媒体', 'n-media') })],
      next: [
        card({ id: 'media', sourceIdentity: sourceIdentity(key, '🎬 流媒体', 'n-media') }),
        card({ id: 'media-new', sourceIdentity: sourceIdentity(key, '🎬 流媒体') }),
      ],
      sourceKey: key,
    });

    expect(aligned.mapping).toEqual({});
    expect(aligned.conflicts).toHaveLength(1);
    expect(aligned.conflicts[0].reason).toBe('ambiguous-rename');
    expect(aligned.conflicts[0].importedCardIds.sort()).toEqual(['media', 'media-new']);
    expect(aligned.conflicts[0].candidateCardIds).toEqual(['media']);
  });

  it('lets the native id decide, not the (possibly changed) name', () => {
    const key = 'url:test';

    // Same native id, renamed upstream → conclusive, the stored id is kept.
    const renamed = alignImportedCards({
      previous: [card({ id: 'ai', sourceIdentity: sourceIdentity(key, 'AI', 'n-ai') })],
      next: [card({ id: 'ai-v2', sourceIdentity: sourceIdentity(key, 'AI Pro', 'n-ai') })],
      sourceKey: key,
    });
    expect(renamed.mapping).toEqual({ 'ai-v2': 'ai' });
    expect(renamed.conflicts).toHaveLength(0);

    // Same name, different native id → a new group; the stored group is never repointed by name.
    const differentNativeId = alignImportedCards({
      previous: [card({ id: 'ai', sourceIdentity: sourceIdentity(key, 'AI', 'n-ai') })],
      next: [card({ id: 'ai', sourceIdentity: sourceIdentity(key, 'AI', 'n-new') })],
      sourceKey: key,
    });
    expect(differentNativeId.mapping).toEqual({});
    expect(differentNativeId.conflicts).toHaveLength(0);
    expect(differentNativeId.unmatched).toEqual(['ai']);
  });

  it('reports a rename without any identity evidence and keeps the incoming body intact', () => {
    const key = 'url:test';
    const previousBody = {
      slots: [],
      cards: [
        { cardId: 'ai', enabled: true },
        { cardId: 'game', enabled: true },
      ],
      embeddedCards: [
        card({ id: 'ai', sourceIdentity: sourceIdentity(key, 'AI') }),
        card({ id: 'game', sourceIdentity: sourceIdentity(key, '游戏') }),
      ],
      groupMode: 'select',
      final: { kind: 'builtin', id: 'DIRECT' },
      output: 'full',
      dns: { mode: 'fake-ip' },
      modules: [],
    } as unknown as TemplateBody;
    const nextBody = {
      ...previousBody,
      cards: [
        { cardId: 'ai-pro', enabled: true },
        { cardId: 'game', enabled: true },
      ],
      embeddedCards: [
        card({ id: 'ai-pro', sourceIdentity: sourceIdentity(key, 'AI Pro') }),
        card({ id: 'game', sourceIdentity: sourceIdentity(key, '游戏') }),
      ],
    } as unknown as TemplateBody;

    const { body, alignment } = alignImportedCardIdentities({ previousBody, nextBody, sourceKey: key });

    // `ai` vanished and `ai-pro` matched nothing and carries no native id → say so.
    expect(alignment.mapping).toEqual({});
    expect(alignment.conflicts.map((item) => item.reason)).toContain('ambiguous-rename');
    const rename = alignment.conflicts.find((item) => item.reason === 'ambiguous-rename')!;
    expect(rename.importedCardIds).toEqual(['ai-pro']);
    expect(rename.candidateCardIds).toEqual(['ai']);

    // No group is dropped and no reference is silently repointed by the refused pass.
    expect(body).toEqual(nextBody);
    expect((body.embeddedCards ?? []).map((item) => item.id)).toEqual(['ai-pro', 'game']);
    expect(body.cards.map((ref) => ref.cardId)).toEqual(['ai-pro', 'game']);
    expect((nextBody.embeddedCards ?? []).map((item) => item.id)).toEqual(['ai-pro', 'game']);
  });

  it('remaps ruleOnly fragments, candidates and pool members in one deterministic pass', () => {
    const body = {
      slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
      pools: [{ id: 'pool-main', name: '主池', sources: 'all', kind: 'all', type: 'select', members: ['ai-new'] }],
      cards: [
        { cardId: 'ai-new', enabled: true },
        { cardId: 'game', enabled: true },
        { cardId: 'ai-new-rules', enabled: true },
      ],
      embeddedCards: [
        card({
          id: 'ai-new',
          name: 'AI',
          group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
        }),
        card({ id: 'game', name: '游戏' }),
        card({
          id: 'ai-new-rules',
          name: 'AI',
          ruleOnly: true,
          targetCardId: 'ai-new',
          parent: 'ai-new',
          group: { type: 'select', candidates: [{ kind: 'card', cardId: 'ai-new' }] },
        }),
      ],
      groupMode: 'select',
      final: { kind: 'card', cardId: 'ai-new' },
      output: 'full',
    } as unknown as TemplateBody;

    const remapped = remapTemplateBodyCardIds(body, { 'ai-new': 'ai', 'ai-new-rules': 'ai-rules' });
    const ids = (remapped.embeddedCards ?? []).map((c) => c.id);
    expect(ids).toEqual(['ai', 'game', 'ai-rules']);
    const aux = remapped.embeddedCards!.find((c) => c.id === 'ai-rules')!;
    expect(aux.ruleOnly).toBe(true);
    expect(aux.targetCardId).toBe('ai');
    expect(aux.parent).toBe('ai');
    expect(aux.group.candidates).toEqual([{ kind: 'card', cardId: 'ai' }]);
    expect(remapped.cards.map((ref) => ref.cardId)).toEqual(['ai', 'game', 'ai-rules']);
    expect((remapped.final as { cardId?: string }).cardId).toBe('ai');
    expect(remapped.pools?.[0].members).toEqual(['ai']);
    // The unrelated group was never touched by the pass.
    expect(remapped.embeddedCards!.find((c) => c.id === 'game')!.group.candidates).toEqual([
      { kind: 'builtin', id: 'DIRECT' },
    ]);

    // Idempotent: running the same pass twice changes nothing.
    const twice = remapTemplateBodyCardIds(remapped, { 'ai-new': 'ai', 'ai-new-rules': 'ai-rules' });
    expect(twice).toEqual(remapped);
  });

  it('community sync keeps the second edit and a restore preserves provenance', async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    let upstreamText = SAMPLE_INI_V1;
    let etag = '"v1-etag"';
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(upstreamText, { status: 200, headers: { etag } }),
    });

    const created = await createTemplateFromCommunity(h.env, {
      catalogId: 'acl4ssr-online-mini',
      name: 'Community C4',
    });
    const templateId = created.template.id;
    expect(await createRepositories(h.env.DB).cards.listAll()).toHaveLength(0);
    const createdCards = created.template.baseBody.embeddedCards ?? [];
    expect(createdCards.length).toBeGreaterThan(0);
    expect(createdCards.every((c) => Boolean(c.sourceIdentity?.sourceKey))).toBe(true);

    const gameId = createdCards.find((c) => c.name.includes('游戏'))!.id;
    const aiId = createdCards.find((c) => c.name.includes('AI'))!.id;
    const aiNative = createdCards.find((c) => c.id === aiId)!.sourceIdentity?.nativeId;

    // Second edit: user overlay on the imported groups.
    const overlay: TemplateOverlay = [
      { op: 'setCardEnabled', cardId: gameId, enabled: false },
      { op: 'setEmojiPrefix', emojiPrefix: false },
    ];
    await updateTemplate(h.env, templateId, { overlay });

    upstreamText = SAMPLE_INI_V2;
    etag = '"v2-etag"';
    const synced = await syncTemplateUpstream(h.env, templateId, {});
    expect(synced.applied).toBe(true);
    if (!synced.applied) throw new Error('expected the sync to apply');
    expect(synced.template.overlay).toHaveLength(2);
    expect(synced.resolvedBody.cards.find((ref) => ref.cardId === gameId)?.enabled).toBe(false);
    expect(synced.resolvedBody.emojiPrefix).toBe(false);
    const syncedCards = synced.resolvedBody.embeddedCards ?? [];
    expect(syncedCards.some((c) => c.name.includes('流媒体'))).toBe(true);
    expect(syncedCards.every((c) => Boolean(c.sourceIdentity?.sourceKey))).toBe(true);
    expect(syncedCards.find((c) => c.id === aiId)?.sourceIdentity?.nativeId).toBe(aiNative);
    expect(await createRepositories(h.env.DB).cards.listAll()).toHaveLength(0);

    // Restore the initial import: provenance metadata survives the round trip. `template_versions`
    // is read-only since beta.4 P1a, so the round trip goes through the timestamp snapshot flow.
    const snapshots = await listSnapshots(h.env, 'template', templateId);
    const importSnapshot = snapshots.find((item) => item.reason === 'import');
    expect(importSnapshot).toBeTruthy();
    if (!importSnapshot) throw new Error('expected the initial import snapshot');
    const restored = await restoreSnapshot(h.env, importSnapshot.id);
    expect(restored.kind).toBe('template');
    expect(restored.objectId).toBe(templateId);
    const restoredTemplate = await createRepositories(h.env.DB).templates.findById(templateId);
    expect(restoredTemplate?.upstreamMeta?.catalogId).toBe('acl4ssr-online-mini');
    expect(restoredTemplate?.upstreamMeta?.sourceName).toBeTruthy();
    const restoredCards = restored.resolvedBody?.embeddedCards ?? [];
    expect(restoredCards.length).toBeGreaterThan(0);
    expect(restoredCards.every((c) => Boolean(c.sourceIdentity?.sourceKey))).toBe(true);
    expect(restoredCards.find((c) => c.id === aiId)?.sourceIdentity?.nativeId).toBe(aiNative);
    expect(restoredCards.some((c) => c.name.includes('流媒体'))).toBe(false);
  });

  it('leaves pre-C4 (beta.4) template bodies without identity metadata untouched', async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    const legacyBody = {
      slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true, udp: true }],
      pools: [],
      complexity: 'advanced',
      cardLibrary: 'v2',
      emojiPrefix: false,
      cards: [{ cardId: 'legacy-ai', enabled: true }],
      embeddedCards: [card({ id: 'legacy-ai', name: 'AI' })],
      groupMode: 'select',
      final: { kind: 'builtin', id: 'DIRECT' },
      output: 'full',
      dns: { mode: 'fake-ip' },
      // A pre-C4 body still has to satisfy the current required-field set (the same defaults as
      // `EMPTY_FALLBACK_BODY`), otherwise `createTemplate` cannot validate it at all.
      modules: [],
    } as unknown as TemplateBody;

    const created = await createTemplate(h.env, { name: 'Legacy Beta 4', baseBody: legacyBody });
    expect(created.template.baseBody.importOrigin).toBeUndefined();
    const embedded = created.template.baseBody.embeddedCards ?? [];
    expect(embedded.map((c) => c.id)).toEqual(['legacy-ai']);
    expect(embedded[0].sourceIdentity).toBeUndefined();
    expect(JSON.stringify(created.template.baseBody)).not.toContain('sourceIdentity');
    expect(JSON.stringify(created.resolvedBody)).not.toContain('importOrigin');

    const read = await getTemplateById(h.env, created.template.id);
    expect((read.resolvedBody.embeddedCards ?? []).map((c) => c.id)).toEqual(['legacy-ai']);
    expect(read.resolvedBody.cards.map((ref) => ref.cardId)).toEqual(['legacy-ai']);
  });

  // -------------------------------------------------------------------------
  // C4 resolution — explicit identity decisions
  // -------------------------------------------------------------------------

  it('resolves group identities only from explicit, in-scope, one-to-one decisions', () => {
    const key = 'src:https://example.com/t.yaml';
    const stored = [
      card({ id: 'ai', name: 'AI', sourceIdentity: sourceIdentity(key, 'AI') }),
      card({ id: 'game', name: '游戏', sourceIdentity: sourceIdentity(key, '游戏') }),
      card({ id: 'foreign', name: 'AI', sourceIdentity: sourceIdentity('src:other', 'AI') }),
    ];
    const conflicts: CardIdentityConflict[] = [
      { reason: 'ambiguous-rename', originalName: 'AI', importedCardIds: ['ai-new'], candidateCardIds: ['ai'] },
      {
        reason: 'ambiguous-duplicate-name',
        originalName: '游戏',
        importedCardIds: ['game-new'],
        candidateCardIds: ['game'],
      },
    ];
    const bodyCardIds = ['select', 'ai-new', 'game-new'];

    const accepted = resolveCardIdentityResolutions({
      conflicts,
      resolutions: [{ importedCardId: 'ai-new', targetCardId: 'ai' }],
      storedCards: stored,
      bodyCardIds,
      sourceKey: key,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) throw new Error('expected the decision to be accepted');
    expect(accepted.mapping).toEqual({ 'ai-new': 'ai' });
    // Deciding one group never clears the other ambiguity.
    expect(accepted.conflicts.map((item) => item.importedCardIds)).toEqual([['game-new']]);

    const reject = (resolutions: CardIdentityResolution[]) =>
      resolveCardIdentityResolutions({ conflicts, resolutions, storedCards: stored, bodyCardIds, sourceKey: key });

    // Names/ids are never guessed: only a listed imported id and a listed candidate are acceptable.
    expect(reject([{ importedCardId: 'ai', targetCardId: 'ai' }])).toMatchObject({
      ok: false,
      errors: [{ reason: 'unknown-imported-card-id', importedCardId: 'ai' }],
    });
    expect(reject([{ importedCardId: 'ai-new', targetCardId: 'missing' }])).toMatchObject({
      ok: false,
      errors: [{ reason: 'unknown-target', importedCardId: 'ai-new' }],
    });
    expect(reject([{ importedCardId: 'ai-new', targetCardId: 'foreign' }])).toMatchObject({
      ok: false,
      errors: [{ reason: 'target-outside-scope', importedCardId: 'ai-new' }],
    });
    expect(reject([{ importedCardId: 'ai-new', targetCardId: 'game' }])).toMatchObject({
      ok: false,
      errors: [{ reason: 'target-not-candidate', importedCardId: 'ai-new' }],
    });
    expect(
      reject([
        { importedCardId: 'ai-new', targetCardId: 'ai' },
        { importedCardId: 'ai-new', targetCardId: null },
      ]),
    ).toMatchObject({ ok: false, errors: [{ reason: 'duplicate-imported-card-id', importedCardId: 'ai-new' }] });

    // One stored group can only be claimed once, even when both imported groups list it.
    const sharedTarget = resolveCardIdentityResolutions({
      conflicts: [
        {
          reason: 'ambiguous-rename',
          originalName: 'AI',
          importedCardIds: ['a-one', 'a-two'],
          candidateCardIds: ['ai'],
        },
      ],
      resolutions: [
        { importedCardId: 'a-one', targetCardId: 'ai' },
        { importedCardId: 'a-two', targetCardId: 'ai' },
      ],
      storedCards: stored,
      bodyCardIds: ['a-one', 'a-two'],
      sourceKey: key,
    });
    expect(sharedTarget).toMatchObject({
      ok: false,
      errors: [{ reason: 'duplicate-target', importedCardId: 'a-two' }],
    });

    // A decision must not collide with the ids the unambiguous alignment already produced.
    const collision = resolveCardIdentityResolutions({
      conflicts: [
        {
          reason: 'ambiguous-rename',
          originalName: 'AI',
          importedCardIds: ['a-new'],
          candidateCardIds: ['keep'],
        },
      ],
      resolutions: [{ importedCardId: 'a-new', targetCardId: 'keep' }],
      storedCards: [card({ id: 'keep', sourceIdentity: sourceIdentity(key, 'AI') })],
      bodyCardIds: ['a-new', 'keep'],
      sourceKey: key,
    });
    expect(collision).toMatchObject({ ok: false, errors: [{ reason: 'target-id-collision' }] });

    // "New group" is a real decision: it keeps the imported id and clears the ambiguity.
    const asNewGroups = resolveCardIdentityResolutions({
      conflicts,
      resolutions: [
        { importedCardId: 'ai-new', targetCardId: null },
        { importedCardId: 'game-new', targetCardId: null },
      ],
      storedCards: stored,
      bodyCardIds,
      sourceKey: key,
    });
    expect(asNewGroups.ok).toBe(true);
    if (!asNewGroups.ok) throw new Error('expected the "new group" decisions to be accepted');
    expect(asNewGroups.mapping).toEqual({});
    expect(asNewGroups.conflicts).toEqual([]);
    expect(asNewGroups.resolvedImportedIds).toEqual(['ai-new', 'game-new']);

    // A stale client cannot pretend it approved an ambiguity that no longer exists.
    expect(
      resolveCardIdentityResolutions({ conflicts: [], resolutions: [], storedCards: stored, bodyCardIds }),
    ).toMatchObject({ ok: true });
    expect(
      resolveCardIdentityResolutions({
        conflicts: [],
        resolutions: [{ importedCardId: 'ai-new', targetCardId: 'ai' }],
        storedCards: stored,
        bodyCardIds,
      }),
    ).toMatchObject({ ok: false, errors: [{ reason: 'unknown-imported-card-id' }] });
  });

  it('blocks a community sync on an ambiguous group rename until the user maps it explicitly', async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    let upstreamText = SAMPLE_INI_V1;
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(upstreamText, { status: 200 }),
    });

    const created = await createTemplateFromCommunity(h.env, {
      catalogId: 'acl4ssr-online-mini',
      name: 'Community Rename',
    });
    const templateId = created.template.id;
    const beforeIds = (created.template.baseBody.embeddedCards ?? []).map((item) => item.id);
    const aiId = (created.template.baseBody.embeddedCards ?? []).find((item) => item.name.includes('AI'))!.id;
    const gameId = (created.template.baseBody.embeddedCards ?? []).find((item) => item.name.includes('游戏'))!.id;

    await updateTemplate(h.env, templateId, {
      overlay: [{ op: 'setCardEnabled', cardId: aiId, enabled: false }],
    });

    upstreamText = SAMPLE_INI_V3_AI_RENAMED;

    // check-upstream has to report the ambiguity as a conflict, otherwise the UI never asks.
    const check = await checkTemplateUpstream(h.env, templateId);
    if (check.status !== 'update-available') throw new Error('expected an available update');
    expect(check.hasConflicts).toBe(true);
    const rename = check.identityConflicts.find((item) => item.candidateCardIds.includes(aiId));
    if (!rename) throw new Error(`expected rename for ${aiId}: ${JSON.stringify(check.identityConflicts)}`);
    const aiImported = (check.resolvedBody.embeddedCards ?? []).find((item) => item.name.includes('专用'));
    if (!aiImported) throw new Error('expected the renamed upstream group');
    expect(rename.importedCardIds).toContain(aiImported.id);

    // Fail closed: without a decision neither the body nor the overlay is touched.
    const blocked = await syncTemplateUpstream(h.env, templateId, {});
    expect(blocked.applied).toBe(false);
    if (blocked.applied) throw new Error('expected the sync to be blocked');
    expect(blocked.identityConflicts?.length ?? 0).toBeGreaterThan(0);
    const untouched = await getTemplateById(h.env, templateId);
    expect((untouched.template.baseBody.embeddedCards ?? []).map((item) => item.id)).toEqual(beforeIds);
    expect(untouched.template.overlay).toHaveLength(1);

    // Anything the user was not offered is refused instead of applied.
    await expect(
      syncTemplateUpstream(h.env, templateId, {
        identityResolutions: [
          { importedCardId: aiImported.id, targetCardId: aiId },
          { importedCardId: aiImported.id, targetCardId: aiId },
        ],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      syncTemplateUpstream(h.env, templateId, {
        identityResolutions: [{ importedCardId: aiImported.id, targetCardId: gameId }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      syncTemplateUpstream(h.env, templateId, {
        identityResolutions: [{ importedCardId: 'not-a-current-conflict', targetCardId: null }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    // The explicit decision keeps the stored local id, so the overlay still points at its group.
    const resolutions = rename.importedCardIds.map((importedCardId) => ({
      importedCardId,
      targetCardId: importedCardId === aiImported.id ? aiId : null,
    }));
    const synced = await syncTemplateUpstream(h.env, templateId, {
      identityResolutions: resolutions,
      resolutions: [{ opIndex: 0, action: 'keep' }],
    });
    expect(synced.applied).toBe(true);
    if (!synced.applied) throw new Error('expected the sync to apply');
    const afterCards = synced.resolvedBody.embeddedCards ?? [];
    expect(
      afterCards
        .map((item) => item.id)
        .slice()
        .sort(),
    ).toEqual(beforeIds.slice().sort());
    expect(afterCards.find((item) => item.id === aiId)?.name).toContain('专用');
    expect(afterCards.every((item) => Boolean(item.sourceIdentity?.sourceKey))).toBe(true);
    expect(synced.resolvedBody.cards.find((ref) => ref.cardId === aiId)?.enabled).toBe(false);
    expect(synced.template.overlay).toHaveLength(1);
    expect(synced.template.upstreamMeta?.lastSyncStatus).toBe('ok');
    // Nothing leaks into the global card library.
    expect(await createRepositories(h.env.DB).cards.listAll()).toHaveLength(0);
  });

  it('treats an explicit "new group" decision as a new group instead of repointing the old one', async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    let upstreamText = SAMPLE_INI_V1;
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(upstreamText, { status: 200 }),
    });

    const created = await createTemplateFromCommunity(h.env, {
      catalogId: 'acl4ssr-online-mini',
      name: 'Community New Group',
    });
    const templateId = created.template.id;
    const aiId = (created.template.baseBody.embeddedCards ?? []).find((item) => item.name.includes('AI'))!.id;

    upstreamText = SAMPLE_INI_V3_AI_RENAMED;

    const check = await checkTemplateUpstream(h.env, templateId);
    if (check.status !== 'update-available') throw new Error('expected an available update');
    const rename = check.identityConflicts.find((item) => item.candidateCardIds.includes(aiId));
    if (!rename) throw new Error(`expected rename for ${aiId}: ${JSON.stringify(check.identityConflicts)}`);
    const aiImported = (check.resolvedBody.embeddedCards ?? []).find((item) => item.name.includes('专用'));
    if (!aiImported) throw new Error('expected the renamed upstream group');

    const synced = await syncTemplateUpstream(h.env, templateId, {
      identityResolutions: rename.importedCardIds.map((importedCardId) => ({
        importedCardId,
        targetCardId: null,
      })),
    });
    expect(synced.applied).toBe(true);
    if (!synced.applied) throw new Error('expected the sync to apply');
    const ids = (synced.resolvedBody.embeddedCards ?? []).map((item) => item.id);
    expect(ids).toContain(aiImported.id);
    expect(ids).not.toContain(aiId);
    // No group was dropped by the remap pass and no id is used twice.
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps a duplicated native id blocking until every claimant has an explicit decision', async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    let upstreamText = YAML_DUP_NATIVE_V1;
    setCommunityFetchForTest(h.env, {
      resolveDns: async () => ['93.184.216.34'],
      fetchImpl: async () => new Response(upstreamText, { status: 200 }),
    });

    const created = await createTemplateFromCommunity(h.env, {
      url: 'https://example.com/dup-native.yaml',
      format: 'mihomo-yaml',
      name: 'Duplicate Native Id',
    });
    const templateId = created.template.id;
    const beforeIds = (created.template.baseBody.embeddedCards ?? []).map((item) => item.id);

    upstreamText = YAML_DUP_NATIVE_V2;

    const blocked = await syncTemplateUpstream(h.env, templateId, {});
    expect(blocked.applied).toBe(false);
    if (blocked.applied) throw new Error('expected the sync to be blocked');
    const conflict = blocked.identityConflicts?.[0];
    if (!conflict) throw new Error('expected an identity conflict');
    expect(conflict.reason).toBe('ambiguous-native-id');
    expect(conflict.importedCardIds.length).toBeGreaterThan(1);

    // One decision is not enough: the conflict keeps blocking.
    const partial = await syncTemplateUpstream(h.env, templateId, {
      identityResolutions: [
        { importedCardId: conflict.importedCardIds[0], targetCardId: conflict.candidateCardIds[0] ?? null },
      ],
    });
    expect(partial.applied).toBe(false);
    const stored = await getTemplateById(h.env, templateId);
    expect((stored.template.baseBody.embeddedCards ?? []).map((item) => item.id)).toEqual(beforeIds);

    // Every claimant decided → the sync applies and no group is repointed or duplicated.
    const synced = await syncTemplateUpstream(h.env, templateId, {
      identityResolutions: conflict.importedCardIds.map((importedCardId, index) => ({
        importedCardId,
        targetCardId: conflict.candidateCardIds[index] ?? null,
      })),
    });
    expect(synced.applied).toBe(true);
    if (!synced.applied) throw new Error('expected the sync to apply');
    const ids = (synced.resolvedBody.embeddedCards ?? []).map((item) => item.id);
    // Only the third group is new; the two stored groups keep their ids and none is dropped.
    expect(beforeIds.every((id) => ids.includes(id))).toBe(true);
    expect(ids).toHaveLength(beforeIds.length + 1);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
