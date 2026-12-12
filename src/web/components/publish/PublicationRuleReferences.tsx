import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { Button } from '../ui/button';
import type { ManualRuleReference } from '../../../domain/templates/compilers/types';

type LinkResult = { references: ManualRuleReference[]; withheldCount: number };

export function PublicationRuleReferences({
  publicationId,
  client,
}: {
  publicationId: string;
  client: 'loon' | 'quantumult-x';
}) {
  const { t, locale } = useI18n();
  const [result, setResult] = useState<LinkResult>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<number>();
  const controller = useRef<AbortController>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function load() {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setLoading(true);
    setError(undefined);
    setResult(undefined);
    setCopied(undefined);
    try {
      const response = await api.api.publications[':id']['rule-references'].$post(
        { param: { id: publicationId }, json: { client } },
        { init: { signal: request.signal } },
      );
      const value = await readApiJson<LinkResult>(response);
      if (!request.signal.aborted) setResult(value);
    } catch (cause) {
      if (!request.signal.aborted) setError(formatApiError(cause, locale));
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }

  return (
    <section
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      data-testid="publication-rule-references"
    >
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="self-start"
        disabled={loading}
        onClick={() => void load()}
      >
        {t(loading ? 'common.loading' : 'workbench.manualReferences')}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {result ? (
        <>
          <p className="text-sm text-text-muted">
            {t(result.references.length ? 'workbench.manualReferencesHint' : 'workbench.manualReferencesEmpty')}
          </p>
          {result.withheldCount ? (
            <p className="text-sm text-warning">
              {t('workbench.manualReferencesWithheld').replace('{count}', String(result.withheldCount))}
            </p>
          ) : null}
          <ol className="space-y-2">
            {result.references.map((reference, index) => (
              <li className="rounded-md bg-surface-muted p-2" key={`${reference.url}:${reference.policy}`}>
                <p className="text-xs text-text-muted">
                  {index + 1}. {reference.policy} · {reference.updateIntervalSec}s
                </p>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <code className="min-w-0 flex-1 break-all text-xs select-all">{reference.url}</code>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(reference.url);
                        setCopied(index);
                      } catch {
                        setError(t('subscriptions.copyFailed'));
                      }
                    }}
                  >
                    {t(copied === index ? 'common.copied' : 'common.copy')}
                  </Button>
                </div>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </section>
  );
}
