import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLink, Save, Server } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { AppCard } from '../../../shared/schemas/card';
import type {
  TemplateBody,
  TemplateOverlay,
  TemplateOverlayOp,
  TemplateRecord,
} from '../../../shared/schemas/template';
import { useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import {
  cardsListQueryOptions,
  invalidatePublications,
  invalidateTemplates,
  publicationsListQueryOptions,
  templateDetailQueryOptions,
} from '../../lib/query';
import { useToast } from '../../lib/toast';
import { NodeSlotBindingsPanel } from '../publications/NodeSlotBindingsPanel';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { appendOverlayOp, resolveDraftBody } from './template-editor-helpers';
import type { TemplateWorkspace } from './useTemplateWorkspace';

const TemplateCanvas = lazy(() => import('./TemplateCanvas').then((m) => ({ default: m.TemplateCanvas })));

type TemplateAdvancedNodesPanelProps = {
  templateId: string;
  readOnly: boolean;
  workspace?: TemplateWorkspace;
  onGoToOutput: () => void;
};

/**
 * Advanced Nodes view (lazily loaded when "高级编辑" is on):
 * - Multi-slot encrypted bindings via existing `NodeSlotBindingsPanel`
 * - Multi-slot definitions, node filters, region groups, and health check via `TemplateCanvas` (`groups` tab)
 */
export function TemplateAdvancedNodesPanel({
  templateId,
  readOnly,
  workspace,
  onGoToOutput,
}: TemplateAdvancedNodesPanelProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const detailQuery = useQuery({ ...templateDetailQueryOptions(templateId), enabled: !workspace });
  const pubsQuery = useQuery(publicationsListQueryOptions({ templateId, limit: 100 }));
  const cardsQuery = useQuery({ ...cardsListQueryOptions({ limit: 200 }), enabled: !workspace });

  const publications = useMemo(() => pubsQuery.data?.publications ?? [], [pubsQuery.data?.publications]);
  const [selectedPubId, setSelectedPubId] = useState<string | null>(null);

  useEffect(() => {
    if (publications.length === 0) {
      setSelectedPubId(null);
      return;
    }
    if (!selectedPubId || !publications.some((p) => p.id === selectedPubId)) {
      setSelectedPubId(publications[0].id);
    }
  }, [publications, selectedPubId]);

  const selectedPub = publications.find((p) => p.id === selectedPubId) ?? publications[0] ?? null;

  const serverTemplate = workspace?.serverTemplate ?? detailQuery.data?.template;
  const [localBaseBody, setLocalBaseBody] = useState<TemplateBody | null>(null);
  const [localOverlay, setLocalOverlay] = useState<TemplateOverlay>([]);
  const [localDirty, setLocalDirty] = useState(false);

  useEffect(() => {
    if (workspace || !serverTemplate) return;
    setLocalBaseBody(serverTemplate.baseBody);
    setLocalOverlay(serverTemplate.overlay);
    setLocalDirty(false);
  }, [serverTemplate, workspace]);

  const resolvedBody = useMemo(() => {
    if (workspace) return workspace.resolvedBody;
    if (!localBaseBody) return null;
    return resolveDraftBody(localBaseBody, localOverlay);
  }, [localBaseBody, localOverlay, workspace]);

  const cardMap = useMemo(() => {
    if (workspace) return workspace.cardMap;
    const cards = cardsQuery.data?.cards ?? [];
    return new Map<string, AppCard>(cards.map((card) => [card.id, card]));
  }, [cardsQuery.data?.cards, workspace]);

  const effectiveReadOnly = readOnly || Boolean(workspace?.isSaving);

  const handleApplyOp = (op: TemplateOverlayOp) => {
    if (effectiveReadOnly) return;
    if (workspace) {
      workspace.applyOp(op);
      return;
    }
    setLocalOverlay((prev) => appendOverlayOp(prev, op));
    setLocalDirty(true);
  };

  const handleApplyOps = (ops: TemplateOverlayOp[]) => {
    if (effectiveReadOnly || ops.length === 0) return;
    if (workspace) {
      workspace.applyOps(ops);
      return;
    }
    setLocalOverlay((prev) => ops.reduce((acc, op) => appendOverlayOp(acc, op), prev));
    setLocalDirty(true);
  };

  const saveSlotsMutation = useMutation({
    mutationFn: async () => {
      if (!serverTemplate || !localBaseBody) throw new Error('Template not loaded');
      return readApiJson<{ template: TemplateRecord; resolvedBody: TemplateBody }>(
        await api.api.templates[':id'].$patch({
          param: { id: serverTemplate.id },
          json: {
            baseBody: localBaseBody,
            overlay: localOverlay,
            note: '更新节点槽位与地区组配置',
          },
        }),
      );
    },
    onSuccess: async (data) => {
      setLocalDirty(false);
      await Promise.all([invalidateTemplates(queryClient, data.template.id), invalidatePublications(queryClient)]);
      notify({
        title: `${t('templates.editorSavedToast')} (v${data.template.currentVersion})`,
        variant: 'success',
      });
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const isDirty = workspace ? workspace.hasUnsavedChanges : localDirty;
  const isSaving = workspace ? workspace.isSaving : saveSlotsMutation.isPending;
  const handleSave = () => {
    if (workspace) {
      workspace.handleSaveVersion();
    } else {
      saveSlotsMutation.mutate();
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="advanced-nodes-panel">
      {/* Multi-slot subscription bindings per publication */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Server className="h-4 w-4 text-primary" />
                <span>{t('publications.nodesTitle')}</span>
              </CardTitle>
              <CardDescription>{t('publications.nodesDesc')}</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/nodes"
                data-testid="template-nodes-manage-sources"
                className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 text-xs font-medium text-text hover:bg-surface-muted"
              >
                <ExternalLink className="h-3.5 w-3.5 text-text-muted" />
                <span>{t('publications.manageNodeSources')}</span>
              </Link>
              {publications.length > 1 ? (
                <div className="flex flex-wrap items-center gap-1.5" data-testid="advanced-nodes-pub-selector">
                  {publications.map((pub) => (
                    <Button
                      key={pub.id}
                      size="sm"
                      variant={selectedPub?.id === pub.id ? 'primary' : 'outline'}
                      data-testid={`advanced-nodes-pub-${pub.id}`}
                      onClick={() => setSelectedPubId(pub.id)}
                    >
                      <span className="font-mono text-xs">{pub.slug}</span>
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {selectedPub ? (
            <NodeSlotBindingsPanel
              publication={selectedPub}
              readOnly={readOnly}
              hideHeader
              onChanged={async () => {
                await Promise.all([
                  invalidatePublications(queryClient, selectedPub.id),
                  invalidateTemplates(queryClient, templateId),
                ]);
              }}
            />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-dashed border-border p-4 text-xs text-text-muted">
              <span>{t('templateDetail.nodesNoClientError')}</span>
              <Button size="sm" variant="outline" onClick={onGoToOutput}>
                {t('templateDetail.nodesGoAddClient')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Template-level slots, filters, region groups & health check */}
      {resolvedBody ? (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CardTitle className="text-base">{t('templateDetail.advancedNodesConfigTitle')}</CardTitle>
                {isDirty ? <Badge variant="warning">{t('templates.editorDirtyBadge')}</Badge> : null}
              </div>
              {!readOnly ? (
                <Button
                  size="sm"
                  data-testid="advanced-nodes-save-btn"
                  disabled={!isDirty || isSaving || Boolean(workspace?.hasInvalidCode)}
                  onClick={handleSave}
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{isSaving ? t('common.loading') : t('templates.editorSaveVersionBtn')}</span>
                </Button>
              ) : null}
            </div>
            <CardDescription>{t('templateDetail.advancedNodesConfigDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Suspense fallback={<div className="h-64 animate-pulse rounded-[var(--radius-md)] bg-surface-muted" />}>
              <TemplateCanvas
                body={resolvedBody}
                cardMap={cardMap}
                activeTab="groups"
                readOnly={effectiveReadOnly}
                onTabChange={() => {}}
                onApplyOp={handleApplyOp}
                onApplyOps={handleApplyOps}
              />
            </Suspense>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
