import { Globe, KeyRound, ShieldOff } from 'lucide-react';
import type { MessageKey } from '../../i18n';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import type { RulesetAccessState } from '../../../shared/ruleset-access';

export const RULESET_ACCESS_STATES: readonly RulesetAccessState[] = ['public', 'private', 'blocked'];

export function rulesetAccessLabelKey(state: RulesetAccessState): MessageKey {
  switch (state) {
    case 'public':
      return 'rulesetAccess.public';
    case 'private':
      return 'rulesetAccess.private';
    case 'blocked':
      return 'rulesetAccess.blocked';
  }
}

export function rulesetAccessDescriptionKey(state: RulesetAccessState): MessageKey {
  switch (state) {
    case 'public':
      return 'rulesetAccess.publicDescription';
    case 'private':
      return 'rulesetAccess.privateDescription';
    case 'blocked':
      return 'rulesetAccess.blockedDescription';
  }
}

export function rulesetAccessBadgeVariant(state: RulesetAccessState): 'primary' | 'default' | 'danger' {
  switch (state) {
    case 'public':
      return 'primary';
    case 'private':
      return 'default';
    case 'blocked':
      return 'danger';
  }
}

const STATE_ICONS = {
  public: Globe,
  private: KeyRound,
  blocked: ShieldOff,
} as const;

export function RulesetAccessControl({
  value,
  onChange,
  disabled = false,
  testIdPrefix = 'ruleset-access',
  className,
}: {
  value: RulesetAccessState;
  onChange: (next: RulesetAccessState) => void;
  disabled?: boolean;
  testIdPrefix?: string;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div
        role="radiogroup"
        aria-label={t('rulesetAccess.controlLabel')}
        data-testid={`${testIdPrefix}-control`}
        className="grid grid-cols-1 gap-2 sm:grid-cols-3"
      >
        {RULESET_ACCESS_STATES.map((state) => {
          const selected = value === state;
          const Icon = STATE_ICONS[state];
          return (
            <button
              key={state}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              data-testid={`${testIdPrefix}-option-${state}`}
              data-state={selected ? 'checked' : 'unchecked'}
              onClick={() => {
                if (!disabled && !selected) onChange(state);
              }}
              className={cn(
                'flex cursor-pointer items-start gap-2 rounded-[var(--radius-md)] border p-2.5 text-left transition-colors duration-[var(--motion-fast)] ease-[var(--ease-out)] disabled:cursor-not-allowed disabled:opacity-60',
                selected
                  ? 'border-primary bg-primary/8 text-text shadow-sm'
                  : 'border-border bg-surface text-text hover:bg-surface-muted/60',
              )}
            >
              <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', selected ? 'text-primary' : 'text-text-muted')} />
              <span className="min-w-0 flex-1">
                <strong className="block text-xs font-semibold text-text">{t(rulesetAccessLabelKey(state))}</strong>
                <small className="mt-0.5 block text-[11px] leading-snug text-text-muted">
                  {t(rulesetAccessDescriptionKey(state))}
                </small>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
