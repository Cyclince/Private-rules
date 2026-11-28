import { describe, expect, it } from 'vitest';
import { accessStateToFlags, rulesetAccessState, type RulesetAccessState } from '../../src/shared/ruleset-access';

type LegacyCombination = {
  publicLinksEnabled: boolean;
  tokenLinksEnabled: boolean;
  expected: RulesetAccessState;
};

const LEGACY_COMBINATIONS: LegacyCombination[] = [
  // 1.0.7 precedence: the token flag wins, so this legacy pair is private.
  { publicLinksEnabled: true, tokenLinksEnabled: true, expected: 'private' },
  { publicLinksEnabled: true, tokenLinksEnabled: false, expected: 'public' },
  { publicLinksEnabled: false, tokenLinksEnabled: true, expected: 'private' },
  { publicLinksEnabled: false, tokenLinksEnabled: false, expected: 'blocked' },
];

describe('ruleset three-state access mapping', () => {
  it.each(LEGACY_COMBINATIONS)('maps %o', (combination) => {
    const { publicLinksEnabled, tokenLinksEnabled, expected } = combination;
    expect(rulesetAccessState({ publicLinksEnabled, tokenLinksEnabled })).toBe(expected);
  });

  it('treats a missing flag as the legacy default (enabled)', () => {
    expect(rulesetAccessState({})).toBe('private');
    expect(rulesetAccessState({ publicLinksEnabled: false })).toBe('private');
    expect(rulesetAccessState({ tokenLinksEnabled: false })).toBe('public');
  });

  it.each(LEGACY_COMBINATIONS)('round-trips %o through its canonical state', (combination) => {
    const { publicLinksEnabled, tokenLinksEnabled, expected } = combination;
    const canonical = accessStateToFlags(expected);
    expect(rulesetAccessState({ publicLinksEnabled, tokenLinksEnabled })).toBe(expected);
    expect(rulesetAccessState(canonical)).toBe(expected);
    expect(accessStateToFlags(rulesetAccessState(canonical))).toEqual(canonical);
  });

  it('canonicalizes public to token off, private to token on, blocked to neither', () => {
    expect(accessStateToFlags('public')).toEqual({ publicLinksEnabled: true, tokenLinksEnabled: false });
    expect(accessStateToFlags('private')).toEqual({ publicLinksEnabled: false, tokenLinksEnabled: true });
    expect(accessStateToFlags('blocked')).toEqual({ publicLinksEnabled: false, tokenLinksEnabled: false });
  });

  it('keeps a legacy both-flags-on ruleset private and canonicalizes it on save', () => {
    const stored = { publicLinksEnabled: true, tokenLinksEnabled: true };
    expect(rulesetAccessState(stored)).toBe('private');
    expect(accessStateToFlags(rulesetAccessState(stored))).toEqual({
      publicLinksEnabled: false,
      tokenLinksEnabled: true,
    });
  });
});
