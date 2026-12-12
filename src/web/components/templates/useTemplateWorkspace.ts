import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppCard, CatalogEntry } from '../../../shared/schemas/card';
import type { applyOverlay } from '../../../domain/templates/overlay';
import type {
  TemplateBody,
  TemplateOverlay,
  TemplateOverlayOp,
  TemplateRecord,
} from '../../../shared/schemas/template';
import { useI18n } from '../../i18n';
import { ApiClientError, api, formatApiError, readApiJson } from '../../lib/api';
import { appendOverlayOp } from '../../lib/overlay-ops';
import {
  cardsListQueryOptions,
  catalogListQueryOptions,
  invalidatePublications,
  invalidateTemplates,
  templateDetailQueryOptions,
} from '../../lib/query';
import {
  deleteTemplateDraft,
  isDraftDifferentFromServer,
  loadTemplateDraft,
  saveTemplateDraft,
  type TemplateDraftRecord,
} from '../../lib/template-drafts';
import { useToast } from '../../lib/toast';
import type { CodeValidationIssue } from './code-mode-helpers';

function normalizeUpdatedAt(value?: string | null): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

type ApplyOverlayFn = typeof applyOverlay;

export type TemplateWorkspace = ReturnType<typeof useTemplateWorkspace>;

export function useTemplateWorkspace(templateId: string, inTelegram: boolean) {
  const queryClient = useQueryClient();
  const { t, locale } = useI18n();
  const { notify } = useToast();

  const detailQuery = useQuery(templateDetailQueryOptions(templateId));
  const cardsQuery = useQuery(cardsListQueryOptions({ limit: 200 }));
  const catalogQuery = useQuery(catalogListQueryOptions({ limit: 200 }));

  const hydratedTemplateIdRef = useRef<string | null>(null);
  const hydratedKeyRef = useRef<string | null>(null);

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [baseBody, setBaseBody] = useState<TemplateBody | null>(null);
  const [overlay, setOverlay] = useState<TemplateOverlay>([]);
  const [baselineTemplate, setBaselineTemplate] = useState<TemplateRecord | null>(null);
  const [baselineBody, setBaselineBody] = useState<TemplateBody | null>(null);
  const [baselineUpdatedAt, setBaselineUpdatedAt] = useState<string | null>(null);
  const [versionNote, setVersionNote] = useState('');

  // Raw YAML buffer & validation issues for Code mode (preserved across tab switches and refreshes).
  const [codeText, setCodeText] = useState<string | null>(null);
  const [codeIssues, setCodeIssues] = useState<CodeValidationIssue[]>([]);

  const [recoverableDraft, setRecoverableDraft] = useState<TemplateDraftRecord | null>(null);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const hasLocalDraftRef = useRef(false);
  const [remoteUpdateAvailable, setRemoteUpdateAvailable] = useState<{
    template: TemplateRecord;
    resolvedBody: TemplateBody;
  } | null>(null);
  const [saveConflict, setSaveConflict] = useState(false);

  const skipNextAutoSaveRef = useRef(true);
  const savingRef = useRef(false);

  const serverTemplate = detailQuery.data?.template;
  const serverResolvedBody = detailQuery.data?.resolvedBody;
  const serverTemplateRef = useRef(serverTemplate);
  serverTemplateRef.current = serverTemplate;

  const [applyOverlayFn, setApplyOverlayFn] = useState<ApplyOverlayFn | null>(null);

  useEffect(() => {
    let cancelled = false;
    void import('../../../domain/templates/overlay').then((mod) => {
      if (!cancelled) {
        setApplyOverlayFn(() => mod.applyOverlay);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const hasInvalidCode = codeIssues.length > 0;

  const resolvedBody = useMemo(() => {
    if (!baseBody) return null;
    if (applyOverlayFn) {
      return applyOverlayFn(baseBody, overlay).resolved;
    }
    if (serverResolvedBody && overlay === serverTemplate?.overlay && baseBody === serverTemplate?.baseBody) {
      return serverResolvedBody;
    }
    return baseBody;
  }, [applyOverlayFn, baseBody, overlay, serverResolvedBody, serverTemplate?.baseBody, serverTemplate?.overlay]);

  const isDirty = useMemo(() => {
    if (!baselineTemplate || !baseBody) return false;
    return isDraftDifferentFromServer(
      {
        templateId: baselineTemplate.id,
        baseVersion: baselineTemplate.currentVersion,
        updatedAt: '',
        name,
        slug,
        description,
        baseBody,
        overlay,
        note: versionNote,
        ...(hasInvalidCode && codeText !== null ? { codeText, codeInvalid: true } : {}),
      },
      baselineTemplate,
    );
  }, [baseBody, baselineTemplate, codeText, description, hasInvalidCode, name, overlay, slug, versionNote]);

  const isDirtyRef = useRef(false);
  isDirtyRef.current = isDirty || hasInvalidCode;

  const applyServerSnapshot = useCallback((tpl: TemplateRecord, resolved: TemplateBody) => {
    hydratedTemplateIdRef.current = tpl.id;
    hydratedKeyRef.current = `${tpl.id}:${tpl.currentVersion}:${tpl.updatedAt}`;
    skipNextAutoSaveRef.current = true;
    hasLocalDraftRef.current = false;
    setBaselineTemplate(tpl);
    setName(tpl.name);
    setSlug(tpl.slug);
    setDescription(tpl.description);
    setBaseBody(tpl.baseBody);
    setOverlay(tpl.overlay);
    setBaselineBody(resolved);
    setBaselineUpdatedAt(normalizeUpdatedAt(tpl.updatedAt));
    setVersionNote('');
    setCodeText(null);
    setCodeIssues([]);
    setDraftSavedAt(null);
    setRemoteUpdateAvailable(null);
    setSaveConflict(false);
  }, []);

  // Hydrate from server, but NEVER overwrite a dirty draft on background refetch.
  useEffect(() => {
    if (!serverTemplate || !serverResolvedBody) return;
    const key = `${serverTemplate.id}:${serverTemplate.currentVersion}:${serverTemplate.updatedAt}`;
    const templateChanged = hydratedTemplateIdRef.current !== serverTemplate.id;
    if (!templateChanged && hydratedKeyRef.current === key) return;

    if (!templateChanged && isDirtyRef.current) {
      setRemoteUpdateAvailable({ template: serverTemplate, resolvedBody: serverResolvedBody });
      return;
    }

    applyServerSnapshot(serverTemplate, serverResolvedBody);
  }, [applyServerSnapshot, serverResolvedBody, serverTemplate]);

  const serverTemplateId = serverTemplate?.id;
  const serverTemplateVersion = serverTemplate?.currentVersion;
  const serverTemplateUpdatedAt = serverTemplate?.updatedAt;

  useEffect(() => {
    if (!serverTemplateId || inTelegram) {
      setRecoverableDraft(null);
      return;
    }

    let cancelled = false;
    void loadTemplateDraft(serverTemplateId).then((savedDraft) => {
      if (cancelled) return;
      const latestTemplate = serverTemplateRef.current;
      if (savedDraft && latestTemplate && isDraftDifferentFromServer(savedDraft, latestTemplate)) {
        setRecoverableDraft(savedDraft);
      } else {
        setRecoverableDraft(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [inTelegram, serverTemplateId, serverTemplateVersion, serverTemplateUpdatedAt]);

  // Auto-save draft to IndexedDB / localStorage (disabled in Telegram, uses baselineTemplate).
  useEffect(() => {
    if (!baselineTemplate || !baseBody || inTelegram) return;
    if (skipNextAutoSaveRef.current) {
      skipNextAutoSaveRef.current = false;
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      if (!isDirty && !hasInvalidCode) {
        if (hasLocalDraftRef.current) {
          hasLocalDraftRef.current = false;
          void deleteTemplateDraft(baselineTemplate.id);
          setDraftSavedAt(null);
        }
        return;
      }
      const nowIso = new Date().toISOString();
      void saveTemplateDraft({
        templateId: baselineTemplate.id,
        baseVersion: baselineTemplate.currentVersion,
        updatedAt: nowIso,
        name,
        slug,
        description,
        baseBody,
        overlay,
        note: versionNote,
        ...(hasInvalidCode && codeText !== null ? { codeText, codeInvalid: true } : {}),
      }).then(() => {
        if (cancelled) return;
        hasLocalDraftRef.current = true;
        setDraftSavedAt(nowIso);
      });
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    baseBody,
    baselineTemplate,
    codeText,
    description,
    hasInvalidCode,
    inTelegram,
    isDirty,
    name,
    overlay,
    slug,
    versionNote,
  ]);

  const cards = useMemo(() => cardsQuery.data?.cards ?? [], [cardsQuery.data?.cards]);
  const cardMap = useMemo(() => new Map<string, AppCard>(cards.map((card) => [card.id, card])), [cards]);
  const catalogItems = useMemo(() => catalogQuery.data?.items ?? [], [catalogQuery.data?.items]);
  const catalogIndex = useMemo<CatalogEntry[]>(() => {
    return catalogItems
      .filter((item): item is typeof item & { sourceUrl: string } => Boolean(item.sourceUrl))
      .map((item) => ({
        id: item.id,
        provider: item.provider,
        parentId: item.parentId,
        name: item.name,
        aliases: item.aliases,
        category: item.category,
        defaultRoute: item.defaultRoute,
        sourceUrl: item.sourceUrl,
        behavior: item.behavior,
        format: item.format,
        ruleCount: item.ruleCount,
      }));
  }, [catalogItems]);

  const addedCardIds = useMemo(() => new Set((resolvedBody?.cards ?? []).map((item) => item.cardId)), [resolvedBody]);

  const allowBaseBodyUpdate = Boolean(
    serverTemplate && serverTemplate.baseKind === 'blank' && !serverTemplate.upstreamMeta,
  );

  const applyOp = useCallback(
    (op: TemplateOverlayOp) => {
      if (inTelegram || savingRef.current || hasInvalidCode) return;
      setOverlay((prev) => appendOverlayOp(prev, op));
      setCodeText(null);
    },
    [hasInvalidCode, inTelegram],
  );

  const applyOps = useCallback(
    (ops: TemplateOverlayOp[]) => {
      if (inTelegram || savingRef.current || hasInvalidCode || ops.length === 0) return;
      setOverlay((prev) => ops.reduce((acc, op) => appendOverlayOp(acc, op), prev));
      setCodeText(null);
    },
    [hasInvalidCode, inTelegram],
  );

  const [quickUndo, setQuickUndo] = useState<{ previous: TemplateOverlay; applied: TemplateOverlay }>();
  const applyQuickOps = (ops: TemplateOverlayOp[]) => {
    if (inTelegram || savingRef.current || hasInvalidCode || ops.length === 0) return;
    const applied = ops.reduce((current, op) => appendOverlayOp(current, op), overlay);
    setQuickUndo({ previous: overlay, applied });
    setOverlay(applied);
    setCodeText(null);
  };
  const canUndoQuickEdit = !inTelegram && !hasInvalidCode && quickUndo?.applied === overlay;
  const undoQuickEdit = () => {
    if (!canUndoQuickEdit || !quickUndo || savingRef.current) return;
    setOverlay(quickUndo.previous);
    setCodeText(null);
    setQuickUndo(undefined);
  };

  const applyCodeResult = useCallback(
    (params: {
      nextCodeText: string;
      issues: CodeValidationIssue[];
      nextOverlay?: TemplateOverlay;
      nextBaseBody?: TemplateBody;
    }) => {
      if (inTelegram || savingRef.current) return;
      setCodeText(params.nextCodeText);
      setCodeIssues(params.issues);
      if (params.issues.length === 0) {
        if (params.nextBaseBody) setBaseBody(params.nextBaseBody);
        if (params.nextOverlay) setOverlay(params.nextOverlay);
      }
    },
    [inTelegram],
  );

  const revertInvalidCode = useCallback(() => {
    if (inTelegram || savingRef.current) return;
    setCodeText(null);
    setCodeIssues([]);
  }, [inTelegram]);

  const handleRestoreDraft = useCallback(async (): Promise<{ restoredInvalidCode: boolean }> => {
    if (inTelegram || savingRef.current || !recoverableDraft) return { restoredInvalidCode: false };
    setName(recoverableDraft.name);
    setSlug(recoverableDraft.slug);
    setDescription(recoverableDraft.description);
    setBaseBody(recoverableDraft.baseBody);
    setOverlay(recoverableDraft.overlay);
    setVersionNote(recoverableDraft.note);

    let restoredInvalidCode = false;
    if (typeof recoverableDraft.codeText === 'string') {
      setCodeText(recoverableDraft.codeText);
      if (recoverableDraft.codeInvalid) {
        restoredInvalidCode = true;
        const { applyTemplateYamlToWorkspace } = await import('./code-mode-helpers');
        const check = applyTemplateYamlToWorkspace({
          yamlText: recoverableDraft.codeText,
          baseBody: recoverableDraft.baseBody,
          allowBaseBodyUpdate,
        });
        if (!check.ok) {
          setCodeIssues(check.issues);
        } else {
          setCodeIssues([]);
        }
      } else {
        setCodeIssues([]);
      }
    } else {
      setCodeText(null);
      setCodeIssues([]);
    }

    setRecoverableDraft(null);
    notify({ title: t('templates.editorDraftRestoredToast'), variant: 'success' });
    return { restoredInvalidCode };
  }, [allowBaseBodyUpdate, inTelegram, notify, recoverableDraft, t]);

  const handleDiscardDraft = useCallback(async () => {
    if (inTelegram || savingRef.current || !serverTemplate) return;
    await deleteTemplateDraft(serverTemplate.id);
    hasLocalDraftRef.current = false;
    setRecoverableDraft(null);
    setDraftSavedAt(null);
  }, [inTelegram, serverTemplate]);

  const acceptRemoteUpdate = useCallback(async () => {
    if (inTelegram || savingRef.current) return;
    const target =
      remoteUpdateAvailable ??
      (serverTemplate && serverResolvedBody ? { template: serverTemplate, resolvedBody: serverResolvedBody } : null);
    if (!target) {
      await queryClient.invalidateQueries({ queryKey: ['templates', 'detail', templateId] });
      return;
    }
    await deleteTemplateDraft(target.template.id);
    applyServerSnapshot(target.template, target.resolvedBody);
    setRecoverableDraft(null);
    notify({ title: t('templateDetail.loadedLatestToast'), variant: 'success' });
  }, [
    applyServerSnapshot,
    inTelegram,
    notify,
    queryClient,
    remoteUpdateAvailable,
    serverResolvedBody,
    serverTemplate,
    t,
    templateId,
  ]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!serverTemplate || !baseBody) throw new Error('Template not loaded');
      if (hasInvalidCode) throw new Error(t('templateDetail.codeSaveBlocked'));
      const expectedUpdatedAt = baselineUpdatedAt ?? normalizeUpdatedAt(serverTemplate.updatedAt) ?? undefined;
      const res = await api.api.templates[':id'].$patch({
        param: { id: serverTemplate.id },
        json: {
          name: name.trim() || serverTemplate.name,
          slug: slug.trim() || serverTemplate.slug,
          description: description.trim(),
          ...(JSON.stringify(baseBody) !== JSON.stringify(baselineTemplate?.baseBody) ? { baseBody } : {}),
          overlay,
          ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
          ...(versionNote.trim() ? { note: versionNote.trim() } : {}),
        },
      });
      return readApiJson<{ template: TemplateRecord; resolvedBody: TemplateBody }>(res);
    },
    onSuccess: async (data) => {
      await deleteTemplateDraft(data.template.id);
      applyServerSnapshot(data.template, data.resolvedBody);
      await Promise.all([invalidateTemplates(queryClient, data.template.id), invalidatePublications(queryClient)]);
      notify({ title: t('templates.editorSavedToast'), variant: 'success' });
    },
    onError: (err) => {
      if (err instanceof ApiClientError && err.status === 409) {
        setSaveConflict(true);
        void queryClient.invalidateQueries({ queryKey: ['templates', 'detail', templateId] });
      }
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const handleSaveVersion = useCallback(() => {
    if (inTelegram || hasInvalidCode || savingRef.current || saveMutation.isPending) return;
    savingRef.current = true;
    saveMutation.mutate(undefined, {
      onSettled: () => {
        savingRef.current = false;
      },
    });
  }, [hasInvalidCode, inTelegram, saveMutation]);

  return {
    detailQuery,
    serverTemplate,
    serverResolvedBody,
    name,
    setName: (v: string) => {
      if (!inTelegram && !savingRef.current) setName(v);
    },
    slug,
    setSlug: (v: string) => {
      if (!inTelegram && !savingRef.current) setSlug(v);
    },
    description,
    setDescription: (v: string) => {
      if (!inTelegram && !savingRef.current) setDescription(v);
    },
    versionNote,
    setVersionNote: (v: string) => {
      if (!inTelegram && !savingRef.current) setVersionNote(v);
    },
    baseBody,
    overlay,
    resolvedBody,
    baselineBody,
    baselineUpdatedAt,
    isDirty,
    hasUnsavedChanges: isDirty || hasInvalidCode,
    codeText,
    codeIssues,
    hasInvalidCode,
    allowBaseBodyUpdate,
    recoverableDraft,
    draftSavedAt,
    remoteUpdateAvailable,
    saveConflict,
    cards,
    cardMap,
    catalogItems,
    catalogIndex,
    addedCardIds,
    applyOp,
    applyOps,
    applyQuickOps,
    canUndoQuickEdit,
    undoQuickEdit,
    applyCodeResult,
    revertInvalidCode,
    handleRestoreDraft,
    handleDiscardDraft,
    acceptRemoteUpdate,
    handleSaveVersion,
    isSaving: saveMutation.isPending,
  };
}
