/**
 * Plain-language grouping of the canonical rule types used by the overview cards.
 * The dashboard shows "域名 / IP / 其他" stacked bars, and the server-side summary
 * aggregates the same buckets so the picture always matches the detail page.
 */
export const RULE_KIND_GROUPS = ['domain', 'ip', 'other'] as const;
export type RuleKindGroup = (typeof RULE_KIND_GROUPS)[number];

const DOMAIN_RULE_TYPES = new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-REGEX', 'GEOSITE']);
const IP_RULE_TYPES = new Set(['IP-CIDR', 'SRC-IP-CIDR', 'IP-ASN', 'GEOIP']);

/** Classifies any stored/upstream rule type string into one of the three overview buckets. */
export function ruleKindGroup(type: string): RuleKindGroup {
  const normalized = type.trim().toUpperCase();
  if (DOMAIN_RULE_TYPES.has(normalized)) return 'domain';
  if (IP_RULE_TYPES.has(normalized)) return 'ip';
  return 'other';
}

export type RuleKindCounts = Record<RuleKindGroup, number>;

/**
 * Buckets per-type counts into the overview groups. Unknown types fall into `other`,
 * so an integration that grows a new type never disappears from the total.
 */
export function summarizeRuleKindCounts(counts: Iterable<readonly [string, number]>): RuleKindCounts {
  const summary: RuleKindCounts = { domain: 0, ip: 0, other: 0 };
  for (const [type, count] of counts) {
    if (!Number.isFinite(count) || count <= 0) continue;
    summary[ruleKindGroup(type)] += count;
  }
  return summary;
}
