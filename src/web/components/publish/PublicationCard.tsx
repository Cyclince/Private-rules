import { Check, Copy } from 'lucide-react';
import type { ReactNode } from 'react';
import type { PublicationWithLinks } from '../../../server/routes/publications';
import type { PublicationAccess } from '../../../shared/schemas/publication';
import type { PullLastPullEntry } from '../../lib/pulls';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { AppIcon } from '../apps/AppIcon';
import { ClientImportButton } from '../templates/ClientImportButton';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { QrCodeButton } from '../ui/QrCodeButton';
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
  readOnly?: boolean;
  highlighted?: boolean;
  copiedKey: string | null;
  onCopy: (key: string, url: string) => void;
  onAccessChange?: (access: PublicationAccess) => void;
  accessPending?: boolean;
  /** Latest aggregate pull for this publication (beta.4 W3b); absent until it is pulled once. */
  lastPull?: PullLastPullEntry;
  /** Template links are rendered by the page (TanStack `Link`), so the card itself stays presentational. */
  renderTemplateLink?: (publication: PublicationWithLinks) => ReactNode;
};

function statusBadgeVariant(status: ReturnType<typeof publicationStatus>): 'success' | 'outline' | 'warning' {
  if (status === 'disabled') return 'outline';
  if (status === 'error') return 'warning';
  return 'success';
}

/**
 * One publication in the publish center (design r3 §3): name, source template, target clients,
 * access mode, and one copy/scan row per client. The template page only links here.
 */
export function PublicationCard({
  publication,
  readOnly = false,
  highlighted = false,
  copiedKey,
  onCopy,
  onAccessChange,
  accessPending = false,
  lastPull,
  renderTemplateLink,
}: PublicationCardProps) {
  const { t } = useI18n();
  const status = publicationStatus(publication);
  const accessOptions: PublicationAccess[] = publication.bindings.length
    ? ['token', 'disabled']
    : ['token', 'public', 'disabled'];

  return (
    <article
      data-testid={`publication-card-${publication.id}`}
      data-publish-id={publication.id}
      data-publish-kind="config"
      data-highlighted={highlighted ? 'true' : 'false'}
      className={cn(
        'flex flex-col gap-3 rounded-[var(--radius-md)] border bg-surface p-4 transition-colors',
        highlighted ? 'border-primary ring-2 ring-primary/40' : 'border-border hover:border-primary/50',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="accent" data-testid="publish-kind-config">
              {t('subscriptions.kindConfig')}
            </Badge>
            <Badge variant={statusBadgeVariant(status)} data-testid={`publication-status-${publication.id}`}>
              {t(publicationStatusKey(status))}
            </Badge>
          </div>
          <h3
            data-testid={`publication-name-${publication.id}`}
            className="mt-1.5 truncate font-mono text-sm font-semibold text-text"
          >
            {publication.slug}
          </h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-text-muted">
            <span>{t('subscriptions.publicationSource')}</span>
            {renderTemplateLink ? (
              renderTemplateLink(publication)
            ) : (
              <span data-testid={`publication-template-${publication.id}`}>{publication.templateName}</span>
            )}
          </p>
          <LastPullLine testId={`publication-last-pull-${publication.id}`} entry={lastPull} />
        </div>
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

      <label className="flex flex-wrap items-center gap-2 text-xs text-text">
        <span className="text-text-muted">{t('subscriptions.publicationAccess')}</span>
        <select
          aria-label={`${publication.slug} ${t('subscriptions.publicationAccess')}`}
          data-testid={`publication-access-${publication.id}`}
          value={publication.access}
          disabled={readOnly || accessPending || !onAccessChange}
          onChange={(event) => onAccessChange?.(event.target.value as PublicationAccess)}
          className="h-8 cursor-pointer rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60"
        >
          {accessOptions.map((access) => (
            <option key={access} value={access}>
              {t(publicationAccessLabelKey(access))}
            </option>
          ))}
        </select>
      </label>

      <div className="flex flex-col gap-1.5">
        {publication.links.map((link) => {
          const rowKey = `${publication.id}:${link.client}`;
          const copied = copiedKey === rowKey;
          return (
            <div
              key={rowKey}
              data-testid={`publication-link-${publication.id}-${link.client}`}
              className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-border/60 bg-surface-muted/30 px-2.5 py-2 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1">
                <span className="mr-2 text-xs font-medium text-text">{link.label}</span>
                {link.url ? (
                  <code
                    data-testid={`publication-link-url-${publication.id}-${link.client}`}
                    className="break-all font-mono text-[11px] text-text-muted"
                  >
                    {link.url}
                  </code>
                ) : (
                  <span
                    data-testid={`publication-link-unavailable-${publication.id}-${link.client}`}
                    className="text-[11px] text-text-muted"
                  >
                    {t('subscriptions.publicationNoLink')}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!link.url}
                  data-testid={`publication-copy-${publication.id}-${link.client}`}
                  onClick={() => {
                    if (link.url) onCopy(rowKey, link.url);
                  }}
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copied ? t('common.copied') : t('subscriptions.publicationCopy')}</span>
                </Button>
                <QrCodeButton
                  url={link.url ?? ''}
                  title={`${publication.templateName} ${link.label}`}
                  size="sm"
                  variant="outline"
                  disabled={!link.url}
                  testId={`publication-qr-${publication.id}-${link.client}`}
                />
                <ClientImportButton
                  client={link.client}
                  url={link.supported ? link.url : null}
                  name={publication.templateName}
                  label={t('wizard.doneImportBtn')}
                  testId={`publication-import-${publication.id}-${link.client}`}
                />
              </div>
            </div>
          );
        })}
      </div>
    </article>
  );
}
