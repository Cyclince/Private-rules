import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Info, Layers, Puzzle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { TEMPLATE_CLIENTS, type TemplateClientId } from '../../../shared/clients';
import { useI18n } from '../../i18n';
import { templatesListQueryOptions } from '../../lib/query';
import { buildModuleDirectoryGroups, buildTemplateModuleSummaries } from '../../lib/template-modules-view';
import { BlockIcon } from '../blocks/BlockIcon';
import { SectionSubNav } from '../layout/SectionSubNav';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { EmptyState } from '../ui/empty-state';
import { Skeleton } from '../ui/skeleton';

function clientLabel(client: string): string {
  return TEMPLATE_CLIENTS[client as TemplateClientId]?.label ?? client;
}

/**
 * Lazy-loaded `/templates/modules` directory page (C3-1).
 * Lists reusable built-in enhancement module metadata, supported clients, and per-template
 * enabled references. Module toggles and per-template params remain in each template's workspace.
 */
export function TemplateModulesDirectoryPage() {
  const { t } = useI18n();
  const templatesQuery = useQuery(templatesListQueryOptions({ limit: 100 }));
  const [viewMode, setViewMode] = useState<'by-module' | 'by-template'>('by-module');

  const templates = useMemo(() => templatesQuery.data?.templates ?? [], [templatesQuery.data?.templates]);
  const moduleGroups = useMemo(() => buildModuleDirectoryGroups(templates), [templates]);
  const templateSummaries = useMemo(() => buildTemplateModuleSummaries(templates), [templates]);

  return (
    <div className="flex flex-col gap-5" data-testid="templates-modules-page">
      <SectionSubNav section="templates" />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-text">{t('modulesDir.title')}</h1>
          <p className="mt-1 text-sm text-text-muted">{t('modulesDir.subtitle')}</p>
        </div>

        <div className="flex items-center gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface p-1">
          <Button
            size="sm"
            variant={viewMode === 'by-module' ? 'primary' : 'ghost'}
            data-testid="modules-dir-view-by-module"
            onClick={() => setViewMode('by-module')}
          >
            <Puzzle className="h-3.5 w-3.5" />
            <span>{t('modulesDir.viewByModule')}</span>
          </Button>
          <Button
            size="sm"
            variant={viewMode === 'by-template' ? 'primary' : 'ghost'}
            data-testid="modules-dir-view-by-template"
            onClick={() => setViewMode('by-template')}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>{t('modulesDir.viewByTemplate')}</span>
          </Button>
        </div>
      </div>

      <div
        role="note"
        data-testid="modules-dir-scope-note"
        className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-primary/25 bg-primary/10 px-3.5 py-2.5 text-xs leading-relaxed text-text"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <span>{t('modulesDir.scopeHint')}</span>
      </div>

      {templatesQuery.isLoading ? (
        <div className="flex flex-col gap-3">
          {[0, 1, 2].map((idx) => (
            <Skeleton key={idx} className="h-28" />
          ))}
        </div>
      ) : viewMode === 'by-module' ? (
        <div className="flex flex-col gap-4" data-testid="modules-dir-by-module-list">
          {moduleGroups.map(({ group, modules }) => (
            <Card key={group.id} data-testid={`modules-dir-group-${group.id}`}>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <span>{group.icon}</span>
                  <span>{group.name}</span>
                </CardTitle>
                <CardDescription>{group.description}</CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {modules.map(({ meta, enabledTemplates }) => (
                  <div
                    key={meta.id}
                    data-testid={`modules-dir-item-${meta.id}`}
                    className="flex flex-col justify-between gap-3 rounded-[var(--radius-md)] border border-border bg-bg p-3.5"
                  >
                    <div className="flex flex-col gap-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <BlockIcon
                            kind="module"
                            name={meta.name}
                            icon={meta.icon}
                            size={24}
                            className="rounded-[var(--radius-sm)]"
                          />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-text">{meta.name}</div>
                            <div className="font-mono text-[11px] text-text-muted">{meta.id}</div>
                          </div>
                        </div>
                        <Badge variant="outline" className="shrink-0 text-[10px]">
                          {t('modulesDir.enabledCount').replace('{count}', String(enabledTemplates.length))}
                        </Badge>
                      </div>

                      <p className="text-xs leading-relaxed text-text-muted">{meta.description}</p>

                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-[11px] font-medium text-text-muted">
                          {t('modulesDir.supportedClients')}:
                        </span>
                        {meta.supportedClients.map((client) => (
                          <Badge key={client} variant="outline" className="px-1.5 py-0 text-[10px]">
                            {clientLabel(client)}
                          </Badge>
                        ))}
                      </div>
                    </div>

                    <div className="border-t border-border/60 pt-2.5">
                      {enabledTemplates.length === 0 ? (
                        <span className="text-[11px] text-text-muted">{t('modulesDir.noTemplateUsing')}</span>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-medium text-text-muted">
                            {t('modulesDir.usedByTemplates')}:
                          </span>
                          {enabledTemplates.map((usage) => (
                            <Link
                              key={usage.templateId}
                              to="/templates/$id"
                              params={{ id: usage.templateId }}
                              search={{ tab: 'modules' }}
                              data-testid={`modules-dir-link-${meta.id}-${usage.templateId}`}
                              className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/20"
                            >
                              <span className="max-w-[140px] truncate">{usage.templateName}</span>
                              <ArrowRight className="h-3 w-3 shrink-0" />
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      ) : templateSummaries.length === 0 ? (
        <EmptyState title={t('modulesDir.emptyTemplatesTitle')} description={t('modulesDir.emptyTemplatesDesc')} />
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="modules-dir-by-template-list">
          {templateSummaries.map((tpl) => (
            <Card key={tpl.templateId} data-testid={`modules-dir-template-${tpl.templateId}`}>
              <CardHeader className="pb-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <CardTitle className="truncate text-base">{tpl.templateName}</CardTitle>
                    <CardDescription className="font-mono text-[11px]">{tpl.templateSlug}</CardDescription>
                  </div>
                  <Button size="sm" variant="outline" asChild>
                    <Link
                      to="/templates/$id"
                      params={{ id: tpl.templateId }}
                      search={{ tab: 'modules' }}
                      data-testid={`modules-dir-open-template-${tpl.templateId}`}
                    >
                      <span>{t('modulesDir.configureInTemplate')}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {tpl.enabledModules.length === 0 ? (
                  <p className="text-xs text-text-muted">{t('modulesDir.templateNoEnabledModules')}</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {tpl.enabledModules.map(({ meta, params }) => (
                      <Badge
                        key={meta.id}
                        variant="outline"
                        data-testid={`modules-dir-template-${tpl.templateId}-mod-${meta.id}`}
                        className="gap-1 px-2 py-0.5 text-[11px]"
                      >
                        <span>{meta.icon}</span>
                        <span>{meta.name}</span>
                        {params && Object.keys(params).length > 0 ? (
                          <span className="font-mono text-[10px] text-primary">({Object.keys(params).length})</span>
                        ) : null}
                      </Badge>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
