import { queryOptions, type QueryClient } from '@tanstack/react-query';
import type { BuiltinEditView } from '../../application/builtin-edits';
import type {
  CommunityCatalogEntry,
  CommunityCatalogKind,
  CommunityCatalogSource,
} from '../../builtin/community-catalog';
import type { ListCardsResult } from '../../application/cards';
import type { CatalogItem, CatalogItemKind, ListCatalogResult } from '../../application/catalog';
import type { PoolApiItem } from '../../application/pools';
import type { ListPublicationsResult } from '../../application/publications';
import type { ListTemplatesResult, SimpleTemplateView } from '../../application/templates';
import type { TemplateModificationItem } from '../../application/templates/community';
import type { TemplateVersionRecord, TemplateVersionSummary } from '../../data/repositories';
import type { PublicationWithLinks } from '../../server/routes/publications';
import type { RulesetCompatibilityEntry } from '../../domain/formatters';
import type { SnapshotObjectDiff } from '../../domain/snapshots';
import type { AppCard, CardOrigin, CatalogCategory, Stage } from '../../shared/schemas/card';
import type { EditableBuiltinKind } from '../../shared/schemas/builtin-edit';
import type { SnapshotKind, SnapshotSummary } from '../../shared/schemas/snapshot';
import type { ComplexityTier, TemplateBody, TemplateGroupMode, TemplateRecord } from '../../shared/schemas/template';
import type { ClientLink, DomainRule, RuleSettings, RuleSource, RulesData } from '../../types/domain-rules';
import { api, readApiJson, type ApiClient } from './api';
import { listCustomNodes } from './custom-nodes-api';
import {
  authMeQueryOptions,
  coreQueryKeys,
  createAppQueryClient,
  healthQueryOptions,
  invalidateAuth,
  invalidateRulesets,
  rulesetsListQueryOptions,
  type AuthMePayload,
  type HealthPayload,
  type RulesetSummaryPayload,
} from './query-core';

export {
  authMeQueryOptions,
  createAppQueryClient,
  healthQueryOptions,
  invalidateAuth,
  invalidateRulesets,
  rulesetsListQueryOptions,
  type AuthMePayload,
  type HealthPayload,
  type RulesetSummaryPayload,
};

export type ApiKeySummary = {
  id: string;
  note: string;
  keyPrefix: string;
  scopes?: string;
  createdAt: string;
  lastUsedAt?: string | null;
};

export type TelegramNotificationsPayload = {
  enabled: boolean;
  preferences: {
    mode: 'immediate' | 'digest' | 'off';
    muted: boolean;
    digestTime: string;
    syncFailed?: boolean;
    syncCompleted?: boolean;
    securityAlerts?: boolean;
    subscriptionTraffic?: boolean;
    subscriptionExpiry?: boolean;
    subscriptionSync?: boolean;
    newClient?: boolean;
  };
};

export type TelegramAuditLogItem = {
  id: string;
  telegram_user_id: string;
  chat_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  summary: string | null;
  result: string;
  created_at: string;
};

export type RulesPageFilter = {
  q?: string;
  source?: 'manual' | 'upstream' | 'url' | 'geo';
  cursor?: string;
  limit?: number;
};

export type RulesPagePayload = {
  rules: DomainRule[];
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
};

export type CatalogFilter = {
  q?: string;
  category?: CatalogCategory;
  provider?: string;
  kind?: CatalogItemKind;
  cursor?: string;
  limit?: number;
};

export type CardsFilter = {
  q?: string;
  category?: CatalogCategory;
  origin?: CardOrigin;
  stage?: Stage;
  cursor?: string;
  limit?: number;
};

export type TemplatesFilter = {
  q?: string;
  cursor?: string;
  limit?: number;
  includeSourceClasses?: boolean;
};

export type CommunityTemplatesFilter = {
  source?: CommunityCatalogSource;
  tier?: ComplexityTier;
  mode?: TemplateGroupMode;
  kind?: CommunityCatalogKind;
};

export type PublicationsFilter = {
  q?: string;
  templateId?: string;
  cursor?: string;
  limit?: number;
};

export type PublicationsListPayload = Omit<ListPublicationsResult, 'publications'> & {
  publications: PublicationWithLinks[];
  ruleTokenConfigured: boolean;
};

