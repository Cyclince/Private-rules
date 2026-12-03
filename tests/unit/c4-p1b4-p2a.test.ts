import { describe, expect, it } from 'vitest';
import { diffTemplateModules } from '../../src/domain/snapshots';
import { buildModuleDiffItems } from '../../src/web/components/history/history-view';
import { evaluatePoolDeleteGuard } from '../../src/web/components/pools/pool-view';

describe('C4-P1B4-P2A pure helpers', () => {
  it('diffTemplateModules & buildModuleDiffItems list added/removed/enabled/disabled/paramsChanged modules', () => {
    const before = [
      { id: 'privacy-tracker-block', enabled: false },
      { id: 'block-encrypted-dns', enabled: true },
      { id: 'tun-mode', enabled: true, params: { stack: 'system' } },
      { id: 'legacy-mod', enabled: true },
    ];
    const after = [
      { id: 'privacy-tracker-block', enabled: true },
      { id: 'block-encrypted-dns', enabled: false },
      { id: 'tun-mode', enabled: true, params: { stack: 'mixed' } },
      { id: 'sniffer-guard', enabled: true },
    ];

    const rawDiff = diffTemplateModules(before, after);
    expect(rawDiff).toEqual([
      { id: 'privacy-tracker-block', kind: 'enabled', beforeEnabled: false, afterEnabled: true },
      { id: 'block-encrypted-dns', kind: 'disabled', beforeEnabled: true, afterEnabled: false },
      {
        id: 'tun-mode',
        kind: 'paramsChanged',
        beforeEnabled: true,
        afterEnabled: true,
        beforeParams: { stack: 'system' },
        afterParams: { stack: 'mixed' },
      },
      { id: 'legacy-mod', kind: 'removed', beforeEnabled: true },
      { id: 'sniffer-guard', kind: 'enabled', afterEnabled: true },
    ]);

    const items = buildModuleDiffItems(before, after);
    expect(items[0]).toMatchObject({
      id: 'privacy-tracker-block',
      name: '隐私跟踪拦截',
      kind: 'enabled',
    });
    expect(items[2]).toMatchObject({
      id: 'tun-mode',
      kind: 'paramsChanged',
      beforeParamsSummary: 'stack=system',
      afterParamsSummary: 'stack=mixed',
    });
  });

  it('diffTemplateModules returns empty array when 12 modules are unchanged', () => {
    const modules = Array.from({ length: 12 }, (_, idx) => ({
      id: `mod-${idx}`,
      enabled: idx % 2 === 0,
    }));
    expect(diffTemplateModules(modules, structuredClone(modules))).toEqual([]);
  });

  it('evaluatePoolDeleteGuard blocks deletion when custom pool is referenced by templates or is builtin', () => {
    expect(
      evaluatePoolDeleteGuard({
        origin: 'user',
        usedBy: [{ id: 'tpl_1', name: 'Main Template' }],
      }),
    ).toEqual({
      allowed: false,
      referencingTemplates: [{ id: 'tpl_1', name: 'Main Template' }],
    });

    expect(
      evaluatePoolDeleteGuard({
        origin: 'builtin',
        usedBy: [],
      }),
    ).toEqual({
      allowed: false,
      referencingTemplates: [],
    });

    expect(
      evaluatePoolDeleteGuard({
        origin: 'user',
        usedBy: [],
      }),
    ).toEqual({
      allowed: true,
      referencingTemplates: [],
    });
  });
});
