import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowRight, FileUp, PencilLine, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { TemplateRecord } from '../../../shared/schemas/template';
import { SUPPORTED_LOCALES, useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { invalidateSettings, invalidateTemplates } from '../../lib/query';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { TemplateImportWizardDialog } from '../templates/TemplateImportWizardDialog';

/**
 * First-run choice page (design r3 §4.3, B4-W8).
 *
 * The pick is stored as `settings.experienceMode`; it only changes default display density,
 * never what the user is allowed to do. "Later" is the same as choosing beginner.
 */
export function FirstRunChoice() {
  const { t, locale, setLocale } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [importOpen, setImportOpen] = useState(false);
  const [error, setError] = useState('');

  const saveMode = useMutation({
    mutationFn: async (experienceMode: 'beginner' | 'expert') => {
      await readApiJson(await api.api.settings.$patch({ json: { experienceMode } }));
      await invalidateSettings(queryClient);
    },
    onError: (cause) => {
      setError(formatApiError(cause, locale));
    },
  });

  const startBlank = useMutation({
    mutationFn: async () => {
      const payload = await readApiJson<{ template: TemplateRecord }>(
        await api.api.templates.$post({ json: { name: t('welcome.blankTemplateName') } }),
      );
      await invalidateTemplates(queryClient, payload.template.id);
      return payload.template;
    },
    onSuccess: async (template) => {
      await navigate({ to: '/templates/$id', params: { id: template.id } });
    },
    onError: (cause) => {
      setError(formatApiError(cause, locale));
    },
  });

  const busy = saveMode.isPending || startBlank.isPending;

  const chooseBeginner = async () => {
    setError('');
    try {
      await saveMode.mutateAsync('beginner');
      await navigate({ to: '/templates/new' });
    } catch {
      // saveMode.onError already surfaced the message; staying on the page is the safe path.
    }
  };

  const openImport = async () => {
    setError('');
    try {
      await saveMode.mutateAsync('expert');
      setImportOpen(true);
    } catch {
      // Same as above.
    }
  };

  const chooseBlank = async () => {
    setError('');
    try {
      await saveMode.mutateAsync('expert');
      await startBlank.mutateAsync();
    } catch {
      // Errors are already shown.
    }
  };

  const skip = async () => {
    setError('');
    try {
      await saveMode.mutateAsync('beginner');
      await navigate({ to: '/' });
    } catch {
      // Same as above.
    }
  };

  const cycleLocale = () => {
    const index = SUPPORTED_LOCALES.indexOf(locale);
    setLocale(SUPPORTED_LOCALES[(index + 1) % SUPPORTED_LOCALES.length]);
  };

  return (
    <div data-testid="welcome-page" className="flex min-h-screen w-full flex-col bg-bg text-text">
      <header className="flex items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-text">
          <Sparkles className="h-4 w-4 text-primary" />
          {t('welcome.brand')}
        </span>
        <button
          type="button"
          onClick={cycleLocale}
          data-testid="welcome-locale-toggle"
          aria-label={t('lang.label')}
          className="inline-flex h-8 cursor-pointer items-center rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 text-xs font-medium text-text hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-primary"
        >
          {t(`lang.${locale}`)}
        </button>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-5 px-4 py-6 sm:px-6">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-xl font-semibold tracking-tight text-text sm:text-2xl">{t('welcome.title')}</h1>
          <p className="text-sm text-text-muted">{t('welcome.subtitle')}</p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Card data-testid="welcome-beginner-card" className="flex flex-col">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Sparkles className="h-4 w-4 text-primary" />
                {t('welcome.beginnerTitle')}
              </CardTitle>
              <CardDescription>{t('welcome.beginnerDesc')}</CardDescription>
            </CardHeader>
            <CardContent className="mt-auto">
              <Button
                type="button"
                data-testid="welcome-beginner-btn"
                disabled={busy}
                onClick={() => void chooseBeginner()}
                className="w-full"
              >
                {t('welcome.beginnerCta')}
                <ArrowRight className="h-4 w-4" />
              </Button>
            </CardContent>
          </Card>

          <Card data-testid="welcome-expert-card" className="flex flex-col">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <PencilLine className="h-4 w-4 text-primary" />
                {t('welcome.expertTitle')}
              </CardTitle>
              <CardDescription>{t('welcome.expertDesc')}</CardDescription>
            </CardHeader>
            <CardContent className="mt-auto flex flex-col gap-2">
              <Button
                type="button"
                variant="outline"
                data-testid="welcome-expert-import-btn"
                disabled={busy}
                onClick={() => void openImport()}
                className="w-full justify-start"
              >
                <FileUp className="h-4 w-4" />
                <span className="flex flex-col items-start text-left">
                  <span>{t('welcome.importCta')}</span>
                  <span className="text-[11px] font-normal text-text-muted">{t('welcome.importDesc')}</span>
                </span>
              </Button>
              <Button
                type="button"
                variant="outline"
                data-testid="welcome-expert-blank-btn"
                disabled={busy}
                onClick={() => void chooseBlank()}
                className="w-full justify-start"
              >
                <PencilLine className="h-4 w-4" />
                <span className="flex flex-col items-start text-left">
                  <span>{t('welcome.blankCta')}</span>
                  <span className="text-[11px] font-normal text-text-muted">{t('welcome.blankDesc')}</span>
                </span>
              </Button>
            </CardContent>
          </Card>
        </div>

        {error ? (
          <p role="alert" data-testid="welcome-error" className="text-xs text-danger">
            {error}
          </p>
        ) : null}

        <div className="flex flex-col items-center gap-1 text-center">
          <button
            type="button"
            data-testid="welcome-skip-btn"
            disabled={busy}
            onClick={() => void skip()}
            className="cursor-pointer rounded-[var(--radius-sm)] px-2 py-1 text-xs font-medium text-text-muted underline-offset-4 hover:text-text hover:underline disabled:opacity-60"
          >
            {t('welcome.skip')}
          </button>
          <span className="text-[11px] text-text-muted">{t('welcome.skipHint')}</span>
        </div>
      </main>

      <TemplateImportWizardDialog
        open={importOpen}
        defaultFormat="mihomo-yaml"
        onOpenChange={setImportOpen}
        onImported={async (template) => {
          await invalidateTemplates(queryClient, template.id);
          setImportOpen(false);
          await navigate({ to: '/templates/$id', params: { id: template.id } });
        }}
        // B4-W9a: 「我会写配置」 can continue in the two-pane pro editor.
        onOpenPro={() => void navigate({ to: '/templates/pro', search: {} })}
      />
    </div>
  );
}
