import { useMutation } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PoolApiItem } from '../../../application/pools';
import type { GroupType } from '../../../shared/schemas/card';
import { useI18n } from '../../i18n';
import { api, formatApiError, readApiJson } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { draftToCreateBody, POOL_TYPE_OPTIONS } from './pool-view';

type PoolCreateDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (pool: PoolApiItem) => void | Promise<void>;
};

/** Minimal creation dialog; everything else is edited on the detail page afterwards. */
export function PoolCreateDialog({ open, onOpenChange, onCreated }: PoolCreateDialogProps) {
  const { t, locale } = useI18n();
  const { notify } = useToast();
  const [name, setName] = useState('');
  const [type, setType] = useState<GroupType>('url-test');
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setName('');
      setInclude('');
      setExclude('');
      setType('url-test');
      setError('');
    }
  }, [open]);

  const createMutation = useMutation({
    mutationFn: async () => {
      const res = await api.api.pools.$post({ json: draftToCreateBody({ name, type, include, exclude }) });
      return readApiJson<{ pool: PoolApiItem }>(res);
    },
    onSuccess: async (data) => {
      notify({ title: t('pools.createdToast'), variant: 'success' });
      await onCreated(data.pool);
    },
    onError: (err) => {
      notify({ title: formatApiError(err, locale), variant: 'danger' });
    },
  });

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError(t('pools.createNameRequired'));
      return;
    }
    createMutation.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="pool-create-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('pools.createDialogTitle')}</DialogTitle>
          <p className="text-xs text-text-muted">{t('pools.createHint')}</p>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-text">
            <span>{t('pools.createNameLabel')}</span>
            <Input
              autoFocus
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError('');
              }}
              placeholder={t('pools.createNamePlaceholder')}
              data-testid="pool-create-name"
              aria-invalid={Boolean(error) || undefined}
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-text">
            <span>{t('pools.createTypeLabel')}</span>
            <select
              value={type}
              onChange={(event) => setType(event.target.value as GroupType)}
              data-testid="pool-create-type"
              className="h-9 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 text-xs text-text focus-visible:outline-2 focus-visible:outline-primary"
            >
              {POOL_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.labelKey)}
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-text">
              <span>{t('pools.includeLabel')}</span>
              <Input
                value={include}
                onChange={(event) => setInclude(event.target.value)}
                placeholder={t('pools.includePlaceholder')}
                data-testid="pool-create-include"
                className="font-mono text-xs"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text">
              <span>{t('pools.excludeLabel')}</span>
              <Input
                value={exclude}
                onChange={(event) => setExclude(event.target.value)}
                placeholder={t('pools.excludePlaceholder')}
                data-testid="pool-create-exclude"
                className="font-mono text-xs"
              />
            </label>
          </div>

          {error ? (
            <p className="text-xs text-danger" data-testid="pool-create-error">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              data-testid="pool-create-submit"
              disabled={createMutation.isPending}
            >
              <Plus className="h-4 w-4" />
              <span>{t('pools.createBtn')}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
