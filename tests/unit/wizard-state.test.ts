import { describe, expect, it } from 'vitest';
import { ENHANCEMENT_MODULE_METADATA } from '../../src/domain/templates/modules/metadata';
import {
  aggregateDetectedRegions,
  applyScenarioPreset,
  buildQuickCreatePayload,
  createInitialWizardState,
  createSubscriptionRow,
  evaluateModuleSupport,
  getCandidateRegionList,
  getNextWizardStep,
  getPrevWizardStep,
  getStepStatuses,
  inferRulesetDefaultRoute,
  mapSelectedAppsToClients,
  toggleModuleWithConflicts,
  WIZARD_CORE_REGION_CODES,
  type WizardStepNumber,
} from '../../src/web/components/templates/wizard/wizard-state';

describe('Official starter wizard state and payload mapping', () => {
  it('provides recommended defaults for every step in initial wizard state', () => {
    const state = createInitialWizardState({ platform: 'mac' });
    expect(state.step).toBe(1);
    expect(state.direction).toBe('forward');
    expect(state.maxReachedStep).toBe(1);
    expect(state.selectedAppIds).toEqual(['clash-verge-rev']);
    expect(state.subscriptions).toHaveLength(1);
    expect(state.subscriptions[0]).toMatchObject({ id: 'sub-1', name: '机场 1', url: '' });
    expect(state.skipSubscription).toBe(false);
    expect(state.combineMode).toBe('merge');
    expect(state.groupMode).toBe('region');
    expect(state.selectedRegions).toEqual([...WIZARD_CORE_REGION_CODES]);
    expect(state.includeProviderPools).toBe(false);
    expect(state.selectedTraitPoolIds).toEqual([]);
    expect(state.scenarios).toEqual(applyScenarioPreset([], 'recommended'));
    expect(state.templateName).toBe('我的配置');

    // Conflict guard: dns-leak-guard wins over block-encrypted-dns by default
    expect(state.modules['dns-leak-guard']).toBe(true);
    expect(state.modules['block-encrypted-dns']).toBe(false);
  });

  it('navigates all seven steps and marks progress', () => {
    const forward: WizardStepNumber[] = [1];
    let current: WizardStepNumber | null = 1;
    while ((current = getNextWizardStep(current)) !== null) forward.push(current);
    expect(forward).toEqual([1, 2, 3, 4, 5, 6, 7]);

    const backward: WizardStepNumber[] = [7];
    current = 7;
    while ((current = getPrevWizardStep(current)) !== null) backward.push(current);
    expect(backward).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(getStepStatuses(3).map(({ status }) => status)).toEqual([
      'completed',
      'completed',
      'active',
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
    expect(getStepStatuses('done').every(({ status }) => status === 'completed')).toBe(true);
  });

  it('infers custom rule routes and resolves module conflicts', () => {
    expect(inferRulesetDefaultRoute('Emby_Direct')).toBe('direct');
    expect(inferRulesetDefaultRoute('AD_Reject')).toBe('reject');
    expect(inferRulesetDefaultRoute('My_Custom')).toBe('proxy');

    // Enabling block-encrypted-dns automatically disables dns-leak-guard and vice versa
    const { modules: baseModules } = createInitialWizardState();
    const toggledBlock = toggleModuleWithConflicts(baseModules, 'block-encrypted-dns', true);
    expect(toggledBlock.next['block-encrypted-dns']).toBe(true);
    expect(toggledBlock.next['dns-leak-guard']).toBe(false);
    expect(toggledBlock.disabledPeers).toEqual(['dns-leak-guard']);

    const toggledLeak = toggleModuleWithConflicts(toggledBlock.next, 'dns-leak-guard', true);
    expect(toggledLeak.next['dns-leak-guard']).toBe(true);
    expect(toggledLeak.next['block-encrypted-dns']).toBe(false);
    expect(toggledLeak.disabledPeers).toEqual(['block-encrypted-dns']);

    // Evaluate module support against Apple-only selection
    const snifferMod = ENHANCEMENT_MODULE_METADATA.find((m) => m.id === 'sniffer')!;
    expect(evaluateModuleSupport(snifferMod, ['shadowrocket']).status).toBe('unsupported');
    expect(evaluateModuleSupport(snifferMod, ['clash-verge-rev', 'shadowrocket']).status).toBe('partial');
    expect(evaluateModuleSupport(snifferMod, ['clash-verge-rev']).status).toBe('supported');
  });

  it('aggregates detected regions across multiple subscriptions and excludes skipped rows', () => {
    const sub1 = {
      ...createSubscriptionRow(0, 'sub-1'),
      name: '主力机场',
      url: 'https://a.example/sub',
      preview: {
        nodeCount: 30,
        regions: [
          { code: 'HK', name: '香港', emoji: '🇭🇰', count: 12 },
          { code: 'JP', name: '日本', emoji: '🇯🇵', count: 8 },
        ],
        regionCounts: { HK: 12, JP: 8 },
        checkedAt: '2026-11-28T00:00:00.000Z',
      },
    };
    const sub2 = {
      ...createSubscriptionRow(1, 'sub-2'),
      name: '备用机场',
      url: 'https://b.example/sub',
      preview: {
        nodeCount: 20,
        regions: [
          { code: 'JP', name: '日本', emoji: '🇯🇵', count: 10 },
          { code: 'US', name: '美国', emoji: '🇺🇸', count: 5 },
        ],
        regionCounts: { JP: 10, US: 5 },
        checkedAt: '2026-11-28T00:00:00.000Z',
      },
    };

    const stats = aggregateDetectedRegions([sub1, sub2], false);
    expect(stats.map((s) => [s.code, s.count])).toEqual([
      ['JP', 18],
      ['HK', 12],
      ['US', 5],
    ]);
    expect(aggregateDetectedRegions([sub1, sub2], true)).toEqual([]);

    const candidates = getCandidateRegionList([sub1, sub2], false);
    expect(candidates.slice(0, 3).map((c) => c.code)).toEqual(['JP', 'HK', 'US']);
    expect(candidates).toContainEqual(expect.objectContaining({ code: 'AU' }));
    expect(new Set(candidates.map((c) => c.code)).size).toBe(candidates.length);
  });

  it('sends independently selected routes, modules and pools with multi-provider metadata', () => {
    const rulesets = [
      { id: 'rs-direct', name: 'Emby_Direct' },
      { id: 'rs-ai', name: 'My_AI' },
    ];

    const multiProviderState = createInitialWizardState({ platform: 'mac' });
    multiProviderState.selectedAppIds = ['clash-verge-rev', 'flclash', 'shadowrocket'];
    multiProviderState.subscriptions = [
      {
        ...createSubscriptionRow(0, 'sub-1'),
        name: '主力',
        url: 'https://a.example/sub',
        preview: {
          nodeCount: 10,
          regions: [{ code: 'HK', name: '香港', emoji: '🇭🇰', count: 10 }],
          regionCounts: { HK: 10 },
          checkedAt: '2026-11-28T00:00:00.000Z',
        },
      },
      {
        ...createSubscriptionRow(1, 'sub-2'),
        name: '备用',
        url: 'https://b.example/sub',
        preview: {
          nodeCount: 5,
          regions: [{ code: 'JP', name: '日本', emoji: '🇯🇵', count: 5 }],
          regionCounts: { JP: 5 },
          checkedAt: '2026-11-28T00:00:00.000Z',
        },
      },
    ];
    multiProviderState.combineMode = 'perProvider';
    multiProviderState.scenarios = multiProviderState.scenarios.map((s) =>
      s.id === 'ai' ? { ...s, enabled: true, route: 'region:JP' } : s,
    );
    multiProviderState.selectedRulesetIds = ['rs-ai'];
    multiProviderState.rulesetRoutes = { 'rs-ai': 'region:HK' };
    multiProviderState.groupMode = 'region';
    multiProviderState.selectedRegions = ['HK', 'JP'];

    const multiProviderPayload = buildQuickCreatePayload(multiProviderState, rulesets);
    expect(multiProviderPayload.complexity).toBe('pro');
    expect(multiProviderPayload.clients).toEqual(['mihomo', 'shadowrocket']);
    expect(multiProviderPayload.combineMode).toBe('perProvider');
    expect(multiProviderPayload.detectedRegions).toEqual(['HK', 'JP']);
    expect(multiProviderPayload.rulesets).toEqual([{ rulesetId: 'rs-ai', route: 'region:HK' }]);
    expect(multiProviderPayload.clientLabels).toEqual({
      mihomo: 'Clash Verge Rev / FlClash',
      shadowrocket: 'Shadowrocket',
    });
    expect(multiProviderPayload.subscriptions?.map((row) => [row.name, row.previewSummary?.nodeCount])).toEqual([
      ['主力', 10],
      ['备用', 5],
    ]);
    expect(multiProviderPayload.scenarios?.find((scenario) => scenario.id === 'ai')?.route).toBe('region:JP');
    expect(multiProviderPayload.nodePoolOptions).toEqual({
      selectedRegions: ['HK', 'JP'],
      includeProviderPools: false,
      traitPoolIds: [],
    });
    expect(multiProviderPayload.modules).toContainEqual({ id: 'dns-leak-guard', enabled: true });
    const skipped = buildQuickCreatePayload({ ...multiProviderState, skipSubscription: true }, rulesets);
    expect(skipped.combineMode).toBe('merge');
    expect(skipped.subscriptions).toBeUndefined();
    expect(skipped.detectedRegions).toBeUndefined();

    // Modules unsupported by the selected app are excluded from output.
    const appleState = createInitialWizardState({ platform: 'iphone' });
    appleState.selectedAppIds = ['shadowrocket'];
    appleState.includeProviderPools = false;
    appleState.selectedTraitPoolIds = ['pool-trait-low-rate', 'pool-trait-gaming'];
    appleState.selectedRegions = ['HK', 'SG'];
    appleState.modules = {
      ...appleState.modules,
      sniffer: true, // mihomo-only -> must be forced false when only shadowrocket is selected
      'dns-leak-guard': true, // mihomo/sing-box only -> must be forced false
      'bt-direct': true, // supported by shadowrocket -> stays true
    };

    const applePayload = buildQuickCreatePayload(appleState, rulesets);
    expect(applePayload.complexity).toBe('pro');
    expect(applePayload.nodePoolOptions).toEqual({
      selectedRegions: ['HK', 'SG'],
      includeProviderPools: false,
      traitPoolIds: ['pool-trait-low-rate', 'pool-trait-gaming'],
    });
    const modMap = new Map((applePayload.modules ?? []).map((m) => [m.id, m.enabled]));
    expect(modMap.get('sniffer')).toBe(false);
    expect(modMap.get('dns-leak-guard')).toBe(false);
    expect(modMap.get('bt-direct')).toBe(true);

    // mapSelectedAppsToClients filters out rules-only apps
    expect(mapSelectedAppsToClients(['karing', 'clash-verge-rev']).clients).toEqual(['mihomo']);
  });
});
