import type { ClientLink, RuleCategory } from '../../types/domain-rules';
import type { DashboardAirportSubscription, DashboardRecentPublication, DashboardTemplateCard } from './dashboard';

export type RuleKindSegments = { domain: number; ip: number; other: number };

/**
 * Reads the server-side overview buckets. Older payloads and mocked fixtures only
 * carry `ruleCount`; in that case the whole bar is shown as "other" instead of
 * pretending the rule set is empty.
 */
export function ruleKindSegments(
  category: Pick<RuleCategory, 'ruleCount' | 'domainRuleCount' | 'ipRuleCount' | 'otherRuleCount'>,
): RuleKindSegments {
  const domain = category.domainRuleCount ?? 0;
  const ip = category.ipRuleCount ?? 0;
  let other = category.otherRuleCount ?? 0;
  if (domain + ip + other === 0 && (category.ruleCount ?? 0) > 0) other = category.ruleCount ?? 0;
  return { domain, ip, other };
}

export type OverviewLinkItem = {
  id: string;
  kind: 'ruleset' | 'publication';
  title: string;
  subtitle: string;
  appId: string | null;
  url: string;
  href: { type: 'ruleset' | 'template'; id: string };
  updatedAt?: string;
};

/** Representative app per full-config client, used only to pick an `AppIcon`. */
const TEMPLATE_CLIENT_APP: Readonly<Record<string, string>> = {
  mihomo: 'clash-verge-rev',
  stash: 'stash',
  surge: 'surge',
  'sing-box': 'sing-box',
  loon: 'loon',
  'quantumult-x': 'quantumult-x',
  shadowrocket: 'shadowrocket',
};

/** Representative app per rule-link client. Unknown/general formats have no artwork. */
const RULE_CLIENT_APP: Readonly<Record<string, string>> = {
  mihomo: 'clash-verge-rev',
  clash: 'openclash',
  openclash: 'openclash',
  'clash-verge': 'clash-verge-rev',
  stash: 'stash',
  loon: 'loon',
  shadowrocket: 'shadowrocket',
  'quantumult-x': 'quantumult-x',
  surge: 'surge',
  'surge-mac': 'surge',
  egern: 'egern',
  surfboard: 'surfboard',
  'sing-box': 'sing-box',
  json: 'sing-box',
};

export function templateClientAppId(client: string | undefined | null): string | null {
  if (!client) return null;
  return TEMPLATE_CLIENT_APP[client] ?? null;
}

export function ruleClientAppId(client: string | undefined | null): string | null {
  if (!client) return null;
  return RULE_CLIENT_APP[client] ?? null;
}

/** Order used to pick one readable link per rule set (prefers full-config-capable clients). */
const RULE_LINK_PRIORITY = ['mihomo', 'sing-box', 'surge', 'stash', 'loon', 'shadowrocket', 'quantumult-x', 'general'];

function pickRuleLink(links: readonly ClientLink[] | undefined): ClientLink | null {
  if (!links || links.length === 0) return null;
  for (const clientId of RULE_LINK_PRIORITY) {
    const match = links.find((link) => link.id === clientId && (link.recommendedUrl ?? '').length > 0);
    if (match) return match;
  }
  return links.find((link) => (link.recommendedUrl ?? '').length > 0) ?? null;
}

/**
 * Combines the two existing "take this address" sources — rule-set links from the
 * summary endpoint and template outputs from the publications list — into the five
 * most recently changed entries. No numbered versions are shown (r3 §4.2).
 */
export function buildOverviewLinks(
  categories: readonly RuleCategory[],
  links: Readonly<Record<string, readonly ClientLink[]>>,
  publications: readonly DashboardRecentPublication[],
): OverviewLinkItem[] {
  const items: OverviewLinkItem[] = [];
  for (const category of categories) {
    const link = pickRuleLink(links[category.id]);
    if (!link) continue;
    items.push({
      id: `ruleset:${category.id}`,
      kind: 'ruleset',
      title: category.name,
      subtitle: link.name,
      appId: ruleClientAppId(link.id),
      url: link.recommendedUrl,
      href: { type: 'ruleset', id: category.id },
      ...(category.updatedAt ? { updatedAt: category.updatedAt } : {}),
    });
  }
  for (const publication of publications) {
    if (!publication.primaryUrl) continue;
    const firstLink = publication.links[0];
    items.push({
      id: `publication:${publication.id}`,
      kind: 'publication',
      title: publication.templateName,
      subtitle: publication.links
        .filter((link) => link.url)
        .map((link) => link.label)
        .join(' · '),
      appId: templateClientAppId(firstLink?.client),
      url: publication.primaryUrl,
      href: { type: 'template', id: publication.templateId },
      ...(publication.updatedAt ? { updatedAt: publication.updatedAt } : {}),
    });
  }
  return items.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')).slice(0, 5);
}

export type OverviewIssue = {
  id: string;
  kind: 'source' | 'airport' | 'rebind' | 'template';
  name: string;
  detail?: string;
  rulesetId?: string;
  templateId?: string;
};

type IssueSourceCategory = Pick<RuleCategory, 'id' | 'name' | 'sources'>;

/** Collects only problems the current endpoints can already prove (no new tracking). */
export function buildOverviewIssues(input: {
  categories: readonly IssueSourceCategory[];
  templates: readonly Pick<DashboardTemplateCard, 'id' | 'name' | 'previewError'>[];
  airportSubscriptions: readonly DashboardAirportSubscription[];
}): OverviewIssue[] {
  const issues: OverviewIssue[] = [];
  for (const category of input.categories) {
    for (const source of category.sources ?? []) {
      if (source.lastStatus !== 'error') continue;
      issues.push({
        id: `source:${source.id}`,
        kind: 'source',
        name: `${category.name} · ${source.name}`,
        ...(source.lastError ? { detail: source.lastError } : {}),
        rulesetId: category.id,
      });
    }
  }
  for (const subscription of input.airportSubscriptions) {
    if (!subscription.needsRebind && subscription.lastStatus !== 'error') continue;
    issues.push({
      id: `${subscription.needsRebind ? 'rebind' : 'airport'}:${subscription.publicationId}:${subscription.slotId}`,
      kind: subscription.needsRebind ? 'rebind' : 'airport',
      name: subscription.label,
      templateId: subscription.templateId,
    });
  }
  for (const template of input.templates) {
    if (!template.previewError) continue;
    issues.push({
      id: `template:${template.id}`,
      kind: 'template',
      name: template.name,
      templateId: template.id,
    });
  }
  return issues;
}

export type OverviewRegionBar = { code: string; name: string; emoji: string; count: number };

/** Sorts region counts largest-first with a stable code tie-break for deterministic charts. */
export function sortRegionBars(regions: readonly OverviewRegionBar[], limit = 8): OverviewRegionBar[] {
  return [...regions]
    .filter((region) => Number.isFinite(region.count) && region.count > 0)
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    .slice(0, limit);
}