/** Shape returned by `GET /api/snapshots/:id/diff` (top-level body diff plus template extras). */
export type SnapshotDiffPayload = SnapshotObjectDiff & {
  snapshotId: string;
  against: string;
  kind: SnapshotKind;
  objectId: string;
};

export const queryKeys = {
  auth: coreQueryKeys.auth,
  health: coreQueryKeys.health,
  rulesets: {
    ...coreQueryKeys.rulesets,
    rules: (id: string, filter?: RulesPageFilter) =>
      [...coreQueryKeys.rulesets.all, 'rules', id, filter ?? {}] as const,
  },
  catalog: {
    all: ['catalog'] as const,
    list: (filter?: CatalogFilter) => [...queryKeys.catalog.all, 'list', filter ?? {}] as const,
    detail: (id: string) => [...queryKeys.catalog.all, 'detail', id] as const,
  },
  cards: {
    all: ['cards'] as const,
    list: (filter?: CardsFilter) => [...queryKeys.cards.all, 'list', filter ?? {}] as const,
    detail: (id: string) => [...queryKeys.cards.all, 'detail', id] as const,
  },
  links: coreQueryKeys.links,
  settings: {
    all: ['settings'] as const,
    detail: () => [...queryKeys.settings.all, 'detail'] as const,
    apiKeys: () => [...queryKeys.settings.all, 'api-keys'] as const,
    telegramNotifications: () => [...queryKeys.settings.all, 'telegram-notifications'] as const,
    telegramAuditLogs: () => [...queryKeys.settings.all, 'telegram-audit-logs'] as const,
  },
  templates: {
    all: ['templates'] as const,
    list: (filter?: TemplatesFilter) => [...queryKeys.templates.all, 'list', filter ?? {}] as const,
    detail: (id: string) => [...queryKeys.templates.all, 'detail', id] as const,
    simple: (id: string) => [...queryKeys.templates.all, 'simple', id] as const,
    modifications: (id: string) => [...queryKeys.templates.all, 'modifications', id] as const,
    versions: (id: string) => [...queryKeys.templates.all, 'versions', id] as const,
    version: (id: string, version: number) => [...queryKeys.templates.all, 'versions', id, version] as const,
  },
  communityTemplates: {
    all: ['community-templates'] as const,
    list: (filter?: CommunityTemplatesFilter) => [...queryKeys.communityTemplates.all, 'list', filter ?? {}] as const,
  },
  pools: {
    all: ['pools'] as const,
    list: () => [...queryKeys.pools.all, 'list'] as const,
    detail: (id: string) => [...queryKeys.pools.all, 'detail', id] as const,
    builtinEdit: (kind: EditableBuiltinKind, key: string, locale: string) =>
      [...queryKeys.pools.all, 'builtin-edit', kind, key, locale] as const,
  },
  snapshots: {
    all: ['snapshots'] as const,
    list: (kind: SnapshotKind, objectId: string) => [...queryKeys.snapshots.all, 'list', kind, objectId] as const,
    diff: (id: string, against: string) => [...queryKeys.snapshots.all, 'diff', id, against] as const,
  },
  publications: {
    all: ['publications'] as const,
    list: (filter?: PublicationsFilter) => [...queryKeys.publications.all, 'list', filter ?? {}] as const,
    detail: (id: string) => [...queryKeys.publications.all, 'detail', id] as const,
  },
  customNodes: {
    all: ['custom-nodes'] as const,
    list: () => [...queryKeys.customNodes.all, 'list'] as const,
  },
} as const;

export function rulesetRulesQueryOptions(id: string, filter: RulesPageFilter = {}, client: ApiClient = api) {
  const normalized: RulesPageFilter = {
    ...(filter.q ? { q: filter.q } : {}),
    ...(filter.source ? { source: filter.source } : {}),
    ...(filter.cursor ? { cursor: filter.cursor } : {}),
    limit: filter.limit ?? 50,
  };
  return queryOptions({
    queryKey: queryKeys.rulesets.rules(id, normalized),
    queryFn: async () =>
      readApiJson<RulesPagePayload>(
        await client.api.rulesets[':id'].rules.$get({
          param: { id },
          query: {
            ...(normalized.q ? { q: normalized.q } : {}),
            ...(normalized.source ? { source: normalized.source } : {}),
            ...(normalized.cursor ? { cursor: normalized.cursor } : {}),
            limit: String(normalized.limit ?? 50),
          },
        }),
      ),
  });
}

