import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import { useI18n, type MessageKey } from '../../i18n';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';

export type CommunityVariantItem = {
  id: string;
  name: string;
  target?: string;
  versionRange?: string;
  browseUrl: string;
  appId?: string;
};

export type CommunityVariantListProps = {
  variants: readonly CommunityVariantItem[];
  onSelectApp?: (appId: string) => void;
};

function toSafeHttpsUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function CommunityVariantList({ variants, onSelectApp }: CommunityVariantListProps) {
  const { t } = useI18n();

  if (variants.length === 0) {
    return null;
  }

  return (
    <details
      data-testid="community-variant-list"
      className="group w-full min-w-0 rounded-[var(--radius-md)] border border-border bg-surface-muted/40 p-2.5"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-text focus-visible:outline-2 focus-visible:outline-primary">
        <span className="min-w-0 truncate">
          {t('communityVariants.summaryLabel' as MessageKey).replace('{count}', String(variants.length))}
        </span>
        <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-text-muted group-open:hidden" />
        <ChevronDown aria-hidden="true" className="hidden h-4 w-4 shrink-0 text-text-muted group-open:block" />
      </summary>

      <ul data-testid="community-variant-items" className="mt-2.5 flex flex-col gap-2 border-t border-border/70 pt-2.5">
        {variants.map((variant) => {
          const safeUrl = toSafeHttpsUrl(variant.browseUrl);
          const canSwitchApp = Boolean(onSelectApp && variant.appId);

          return (
            <li
              key={variant.id}
              data-testid={`community-variant-item-${variant.id}`}
              className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-sm)] border border-border/70 bg-surface p-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1">
                <div className="break-words font-medium text-text">{variant.name}</div>
                {variant.target || variant.versionRange ? (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {variant.target ? <Badge variant="outline">{variant.target}</Badge> : null}
                    {variant.versionRange ? (
                      <span className="break-words text-[11px] text-text-muted">{variant.versionRange}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {safeUrl || canSwitchApp ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {canSwitchApp ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid={`community-variant-switch-${variant.id}`}
                      onClick={() => onSelectApp?.(variant.appId!)}
                    >
                      {t('communityVariants.viewClientBtn' as MessageKey)}
                    </Button>
                  ) : null}
                  {safeUrl ? (
                    <Button asChild size="sm" variant="ghost" data-testid={`community-variant-browse-${variant.id}`}>
                      <a href={safeUrl} target="_blank" rel="noopener noreferrer">
                        <span>{t('communityVariants.browseUpstreamBtn' as MessageKey)}</span>
                        <ExternalLink aria-hidden="true" className="h-3 w-3" />
                      </a>
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
