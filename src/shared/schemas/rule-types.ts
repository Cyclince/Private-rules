/**
 * Canonical rule-type constants, deliberately **zod-free**.
 *
 * These values are needed by pure domain code that also ships to the browser (the mihomo
 * importer, client capability tables). Importing them from `./rule` would drag `zod`
 * (~27 kB gzip) into every bundle that only wants the constants — the professional editor
 * at `/templates/pro` was loading zod for exactly this reason.
 *
 * `./rule` re-exports everything here, so existing `schemas/rule` imports keep working
 * unchanged; new runtime-only call sites should import from this module instead.
 */

/**
 * Canonical rule types stored in the database (design §9.1).
 * `SRC-PORT` is kept for 1.0.x compatibility; IPv6 CIDR rules are stored under
 * `IP-CIDR` so upgraded 1.0.x subscriptions remain byte-compatible and clients
 * split IPv4/IPv6 at output time.
 */
export const RULE_TYPE_VALUES = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'IP-CIDR',
  'SRC-IP-CIDR',
  'IP-ASN',
  'DST-PORT',
  'SRC-PORT',
  'GEOSITE',
  'GEOIP',
  'PROCESS-NAME',
  'USER-AGENT',
  'URL-REGEX',
  'NETWORK',
] as const;

/** Input rule types accepted on import; `IP-CIDR6` normalizes to `IP-CIDR`. */
export const RULE_INPUT_TYPE_VALUES = [...RULE_TYPE_VALUES, 'IP-CIDR6'] as const;

export type RuleType = (typeof RULE_TYPE_VALUES)[number];
export type RuleInputType = (typeof RULE_INPUT_TYPE_VALUES)[number];
