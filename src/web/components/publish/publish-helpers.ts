import type { PublicationWithLinks } from '../../../server/routes/publications';
import { APPS, getApp, type AppDefinition } from '../../../shared/apps';
import { TEMPLATE_CLIENTS, type TemplateClientId } from '../../../shared/clients';
import type { RuleCategory } from '../../../types/domain-rules';
import type { MessageKey } from '../../i18n';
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
