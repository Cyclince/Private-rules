import { describe, expect, it } from 'vitest';
import {
  BUILTIN_TEMPLATES,
  getBuiltinCard,
  getBuiltinPoolByKey,
  toBuiltinModuleMetadata,
  toEditableBuiltinTemplate,
} from '../../src/builtin';
import { ENHANCEMENT_MODULES } from '../../src/domain/templates/modules';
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
    expect(describeOp(addOp, netflixCard, 'zh-CN')).toBe('向『🎬 Netflix』添加规则来源 geosite:netflix-extra');
    expect(describeOp(addOp, netflixCard, 'zh-TW')).toBe('向『🎬 Netflix』新增規則來源 geosite:netflix-extra');
    expect(describeOp(addOp, netflixCard, 'en')).toBe('Add geosite:netflix-extra to rule sources of "🎬 Netflix"');

    const removeMatcherOp: BuiltinEditOp = {
      op: 'remove',
      path: 'matchers',
      value: netflixCard.matchers[0],
    };
    expect(describeOp(removeMatcherOp, netflixCard, 'zh-CN')).toContain('从『🎬 Netflix』里移除规则来源');
    expect(describeOp(removeMatcherOp, netflixCard, 'zh-TW')).toContain('從『🎬 Netflix』移除規則來源');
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
});
