import { AlertTriangle, FileCode2, Info, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CompiledConfigResult } from '../../../domain/templates/compilers/types';
import { SUPPORTED_TEMPLATE_CLIENTS, TEMPLATE_CLIENTS, type TemplateClientId } from '../../../shared/clients';
import { useI18n, type MessageKey } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import {
  buildClientCapabilitySnapshot,
  createClientRequestSequencer,
  normalizeRuleConversions,
} from '../../lib/template-consistency';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { RuleConversionsTable } from './RuleConversionsTable';

type TemplateRuleConversionsCardProps = {
  templateId: string;
  availableClients?: readonly TemplateClientId[];
  hasUnsavedChanges?: boolean;
};

/**
 * Saved-preview `report.ruleConversions` viewer for the template Output tab (C3-3).
 * Fetches from the server's saved template preview endpoint by selected client, ignores
 * out-of-order stale responses, never fetches source URLs, and aligns Geo capability hints
 * with `CLIENT_CAPABILITIES`.
 */
export function TemplateRuleConversionsCard({
  templateId,
  availableClients,
  hasUnsavedChanges = false,
}: TemplateRuleConversionsCardProps) {
  const { t, locale } = useI18n();

  const clientOptions = useMemo<readonly TemplateClientId[]>(() => {
    const filtered = availableClients?.filter((c) => SUPPORTED_TEMPLATE_CLIENTS.includes(c)) ?? [];
    return filtered.length > 0 ? filtered : SUPPORTED_TEMPLATE_CLIENTS;
  }, [availableClients]);

  const [selectedClient, setSelectedClient] = useState<TemplateClientId>(clientOptions[0] ?? 'mihomo');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [preview, setPreview] = useState<CompiledConfigResult | null>(null);

  const sequencerRef = useRef(createClientRequestSequencer());
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!clientOptions.includes(selectedClient)) {
      setSelectedClient(clientOptions[0] ?? 'mihomo');
    }
  }, [clientOptions, selectedClient]);

  const loadClientPreview = useCallback(
    async (client: TemplateClientId) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const ticket = sequencerRef.current.next(client);

      setLoading(true);
      setErrorMsg(null);

      try {
        const res = await api.api.templates[':id'].preview.$post(
          {
            param: { id: templateId },
            query: { client },
            json: {},
          },
          { init: { signal: controller.signal } },
        );
        const data = await readApiJson<{ preview: CompiledConfigResult }>(res);
        if (!sequencerRef.current.isLatest(ticket.seq, ticket.client) || controller.signal.aborted) {
          return;
        }
        setPreview(data.preview);
      } catch (err) {
        if (!sequencerRef.current.isLatest(ticket.seq, ticket.client) || controller.signal.aborted) {
          return;
        }
        setErrorMsg(formatApiError(err, locale));
        setPreview(null);
      } finally {
        if (sequencerRef.current.isLatest(ticket.seq, ticket.client)) {
          setLoading(false);
        }
      }
    },
    [locale, templateId],
  );

  useEffect(() => {
    setPreview(null);
    setErrorMsg(null);
    setLoading(false);
    return () => abortRef.current?.abort();
  }, [templateId]);

  const capability = useMemo(() => buildClientCapabilitySnapshot(selectedClient), [selectedClient]);
  const conversions = useMemo(() => normalizeRuleConversions(preview?.report.ruleConversions), [preview]);

  return (
    <Card data-testid="output-rule-conversions-card">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileCode2 className="h-4 w-4 text-primary" />
              <span>{t('ruleConversions.cardTitle')}</span>
            </CardTitle>
            <CardDescription>{t('ruleConversions.cardDesc')}</CardDescription>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={loading}
            data-testid="output-conversions-refresh-btn"
            onClick={() => void loadClientPreview(selectedClient)}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{t(preview ? 'common.refresh' : 'ruleConversions.loadBtn')}</span>
          </Button>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-1.5" data-testid="output-conversions-clients">
          {clientOptions.map((client) => (
            <Button
              key={client}
              size="sm"
              variant={selectedClient === client ? 'primary' : 'outline'}
              data-testid={`output-conversions-client-${client}`}
              onClick={() => {
                setSelectedClient(client);
                void loadClientPreview(client);
              }}
            >
              {TEMPLATE_CLIENTS[client]?.label ?? client}
            </Button>
          ))}
        </div>

        <div
          data-testid="output-conversions-geo-cap"
          className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface-muted/40 px-3 py-2 text-[11px]"
        >
          <span className="font-medium text-text">{TEMPLATE_CLIENTS[selectedClient]?.label ?? selectedClient}:</span>
          <Badge variant="outline">GeoSite: {t(`consistency.capSupport.${capability.geosite}` as MessageKey)}</Badge>
          <Badge variant="outline">GeoIP: {t(`consistency.capSupport.${capability.geoip}` as MessageKey)}</Badge>
          <Badge variant="outline">{capability.supportedRemoteFormats.join(', ') || '—'}</Badge>
        </div>

        <div
          role="status"
          data-testid="output-conversions-saved-note"
          className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-border bg-bg px-3 py-2 text-[11px] text-text-muted"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          <span>{t('ruleConversions.savedOnlyHint')}</span>
        </div>

        {hasUnsavedChanges ? (
          <div
            role="status"
            data-testid="output-conversions-unsaved-warning"
            className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-warning/50 bg-warning/10 px-3 py-2 text-[11px] text-text"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
            <span>{t('templateDetail.outputSavedOnlyNotice')}</span>
          </div>
        ) : null}

        {loading ? (
          <div className="h-24 animate-pulse rounded-[var(--radius-sm)] bg-surface-muted" />
        ) : errorMsg ? (
          <div
            role="alert"
            data-testid="output-conversions-error"
            className="rounded-[var(--radius-sm)] border border-danger/50 bg-danger/10 px-3 py-2 text-xs text-danger"
          >
            {errorMsg}
          </div>
        ) : !preview ? (
          <p className="text-xs text-text-muted">{t('ruleConversions.loadHint')}</p>
        ) : preview.report.ruleConversions === undefined ? (
          <p className="text-xs text-text-muted" data-testid="output-conversions-legacy-fallback">
            {t('ruleConversions.legacyFallback')}
          </p>
        ) : (
          <>
            {preview.report.ruleOutputSummary ? (
              <p className="rounded-md bg-surface-muted p-2 text-xs text-text-muted" data-testid="rule-output-metrics">
                {t('workbench.outputMetrics')
                  .replace('{bytes}', String(preview.report.ruleOutputSummary.bytes))
                  .replace('{remote}', String(preview.report.ruleOutputSummary.remoteReferences))
                  .replace('{inline}', String(preview.report.ruleOutputSummary.expandedRules ?? '—'))}
              </p>
            ) : null}
            <RuleConversionsTable entries={conversions} testIdPrefix="output-conversions" />
          </>
        )}
      </CardContent>
    </Card>
  );
}
