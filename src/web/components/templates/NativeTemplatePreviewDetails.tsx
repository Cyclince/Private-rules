import { AlertTriangle, ChevronDown, ChevronRight, Info, ShieldAlert } from 'lucide-react';
import { useI18n, type MessageKey } from '../../i18n';
import { Badge } from '../ui/badge';

export type NativePreviewDiagnosticSeverity = 'info' | 'warning' | 'block';

export type NativePreviewDiagnosticItem = {
  severity: NativePreviewDiagnosticSeverity;
  source: string;
  message: string;
};

export type NativeTemplatePreviewDetailsProps = {
  target: string;
  ruleCount: number;
  remoteCount: number;
  items: readonly NativePreviewDiagnosticItem[];
};

function severityBadgeVariant(severity: NativePreviewDiagnosticSeverity): 'danger' | 'warning' | 'outline' {
  if (severity === 'block') return 'danger';
  if (severity === 'warning') return 'warning';
  return 'outline';
}

function severityLabelKey(severity: NativePreviewDiagnosticSeverity): MessageKey {
  switch (severity) {
    case 'block':
      return 'nativePreview.severity.block' as MessageKey;
    case 'warning':
      return 'nativePreview.severity.warning' as MessageKey;
    case 'info':
      return 'nativePreview.severity.info' as MessageKey;
  }
}

function SeverityIcon({ severity }: { severity: NativePreviewDiagnosticSeverity }) {
  if (severity === 'block') return <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-danger" />;
  if (severity === 'warning') {
    return <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-warning" />;
  }
  return <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-primary" />;
}

function DiagnosticRow({ item, label }: { item: NativePreviewDiagnosticItem; label: string }) {
  const rowTone =
    item.severity === 'block'
      ? 'border-danger/50 bg-danger/10'
      : item.severity === 'warning'
        ? 'border-warning/40 bg-warning/10'
        : 'border-border/70 bg-surface';

  return (
    <li
      data-testid={`native-preview-item-${item.severity}`}
      className={`flex min-w-0 items-start gap-2.5 rounded-[var(--radius-sm)] border px-3 py-2 text-xs ${rowTone}`}
    >
      <SeverityIcon severity={item.severity} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={severityBadgeVariant(item.severity)}>{label}</Badge>
          {item.source ? (
            <span className="max-w-full break-all font-mono text-[11px] text-text-muted">{item.source}</span>
          ) : null}
        </div>
        <p className="mt-1 break-words leading-relaxed text-text">{item.message}</p>
      </div>
    </li>
  );
}

export function NativeTemplatePreviewDetails({
  target,
  ruleCount,
  remoteCount,
  items,
}: NativeTemplatePreviewDetailsProps) {
  const { t } = useI18n();

  const blockItems = items.filter((item) => item.severity === 'block');
  const warningItems = items.filter((item) => item.severity === 'warning');
  const priorityItems = [...blockItems, ...warningItems];
  const infoItems = items.filter((item) => item.severity === 'info');

  return (
    <section
      data-testid="native-preview-details"
      aria-label={t('nativePreview.ariaLabel' as MessageKey)}
      className="flex w-full min-w-0 flex-col gap-3"
    >
      <div data-testid="native-preview-summary" className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-3">
        <div className="min-w-0 rounded-[var(--radius-md)] border border-border bg-surface-muted/60 px-3 py-2">
          <div className="truncate text-[11px] text-text-muted">{t('nativePreview.targetLabel' as MessageKey)}</div>
          <div className="mt-0.5 truncate text-sm font-semibold text-text" data-testid="native-preview-target">
            {target}
          </div>
        </div>
        <div className="min-w-0 rounded-[var(--radius-md)] border border-border bg-surface-muted/60 px-3 py-2">
          <div className="truncate text-[11px] text-text-muted">{t('nativePreview.ruleCountLabel' as MessageKey)}</div>
          <div className="mt-0.5 text-sm font-semibold text-text" data-testid="native-preview-rule-count">
            {ruleCount}
          </div>
        </div>
        <div className="min-w-0 rounded-[var(--radius-md)] border border-border bg-surface-muted/60 px-3 py-2">
          <div className="truncate text-[11px] text-text-muted">
            {t('nativePreview.remoteCountLabel' as MessageKey)}
          </div>
          <div className="mt-0.5 text-sm font-semibold text-text" data-testid="native-preview-remote-count">
            {remoteCount}
          </div>
        </div>
      </div>

      {priorityItems.length > 0 ? (
        <ul data-testid="native-preview-priority-list" className="flex flex-col gap-2">
          {priorityItems.map((item, idx) => (
            <DiagnosticRow
              key={`${item.severity}-${item.source}-${idx}`}
              item={item}
              label={t(severityLabelKey(item.severity))}
            />
          ))}
        </ul>
      ) : null}

      {infoItems.length > 0 ? (
        <details
          data-testid="native-preview-info-collapse"
          className="group rounded-[var(--radius-md)] border border-border bg-surface-muted/40 p-2.5"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-text focus-visible:outline-2 focus-visible:outline-primary">
            <span className="truncate">
              {t('nativePreview.infoToggleLabel' as MessageKey).replace('{count}', String(infoItems.length))}
            </span>
            <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-text-muted group-open:hidden" />
            <ChevronDown aria-hidden="true" className="hidden h-4 w-4 shrink-0 text-text-muted group-open:block" />
          </summary>
          <ul
            data-testid="native-preview-info-list"
            className="mt-2.5 flex flex-col gap-2 border-t border-border/70 pt-2.5"
          >
            {infoItems.map((item, idx) => (
              <DiagnosticRow
                key={`info-${item.source}-${idx}`}
                item={item}
                label={t(severityLabelKey(item.severity))}
              />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
