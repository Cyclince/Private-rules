import { useI18n } from '../../i18n';
import { clientKindMessageKey, pullAgeMessage, type PullLastPullEntry } from '../../lib/pulls';

/**
 * 「最后拉取：x 分钟前（Surge）」 for one published link (beta.4 W3b). Uses only the
 * aggregate counters from `/api/stats/pulls`; no IP, raw User-Agent or token.
 */
export function LastPullLine({
  entry,
  testId,
  showWindowCount = true,
}: {
  entry?: PullLastPullEntry;
  testId?: string;
  showWindowCount?: boolean;
}) {
  const { t } = useI18n();
  if (!entry) {
    return (
      <span data-testid={testId} className="block text-[11px] text-text-muted">
        {t('pulls.never')}
      </span>
    );
  }
  const age = pullAgeMessage(entry.at);
  const time = age ? t(age.key).replace('{count}', String(age.count)) : '—';
  const lastPull = t('pulls.lastPull')
    .replace('{time}', time)
    .replace('{client}', t(clientKindMessageKey(entry.clientKind)));
  const countLabel =
    showWindowCount && entry.count > 0 ? ` · ${t('pulls.countWindow').replace('{count}', String(entry.count))}` : '';
  return (
    <span data-testid={testId} className="block text-[11px] text-text-muted">
      {lastPull}
      {countLabel}
    </span>
  );
}
