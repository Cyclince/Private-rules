import { describe, expect, it } from 'vitest';
import { TEMPLATE_CLIENT_IDS, type TemplateClientId } from '../../src/shared/clients';
import { getClientCapabilities, getRemoteRulesetPlacement } from '../../src/domain/templates/capabilities';

type PlacementRow = {
  client: TemplateClientId;
  /** Client has an inline rule-set form of its own. */
  nativeInline: boolean;
  /** App can flatten a remote rule-set body into the client's local rule section on demand. */
  appExpandedLocal: boolean;
};

// The seven shipped clients, table-driven over the single placement query.
const PLACEMENT_ROWS: readonly PlacementRow[] = [
  { client: 'mihomo', nativeInline: true, appExpandedLocal: false },
  { client: 'stash', nativeInline: true, appExpandedLocal: false },
  { client: 'surge', nativeInline: true, appExpandedLocal: false },
  { client: 'sing-box', nativeInline: true, appExpandedLocal: false },
  { client: 'loon', nativeInline: false, appExpandedLocal: true },
  { client: 'quantumult-x', nativeInline: false, appExpandedLocal: true },
  { client: 'shadowrocket', nativeInline: false, appExpandedLocal: false },
];

describe('remote ruleset placement capabilities', () => {
  it.each(PLACEMENT_ROWS)('$client reports nativeInline=$nativeInline, appExpandedLocal=$appExpandedLocal', (row) => {
    expect(getRemoteRulesetPlacement(row.client)).toEqual({
      nativeInline: row.nativeInline,
      appExpandedLocal: row.appExpandedLocal,
    });
  });

  it('covers all seven template clients exactly once', () => {
    const covered = PLACEMENT_ROWS.map((row) => row.client);
    expect(covered).toHaveLength(TEMPLATE_CLIENT_IDS.length);
    expect(new Set(covered)).toEqual(new Set(TEMPLATE_CLIENT_IDS));
  });

  it('never merges Quantumult X GEOIP with GEOSITE', () => {
    const caps = getClientCapabilities('quantumult-x');
    expect(caps.geoip).toBe('native');
    expect(caps.geosite).toBe('none');
    expect(caps.supportedRuleTypes.has('GEOIP')).toBe(true);
    expect(caps.supportedRuleTypes.has('GEOSITE')).toBe(false);
    expect(caps.ruleTypeAliases.GEOIP).toBe('geoip');
  });
});