export function rulesetSourcesQueryOptions(id: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.rulesets.sources(id),
    queryFn: async () =>
      readApiJson<{ sources: RuleSource[] }>(await client.api.rulesets[':id'].sources.$get({ param: { id } })),
  });
}

export function rulesetCompatibilityQueryOptions(id: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.rulesets.compatibility(id),
    queryFn: async () =>
      readApiJson<{ report: RulesetCompatibilityEntry[] }>(
        await client.api.rulesets[':id'].compatibility.$get({ param: { id } }),
      ),
  });
}

export function settingsDetailQueryOptions(client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.settings.detail(),
    queryFn: async () =>
      readApiJson<{ settings: RuleSettings; meta?: RulesData['meta'] }>(await client.api.settings.$get()),
  });
}

export function apiKeysQueryOptions(client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.settings.apiKeys(),
    queryFn: async () => readApiJson<{ keys: ApiKeySummary[] }>(await client.api['api-keys'].$get()),
  });
}

export function telegramNotificationsQueryOptions(client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.settings.telegramNotifications(),
    queryFn: async () => readApiJson<TelegramNotificationsPayload>(await client.api.telegram.notifications.$get()),
  });
}

export function telegramAuditLogsQueryOptions(limit = 30, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.settings.telegramAuditLogs(),
    queryFn: async () =>
      readApiJson<{ logs: TelegramAuditLogItem[] }>(
        await client.api.telegram['audit-logs'].$get({ query: { limit: String(limit) } }),
      ),
  });
}

export function linksQueryOptions(client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.links.all,
    queryFn: async () => readApiJson<{ links: Record<string, ClientLink[]> }>(await client.api.links.$get()),
  });
}

export function catalogListQueryOptions(filter: CatalogFilter = {}, client: ApiClient = api) {
  const normalized: CatalogFilter = {
    ...(filter.q ? { q: filter.q } : {}),
    ...(filter.category ? { category: filter.category } : {}),
    ...(filter.provider ? { provider: filter.provider } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(filter.cursor ? { cursor: filter.cursor } : {}),
    limit: filter.limit ?? 200,
  };
  return queryOptions({
    queryKey: queryKeys.catalog.list(normalized),
    queryFn: async () =>
      readApiJson<ListCatalogResult>(
        await client.api.catalog.$get({
          query: {
            ...(normalized.q ? { q: normalized.q } : {}),
            ...(normalized.category ? { category: normalized.category } : {}),
            ...(normalized.provider ? { provider: normalized.provider } : {}),
            ...(normalized.kind ? { kind: normalized.kind } : {}),
            ...(normalized.cursor ? { cursor: normalized.cursor } : {}),
            limit: String(normalized.limit ?? 200),
          },
        }),
      ),
  });
}

export function catalogEntryQueryOptions(entryId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.catalog.detail(entryId),
    queryFn: async () =>
      readApiJson<{ entry: CatalogItem }>(
        await client.api.catalog[':entryId'].$get({ param: { entryId: encodeURIComponent(entryId) } }),
      ),
  });
}

export function cardsListQueryOptions(filter: CardsFilter = {}, client: ApiClient = api) {
  const normalized: CardsFilter = {
    ...(filter.q ? { q: filter.q } : {}),
    ...(filter.category ? { category: filter.category } : {}),
    ...(filter.origin ? { origin: filter.origin } : {}),
    ...(filter.stage ? { stage: filter.stage } : {}),
    ...(filter.cursor ? { cursor: filter.cursor } : {}),
    limit: filter.limit ?? 200,
  };
  return queryOptions({
    queryKey: queryKeys.cards.list(normalized),
    queryFn: async () =>
      readApiJson<ListCardsResult>(
        await client.api.cards.$get({
          query: {
            ...(normalized.q ? { q: normalized.q } : {}),
            ...(normalized.category ? { category: normalized.category } : {}),
            ...(normalized.origin ? { origin: normalized.origin } : {}),
            ...(normalized.stage ? { stage: normalized.stage } : {}),
            ...(normalized.cursor ? { cursor: normalized.cursor } : {}),
            limit: String(normalized.limit ?? 200),
          },
        }),
      ),
  });
}

