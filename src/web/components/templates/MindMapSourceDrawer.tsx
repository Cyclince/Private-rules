import { AlertTriangle, Globe, Link2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { TEMPLATE_CLIENT_IDS, TEMPLATE_CLIENTS, type TemplateClientId } from '../../../shared/clients';
import type { AppCard, Matcher, RemoteRuleBehavior, RemoteRuleFormat } from '../../../shared/schemas/card';
import type { TemplateCardRef, TemplateOverlayOp } from '../../../shared/schemas/template';
import { useI18n, type MessageKey } from '../../i18n';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet';
import { Switch } from '../ui/switch';
import {
  buildSetCardMatchersOp,
  getClientGeoCapabilityNote,
  isBinaryRemoteMatcher,
  maskSourceUrl,
  validateAndBuildMatcher,
} from './matcher-source-helpers';

type MindMapSourceDrawerProps = {
  open: boolean;
  cardRef: TemplateCardRef | null;
  cardDef?: AppCard;
  allCards: readonly TemplateCardRef[];
  readOnly: boolean;
  onOpenChange: (open: boolean) => void;
  onApplyOp: (op: TemplateOverlayOp) => void;
};

type FormMode = 'geo' | 'remote' | null;

function formatNonRemoteSummary(matcher: Matcher): string {
  switch (matcher.kind) {
    case 'catalog':
      return `catalog:${matcher.entryId}`;
    case 'ruleset':
      return `ruleset:${matcher.ruleSetId}`;
    case 'inline':
      return `inline (${matcher.conditions.length})`;
    default:
      return matcher.kind;
  }
}

export function MindMapSourceDrawer({
  open,
  cardRef,
  cardDef,
  allCards,
  readOnly,
  onOpenChange,
  onApplyOp,
}: MindMapSourceDrawerProps) {
  const { t } = useI18n();

  const [selectedClient, setSelectedClient] = useState<TemplateClientId>('mihomo');
  const [formMode, setFormMode] = useState<FormMode>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);

  // Geo form state
  const [geoKind, setGeoKind] = useState<'geosite' | 'geoip'>('geosite');
  const [geoName, setGeoName] = useState('');
  const [geoNoResolve, setGeoNoResolve] = useState(false);

  // URL ruleset form state (raw URL lives ONLY inside this component while editing and is cleared on exit)
  const [remoteUrl, setRemoteUrl] = useState('');
  const [remoteFormat, setRemoteFormat] = useState<RemoteRuleFormat>('yaml');
  const [remoteBehavior, setRemoteBehavior] = useState<RemoteRuleBehavior>('domain');
  const [formErrorKey, setFormErrorKey] = useState<MessageKey | null>(null);
  const [saving, setSaving] = useState(false);

  const clearDraftForm = () => {
    setFormMode(null);
    setEditingIndex(null);
    setGeoKind('geosite');
    setGeoName('');
    setGeoNoResolve(false);
    setRemoteUrl('');
    setRemoteFormat('yaml');
    setRemoteBehavior('domain');
    setFormErrorKey(null);
  };

  useEffect(() => {
    if (!open) {
      clearDraftForm();
    }
    return () => {
      setRemoteUrl('');
    };
  }, [open, cardRef?.cardId]);

  const effectiveMatchers: Matcher[] = useMemo(
    () => cardRef?.overrides?.matchers ?? cardDef?.matchers ?? [],
    [cardDef?.matchers, cardRef?.overrides?.matchers],
  );

  const geoEntries = useMemo(
    () =>
      effectiveMatchers
        .map((matcher, index) => ({ matcher, index }))
        .filter(
          (item): item is { matcher: Extract<Matcher, { kind: 'geosite' | 'geoip' }>; index: number } =>
            item.matcher.kind === 'geosite' || item.matcher.kind === 'geoip',
        ),
    [effectiveMatchers],
  );

  const remoteEntries = useMemo(
    () =>
      effectiveMatchers
        .map((matcher, index) => ({ matcher, index }))
        .filter(
          (item): item is { matcher: Extract<Matcher, { kind: 'remote' }>; index: number } =>
            item.matcher.kind === 'remote',
        ),
    [effectiveMatchers],
  );

  const otherEntries = useMemo(
    () =>
      effectiveMatchers
        .map((matcher, index) => ({ matcher, index }))
        .filter(
          (item) => item.matcher.kind !== 'geosite' && item.matcher.kind !== 'geoip' && item.matcher.kind !== 'remote',
        ),
    [effectiveMatchers],
  );

  const capNote = useMemo(() => getClientGeoCapabilityNote(selectedClient), [selectedClient]);

  const displayName = cardRef ? (cardRef.overrides?.name ?? cardDef?.name ?? cardRef.cardId) : '';

  const handleOpenAddGeo = () => {
    clearDraftForm();
    setFormMode('geo');
  };

  const handleOpenAddRemote = () => {
    clearDraftForm();
    setFormMode('remote');
  };

  const handleEditMatcher = (index: number, matcher: Matcher) => {
    setFormErrorKey(null);
    setEditingIndex(index);
    if (matcher.kind === 'geosite') {
      setFormMode('geo');
      setGeoKind('geosite');
      setGeoName(matcher.name);
      setGeoNoResolve(false);
    } else if (matcher.kind === 'geoip') {
      setFormMode('geo');
      setGeoKind('geoip');
      setGeoName(matcher.name);
      setGeoNoResolve(Boolean(matcher.noResolve));
    } else if (matcher.kind === 'remote') {
      setFormMode('remote');
      setRemoteUrl(matcher.url);
      setRemoteFormat(matcher.format ?? 'yaml');
      setRemoteBehavior(matcher.behavior);
    }
  };

  const handleDeleteMatcher = (index: number) => {
    if (!cardRef || readOnly) return;
    const nextMatchers = effectiveMatchers.filter((_, idx) => idx !== index);
    onApplyOp(buildSetCardMatchersOp(allCards, cardRef.cardId, nextMatchers));
    if (editingIndex === index) {
      clearDraftForm();
    }
  };

  const handleSaveForm = async () => {
    if (!cardRef || readOnly || !formMode || saving) return;
    setSaving(true);
    setFormErrorKey(null);
    try {
      const result =
        formMode === 'geo'
          ? await validateAndBuildMatcher({
              kind: geoKind,
              name: geoName,
              ...(geoKind === 'geoip' ? { noResolve: geoNoResolve } : {}),
            })
          : await validateAndBuildMatcher({
              kind: 'remote',
              url: remoteUrl,
              format: remoteFormat,
              behavior: remoteBehavior,
            });

      if (!result.ok) {
        setFormErrorKey(result.errorKey);
        return;
      }

      const nextMatchers =
        editingIndex !== null
          ? effectiveMatchers.map((item, idx) => (idx === editingIndex ? result.matcher : item))
          : [...effectiveMatchers, result.matcher];

      onApplyOp(buildSetCardMatchersOp(allCards, cardRef.cardId, nextMatchers));
      clearDraftForm();
    } finally {
      setSaving(false);
    }
  };

  const geoipCapLabel =
    capNote.geoip === 'native'
      ? t('templates.mindMap.capGeoipNative')
      : capNote.geoip === 'ruleset'
        ? t('templates.mindMap.capGeoipRuleset')
        : t('templates.mindMap.capGeoipNone');

  const geositeCapLabel =
    capNote.geosite === 'native'
      ? t('templates.mindMap.capGeositeNative')
      : capNote.geosite === 'partial'
        ? t('templates.mindMap.capGeositePartial')
        : capNote.geosite === 'ruleset'
          ? t('templates.mindMap.capGeositeRuleset')
          : t('templates.mindMap.capGeositeEquivalent');

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) clearDraftForm();
        onOpenChange(nextOpen);
      }}
    >
      <SheetContent side="right" data-testid="mindmap-source-drawer" className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center justify-between gap-2 pr-8">
            <span className="truncate">{displayName || t('templates.mindMap.drawerTitle')}</span>
            {cardRef ? (
              <Switch
                checked={cardRef.enabled}
                disabled={readOnly}
                data-testid="mindmap-drawer-toggle-card"
                aria-label={`${displayName} ${t('common.enabled')}`}
                onCheckedChange={(checked) =>
                  onApplyOp({ op: 'setCardEnabled', cardId: cardRef.cardId, enabled: checked })
                }
              />
            ) : null}
          </SheetTitle>
          <SheetDescription>{t('templates.mindMap.drawerDesc')}</SheetDescription>
        </SheetHeader>

        {/* Target client Geo capability note */}
        <div
          data-testid="mindmap-client-capability-box"
          className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-bg p-3 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-text">{t('templates.mindMap.clientCapTitle')}</span>
            <select
              data-testid="mindmap-client-select"
              value={selectedClient}
              onChange={(e) => setSelectedClient(e.target.value as TemplateClientId)}
              className="h-7 rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
            >
              {TEMPLATE_CLIENT_IDS.map((id) => (
                <option key={id} value={id}>
                  {TEMPLATE_CLIENTS[id].label}
                </option>
              ))}
            </select>
          </div>
          <p className="text-[11px] text-text-muted">
            {t('templates.mindMap.clientCapSummary')
              .replace('{client}', TEMPLATE_CLIENTS[selectedClient].label)
              .replace('{geoip}', geoipCapLabel)
              .replace('{geosite}', geositeCapLabel)
              .replace('{formats}', capNote.supportedRemoteFormats.join(' / '))}
          </p>
          {capNote.isQxEquivalentGeosite ? (
            <p className="text-[11px] text-primary" data-testid="mindmap-qx-geo-hint">
              {t('templates.mindMap.qxGeoHint')}
            </p>
          ) : null}
          {capNote.isSingboxRuleset ? (
            <p className="text-[11px] text-primary" data-testid="mindmap-singbox-geo-hint">
              {t('templates.mindMap.singboxGeoHint')}
            </p>
          ) : null}
        </div>

        {/* Action buttons */}
        {!readOnly ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" data-testid="mindmap-add-geo-btn" onClick={handleOpenAddGeo}>
              <Plus className="h-3.5 w-3.5" />
              <span>{t('templates.mindMap.addGeoBtn')}</span>
            </Button>
            <Button size="sm" variant="outline" data-testid="mindmap-add-remote-btn" onClick={handleOpenAddRemote}>
              <Plus className="h-3.5 w-3.5" />
              <span>{t('templates.mindMap.addRemoteBtn')}</span>
            </Button>
          </div>
        ) : null}

        {/* Add / Edit Form */}
        {formMode && !readOnly ? (
          <div
            data-testid="mindmap-source-form"
            className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border border-primary/40 bg-primary/5 p-3"
          >
            {formMode === 'geo' ? (
              <>
                <label className="flex flex-col gap-1 text-[11px] font-medium text-text-muted">
                  <span>{t('templates.mindMap.geoKindLabel')}</span>
                  <select
                    data-testid="mindmap-geo-kind"
                    value={geoKind}
                    onChange={(e) => setGeoKind(e.target.value as 'geosite' | 'geoip')}
                    className="h-8 rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
                  >
                    <option value="geosite">geosite</option>
                    <option value="geoip">geoip</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-[11px] font-medium text-text-muted">
                  <span>{t('templates.mindMap.geoNameLabel')}</span>
                  <Input
                    data-testid="mindmap-geo-name"
                    value={geoName}
                    onChange={(e) => setGeoName(e.target.value)}
                    placeholder={t('templates.mindMap.geoNamePlaceholder')}
                    className="h-8 text-xs"
                  />
                </label>
                {geoKind === 'geoip' ? (
                  <label className="flex items-center gap-2 text-xs text-text">
                    <Switch checked={geoNoResolve} onCheckedChange={setGeoNoResolve} />
                    <span>{t('templates.mindMap.geoNoResolve')}</span>
                  </label>
                ) : null}
              </>
            ) : (
              <>
                <label className="flex flex-col gap-1 text-[11px] font-medium text-text-muted">
                  <span>{t('templates.mindMap.remoteUrlLabel')}</span>
                  <Input
                    data-testid="mindmap-remote-url"
                    type="url"
                    autoComplete="off"
                    value={remoteUrl}
                    onChange={(e) => setRemoteUrl(e.target.value)}
                    placeholder={t('templates.mindMap.remoteUrlPlaceholder')}
                    className="h-8 font-mono text-xs"
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="flex flex-col gap-1 text-[11px] font-medium text-text-muted">
                    <span>{t('templates.mindMap.remoteFormatLabel')}</span>
                    <select
                      data-testid="mindmap-remote-format"
                      value={remoteFormat}
                      onChange={(e) => setRemoteFormat(e.target.value as RemoteRuleFormat)}
                      className="h-8 rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
                    >
                      <option value="yaml">yaml</option>
                      <option value="text">text</option>
                      <option value="mrs">mrs</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-[11px] font-medium text-text-muted">
                    <span>{t('templates.mindMap.remoteBehaviorLabel')}</span>
                    <select
                      data-testid="mindmap-remote-behavior"
                      value={remoteBehavior}
                      onChange={(e) => setRemoteBehavior(e.target.value as RemoteRuleBehavior)}
                      className="h-8 rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
                    >
                      <option value="domain">domain</option>
                      <option value="ipcidr">ipcidr</option>
                      <option value="classical">classical</option>
                    </select>
                  </label>
                </div>
                {remoteFormat === 'mrs' ? (
                  <p className="flex items-start gap-1.5 text-[11px] text-warning">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{t('templates.mindMap.binaryWarning')}</span>
                  </p>
                ) : null}
              </>
            )}

            {formErrorKey ? (
              <p role="alert" data-testid="mindmap-form-error" className="text-xs font-medium text-danger">
                {t(formErrorKey)}
              </p>
            ) : null}

            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={clearDraftForm}>
                {t('common.cancel')}
              </Button>
              <Button size="sm" data-testid="mindmap-save-source-btn" disabled={saving} onClick={handleSaveForm}>
                {t('common.save')}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Geo Database Rules */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <Globe className="h-3.5 w-3.5 text-primary" />
            <span>{t('templates.mindMap.sectionGeo')}</span>
            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
              {geoEntries.length}
            </Badge>
          </div>
          {geoEntries.map(({ matcher, index }) => (
            <div
              key={`geo-${index}-${matcher.kind}-${matcher.name}`}
              data-testid={`mindmap-matcher-geo-${index}`}
              className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-border bg-bg px-2.5 py-2 text-xs"
            >
              <div className="min-w-0">
                <span className="font-mono font-semibold text-text">
                  {matcher.kind}:{matcher.name}
                </span>
                {matcher.kind === 'geoip' && matcher.noResolve ? (
                  <Badge variant="outline" className="ml-1.5 px-1 py-0 text-[10px]">
                    no-resolve
                  </Badge>
                ) : null}
              </div>
              {!readOnly ? (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={t('common.edit')}
                    onClick={() => handleEditMatcher(index, matcher)}
                    className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-text-muted hover:bg-surface-muted hover:text-text"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={t('common.delete')}
                    onClick={() => handleDeleteMatcher(index)}
                    className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-text-muted hover:bg-surface-muted hover:text-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : null}
            </div>
          ))}
        </div>

        {/* URL Rulesets (masked URL display) */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-text">
            <Link2 className="h-3.5 w-3.5 text-primary" />
            <span>{t('templates.mindMap.sectionRemote')}</span>
            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
              {remoteEntries.length}
            </Badge>
          </div>
          {remoteEntries.map(({ matcher, index }) => {
            const binary = isBinaryRemoteMatcher(matcher);
            return (
              <div
                key={`remote-${index}`}
                data-testid={`mindmap-matcher-remote-${index}`}
                className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] border border-border bg-bg px-2.5 py-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-[11px] text-text">{maskSourceUrl(matcher.url)}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                      {matcher.format ?? 'yaml'}
                    </Badge>
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                      {matcher.behavior}
                    </Badge>
                    {binary ? (
                      <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                        {t('templates.mindMap.binaryBadge')}
                      </Badge>
                    ) : null}
                  </div>
                </div>
                {!readOnly ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={t('common.edit')}
                      onClick={() => handleEditMatcher(index, matcher)}
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-text-muted hover:bg-surface-muted hover:text-text"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={t('common.delete')}
                      onClick={() => handleDeleteMatcher(index)}
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-text-muted hover:bg-surface-muted hover:text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {/* Preserved Non-Remote Matchers */}
        {otherEntries.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-text">{t('templates.mindMap.sectionOther')}</span>
            <div className="flex flex-wrap gap-1.5">
              {otherEntries.map(({ matcher, index }) => (
                <Badge key={`other-${index}`} variant="outline" className="px-2 py-0.5 font-mono text-[10px]">
                  {formatNonRemoteSummary(matcher)}
                </Badge>
              ))}
            </div>
            <p className="text-[11px] text-text-muted">{t('templates.mindMap.otherPreservedHint')}</p>
          </div>
        ) : null}

        {effectiveMatchers.length === 0 ? (
          <p className="text-center text-xs text-text-muted">{t('templates.mindMap.emptyMatchers')}</p>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
