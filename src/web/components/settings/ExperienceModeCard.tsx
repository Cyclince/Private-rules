import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles, Wrench } from 'lucide-react';
import { useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { invalidateSettings, settingsDetailQueryOptions } from '../../lib/query';
import { useToast } from '../../lib/toast';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';

/**
 * Beginner/expert display-density switch (B4-W8). Mirrors the first-run choice and never
 * locks features; it only decides whether advanced sections start collapsed or expanded.
 * Telegram sessions are read-only here, matching the server's 403 rule.
 */
export function ExperienceModeCard({ inTelegram }: { inTelegram: boolean }) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const settingsQuery = useQuery(settingsDetailQueryOptions());
  const current = settingsQuery.data?.settings.experienceMode ?? 'beginner';

  const saveMutation = useMutation({
    mutationFn: async (experienceMode: 'beginner' | 'expert') =>
      readApiJson(await api.api.settings.$patch({ json: { experienceMode } })),
    onSuccess: async () => {
      await invalidateSettings(queryClient);
      notify({ title: t('experience.saved'), variant: 'success' });
    },
    onError: (cause) => {
      notify({ title: formatApiError(cause, locale), variant: 'danger' });
    },
  });

  const options: ReadonlyArray<{
    id: 'beginner' | 'expert';
    label: string;
    description: string;
    Icon: typeof Sparkles;
  }> = [
    { id: 'beginner', label: t('experience.beginner'), description: t('experience.beginnerDesc'), Icon: Sparkles },
    { id: 'expert', label: t('experience.expert'), description: t('experience.expertDesc'), Icon: Wrench },
  ];

  return (
    <Card data-testid="settings-experience-card">
      <CardHeader>
        <CardTitle>{t('experience.cardTitle')}</CardTitle>
        <CardDescription>{t('experience.cardDesc')}</CardDescription>
      </CardHeader>
      <CardContent>
        {inTelegram ? (
          <div
            data-testid="settings-experience-telegram-note"
            className="flex min-h-[38px] items-center rounded-[var(--radius-md)] border border-border bg-surface-muted/60 px-3 py-2 text-xs text-text-muted"
          >
            {t('experience.telegramNote')}
          </div>
        ) : (
          <div
            role="radiogroup"
            aria-label={t('experience.cardTitle')}
            data-testid="settings-experience-group"
            className="grid grid-cols-1 gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface-muted/60 p-1 sm:grid-cols-2"
          >
            {options.map(({ id, label, description, Icon }) => {
              const active = current === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`settings-experience-${id}`}
                  disabled={saveMutation.isPending}
                  onClick={() => {
                    if (active || saveMutation.isPending) return;
                    saveMutation.mutate(id);
                  }}
                  className={`flex cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] px-2.5 py-2 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default ${
                    active ? 'bg-primary text-primary-foreground shadow-sm' : 'text-text hover:bg-surface'
                  }`}
                >
                  <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-xs font-medium">{label}</span>
                    <span className={`text-[11px] ${active ? 'text-primary-foreground/85' : 'text-text-muted'}`}>
                      {description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
