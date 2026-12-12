import type { PublicationWithLinks } from '../../../server/routes/publications';
import { APPS, getApp, type AppDefinition } from '../../../shared/apps';
import { TEMPLATE_CLIENTS, type TemplateClientId } from '../../../shared/clients';
import type { RuleCategory } from '../../../types/domain-rules';
import type { MessageKey } from '../../i18n';
import type { CategorySortKey, SortDirection } from '../subscriptions/subscription-helpers';
import { resolveAccessPolicy } from '../subscriptions/subscription-helpers';

/** The publish center lists two kinds of things: ruleset links and full configurations (design r3 §3). */
export type PublishKind = 'ruleset' | 'config';
/** Enabled / disabled / broken, shown by the small markers and the status filter. */
export type PublishStatus = 'enabled' | 'disabled' | 'error';
export type PublishKindFilter = 'all' | PublishKind;
export type PublishStatusFilter = 'all' | PublishStatus;

/**
 * The app shown next to each target client (r3 §1.2 icons). Prefer the app we already recommend
 * for that compiler family so the same software appears on the rules page and in the publish list.
 */
const PREFERRED_APP_FOR_CLIENT: Record<TemplateClientId, string> = {
  mihomo: 'clash-verge-rev',
  stash: 'stash',
  surge: 'surge',
  'sing-box': 'sing-box',
  loon: 'loon',
  'quantumult-x': 'quantumult-x',
  shadowrocket: 'shadowrocket',
};

export function appForTemplateClient(client: TemplateClientId): AppDefinition | null {
  return getApp(PREFERRED_APP_FOR_CLIENT[client]) ?? APPS.find((app) => app.templateClientId === client) ?? null;
}

export function templateClientLabel(client: TemplateClientId): string {
  return TEMPLATE_CLIENTS[client].label;
}

/**
 * A publication is "enabled" when at least one client link can be fetched, "disabled" when the
 * publication itself is turned off, and "error" when it is switched on but every link is missing
 * (missing RULE_TOKEN, or a bound node slot blocking public links).
 */
export function publicationStatus(publication: PublicationWithLinks): PublishStatus {
  if (publication.access === 'disabled') return 'disabled';
  return publication.links.some((link) => Boolean(link.url)) ? 'enabled' : 'error';
}

/** Rulesets use the same three access states as the rules page (token wins, matching 1.0.7). */
export function rulesetStatus(category: RuleCategory, ruleTokenConfigured: boolean): PublishStatus {
  const policy = resolveAccessPolicy(category);
  if (policy === 'disabled' || category.enabled === false) return 'disabled';
  if (policy === 'token' && !ruleTokenConfigured) return 'error';
  return 'enabled';
}

export function matchesKindFilter(kind: PublishKind, filter: PublishKindFilter): boolean {
  return filter === 'all' || filter === kind;
}

export function matchesStatusFilter(status: PublishStatus, filter: PublishStatusFilter): boolean {
  return filter === 'all' || filter === status;
}

/**
 * "Filter by app" reuses the software chosen on this page: a full configuration only appears when
 * the app can import it. Ruleset links exist for every software, so they always match.
 */
export function publicationMatchesApp(publication: PublicationWithLinks, app: AppDefinition | null): boolean {
  if (!app) return true;
  const client = app.templateClientId;
  if (!client) return false;
  return publication.clients.includes(client);
}

export function publicationStatusKey(status: PublishStatus): MessageKey {
  if (status === 'disabled') return 'subscriptions.filterDisabled';
  if (status === 'error') return 'subscriptions.filterError';
  return 'subscriptions.filterEnabled';
}

/** Human label for a publication's access mode, kept in plain language (token is called 私密). */
export function publicationAccessLabelKey(access: PublicationWithLinks['access']): MessageKey {
  if (access === 'public') return 'subscriptions.publicationAccessPublic';
  if (access === 'disabled') return 'subscriptions.publicationAccessDisabled';
  return 'subscriptions.publicationAccessPrivate';
}

export function sortPublications(
  publications: readonly PublicationWithLinks[],
  key: CategorySortKey,
  direction: SortDirection,
): PublicationWithLinks[] {
  const sign = direction === 'desc' ? -1 : 1;
  return [...publications].sort((a, b) => {
    if (key === 'alpha') {
      return a.slug.localeCompare(b.slug, 'zh-CN') * sign;
    }
    if (key === 'count') {
      return (a.clients.length - b.clients.length) * sign;
    }
    const aTime = key === 'created' ? a.createdAt : a.updatedAt;
    const bTime = key === 'created' ? b.createdAt : b.updatedAt;
    return (new Date(aTime ?? 0).getTime() - new Date(bTime ?? 0).getTime()) * sign;
  });
}

/** Apps in the catalog whose full-config compiler is included in this publication's clients. */
export function appsForPublicationClients(clients: readonly TemplateClientId[]): AppDefinition[] {
  return APPS.filter(
    (app) => app.status !== 'planned' && app.templateClientId !== null && clients.includes(app.templateClientId),
  );
}

/**
 * Resolves the active app (or explicit unavailable label) for a template publication detail page.
 * An explicit `?app=` that is not published for this publication surfaces as unavailable instead of
 * silently falling back; without `?app=`, a remembered app is used only if this publication supports it.
 */
export function resolvePublicationDetailAppSelection(
  publication: Pick<PublicationWithLinks, 'clients'>,
  searchApp?: string | null,
  storedAppId?: string | null,
): { activeApp: AppDefinition | null; unavailableAppLabel: string | null } {
  const trimmedSearch = typeof searchApp === 'string' ? searchApp.trim() : '';
  if (trimmedSearch) {
    const rawUrlApp = getApp(trimmedSearch) ?? null;
    if (rawUrlApp && rawUrlApp.status !== 'planned') {
      const supported = rawUrlApp.templateClientId !== null && publication.clients.includes(rawUrlApp.templateClientId);
      return {
        activeApp: rawUrlApp,
        unavailableAppLabel: supported ? null : rawUrlApp.name,
      };
    }
    return {
      activeApp: null,
      unavailableAppLabel: rawUrlApp?.name ?? trimmedSearch,
    };
  }

  const storedApp = storedAppId ? (getApp(storedAppId) ?? null) : null;
  if (
    storedApp &&
    storedApp.status !== 'planned' &&
    storedApp.templateClientId !== null &&
    publication.clients.includes(storedApp.templateClientId)
  ) {
    return { activeApp: storedApp, unavailableAppLabel: null };
  }

  for (const client of publication.clients) {
    const mapped = appForTemplateClient(client);
    if (mapped) return { activeApp: mapped, unavailableAppLabel: null };
  }
  return { activeApp: null, unavailableAppLabel: null };
}
