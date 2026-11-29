import { describe, expect, it } from 'vitest';
import {
  BUILTIN_TEMPLATES,
  getBuiltinCard,
  getBuiltinPoolByKey,
  toBuiltinModuleMetadata,
  toEditableBuiltinTemplate,
} from '../../src/builtin';
import { ENHANCEMENT_MODULES, getDefaultModuleParams } from '../../src/domain/templates/modules';
import {
  applyBuiltinEditOps,
  buildPoolEditOpsFromPatch,
  describeOp,
  getOrphanedOpLabel,
  ORPHANED_OP_DEFAULT_REASON,
  replayBuiltinEditOpsOnUpstream,
  summarizeBuiltinEditOps,
} from '../../src/domain/builtin-edits';
import type { BuiltinEditOp } from '../../src/shared/schemas/builtin-edit';

describe('builtin-edits domain ops & describeOp', () => {
  it('describes set, add, remove, and move ops in plain zh-CN, zh-TW, and en without technical jargon', () => {
    const hkPool = getBuiltinPoolByKey('hk')!;
    const stabilityPool = getBuiltinPoolByKey('stability-fallback')!;
    const netflixCard = getBuiltinCard('netflix')!;

    const setOp: BuiltinEditOp = { op: 'set', path: 'test.intervalSec', value: 600 };
    expect(describeOp(setOp, hkPool, 'zh-CN')).toBe('把『🇭🇰 香港节点』池的测速间隔改为 600 秒');
    expect(describeOp(setOp, hkPool, 'zh-TW')).toBe('把『🇭🇰 香港节点』池的測速間隔改為 600 秒');
    expect(describeOp(setOp, hkPool, 'en')).toBe('Set health check interval of "🇭🇰 香港节点" pool to 600s');

    const addOp: BuiltinEditOp = {
      op: 'add',
      path: 'matchers',
      value: { kind: 'geosite', name: 'netflix-extra' },
    };
    expect(describeOp(addOp, netflixCard, 'zh-CN')).toBe('向『Netflix』添加规则来源 geosite:netflix-extra');
    expect(describeOp(addOp, netflixCard, 'zh-TW')).toBe('向『Netflix』新增規則來源 geosite:netflix-extra');
    expect(describeOp(addOp, netflixCard, 'en')).toBe('Add geosite:netflix-extra to rule sources of "Netflix"');

    const removeMatcherOp: BuiltinEditOp = {
      op: 'remove',
      path: 'matchers',
      value: netflixCard.matchers[0],
    };
    expect(describeOp(removeMatcherOp, netflixCard, 'zh-CN')).toContain('从『Netflix』里移除规则来源');
    expect(describeOp(removeMatcherOp, netflixCard, 'zh-TW')).toContain('從『Netflix』移除規則來源');
    expect(describeOp(removeMatcherOp, netflixCard, 'en')).toContain('Remove');

    const moveMemberOp: BuiltinEditOp = {
      op: 'move',
      path: 'members',
      fromIndex: 1,
      toIndex: 0,
    };
    expect(describeOp(moveMemberOp, stabilityPool, 'zh-CN')).toContain('调整『🔁 故障转移』池中成员池');
    expect(describeOp(moveMemberOp, stabilityPool, 'zh-TW')).toContain('調整『🔁 故障转移』池中成員池');
    expect(describeOp(moveMemberOp, stabilityPool, 'en')).toContain('Move');
    expect(describeOp(moveMemberOp, stabilityPool, 'en')).toContain('position 1');

    const forbidden = /\b(overlay|rebase|conflict|anchor|v1|v2)\b|副本|冲突/i;
    for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
      for (const text of [
        describeOp(setOp, hkPool, locale),
        describeOp(addOp, netflixCard, locale),
        describeOp(removeMatcherOp, netflixCard, locale),
        describeOp(moveMemberOp, stabilityPool, locale),
        summarizeBuiltinEditOps([setOp, addOp], hkPool, locale),
      ]) {
        expect(text, `Forbidden term in "${text}"`).not.toMatch(forbidden);
      }
    }
  });

  it('validates target fields, array bounds, and schema invariants on applyBuiltinEditOps', () => {
    const hkPool = getBuiltinPoolByKey('hk')!;
    const netflixCard = getBuiltinCard('netflix')!;

    // Unknown field -> error
    const badField = applyBuiltinEditOps('pool', hkPool, [{ op: 'set', path: 'unknownField', value: 'x' }]);
    expect(badField.ok).toBe(false);
    expect(badField.errors[0]?.message).toContain('unknownField');

    // Non-existent nested parent -> error
    const manualPool = getBuiltinPoolByKey('all-manual')!;
    const missingParent = applyBuiltinEditOps('pool', manualPool, [
      { op: 'set', path: 'test.intervalSec', value: 120 },
    ]);
    expect(missingParent.ok).toBe(false);

    // Out-of-bounds remove -> error
    const badRemove = applyBuiltinEditOps('card', netflixCard, [{ op: 'remove', path: 'matchers', index: 99 }]);
    expect(badRemove.ok).toBe(false);

    // Valid card edit: set type, add candidate, move candidate, add & remove matcher
    const editedCard = applyBuiltinEditOps('card', netflixCard, [
      { op: 'set', path: 'name', value: 'Netflix 定制' },
      { op: 'add', path: 'group.candidates', value: { kind: 'builtin', id: 'DIRECT' } },
      { op: 'move', path: 'group.candidates', value: { kind: 'builtin', id: 'DIRECT' }, toIndex: 0 },
      { op: 'add', path: 'matchers', value: { kind: 'geosite', name: 'netflix-custom' } },
    ]);
    expect(editedCard.ok).toBe(true);
    expect(editedCard.resolved.name).toBe('Netflix 定制');
    expect(editedCard.resolved.group.candidates[0]).toEqual({ kind: 'builtin', id: 'DIRECT' });
    expect(editedCard.resolved.matchers.some((m) => m.kind === 'geosite' && m.name === 'netflix-custom')).toBe(true);

    // buildPoolEditOpsFromPatch compacts back to empty ops when reverted to original values
    const patch1 = buildPoolEditOpsFromPatch(hkPool, [], {
      name: '香港优选',
      test: { url: hkPool.test!.url, intervalSec: 600, toleranceMs: hkPool.test!.toleranceMs },
    });
    expect(patch1.applied.ok).toBe(true);
    expect(patch1.nextOps).toEqual([
      { op: 'set', path: 'name', value: '香港优选' },
      { op: 'set', path: 'test.intervalSec', value: 600 },
    ]);

    const patch2 = buildPoolEditOpsFromPatch(hkPool, patch1.nextOps, {
      name: hkPool.name,
      test: { url: hkPool.test!.url, intervalSec: hkPool.test!.intervalSec, toleranceMs: hkPool.test!.toleranceMs },
    });
    expect(patch2.applied.ok).toBe(true);
    expect(patch2.nextOps).toEqual([]);
  });

  it('supports module and template ops, plain descriptions, and upstream replay with orphaned marking', () => {
    const btMod = toBuiltinModuleMetadata(ENHANCEMENT_MODULES.find((m) => m.id === 'bt-direct')!);
    const starterTpl = toEditableBuiltinTemplate(BUILTIN_TEMPLATES.find((t) => t.slug === 'starter-recommended')!);

    const modOps: BuiltinEditOp[] = [
      { op: 'set', path: 'name', value: 'BT/PT 直连优化' },
      { op: 'set', path: 'tierDefaults.advanced', value: true },
    ];
    const modApplied = applyBuiltinEditOps('module', btMod, modOps);
    expect(modApplied.ok).toBe(true);
    expect(modApplied.resolved.name).toBe('BT/PT 直连优化');
    expect(modApplied.resolved.tierDefaults.advanced).toBe(true);

    const tplOps: BuiltinEditOp[] = [
      { op: 'set', path: 'name', value: '推荐组合（定制）' },
      { op: 'set', path: 'baseBody.general.testIntervalSec', value: 420 },
    ];
    const tplApplied = applyBuiltinEditOps('template', starterTpl, tplOps);
    expect(tplApplied.ok).toBe(true);
    expect(tplApplied.resolved.name).toBe('推荐组合（定制）');
    expect(tplApplied.resolved.baseBody.general?.testIntervalSec).toBe(420);

    const forbidden = /\b(overlay|rebase|conflict|anchor|v1|v2)\b|副本|冲突/i;
    for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
      for (const text of [
        describeOp(modOps[0], btMod, locale),
        describeOp(modOps[1], btMod, locale),
        describeOp(tplOps[0], starterTpl, locale),
        describeOp(tplOps[1], starterTpl, locale),
        getOrphanedOpLabel(locale),
      ]) {
        expect(text, `Forbidden term in "${text}"`).not.toMatch(forbidden);
      }
    }
    expect(getOrphanedOpLabel('zh-CN')).toBe(ORPHANED_OP_DEFAULT_REASON);

    // Upstream upgrade removes a matcher from card base -> op referencing it becomes 'orphaned',
    // while unrelated ops continue to apply cleanly.
    const oldCard = getBuiltinCard('netflix')!;
    const removedTargetMatcher = oldCard.matchers[0];
    const newCard = {
      ...structuredClone(oldCard),
      matchers: [{ kind: 'geosite' as const, name: 'netflix-v2' }],
    };
    const replay = replayBuiltinEditOpsOnUpstream('card', newCard, [
      { op: 'set', path: 'name', value: '我的 Netflix' },
      { op: 'remove', path: 'matchers', value: removedTargetMatcher },
    ]);
    expect(replay.appliedOps).toEqual([{ op: 'set', path: 'name', value: '我的 Netflix' }]);
    expect(replay.survivingOps).toEqual([{ op: 'set', path: 'name', value: '我的 Netflix' }]);
    expect(replay.orphanedOps).toHaveLength(1);
    expect(replay.orphanedOps[0]?.reason).toBe('此项已不存在');
    expect(replay.opResults[0]?.status).toBe('applied');
    expect(replay.opResults[1]?.status).toBe('orphaned');
    expect(replay.resolved.name).toBe('我的 Netflix');
    expect(replay.resolved.matchers).toEqual([{ kind: 'geosite', name: 'netflix-v2' }]);
  });

  it('supports editing module params.* with schema validation and 3-locale descriptions (Phase 4)', async () => {
    const { toBuiltinModuleMetadata, mergeModuleWithMetadata } = await import('../../src/builtin');
    const { getEnhancementModule, getModuleParamDescriptors, resolveTemplateCards } =
      await import('../../src/domain/templates');

    const tunRaw = getEnhancementModule('tun-mode')!;
    expect(tunRaw).toBeDefined();
    expect(getModuleParamDescriptors('tun-mode').map((d) => d.field)).toContain('stack');

    const tunMeta = toBuiltinModuleMetadata(tunRaw);
    expect(tunMeta.params).toMatchObject({ stack: 'mixed', autoRoute: true });

    const editOps = [
      { op: 'set' as const, path: 'params.stack', value: 'gvisor' },
      { op: 'set' as const, path: 'params.autoRoute', value: false },
    ];
    const applied = applyBuiltinEditOps('module', tunMeta, editOps);
    expect(applied.ok).toBe(true);
    expect(applied.resolved.params).toMatchObject({ stack: 'gvisor', autoRoute: false });

    expect(describeOp(editOps[0], tunMeta, 'zh-CN')).toBe('把『TUN 模式（路由器 / 透明代理）』模块的协议栈改为 gvisor');
    expect(describeOp(editOps[0], tunMeta, 'zh-TW')).toContain('協定堆疊');
    expect(describeOp(editOps[0], tunMeta, 'en')).toContain('gvisor');

    const invalidEnum = applyBuiltinEditOps('module', tunMeta, [
      { op: 'set', path: 'params.stack', value: 'invalid-stack' },
    ]);
    expect(invalidEnum.ok).toBe(false);

    const unknownKey = applyBuiltinEditOps('module', tunMeta, [
      { op: 'set', path: 'params.nonExistentKey', value: true },
    ]);
    expect(unknownKey.ok).toBe(false);

    // Merged module passes edited defaults into apply() when ctx.params omits overridden keys
    const mergedTun = mergeModuleWithMetadata(tunRaw, applied.resolved);
    const resolvedInput = resolveTemplateCards(
      {
        slots: [],
        pools: [],
        cards: [],
        final: { kind: 'builtin', id: 'DIRECT' },
        modules: [{ id: 'tun-mode', enabled: true }],
      },
      new Map(),
    );
    const compiled = mergedTun.apply(resolvedInput, { client: 'mihomo' });
    expect(compiled.body.clientPatches?.mihomo).toContain('stack: gvisor');
    expect(compiled.body.clientPatches?.mihomo).toContain('auto-route: false');

    // TUN description explains why default is OFF
    expect(tunRaw.description).toContain('TUN');
    expect(tunRaw.description).toContain('默认关闭');
  });

  it('rejects nested params.*, prototype keys, unknown fields, and invalid whole-object params replacements before mutating', () => {
    const tunRaw = ENHANCEMENT_MODULES.find((m) => m.id === 'tun-mode')!;
    const tunMeta = toBuiltinModuleMetadata(tunRaw);
    const baseSnapshot = structuredClone(tunMeta);

    const invalidCases: BuiltinEditOp[][] = [
      [{ op: 'set', path: 'params.unknownField', value: 'x' }],
      [{ op: 'set', path: 'params.a.b', value: 'nested' }],
      [{ op: 'set', path: 'params.__proto__', value: 'polluted' }],
      [{ op: 'set', path: 'params.constructor', value: 'polluted' }],
      [{ op: 'set', path: 'params.prototype', value: 'polluted' }],
      [{ op: 'set', path: 'params.stack', value: 123 }],
      [{ op: 'set', path: 'params', value: { stack: 'mixed', unknownKey: true } }],
      [{ op: 'set', path: 'params', value: JSON.parse('{"__proto__":{"polluted":true},"stack":"mixed"}') }],
      [{ op: 'set', path: 'params', value: 'not-an-object' }],
      [{ op: 'remove', path: 'params.a.b', value: undefined }],
      [{ op: 'remove', path: 'params.nonexistent', value: undefined }],
    ];

    for (const ops of invalidCases) {
      const result = applyBuiltinEditOps('module', tunMeta, ops);
      expect(result.ok).toBe(false);
      const replayed = replayBuiltinEditOpsOnUpstream('module', tunMeta, ops);
      expect(replayed.appliedOps).toHaveLength(0);
      expect(replayed.resolved).toEqual(baseSnapshot);
      // Base metadata stays untouched and Object.prototype is never polluted
      expect(tunMeta).toEqual(baseSnapshot);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    }

    // Whole-object `remove params` resets module overrides to defaults cleanly
    const withOverride = applyBuiltinEditOps('module', tunMeta, [{ op: 'set', path: 'params.stack', value: 'gvisor' }]);
    expect(withOverride.ok).toBe(true);
    const resetParams = applyBuiltinEditOps('module', withOverride.resolved, [
      { op: 'remove', path: 'params', value: undefined },
    ]);
    expect(resetParams.ok).toBe(true);
    expect(resetParams.resolved.params).toBeUndefined();
  });

  it('keeps block-encrypted-dns and all 12 module schema defaults aligned with runtime defaults', () => {
    const dnsDefault = getDefaultModuleParams('block-encrypted-dns');
    expect(dnsDefault).toEqual({ action: 'REJECT-DROP', extraDomains: [], extraIps: [] });

    const blockDnsRaw = ENHANCEMENT_MODULES.find((m) => m.id === 'block-encrypted-dns')!;
    const runtimeDefaultOutput = blockDnsRaw.apply(
      {
        body: {
          slots: [{ id: 'slot-main', name: 'Main', excludeInfo: true, udp: true }],
          cards: [],
          groupMode: 'select',
          final: { kind: 'builtin', id: 'DIRECT' },
          output: 'minimal',
          dns: { mode: 'fake-ip' },
          modules: [{ id: 'block-encrypted-dns', enabled: true }],
        },
        cards: [],
        clientPatches: {},
      },
      { moduleId: 'block-encrypted-dns', client: 'mihomo' },
    );
    const insertedCard = runtimeDefaultOutput.cards.find((c) => c.cardId === 'module-block-encrypted-dns');
    expect(insertedCard?.effective.group.candidates[0]).toEqual({ kind: 'builtin', id: 'REJECT-DROP' });

    // Every registered module with schema params has a valid object returned by getDefaultModuleParams
    for (const mod of ENHANCEMENT_MODULES) {
      const defaults = getDefaultModuleParams(mod.id);
      if (defaults) {
        const meta = toBuiltinModuleMetadata(mod);
        expect(meta.params).toEqual(defaults);
      }
    }
  });
});
