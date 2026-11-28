import { ChevronDown, ChevronUp, Trash2 } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useI18n, type MessageKey } from '../../../i18n';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../ui/sheet';
import type { ProBlockItem } from './pro-editor-model';
import {
  applyDnsDraft,
  applyGroupDraft,
  applyPoolDraft,
  countGroupReferences,
  deleteRule,
  insertRule,
  moveRule,
  PRO_BUILTIN_POLICIES,
  PRO_DNS_MODES,
  PRO_GROUP_TYPES,
  PRO_NO_RESOLVE_RULE_TYPES,
  PRO_RULE_TYPES,
  readProEditContext,
  validateDnsDraft,
  validateGroupDraft,
  validatePoolDraft,
  validateRuleDraft,
  type ProEditableDns,
  type ProEditableGroup,
  type ProEditablePool,
  type ProEditContext,
  type ProEditError,
  type ProRuleDraft,
} from './pro-edit-model';

/**
 * B4-W9d: the 「积木」 drawer (design §5.0 双向联动).
 *
 * Every form only collects a draft; the YAML rewrite itself lives in `pro-edit-model.ts` and
 * goes through the `yaml` Document API (only the edited node changes). This module is lazily
 * imported from the pro editor and loads when a block is opened, so the form controls never
 * enter the editor chunk.
 */

export type ProBlockEditorProps = {
  /** 「积木」 row being edited, or `null` when the rules list editor is open. */
  block: ProBlockItem | null;
  /** `true` for the rules list editor (insert / delete / move). */
  rules: boolean;
  text: string;
  /** 1-based line of the first YAML syntax error; the drawer turns read-only while set. */
  brokenLine: number | null;
  /** Telegram sessions are read-only. */
  readOnly: boolean;
  onApply: (next: string, line: number) => void;
  onClose: () => void;
};

type FormProps = {
  text: string;
  locked: boolean;
  onApply: (next: string, line: number) => void;
  onClose: () => void;
};

function translateError(t: (key: MessageKey) => string, error: ProEditError): string {
  let message = t(`templates.pro.edit.${error.key}` as MessageKey);
  for (const [name, value] of Object.entries(error.params ?? {})) {
    message = message.replace(`{${name}}`, String(value));
  }
  return message;
}

function replaceAt(values: readonly string[], index: number, value: string): string[] {
  return values.map((item, current) => (current === index ? value : item));
}

