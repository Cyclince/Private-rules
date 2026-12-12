import type {
  RuleConversionEntry,
  RuleConversionMode,
  RuleConversionSourceKind,
} from '../../../domain/templates/compilers/rule-conversions';
import { useI18n, type MessageKey } from '../../i18n';
import { normalizeRuleConversions } from '../../lib/template-consistency';
import { Badge } from '../ui/badge';

type RuleConversionsTableProps = {
  entries?: readonly RuleConversionEntry[] | null;
  testIdPrefix?: string;
};

function modeBadgeVariant(mode: RuleConversionMode): 'success' | 'primary' | 'warning' | 'danger' {
  if (mode === 'native') return 'success';
  if (mode === 'remote-reference') return 'primary';
  if (mode === 'inline') return 'warning';
  return 'danger';
}

function sourceLabelKey(source: RuleConversionSourceKind): MessageKey {
  switch (source) {
    case 'geosite':
      return 'ruleConversions.source.geosite';
    case 'geoip':
      return 'ruleConversions.source.geoip';
    case 'url-ruleset':
      return 'ruleConversions.source.url-ruleset';
    case 'local-ruleset':
      return 'ruleConversions.source.local-ruleset';
    case 'inline-rule':
      return 'ruleConversions.source.inline-rule';
  }
}

function modeLabelKey(mode: RuleConversionMode): MessageKey {
  switch (mode) {
    case 'native':
      return 'ruleConversions.mode.native';
    case 'remote-reference':
      return 'ruleConversions.mode.remote-reference';
    case 'inline':
      return 'ruleConversions.mode.inline';
    case 'unavailable':
      return 'ruleConversions.mode.unavailable';
  }
}

/**
 * Displays per-source `report.ruleConversions` entries without ever exposing raw source URLs.
 * Safely falls back when `entries` is missing or partial (legacy reports).
 */
export function RuleConversionsTable({ entries, testIdPrefix = 'rule-conversions' }: RuleConversionsTableProps) {
  const { t } = useI18n();
  const normalized = normalizeRuleConversions(entries);

  if (normalized.length === 0) {
    return (
      <p className="text-[11px] text-text-muted" data-testid={`${testIdPrefix}-empty`}>
        {t('ruleConversions.empty')}
      </p>
    );
  }

  return (
    <div
      className="overflow-x-auto rounded-[var(--radius-sm)] border border-border"
      data-testid={`${testIdPrefix}-table`}
    >
      <table className="w-full border-collapse text-left text-[11px]">
        <thead className="border-b border-border bg-surface-muted/60 font-semibold text-text-muted">
          <tr>
            <th scope="col" className="px-2.5 py-2">
              {t('ruleConversions.colSource')}
            </th>
            <th scope="col" className="px-2.5 py-2">
              {t('ruleConversions.colMode')}
            </th>
            <th scope="col" className="px-2.5 py-2">
              {t('ruleConversions.colFormat')}
            </th>
            <th scope="col" className="px-2.5 py-2">
              {t('ruleConversions.colPolicy')}
            </th>
            <th scope="col" className="px-2.5 py-2">
              {t('ruleConversions.colDiagnostics')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border bg-surface">
          {normalized.map((entry, idx) => (
            <tr key={`${entry.cardId}-${entry.matcherIndex}-${entry.providerId ?? idx}`} className="align-top">
              <td className="px-2.5 py-2">
                <div className="flex flex-wrap items-center gap-1">
                  <Badge variant="outline" className="text-[10px]">
                    {t(sourceLabelKey(entry.source))}
                  </Badge>
                  {entry.geoName ? (
                    <code className="rounded bg-surface-muted px-1 py-0.5 font-mono text-[10px] text-text">
                      {entry.geoName}
                    </code>
                  ) : null}
                </div>
              </td>
              <td className="px-2.5 py-2">
                <Badge variant={modeBadgeVariant(entry.mode)} className="text-[10px]">
                  {t(modeLabelKey(entry.mode))}
                </Badge>
              </td>
              <td className="px-2.5 py-2 font-mono text-[10px] text-text-muted">{entry.targetFormat ?? '—'}</td>
              <td className="px-2.5 py-2 font-medium text-text">{entry.action ?? entry.cardId}</td>
              <td className="px-2.5 py-2">
                {entry.diagnosticCodes && entry.diagnosticCodes.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {entry.diagnosticCodes.map((code) => (
                      <Badge key={code} variant="warning" className="font-mono text-[10px]">
                        {code}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <span className="text-text-muted">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
