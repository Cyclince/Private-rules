import { buildSortByStageOps } from './template-editor-helpers';
import { buildTemplateCardMap } from '../../../domain/templates/model';
import { id as createObjectId } from '../../../domain/rules/slug';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { listEnhancementModuleMetadata } from '../../../domain/templates/modules/metadata';
import { applyOverlay } from '../../../domain/templates/overlay';
import { getNormalizedBodyPools } from '../../../domain/templates/pools';
import {
  appCardSchema,
  GROUP_TYPE_VALUES,
  REMOTE_RULE_FORMAT_VALUES,
  type RemoteRuleFormat,
  matcherSchema,
  type Matcher,
  type PolicyRef,
} from '../../../shared/schemas/card';
import { nodePoolSchema, type NodePool, type TemplateOverlayOp } from '../../../shared/schemas/template';
import { useI18n } from '../../i18n';
import { checkModuleToggleConflict } from '../../lib/module-checks';
import { poolsListQueryOptions, rulesetsListQueryOptions } from '../../lib/query';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { buildMindMapGraph } from './mind-map-model';
import type { TemplateWorkspace } from './useTemplateWorkspace';

export type QuickObjectKind = 'source' | 'group' | 'pool' | 'module';
export type QuickObjectSelection = { kind: QuickObjectKind; id?: string; edit?: boolean };

const selectClass = 'w-full rounded-[var(--radius-sm)] border border-border bg-surface px-2 py-1.5 text-sm text-text';