function moveAt(values: readonly string[], index: number, delta: number): string[] {
  const next = [...values];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

function ErrorLine({ error }: { error: ProEditError | null }) {
  const { t } = useI18n();
  if (!error) return null;
  return (
    <p role="alert" data-testid="pro-edit-error" className="text-xs text-danger">
      {translateError(t, error)}
    </p>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-[11px] font-medium text-text-muted">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** Ordered string list with add / edit / reorder / remove, shared by every form below. */
function StringListEditor({
  label,
  testId,
  values,
  locked,
  placeholder,
  emptyText,
  onChange,
}: {
  label: string;
  testId: string;
  values: readonly string[];
  locked: boolean;
  placeholder?: string;
  emptyText: string;
  onChange: (next: string[]) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  const add = () => {
    const value = draft.trim();
    if (!value) return;
    onChange([...values, value]);
    setDraft('');
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid={`${testId}-list`}>
      <span className="text-[11px] font-medium text-text-muted">{label}</span>
      {values.length === 0 ? <p className="text-[11px] text-text-muted">{emptyText}</p> : null}
      {values.map((value, index) => (
        <div key={`${testId}-${index}`} className="flex min-w-0 items-center gap-1">
          <Input
            data-testid={`${testId}-${index}`}
            value={value}
            disabled={locked}
            onChange={(event) => onChange(replaceAt(values, index, event.target.value))}
            className="h-8 min-w-0 flex-1 text-xs"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={t('templates.pro.editMoveUp')}
            data-testid={`${testId}-up-${index}`}
            disabled={locked || index === 0}
            onClick={() => onChange(moveAt(values, index, -1))}
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={t('templates.pro.editMoveDown')}
            data-testid={`${testId}-down-${index}`}
            disabled={locked || index === values.length - 1}
            onClick={() => onChange(moveAt(values, index, 1))}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={t('templates.pro.editRemove')}
            data-testid={`${testId}-remove-${index}`}
            disabled={locked}
            onClick={() => onChange(values.filter((_, current) => current !== index))}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
      <div className="flex min-w-0 items-center gap-1">
        <Input
          data-testid={`${testId}-add-input`}
          value={draft}
          disabled={locked}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            add();
          }}
          className="h-8 min-w-0 flex-1 text-xs"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid={`${testId}-add`}
          disabled={locked || !draft.trim()}
          onClick={add}
        >
          {t('templates.pro.editAdd')}
        </Button>
      </div>
    </div>
  );
}

function FormActions({ locked, onSave, onClose }: { locked: boolean; onSave: () => void; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div className="mt-auto flex flex-col gap-2 pt-1 sm:flex-row sm:justify-end">
      <Button type="button" size="sm" variant="outline" data-testid="pro-edit-cancel" onClick={onClose}>
        {t('common.cancel')}
      </Button>
      <Button type="button" size="sm" variant="primary" data-testid="pro-edit-save" disabled={locked} onClick={onSave}>
        {t('templates.pro.editSave')}
      </Button>
    </div>
  );
}

function GroupForm({
  context,
  group,
  text,
  locked,
  onApply,
  onClose,
}: FormProps & { context: ProEditContext; group: ProEditableGroup }) {
  const { t } = useI18n();
  const [name, setName] = useState(group.name);
  const [type, setType] = useState(group.type || 'select');
  const [proxies, setProxies] = useState<string[]>(group.proxies);
  const [use, setUse] = useState<string[]>(group.use);
  const [url, setUrl] = useState(group.url);
  const [interval, setInterval] = useState(group.interval);
  const [tolerance, setTolerance] = useState(group.tolerance);
  const [error, setError] = useState<ProEditError | null>(null);

  const tuned = type !== 'select' && type !== 'relay';
  const references = countGroupReferences(context, group.name);

  const save = () => {
    const draft = { name, type, proxies, use, ...(tuned ? { url, interval, tolerance } : {}) };
    const problem = validateGroupDraft(context, group.index, draft);
    if (problem) {
      setError(problem);
      return;
    }
    const result = applyGroupDraft(text, group.index, draft);
    onApply(result.text, result.line);
    onClose();
  };

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <Field label={t('templates.pro.editFieldName')}>
        <Input
          data-testid="pro-edit-name"
          value={name}
          disabled={locked}
          onChange={(event) => setName(event.target.value)}
          className="h-8 text-xs"
        />
      </Field>
      {name.trim() !== group.name ? (
        <p data-testid="pro-edit-rename-hint" className="text-[11px] text-warning">
          {t('templates.pro.editRenameHint').replace('{count}', String(references))}
        </p>
      ) : null}
      <Field label={t('templates.pro.editFieldType')}>
        <select
          data-testid="pro-edit-type"
          value={type}
          disabled={locked}
          onChange={(event) => setType(event.target.value)}
          className="h-8 w-full rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
        >
          {[...new Set([...PRO_GROUP_TYPES, type])].map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </Field>
      <StringListEditor
        label={t('templates.pro.editFieldMembers')}
        testId="pro-edit-member"
        values={proxies}
        locked={locked}
        placeholder={t('templates.pro.editPlaceholderMember')}
        emptyText={t('templates.pro.editListEmpty')}
        onChange={setProxies}
      />
      <StringListEditor
        label={t('templates.pro.editFieldUse')}
        testId="pro-edit-use"
        values={use}
        locked={locked}
        placeholder={t('templates.pro.editPlaceholderUse')}
        emptyText={t('templates.pro.editListEmpty')}
        onChange={setUse}
      />
      {tuned ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Field label={t('templates.pro.editFieldUrl')}>
            <Input
              data-testid="pro-edit-url"
              value={url}
              disabled={locked}
              onChange={(event) => setUrl(event.target.value)}
              className="h-8 font-mono text-xs"
            />
          </Field>
          <Field label={t('templates.pro.editFieldInterval')}>
            <Input
              data-testid="pro-edit-interval"
              value={interval}
              disabled={locked}
              inputMode="numeric"
              onChange={(event) => setInterval(event.target.value)}
              className="h-8 font-mono text-xs"
            />
          </Field>
          <Field label={t('templates.pro.editFieldTolerance')}>
            <Input
              data-testid="pro-edit-tolerance"
              value={tolerance}
              disabled={locked}
              inputMode="numeric"
              onChange={(event) => setTolerance(event.target.value)}
              className="h-8 font-mono text-xs"
            />
          </Field>
        </div>
      ) : null}
      <p className="text-[11px] leading-snug text-text-muted">{t('templates.pro.editGroupHint')}</p>
      <ErrorLine error={error} />
      <FormActions locked={locked} onSave={save} onClose={onClose} />
    </div>
  );
}

function PoolForm({
  context,
  pool,
  text,
  locked,
  onApply,
  onClose,
}: FormProps & { context: ProEditContext; pool: ProEditablePool }) {
  const { t } = useI18n();
  const [filter, setFilter] = useState(pool.filter);
  const [excludeFilter, setExcludeFilter] = useState(pool.excludeFilter);
  const [interval, setInterval] = useState(pool.interval);
  const [error, setError] = useState<ProEditError | null>(null);

  const save = () => {
    const draft = { filter, excludeFilter, interval };
    const problem = validatePoolDraft(context, pool, draft);
    if (problem) {
      setError(problem);
      return;
    }
    const result = applyPoolDraft(text, pool, draft);
    onApply(result.text, result.line);
    onClose();
  };

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <Field label={t('templates.pro.editFieldFilter')}>
        <Input
          data-testid="pro-edit-filter"
          value={filter}
          disabled={locked}
          onChange={(event) => setFilter(event.target.value)}
          className="h-8 font-mono text-xs"
        />
      </Field>
      <Field label={t('templates.pro.editFieldExcludeFilter')}>
        <Input
          data-testid="pro-edit-exclude-filter"
          value={excludeFilter}
          disabled={locked}
          onChange={(event) => setExcludeFilter(event.target.value)}
          className="h-8 font-mono text-xs"
        />
      </Field>
      <Field label={t('templates.pro.editFieldInterval')}>
        <Input
          data-testid="pro-edit-interval"
          value={interval}
          disabled={locked}
          inputMode="numeric"
          onChange={(event) => setInterval(event.target.value)}
          className="h-8 font-mono text-xs"
        />
      </Field>
      <p className="text-[11px] leading-snug text-text-muted">{t('templates.pro.editPoolHint')}</p>
      <ErrorLine error={error} />
      <FormActions locked={locked} onSave={save} onClose={onClose} />
    </div>
  );
}

function DnsForm({
  context,
  dns,
  text,
  locked,
  onApply,
  onClose,
}: FormProps & { context: ProEditContext; dns: ProEditableDns }) {
  const { t } = useI18n();
  const [enhancedMode, setEnhancedMode] = useState(dns.enhancedMode);
  const [nameserver, setNameserver] = useState<string[]>(dns.nameserver);
  const [fakeIpFilter, setFakeIpFilter] = useState<string[]>(dns.fakeIpFilter);
  const [error, setError] = useState<ProEditError | null>(null);

  const save = () => {
    const draft = { enhancedMode, nameserver, fakeIpFilter };
    const problem = validateDnsDraft(context, draft);
    if (problem) {
      setError(problem);
      return;
    }
    const result = applyDnsDraft(text, draft);
    onApply(result.text, result.line);
    onClose();
  };

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <Field label={t('templates.pro.editFieldEnhancedMode')}>
        <select
          data-testid="pro-edit-enhanced-mode"
          value={enhancedMode}
          disabled={locked}
          onChange={(event) => setEnhancedMode(event.target.value)}
          className="h-8 w-full rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
        >
          {[...new Set([...PRO_DNS_MODES, enhancedMode])].map((mode) => (
            <option key={mode} value={mode}>
              {mode}
            </option>
          ))}
        </select>
      </Field>
      <StringListEditor
        label={t('templates.pro.editFieldNameserver')}
        testId="pro-edit-nameserver"
        values={nameserver}
        locked={locked}
        placeholder={t('templates.pro.editPlaceholderNameserver')}
        emptyText={t('templates.pro.editListEmpty')}
        onChange={setNameserver}
      />
      <StringListEditor
        label={t('templates.pro.editFieldFakeIpFilter')}
        testId="pro-edit-fake-ip"
        values={fakeIpFilter}
        locked={locked}
        placeholder={t('templates.pro.editPlaceholderFakeIp')}
        emptyText={t('templates.pro.editListEmpty')}
        onChange={setFakeIpFilter}
      />
      <p className="text-[11px] leading-snug text-text-muted">{t('templates.pro.editDnsHint')}</p>
      <ErrorLine error={error} />
      <FormActions locked={locked} onSave={save} onClose={onClose} />
    </div>
  );
}

function RulesForm({ context, text, locked, onApply, onClose }: FormProps & { context: ProEditContext }) {
  const { t } = useI18n();
  const [type, setType] = useState('DOMAIN-SUFFIX');
  const [value, setValue] = useState('');
  const [target, setTarget] = useState(context.groups[0]?.name ?? 'DIRECT');
  const [noResolve, setNoResolve] = useState(false);
  const [error, setError] = useState<ProEditError | null>(null);

  const apply = (next: string, line: number) => {
    setError(null);
    onApply(next, line);
  };

  const insert = () => {
    const draft: ProRuleDraft = { type, value, target, noResolve };
    const problem = validateRuleDraft(context, draft);
    if (problem) {
      setError(problem);
      return;
    }
    const result = insertRule(text, draft);
    apply(result.text, result.line);
    setValue('');
  };

  const targets = [...new Set([...context.groups.map((group) => group.name), ...PRO_BUILTIN_POLICIES])];

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <p className="text-[11px] leading-snug text-text-muted">{t('templates.pro.editRulesHint')}</p>
      <div className="flex flex-col gap-1" data-testid="pro-edit-rule-list">
        {context.rules.length === 0 ? (
          <p className="text-[11px] text-text-muted">{t('templates.pro.editRulesEmpty')}</p>
        ) : null}
        {context.rules.map((rule) => (
          <div key={`rule-${rule.index}`} className="flex min-w-0 items-center gap-1">
            <code
              data-testid={`pro-edit-rule-row-${rule.index}`}
              className="min-w-0 flex-1 truncate rounded-[var(--radius-sm)] border border-border bg-surface-muted px-2 py-1.5 font-mono text-[11px] text-text"
              title={rule.raw}
            >
              {rule.raw}
            </code>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={t('templates.pro.editMoveUp')}
              data-testid={`pro-edit-rule-up-${rule.index}`}
              disabled={locked || rule.index === 0}
              onClick={() => {
                const result = moveRule(text, rule.index, 'up');
                apply(result.text, result.line);
              }}
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={t('templates.pro.editMoveDown')}
              data-testid={`pro-edit-rule-down-${rule.index}`}
              disabled={locked || rule.index === context.rules.length - 1}
              onClick={() => {
                const result = moveRule(text, rule.index, 'down');
                apply(result.text, result.line);
              }}
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={t('templates.pro.editRemove')}
              data-testid={`pro-edit-rule-delete-${rule.index}`}
              disabled={locked}
              onClick={() => {
                const result = deleteRule(text, rule.index);
                apply(result.text, result.line);
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
      </div>

      <fieldset className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-md)] border border-border p-2.5">
        <legend className="px-1 text-[11px] font-medium text-text-muted">{t('templates.pro.editInsertRule')}</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Field label={t('templates.pro.editFieldRuleType')}>
            <select
              data-testid="pro-edit-rule-type"
              value={type}
              disabled={locked}
              onChange={(event) => setType(event.target.value)}
              className="h-8 w-full rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
            >
              {PRO_RULE_TYPES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('templates.pro.editFieldRuleValue')}>
            <Input
              data-testid="pro-edit-rule-value"
              value={value}
              disabled={locked || type === 'MATCH'}
              onChange={(event) => setValue(event.target.value)}
              placeholder={t('templates.pro.editPlaceholderRuleValue')}
              className="h-8 font-mono text-xs"
            />
          </Field>
          <Field label={t('templates.pro.editFieldRuleTarget')}>
            <select
              data-testid="pro-edit-rule-target"
              value={target}
              disabled={locked}
              onChange={(event) => setTarget(event.target.value)}
              className="h-8 w-full rounded-[var(--radius-sm)] border border-border bg-surface px-2 text-xs text-text"
            >
              {targets.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </Field>
          <label className="flex items-center gap-1.5 pt-4 text-[11px] font-medium text-text-muted">
            <input
              type="checkbox"
              data-testid="pro-edit-rule-no-resolve"
              checked={noResolve}
              disabled={locked || !PRO_NO_RESOLVE_RULE_TYPES.includes(type)}
              onChange={(event) => setNoResolve(event.target.checked)}
              className="h-3.5 w-3.5"
            />
            <span>{t('templates.pro.editFieldNoResolve')}</span>
          </label>
        </div>
        <ErrorLine error={error} />
        <Button
          type="button"
          size="sm"
          variant="primary"
          data-testid="pro-edit-rule-insert"
          disabled={locked}
          onClick={insert}
        >
          {t('templates.pro.editInsertRule')}
        </Button>
      </fieldset>

      <div className="mt-auto flex justify-end pt-1">
        <Button type="button" size="sm" variant="outline" data-testid="pro-edit-close" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
    </div>
  );
}

export function ProBlockEditor({ block, rules, text, brokenLine, readOnly, onApply, onClose }: ProBlockEditorProps) {
  const { t } = useI18n();
  const context = useMemo(() => readProEditContext(text), [text]);
  const group = block?.kind === 'group' ? context.groups.find((item) => item.name === block.name) : undefined;
  const pool =
    block && block.kind === 'source'
      ? context.pools.find((item) => item.kind === 'provider' && item.name === block.name)
      : block?.kind === 'pool'
        ? context.pools.find((item) => item.kind === 'group' && item.name === block.name)
        : undefined;
  const dns = block?.id === 'module:dns';
  const locked = readOnly || brokenLine !== null;

  const title = rules
    ? t('templates.pro.editTitleRules')
    : group
      ? t('templates.pro.editTitleGroup')
      : pool
        ? t('templates.pro.editTitlePool')
        : dns
          ? t('templates.pro.editTitleDns')
          : t('templates.pro.editTitleRules');

  return (
    <Sheet open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <SheetContent data-testid="pro-edit-drawer" className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle data-testid="pro-edit-title">{title}</SheetTitle>
          <SheetDescription>{block?.name ?? ''}</SheetDescription>
        </SheetHeader>
        {brokenLine !== null ? (
          <p
            data-testid="pro-edit-broken"
            className="rounded-[var(--radius-sm)] border border-warning bg-warning/10 px-2.5 py-2 text-xs text-text"
          >
            {t('templates.pro.editBroken').replace('{line}', String(brokenLine))}
          </p>
        ) : null}
        {readOnly ? (
          <p
            data-testid="pro-edit-readonly"
            className="rounded-[var(--radius-sm)] border border-border bg-surface-muted px-2.5 py-2 text-xs text-text-muted"
          >
            {t('templates.pro.editReadOnly')}
          </p>
        ) : null}
        {rules ? (
          <RulesForm context={context} text={text} locked={locked} onApply={onApply} onClose={onClose} />
        ) : group ? (
          <GroupForm context={context} group={group} text={text} locked={locked} onApply={onApply} onClose={onClose} />
        ) : pool ? (
          <PoolForm context={context} pool={pool} text={text} locked={locked} onApply={onApply} onClose={onClose} />
        ) : dns ? (
          <DnsForm
            context={context}
            dns={context.dns}
            text={text}
            locked={locked}
            onApply={onApply}
            onClose={onClose}
          />
        ) : (
          <p data-testid="pro-edit-unavailable" className="text-xs text-text-muted">
            {t('templates.pro.editNotEditable')}
          </p>
        )}
      </SheetContent>
    </Sheet>
  );
}