export function cardDetailQueryOptions(id: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.cards.detail(id),
    queryFn: async () => readApiJson<{ card: AppCard }>(await client.api.cards[':id'].$get({ param: { id } })),
  });
}

export function templatesListQueryOptions(filter: TemplatesFilter = {}, client: ApiClient = api) {
  const normalized: TemplatesFilter = {
    ...(filter.q ? { q: filter.q } : {}),
    ...(filter.cursor ? { cursor: filter.cursor } : {}),
    ...(filter.includeSourceClasses ? { includeSourceClasses: true } : {}),
    limit: filter.limit ?? 100,
  };
  return queryOptions({
    queryKey: queryKeys.templates.list(normalized),
    queryFn: async () =>
      readApiJson<ListTemplatesResult>(
        await client.api.templates.$get({
          query: {
            ...(normalized.q ? { q: normalized.q } : {}),
            ...(normalized.cursor ? { cursor: normalized.cursor } : {}),
            ...(normalized.includeSourceClasses ? { includeSourceClasses: '1' as const } : {}),
            limit: String(normalized.limit ?? 100),
          },
        }),
      ),
  });
}

export function templateDetailQueryOptions(id: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.templates.detail(id),
    queryFn: async () =>
      readApiJson<{ template: TemplateRecord; resolvedBody: TemplateBody }>(
        await client.api.templates[':id'].$get({ param: { id } }),
      ),
  });
}

export function templateSimpleQueryOptions(id: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.templates.simple(id),
    queryFn: async () =>
      readApiJson<SimpleTemplateView>(await client.api.templates[':id'].simple.$get({ param: { id } })),
  });
}

export type TemplateModificationsPayload = {
  templateId: string;
  total: number;
  modifications: TemplateModificationItem[];
};

export function templateModificationsQueryOptions(id: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.templates.modifications(id),
    queryFn: async () =>
      readApiJson<TemplateModificationsPayload>(
        await client.api.templates[':id'].modifications.$get({ param: { id } }),
      ),
  });
}

export function templateVersionsQueryOptions(id: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.templates.versions(id),
    queryFn: async () =>
      readApiJson<{ versions: TemplateVersionSummary[] }>(
        await client.api.templates[':id'].versions.$get({ param: { id } }),
      ),
  });
}

export function templateVersionDetailQueryOptions(id: string, version: number, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.templates.version(id, version),
    queryFn: async () =>
      readApiJson<{ version: TemplateVersionRecord }>(
        await client.api.templates[':id'].versions[':v'].$get({ param: { id, v: String(version) } }),
      ),
  });
}

export function communityTemplatesListQueryOptions(filter: CommunityTemplatesFilter = {}, client: ApiClient = api) {
  const normalized: CommunityTemplatesFilter = {
    ...(filter.source ? { source: filter.source } : {}),
    ...(filter.tier ? { tier: filter.tier } : {}),
    ...(filter.mode ? { mode: filter.mode } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
  };
  return queryOptions({
    queryKey: queryKeys.communityTemplates.list(normalized),
    queryFn: async () =>
      readApiJson<{ items: CommunityCatalogEntry[]; total: number }>(
        await client.api['community-templates'].$get({
          query: {
            ...(normalized.source ? { source: normalized.source } : {}),
            ...(normalized.tier ? { tier: normalized.tier } : {}),
            ...(normalized.mode ? { mode: normalized.mode } : {}),
            ...(normalized.kind ? { kind: normalized.kind } : {}),
          },
        }),
      ),
  });
}

export function poolsListQueryOptions(client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.pools.list(),
    queryFn: async () => readApiJson<{ pools: PoolApiItem[] }>(await client.api.pools.$get()),
  });
}

export function poolDetailQueryOptions(id: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.pools.detail(id),
    queryFn: async () => readApiJson<{ pool: PoolApiItem }>(await client.api.pools[':id'].$get({ param: { id } })),
  });
}