export function TemplateQuickEditDialog({
  selection,
  workspace,
  onClose,
}: {
  selection: QuickObjectSelection;
  workspace: TemplateWorkspace;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const body = workspace.resolvedBody!;
  const { kind, id, edit } = selection;
  const pools = getNormalizedBodyPools(body);
  const scopes = body.slots;
  const refs = new Map(body.cards.map((card) => [card.cardId, card]));
  const groups = body.cards.flatMap((ref) => {
    const card = workspace.cardMap.get(ref.cardId) ?? body.embeddedCards?.find((item) => item.id === ref.cardId);
    return card && !card.ruleOnly
      ? [{ id: card.id, name: ref.overrides?.name ?? card.name, enabled: ref.enabled }]
      : [];
  });
  const libraryCards = [...workspace.cardMap.values()].filter((card) => !card.ruleOnly && !refs.has(card.id));
  const pool = kind === 'pool' && edit ? pools.find((item) => item.id === id) : undefined;
  const card =
    kind === 'group' && id
      ? (body.embeddedCards?.find((item) => item.id === id) ?? workspace.cardMap.get(id))
      : undefined;
  const priorGroup = id && edit ? refs.get(id)?.overrides?.group : undefined;
  const priorName = id && edit ? refs.get(id)?.overrides?.name : undefined;
  const modules = listEnhancementModuleMetadata();
  const currentModule = body.modules.find((module) => module.id === id);
  const [name, setName] = useState(priorName ?? card?.name ?? pool?.name ?? '');
  const [groupType, setGroupType] = useState<NodePool['type']>(
    priorGroup?.type ?? card?.group.type ?? pool?.type ?? 'select',
  );
  const [libraryId, setLibraryId] = useState(kind === 'group' && id && !edit ? id : '');
  const [moduleId, setModuleId] = useState(kind === 'module' ? (id ?? '') : '');
  const [params, setParams] = useState(currentModule?.params ? JSON.stringify(currentModule.params, null, 2) : '');
  const [enabled, setEnabled] = useState(currentModule?.enabled ?? true);
  const [sourceType, setSourceType] = useState<'ruleset' | 'remote' | 'geosite' | 'geoip'>('ruleset');
  const [sourceValue, setSourceValue] = useState('');
  const [behavior, setBehavior] = useState<'domain' | 'ipcidr' | 'classical'>('domain');
  const [format, setFormat] = useState<RemoteRuleFormat>('text');
  const [targetId, setTargetId] = useState('');
  const [beforeId, setBeforeId] = useState('');
  const [slotId, setSlotId] = useState(
    Array.isArray(pool?.sources) && pool.sources.length === 1 ? pool.sources[0]! : '',
  );
  const [include, setInclude] = useState(pool?.include ?? '');
  const [error, setError] = useState('');
  const [candidate, setCandidate] = useState('');
  const [members, setMembers] = useState<string[]>(pool?.members ?? []);
  const [exclude, setExclude] = useState(pool?.exclude ?? '');
  const ruleSets = useQuery({ ...rulesetsListQueryOptions(), enabled: kind === 'source' });
  const poolLibrary = useQuery({ ...poolsListQueryOptions(), enabled: kind === 'pool' && !edit });

  const candidates = new Map<string, { label: string; ref: PolicyRef }>([
    ['DIRECT', { label: 'DIRECT', ref: { kind: 'builtin', id: 'DIRECT' } }],
    ['REJECT', { label: 'REJECT', ref: { kind: 'builtin', id: 'REJECT' } }],
    ...groups
      .filter((group) => group.id !== id && group.enabled)
      .map(
        (group) =>
          [
            `group:${group.id}`,
            {
              label: group.name,
              ref: { kind: 'card', cardId: group.id },
            },
          ] as const,
      ),
    ...pools.map(
      (entry) => [`pool:${entry.id}`, { label: entry.name, ref: { kind: 'pool', poolId: entry.id } }] as const,
    ),
  ]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (workspace.isSaving || workspace.hasInvalidCode) return;
    try {
      const ops: TemplateOverlayOp[] = [];
      const label = name.trim();
      if (kind === 'group') {
        const current = edit ? card : libraryCards.find((item) => item.id === libraryId);
        const previous = (edit ? priorGroup?.candidates : undefined) ?? current?.group.candidates ?? [];
        const selected = candidates.get(candidate)?.ref;
        const policyRefs = selected
          ? [selected, ...previous.filter((ref) => JSON.stringify(ref) !== JSON.stringify(selected))]
          : previous;
        const group = { type: groupType, candidates: policyRefs };
        if (policyRefs.length === 0) throw new Error(t('workbench.chooseCandidate'));
        if (edit && current) {
          ops.push({ op: 'setCardOverride', cardId: current.id, overrides: { name: label || current.name, group } });
        } else if (current) {
          ops.push({ op: 'addCard', cardId: current.id, overrides: { name: label || current.name, group } });
        } else {
          const cardId = createObjectId('group');
          const embeddedCard = appCardSchema.parse({
            id: cardId,
            slug: cardId,
            name: label,
            category: 'other',
            stage: 'app',
            origin: 'user',
            group,
            matchers: [],
          });
          ops.push({ op: 'addCard', cardId, embeddedCard });
        }
      } else if (kind === 'pool') {
        const shared = poolLibrary.data?.pools.find((item) => item.id === libraryId);
        const sourceSet = slotId ? [slotId] : (pool?.sources ?? shared?.sources ?? 'all');
        if (Array.isArray(sourceSet) && sourceSet.some((slot) => !scopes.some((entry) => entry.id === slot))) {
          throw new Error(t('workbench.poolInvalidSource'));
        }
        const poolId = pool?.id ?? shared?.poolId ?? createObjectId('pool');
        const nextPool = nodePoolSchema.parse({
          ...shared,
          ...pool,
          id: poolId,
          name: label || shared?.name,
          sources: sourceSet,
          type: groupType,
          kind: pool?.kind ?? shared?.kind ?? 'all',
          include: include.trim() || undefined,
          exclude: exclude.trim() || undefined,
          members: members.length ? members : undefined,
          hidden: pool?.hidden ?? false,
        });
        if (edit && pool) {
          if (body.pools?.some((entry) => entry.id === pool.id)) {
            ops.push({
              op: 'updatePool',
              poolId: pool.id,
              patch: {
                name: nextPool.name,
                type: nextPool.type,
                sources: sourceSet,
                include: nextPool.include ?? null,
                exclude: nextPool.exclude ?? null,
                members: nextPool.members ?? null,
              },
            });
          } else {
            ops.push({
              op: 'updateRegionGroup',
              regionGroupId: pool.id,
              patch: {
                name: nextPool.name,
                type: nextPool.type,
                slotId: sourceSet === 'all' ? null : sourceSet[0],
                extraInclude: nextPool.include ?? null,
                extraExclude: nextPool.exclude ?? null,
              },
            });
          }
        } else {
          if (pools.some((entry) => entry.id === poolId)) throw new Error(t('workbench.alreadyAdded'));
          ops.push({ op: 'addPool', pool: nextPool });
        }
      } else if (kind === 'module') {
        if (!modules.some((entry) => entry.id === moduleId)) throw new Error(t('workbench.chooseItem'));
        const check = checkModuleToggleConflict(body.modules, moduleId, enabled);
        if (!check.allowed) throw new Error(check.reason ?? t('workbench.invalid'));
        const values: unknown = params.trim() ? JSON.parse(params) : {};
        if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(t('workbench.invalid'));
        ops.push({ op: 'setModule', moduleId, enabled, params: values as Record<string, unknown> });
      } else {
        const target = groups.find((entry) => entry.id === targetId && entry.enabled);
        if (!target) throw new Error(t('workbench.chooseItem'));
        let matcher: Matcher;
        if (sourceType === 'remote') {
          const url = new URL(sourceValue.trim());
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
            throw new Error(t('workbench.invalidUrl'));
          matcher = matcherSchema.parse({ kind: 'remote', url: url.toString(), behavior, format });
        } else if (sourceType === 'ruleset') {
          if (!ruleSets.data?.data.categories.some((entry) => entry.id === sourceValue && entry.enabled !== false))
            throw new Error(t('workbench.chooseItem'));
          matcher = matcherSchema.parse({ kind: 'ruleset', ruleSetId: sourceValue });
        } else {
          matcher = matcherSchema.parse({ kind: sourceType, name: sourceValue });
        }
        const cardId = createObjectId('source');
        const embeddedCard = appCardSchema.parse({
          id: cardId,
          slug: cardId,
          name: label,
          category: 'other',
          stage: 'app',
          origin: 'user',
          group: { type: 'select', candidates: [{ kind: 'builtin', id: 'DIRECT' }] },
          ruleOnly: true,
          targetCardId: target.id,
          hidden: true,
          matchers: [matcher],
        });
        if (beforeId && !body.manualCardOrder)
          ops.push(...buildSortByStageOps(body.cards, buildTemplateCardMap(body, workspace.cardMap)));
        ops.push({ op: 'addCard', cardId, embeddedCard, ...(beforeId ? { beforeCardId: beforeId } : {}) });
        if (beforeId) ops.push({ op: 'setManualCardOrder', manualCardOrder: true });
      }
      const preview = applyOverlay(body, ops);
      const before = buildMindMapGraph(body, workspace.cardMap);
      const after = buildMindMapGraph(preview.resolved, workspace.cardMap);
      if (
        preview.conflicts.length ||
        after.cycleCount > before.cycleCount ||
        after.danglingCount > before.danglingCount
      )
        throw new Error(t('workbench.invalidReferences'));
      workspace.applyQuickOps(ops);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error && cause.name !== 'ZodError' ? cause.message : t('workbench.invalid'));
    }
  }

  const defaultGroupType = (value: string) => setGroupType(value as NodePool['type']);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto" data-testid="workbench-quick-edit">
        <DialogHeader>
          <DialogTitle>
            {t(edit ? 'workbench.edit' : 'workbench.add')} · {t(`workbench.${kind}`)}
          </DialogTitle>
          <DialogDescription>{t('workbench.draftScope')}</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-3" onSubmit={submit}>
          {kind !== 'module' ? (
            <label htmlFor={fieldId} className="grid gap-1 text-sm">
              {t('workbench.name')}
              <Input
                id={fieldId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                data-testid="workbench-name"
              />
            </label>
          ) : null}
          {!edit && (kind === 'group' || kind === 'pool') ? (
            <label className="grid gap-1 text-sm">
              {t('workbench.library')}
              <select
                className={selectClass}
                value={libraryId}
                onChange={(event) => {
                  const value = event.target.value;
                  setLibraryId(value);
                  const group = libraryCards.find((entry) => entry.id === value);
                  const item = poolLibrary.data?.pools.find((entry) => entry.id === value);
                  setName(group?.name ?? item?.name ?? '');
                  setGroupType(group?.group.type ?? item?.type ?? 'select');
                  setInclude(item?.include ?? '');
                  setExclude(item?.exclude ?? '');
                  setMembers(item?.members ?? []);
                }}
                data-testid="workbench-library"
              >
                <option value="">{t('workbench.newObject')}</option>
                {kind === 'group'
                  ? libraryCards.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · {item.id}
                      </option>
                    ))
                  : (poolLibrary.data?.pools ?? []).map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · {item.poolId}
                      </option>
                    ))}
              </select>
            </label>
          ) : null}
          {kind === 'group' || kind === 'pool' ? (
            <label className="grid gap-1 text-sm">
              {t('workbench.type')}
              <select
                className={selectClass}
                value={groupType}
                onChange={(event) => defaultGroupType(event.target.value)}
              >
                {GROUP_TYPE_VALUES.map((type) => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            </label>
          ) : null}
          {kind === 'group' ? (
            <label className="grid gap-1 text-sm">
              {t('workbench.candidate')}
              <select
                className={selectClass}
                value={candidate}
                onChange={(event) => setCandidate(event.target.value)}
                data-testid="workbench-candidate"
              >
                <option value="">{t(card || libraryId ? 'workbench.retain' : 'workbench.chooseCandidate')}</option>
                {[...candidates].map(([key, option]) => (
                  <option key={key} value={key}>
                    {option.label} · {key}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {kind === 'pool' ? (
            <>
              <label className="grid gap-1 text-sm">
                {t('nav.nodeSources')}
                <select className={selectClass} value={slotId} onChange={(event) => setSlotId(event.target.value)}>
                  <option value="">{t('workbench.retainSource')}</option>
                  {scopes.map((slot) => (
                    <option value={slot.id} key={slot.id}>
                      {slot.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                {t('workbench.filter')}
                <Input value={include} onChange={(event) => setInclude(event.target.value)} />
              </label>
              <label className="grid gap-1 text-sm">
                {t('workbench.exclude')}
                <Input value={exclude} onChange={(event) => setExclude(event.target.value)} />
              </label>
              {(!edit || body.pools?.some((entry) => entry.id === pool?.id)) && pools.length > 0 ? (
                <label className="grid gap-1 text-sm">
                  {t('workbench.members')}
                  <select
                    className={selectClass}
                    multiple
                    size={Math.min(pools.length, 4)}
                    value={members}
                    onChange={(event) => setMembers([...event.target.selectedOptions].map((option) => option.value))}
                  >
                    {pools
                      .filter((entry) => entry.id !== pool?.id)
                      .map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.name}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}
            </>
          ) : null}
          {kind === 'source' ? (
            <>
              <label className="grid gap-1 text-sm">
                {t('workbench.type')}
                <select
                  className={selectClass}
                  value={sourceType}
                  onChange={(event) => {
                    setSourceType(event.target.value as typeof sourceType);
                    setSourceValue('');
                  }}
                  data-testid="workbench-source-type"
                >
                  <option value="ruleset">{t('workbench.localRules')}</option>
                  <option value="remote">URL</option>
                  <option value="geosite">GeoSite</option>
                  <option value="geoip">GeoIP</option>
                </select>
              </label>
              {sourceType === 'ruleset' ? (
                <label className="grid gap-1 text-sm">
                  {t('workbench.localRules')}
                  <select
                    className={selectClass}
                    value={sourceValue}
                    onChange={(event) => setSourceValue(event.target.value)}
                    data-testid="workbench-source-value"
                  >
                    <option value="">{t('workbench.chooseItem')}</option>
                    {(ruleSets.data?.data.categories ?? [])
                      .filter((item) => item.enabled !== false)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                  </select>
                </label>
              ) : (
                <label className="grid gap-1 text-sm">
                  {sourceType === 'remote' ? 'URL' : t('workbench.geoCategory')}
                  <Input
                    value={sourceValue}
                    onChange={(event) => setSourceValue(event.target.value)}
                    data-testid="workbench-source-value"
                  />
                </label>
              )}
              {sourceType === 'remote' ? (
                <div className="grid grid-cols-2 gap-2">
                  <label className="grid gap-1 text-sm">
                    {t('workbench.format')}
                    <select
                      className={selectClass}
                      value={format}
                      onChange={(event) => setFormat(event.target.value as typeof format)}
                    >
                      {REMOTE_RULE_FORMAT_VALUES.map((item) => (
                        <option key={item}>{item}</option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm">
                    {t('workbench.behavior')}
                    <select
                      className={selectClass}
                      value={behavior}
                      onChange={(event) => setBehavior(event.target.value as typeof behavior)}
                    >
                      {['domain', 'ipcidr', 'classical'].map((item) => (
                        <option key={item}>{item}</option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : null}
              <label className="grid gap-1 text-sm">
                {t('workbench.group')}
                <select
                  className={selectClass}
                  value={targetId}
                  onChange={(event) => setTargetId(event.target.value)}
                  data-testid="workbench-target"
                >
                  <option value="">{t('workbench.chooseItem')}</option>
                  {groups
                    .filter((item) => item.enabled)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} · {item.id}
                      </option>
                    ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                {t('workbench.before')}
                <select className={selectClass} value={beforeId} onChange={(event) => setBeforeId(event.target.value)}>
                  <option value="">{t('workbench.autoOrder')}</option>
                  {groups.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.id}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : null}
          {kind === 'module' ? (
            <>
              <label className="grid gap-1 text-sm">
                {t('workbench.module')}
                <select
                  className={selectClass}
                  value={moduleId}
                  onChange={(event) => {
                    const value = event.target.value;
                    setModuleId(value);
                    const existing = body.modules.find((entry) => entry.id === value);
                    setParams(existing?.params ? JSON.stringify(existing.params, null, 2) : '');
                    setEnabled(existing?.enabled ?? true);
                  }}
                  data-testid="workbench-module"
                >
                  <option value="">{t('workbench.chooseItem')}</option>
                  {modules.map((module) => (
                    <option key={module.id} value={module.id}>
                      {module.name} · {module.supportedClients.join(', ')}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex gap-2 text-sm">
                <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
                {t('workbench.enabled')}
              </label>
              <label className="grid gap-1 text-sm">
                {t('workbench.params')}
                <textarea
                  className={`${selectClass} font-mono`}
                  rows={3}
                  value={params}
                  onChange={(event) => setParams(event.target.value)}
                />
              </label>
            </>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={workspace.isSaving || workspace.hasInvalidCode}
              data-testid="workbench-confirm"
            >
              {t('workbench.applyDraft')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
