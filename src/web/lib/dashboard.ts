import { type QueryClient, queryOptions } from '@tanstack/react-query';

type ComplexityTier = 'simple' | 'advanced' | 'pro';

type DashboardTemplateBody = {
  complexity?: ComplexityTier;
  modules?: readonly unknown[];
  slots?: ReadonlyArray<{ id: string; name: string }>;
  regionGroups?: readonly unknown[];
  pools?: ReadonlyArray<{ kind?: string }>;
  wizardMeta?: {
    groupMode?: string;
    combineMode?: string;
    scenarios?: ReadonlyArray<{ id?: string; enabled?: boolean }>;
    rulesets?: readonly unknown[];
    previewSummary?: { status?: string };
  };
};

export type DashboardTemplate = {
  id: string;
  name?: string;
  slug?: string;
  currentVersion?: number;
  updatedAt?: string;
  baseBody: DashboardTemplateBody;
};

export type DashboardBindingUsage = {
  uploadBytes: number | null;
  downloadBytes: number | null;
  totalBytes: number | null;
  expireAt: string | null;
  observedAt: string;
};

export type DashboardPublicationLink = {
  client: string;
  label?: string;
  url?: string | null;
  supported?: boolean;
};

export type DashboardPublication = {
  id?: string;
  slug?: string;
  templateId: string;
  templateName?: string;
  updatedAt?: string;
  clients?: readonly string[];
  links?: readonly DashboardPublicationLink[];
  bindings?: ReadonlyArray<{
    slotId?: string;
    needsRebind?: boolean;
    lastStatus?: string;
    lastFetchedAt?: string;
    lastNodeCount?: number | null;
    usage?: DashboardBindingUsage | null;
  }>;
};

type AirportStatus = 'ok' | 'bound' | 'error' | 'empty';

export type DashboardTemplateCard = {
  id: string;
  name: string;
  tier: ComplexityTier;
  moduleCount: number;
  clients: string[];
  updatedAt?: string;
  previewError: boolean;
};

export type DashboardRecentPublication = {
  id: string;
  slug: string;
  templateId: string;
  templateName: string;
  updatedAt?: string;
  clients: string[];
  links: Array<{ client: string; label: string; url: string | null }>;
  primaryUrl: string | null;
};

export type DashboardAirportSubscription = {
  publicationId: string;
  slotId: string;
  templateId: string;
  label: string;
  nodeCount: number | null;
  lastStatus?: string;
  lastFetchedAt?: string;
  needsRebind: boolean;
  /** Latest cached traffic / expiry header, when the airport reports one. */
  usage?: DashboardBindingUsage;
};

export type DashboardSummary = {
  templates: DashboardTemplateCard[];
  recentPublications: DashboardRecentPublication[];
  airportSubscriptions: DashboardAirportSubscription[];
  templateCount: number;
  outputCount: number;
  publicationCount: number;
  /** Existing airport counters kept for the template card summary. */
  airports: Record<AirportStatus, number>;
  /** Template whose cached node snapshots feed the node-distribution card. */
  nodeTemplateId: string | null;
};

/**
 * Mirrors `inferTemplateComplexity` for the tiny subset the overview badge needs.
 * Kept local on purpose: importing the domain pools module (and its region/emoji data)
 * into the dashboard chunk would cost first-screen budget for one badge.
 */
export function inferOverviewTier(body: DashboardTemplateBody): ComplexityTier {
  if (body.complexity) return body.complexity;
  const wizardMeta = body.wizardMeta;
  if (wizardMeta) {
    if (wizardMeta.combineMode === 'perProvider') return 'pro';
    if (wizardMeta.groupMode === 'region') return 'advanced';
    const hasAdvancedScenarios = (wizardMeta.scenarios ?? []).some(
      (scenario) => scenario.enabled && scenario.id !== 'domestic-direct' && scenario.id !== 'ad-block',
    );
    const hasRulesets = (wizardMeta.rulesets ?? []).length > 0;
    const hasRegions =
      (body.regionGroups?.length ?? 0) > 0 || (body.pools ?? []).some((pool) => pool.kind === 'region');
    if (hasAdvancedScenarios || hasRulesets || hasRegions) return 'advanced';
    return 'simple';
  }
  return 'advanced';
}

