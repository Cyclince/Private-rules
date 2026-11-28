/**
 * Shared mapping between the two 1.0.x ruleset link flags and the single
 * three-state access control used by the UI (design r3 §3.5.1).
 *
 * The server keeps the 1.0.x precedence: token links win. A ruleset with the
 * token flag on is private even if its public flag is also on, so upgrading
 * legacy data can never make a private ruleset publicly readable.
 *
 * - public: token off, public on.
 * - private: token on (public flag is ignored/off).
 * - blocked: both off.
 */
export type RulesetAccessState = 'public' | 'private' | 'blocked';

export type RulesetAccessFlags = {
  publicLinksEnabled?: boolean;
  tokenLinksEnabled?: boolean;
};

/** Legacy data may omit a flag; `undefined` follows the 1.0.7 default of "on". */
export function rulesetAccessState(flags: RulesetAccessFlags): RulesetAccessState {
  if (flags.tokenLinksEnabled !== false) return 'private';
  if (flags.publicLinksEnabled !== false) return 'public';
  return 'blocked';
}

/** Canonical flag pair for a selected state; token and public are exclusive. */
export function accessStateToFlags(state: RulesetAccessState): {
  publicLinksEnabled: boolean;
  tokenLinksEnabled: boolean;
} {
  switch (state) {
    case 'public':
      return { publicLinksEnabled: true, tokenLinksEnabled: false };
    case 'private':
      return { publicLinksEnabled: false, tokenLinksEnabled: true };
    case 'blocked':
      return { publicLinksEnabled: false, tokenLinksEnabled: false };
  }
}
