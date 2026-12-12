import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import type { PublicationWithLinks } from '../../../server/routes/publications';
import type { PullLastPullEntry } from '../../lib/pulls';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { AppIcon } from '../apps/AppIcon';
import { Badge } from '../ui/badge';
import { LastPullLine } from './LastPullLine';
import {
  appForTemplateClient,
  publicationAccessLabelKey,
  publicationStatus,
  publicationStatusKey,
  templateClientLabel,
} from './publish-helpers';

type PublicationCardProps = {
  publication: PublicationWithLinks;
  appId?: string;
  highlighted?: boolean;
  /** Latest aggregate pull for this publication (beta.4 W3b); absent until it is pulled once. */
  lastPull?: PullLastPullEntry;
};

function statusBadgeVariant(status: ReturnType<typeof publicationStatus>): 'success' | 'outline' | 'warning' {
  if (status === 'disabled') return 'outline';
  if (status === 'error') return 'warning';
  return 'success';
}

/**
 * Summary card for a template publication in the publish center list:
 * shows kind, status, access badge, source template, target clients, and links to `/subscriptions/publications/$id`.
 */
export function PublicationCard({ publication, appId, highlighted = false, lastPull }: PublicationCardProps) {
  const { t } = useI18n();
  const status = publicationStatus(publication);

  return (
    <article
      data-publish-id={publication.id}
      data-publish-kind="config"
      data-highlighted={highlighted ? 'true' : 'false'}
      className={cn(
        'motion-card overflow-hidden rounded-[var(--radius-md)] border bg-surface transition-colors',
        highlighted ? 'border-primary ring-2 ring-primary/40' : 'border-border hover:border-primary/50',
      )}
    >
      <Link
        to="/subscriptions/publications/$id"
        params={{ id: publication.id }}
        search={appId ? { app: appId } : {}}
        data-testid={`publication-card-${publication.id}`}
        className="group flex items-center justify-between gap-3 p-4 hover:bg-surface-muted/40 focus-visible:outline-2 focus-visible:outline-primary"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="accent" data-testid="publish-kind-config">
              {t('subscriptions.kindConfig')}
            </Badge>
            <Badge variant={statusBadgeVariant(status)} data-testid={`publication-status-${publication.id}`}>
              {t(publicationStatusKey(status))}
            </Badge>
            <Badge variant="outline" data-testid={`publication-access-badge-${publication.id}`}>
              {t(publicationAccessLabelKey(publication.access))}
            </Badge>
          </div>

          <div className="min-w-0">
            <h3
              data-testid={`publication-name-${publication.id}`}
              className="truncate font-mono text-sm font-semibold text-text group-hover:text-primary"
            >
              {publication.slug}
            </h3>
            <p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-text-muted">
              <span>{t('subscriptions.publicationSource')}</span>
              <span data-testid={`publication-template-${publication.id}`} className="font-medium text-text">
                {publication.templateName}
              </span>
            </p>
            <LastPullLine testId={`publication-last-pull-${publication.id}`} entry={lastPull} />
          </div>

          <div className="flex flex-wrap items-center gap-1.5" data-testid={`publication-clients-${publication.id}`}>
            <span className="text-xs text-text-muted">{t('subscriptions.publicationClients')}</span>
            {publication.clients.map((client) => {
              const app = appForTemplateClient(client);
              return (
                <span
                  key={client}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-muted/60 py-0.5 pr-2 pl-0.5 text-[11px] text-text"
                >
                  <AppIcon app={app ?? { id: client, name: templateClientLabel(client) }} size="sm" />
                  <span>{app?.name ?? templateClientLabel(client)}</span>
                </span>
              );
            })}
          </div>
        </div>

        <ChevronRight className="h-4 w-4 shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
      </Link>
    </article>
  );
}