function sortByUpdatedAtDesc<T extends { updatedAt?: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

function uniqueClients(publications: readonly DashboardPublication[]): string[] {
  const clients = new Set<string>();
  for (const publication of publications) {
    for (const client of publication.clients ?? []) clients.add(client);
  }
  return [...clients];
}

function buildRecentPublications(publications: readonly DashboardPublication[]): DashboardRecentPublication[] {
  const usable = publications.filter(
    (publication): publication is DashboardPublication & { id: string; slug: string } =>
      Boolean(publication.id && publication.slug && publication.links && publication.links.length > 0),
  );
  return sortByUpdatedAtDesc(usable)
    .slice(0, 5)
    .map((publication) => {
      const links = (publication.links ?? []).map((link) => ({
        client: link.client,
        label: link.label ?? link.client,
        url: link.url ?? null,
      }));
      const primary = links.find((link) => link.url) ?? null;
      return {
        id: publication.id,
        slug: publication.slug,
        templateId: publication.templateId,
        templateName: publication.templateName ?? publication.slug,
        ...(publication.updatedAt ? { updatedAt: publication.updatedAt } : {}),
        clients: [...(publication.clients ?? [])],
        links,
        primaryUrl: primary?.url ?? null,
      };
    });
}

function buildAirportSubscriptions(
  templates: readonly DashboardTemplate[],
  publications: readonly DashboardPublication[],
): DashboardAirportSubscription[] {
  const templateById = new Map(templates.map((template) => [template.id, template]));
  const items: DashboardAirportSubscription[] = [];
  for (const publication of publications) {
    if (!publication.id) continue;
    const template = templateById.get(publication.templateId);
    const templateName = template?.name ?? publication.templateName ?? publication.slug ?? publication.templateId;
    for (const binding of publication.bindings ?? []) {
      const slotId = binding.slotId ?? '';
      const slot = template?.baseBody.slots?.find((entry) => entry.id === slotId);
      items.push({
        publicationId: publication.id,
        slotId,
        templateId: publication.templateId,
        label: slot?.name ? `${templateName} · ${slot.name}` : templateName,
        nodeCount:
          typeof binding.lastNodeCount === 'number' && Number.isFinite(binding.lastNodeCount)
            ? binding.lastNodeCount
            : null,
        ...(binding.lastStatus ? { lastStatus: binding.lastStatus } : {}),
        ...(binding.lastFetchedAt ? { lastFetchedAt: binding.lastFetchedAt } : {}),
        ...(binding.usage ? { usage: binding.usage } : {}),
        needsRebind: Boolean(binding.needsRebind),
      });
    }
  }
  return items.sort((a, b) => {
    const aBroken = a.needsRebind || a.lastStatus === 'error' ? 0 : 1;
    const bBroken = b.needsRebind || b.lastStatus === 'error' ? 0 : 1;
    if (aBroken !== bBroken) return aBroken - bBroken;
    return (b.lastFetchedAt ?? '').localeCompare(a.lastFetchedAt ?? '');
  });
}

export function summarizeDashboardTemplates(
  templates: readonly DashboardTemplate[],
  publications: readonly DashboardPublication[],
): DashboardSummary {
  const airports: Record<AirportStatus, number> = { ok: 0, bound: 0, error: 0, empty: 0 };
  for (const template of templates) {
    const bindings = publications
      .filter((item) => item.templateId === template.id)
      .flatMap((item) => item.bindings ?? []);
    const preview = template.baseBody.wizardMeta?.previewSummary;
    let status: AirportStatus = 'empty';
    if (bindings.length) {
      if (
        bindings.some((binding) => binding.needsRebind || binding.lastStatus === 'error') ||
        preview?.status === 'error'
      )
        status = 'error';
      else if (bindings.some((binding) => binding.lastStatus === 'ok') || preview?.status === 'ok') status = 'ok';
      else status = 'bound';
    }
    airports[status] += 1;
  }

  const templateCards: DashboardTemplateCard[] = sortByUpdatedAtDesc(templates).map((template) => {
    const templatePublications = publications.filter((publication) => publication.templateId === template.id);
    return {
      id: template.id,
      name: template.name ?? template.slug ?? template.id,
      tier: inferOverviewTier(template.baseBody),
      moduleCount: template.baseBody.modules?.length ?? 0,
      clients: uniqueClients(templatePublications),
      ...(template.updatedAt ? { updatedAt: template.updatedAt } : {}),
      previewError: template.baseBody.wizardMeta?.previewSummary?.status === 'error',
    };
  });

  const withBindings = sortByUpdatedAtDesc(templates).filter((template) =>
    publications.some(
      (publication) => publication.templateId === template.id && (publication.bindings ?? []).length > 0,
    ),
  );
  // Prefer a template whose cached snapshot already reported nodes, so the chart is not empty
  // while another template has real data. The Nodes tab itself still owns any refresh action.
  const withNodeCount = withBindings.find((template) =>
    publications.some(
      (publication) =>
        publication.templateId === template.id &&
        (publication.bindings ?? []).some((binding) => (binding.lastNodeCount ?? 0) > 0),
    ),
  );

  return {
    templates: templateCards,
    recentPublications: buildRecentPublications(publications),
    airportSubscriptions: buildAirportSubscriptions(templates, publications),
    templateCount: templates.length,
    outputCount: publications.reduce((sum, item) => sum + (item.clients?.length ?? 0), 0),
    publicationCount: publications.length,
    airports,
    nodeTemplateId: (withNodeCount ?? withBindings[0])?.id ?? null,
  };
}

/** Follow existing cursor APIs so large installations do not show partial totals as global counts. */
export async function collectDashboardPages<T>(
  load: (cursor?: string) => Promise<{ items: T[]; hasMore: boolean; nextCursor: string | null }>,
): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await load(cursor);
    items.push(...page.items);
    if (!page.hasMore) return items;
    if (!page.nextCursor || seen.has(page.nextCursor)) throw new Error('Invalid dashboard pagination cursor');
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

export function dashboardOverviewQueryOptions(queryClient: QueryClient) {
  return queryOptions({
    queryKey: ['templates', 'dashboard'] as const,
    staleTime: 0,
    queryFn: async () => {
      // Loaded inside the query function: the dashboard's own first paint does not
      // need the shared query-option module, so it must not be part of its chunk.
      const { publicationsListQueryOptions, templatesListQueryOptions } = await import('./query');
      const [templates, publications] = await Promise.all([
        collectDashboardPages(async (cursor) => {
          const page = await queryClient.fetchQuery(templatesListQueryOptions({ cursor, limit: 100 }));
          return { ...page, items: page.templates };
        }),
        collectDashboardPages(async (cursor) => {
          const page = await queryClient.fetchQuery(publicationsListQueryOptions({ cursor, limit: 100 }));
          return { ...page, items: page.publications };
        }),
      ]);
      return summarizeDashboardTemplates(templates, publications);
    },
  });
}

export type NodeSnapshotMeta = {
  /** Time of the newest cached node snapshot the chart is drawn from. */
  snapshotAt?: string;
  /** Nodes in that snapshot (the chart total), or null when nothing is cached. */
  snapshotTotal: number | null;
  /** Nodes reported by the latest subscription fetch for the same template, or null. */
  fetchedTotal: number | null;
  /** True only when both numbers are known and actually differ — never faked into agreement. */
  mismatch: boolean;
};

/**
 * B4-POLISH1: 「节点分布」 is drawn from the template's cached node snapshot, while
 * 「机场订阅健康」 shows the node count of the latest subscription fetch. The two can
 * legitimately differ, so the card labels the snapshot and offers a refresh instead of
 * assuming they are the same number.
 */
export function summarizeNodeSnapshot(input: {
  nodes:
    | {
        nodeCount: number | null;
        lastFetchedAt?: string;
        regions: ReadonlyArray<{ count: number }>;
      }
    | undefined;
  subscriptions: readonly DashboardAirportSubscription[];
  templateId: string | null;
}): NodeSnapshotMeta {
  const nodes = input.nodes;
  const regionTotal = (nodes?.regions ?? []).reduce((sum, region) => sum + region.count, 0);
  const snapshotTotal = nodes?.nodeCount ?? (regionTotal > 0 ? regionTotal : null);
  const related = input.templateId ? input.subscriptions.filter((item) => item.templateId === input.templateId) : [];
  const counts = related.map((item) => item.nodeCount).filter((count): count is number => typeof count === 'number');
  const fetchedTotal =
    related.length > 0 && counts.length === related.length ? counts.reduce((sum, count) => sum + count, 0) : null;
  return {
    ...(nodes?.lastFetchedAt ? { snapshotAt: nodes.lastFetchedAt } : {}),
    snapshotTotal,
    fetchedTotal,
    mismatch: snapshotTotal !== null && fetchedTotal !== null && snapshotTotal !== fetchedTotal,
  };
}