export function builtinEditQueryOptions(kind: EditableBuiltinKind, key: string, locale: string) {
  return queryOptions({
    queryKey: queryKeys.pools.builtinEdit(kind, key, locale),
    queryFn: async () => {
      // The route reads `?locale=` but declares no query validator, so the typed client
      // cannot append it; build the URL and fetch it directly.
      const url = `/api/builtin-edits/${encodeURIComponent(kind)}/${encodeURIComponent(key)}?locale=${encodeURIComponent(locale)}`;
      return readApiJson<BuiltinEditView>(await fetch(url, { credentials: 'same-origin' }));
    },
    staleTime: 0,
  });
}

export function snapshotsQueryOptions(kind: SnapshotKind, objectId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.snapshots.list(kind, objectId),
    queryFn: async () =>
      readApiJson<{ snapshots: SnapshotSummary[] }>(await client.api.snapshots.$get({ query: { kind, objectId } })),
    staleTime: 0,
  });
}

export function snapshotDiffQueryOptions(snapshotId: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.snapshots.diff(snapshotId, 'current'),
    queryFn: async () =>
      readApiJson<SnapshotDiffPayload>(
        await client.api.snapshots[':id'].diff.$get({ param: { id: snapshotId }, query: { against: 'current' } }),
      ),
    staleTime: 0,
  });
}

export function invalidatePools(queryClient: QueryClient, id?: string) {
  if (id) {
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.pools.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.pools.detail(id) }),
    ]);
  }
  return queryClient.invalidateQueries({ queryKey: queryKeys.pools.all });
}

export function invalidateSnapshots(queryClient: QueryClient, kind: SnapshotKind, objectId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.snapshots.list(kind, objectId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.snapshots.all }),
  ]);
}

export function publicationsListQueryOptions(filter: PublicationsFilter = {}, client: ApiClient = api) {
  const normalized: PublicationsFilter = {
    ...(filter.q ? { q: filter.q } : {}),
    ...(filter.templateId ? { templateId: filter.templateId } : {}),
    ...(filter.cursor ? { cursor: filter.cursor } : {}),
    limit: filter.limit ?? 100,
  };
  return queryOptions({
    queryKey: queryKeys.publications.list(normalized),
    queryFn: async () =>
      readApiJson<PublicationsListPayload>(
        await client.api.publications.$get({
          query: {
            ...(normalized.q ? { q: normalized.q } : {}),
            ...(normalized.templateId ? { templateId: normalized.templateId } : {}),
            ...(normalized.cursor ? { cursor: normalized.cursor } : {}),
            limit: String(normalized.limit ?? 100),
          },
        }),
      ),
  });
}

export function publicationDetailQueryOptions(id: string, client: ApiClient = api) {
  return queryOptions({
    queryKey: queryKeys.publications.detail(id),
    queryFn: async () =>
      readApiJson<{ publication: PublicationWithLinks; ruleTokenConfigured: boolean }>(
        await client.api.publications[':id'].$get({ param: { id } }),
      ),
  });
}

export function invalidateSettings(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: queryKeys.settings.all });
}

export function invalidateCards(queryClient: QueryClient, id?: string) {
  if (id) {
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.cards.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.cards.detail(id) }),
    ]);
  }
  return queryClient.invalidateQueries({ queryKey: queryKeys.cards.all });
}

export function invalidateTemplates(queryClient: QueryClient, id?: string) {
  if (id) {
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.templates.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.templates.detail(id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.templates.simple(id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.templates.modifications(id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.templates.versions(id) }),
      queryClient.invalidateQueries({ queryKey: ['template-preview', id] }),
    ]);
  }
  return queryClient.invalidateQueries({ queryKey: queryKeys.templates.all });
}

export function invalidatePublications(queryClient: QueryClient, id?: string) {
  if (id) {
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.publications.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.publications.detail(id) }),
    ]);
  }
  return queryClient.invalidateQueries({ queryKey: queryKeys.publications.all });
}

export function customNodesListQueryOptions() {
  return queryOptions({
    queryKey: queryKeys.customNodes.list(),
    queryFn: () => listCustomNodes(),
  });
}

export function invalidateCustomNodes(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: queryKeys.customNodes.all });
}
