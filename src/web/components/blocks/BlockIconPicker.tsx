import { ChevronDown, ImageOff, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n';
import {
  blockIconImageCandidates,
  ICON_IMAGE_PROXY_PATH,
  markIconImageProxyUnavailable,
  type BlockIconKind,
} from '../../lib/block-icon';
import { cn } from '../../lib/cn';
import { RegionBlockIcon } from './RegionBlockIcon';
import { useBlockIconCatalog } from './use-block-icon-catalog';

/** Icons rendered at once; the search box narrows the (often 1000+ entry) packs. */
const MAX_VISIBLE_ICONS = 120;

type PackThumbProps = {
  url: string;
  name: string;
  size?: number;
};

/** One pack entry preview with the same proxy → source → placeholder fallback as `BlockIcon`. */
function PackThumb({ url, name, size = 32 }: PackThumbProps) {
  const candidates = useMemo(() => blockIconImageCandidates(url), [url]);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setAttempt(0);
  }, [url]);
  const src = candidates[attempt];
  return (
    <span
      style={{ width: size, height: size }}
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] border border-border bg-surface-muted/50"
    >
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover"
          onError={() => {
            if (src.startsWith(ICON_IMAGE_PROXY_PATH)) markIconImageProxyUnavailable();
            setAttempt((previous) => previous + 1);
          }}
        />
      ) : (
        <ImageOff aria-hidden="true" className="h-4 w-4 text-text-muted" strokeWidth={1.6} />
      )}
      <span className="sr-only">{name}</span>
    </span>
  );
}

type BlockIconPickerProps = {
  value: string;
  onChange: (value: string) => void;
  name: string;
  kind: BlockIconKind;
  disabled?: boolean;
  testIdPrefix?: string;
};

/**
 * "Icon" field for node-pool and policy-group editors (design r3 §1.3): search the enabled icon
 * packs, paste an image address, or clear it to go back to automatic matching. The component is
 * loaded lazily by both editors so its pack browser stays out of the first screen.
 */
export function BlockIconPicker({
  value,
  onChange,
  name,
  kind,
  disabled = false,
  testIdPrefix = 'block-icon-picker',
}: BlockIconPickerProps) {
  const { t } = useI18n();
  const { packs, loading } = useBlockIconCatalog();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [packKey, setPackKey] = useState<string>('all');

  useEffect(() => {
    if (packKey !== 'all' && !packs.some((pack) => pack.key === packKey)) setPackKey('all');
  }, [packs, packKey]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const source = packKey === 'all' ? packs : packs.filter((pack) => pack.key === packKey);
    const icons = source.flatMap((pack) => pack.entries);
    const filtered = needle ? icons.filter((icon) => icon.name.toLowerCase().includes(needle)) : icons;
    return filtered.slice(0, MAX_VISIBLE_ICONS);
  }, [packs, packKey, query]);

  const total = useMemo(() => packs.reduce((sum, pack) => sum + pack.entries.length, 0), [packs]);

  const trimmed = value.trim();

  return (
    <div className="flex flex-col gap-2" data-testid={testIdPrefix}>
      <div className="flex flex-wrap items-center gap-2.5 rounded-[var(--radius-md)] border border-border bg-surface-muted/40 px-3 py-2.5">
        <RegionBlockIcon kind={kind} name={name} icon={value} testId={`${testIdPrefix}-preview`} size={40} />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-text">{t('blockIcon.title')}</div>
          <div className="truncate text-[11px] text-text-muted" data-testid={`${testIdPrefix}-hint`}>
            {trimmed ? t('blockIcon.customHint') : t('blockIcon.autoHint')}
          </div>
        </div>
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testIdPrefix}-toggle`}
          aria-expanded={open}
          onClick={() => setOpen((previous) => !previous)}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span>{open ? t('blockIcon.close') : t('blockIcon.choose')}</span>
          <ChevronDown
            className={cn('h-3.5 w-3.5 transition-transform duration-200', open ? 'rotate-180' : undefined)}
            aria-hidden="true"
          />
        </button>
      </div>

      {open ? (
        <div className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border border-border bg-surface p-3">
          <label className="flex flex-col gap-1 text-[11px] font-medium text-text">
            <span>{t('blockIcon.urlLabel')}</span>
            <input
              type="text"
              value={value}
              disabled={disabled}
              data-testid={`${testIdPrefix}-url`}
              placeholder={t('blockIcon.urlPlaceholder')}
              onChange={(event) => onChange(event.target.value)}
              className="h-9 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 font-mono text-xs text-text focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
            />
          </label>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-text-muted">{t('blockIcon.packLabel')}</span>
            <button
              type="button"
              data-testid={`${testIdPrefix}-pack-all`}
              aria-pressed={packKey === 'all'}
              onClick={() => setPackKey('all')}
              className={cn(
                'cursor-pointer rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                packKey === 'all'
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border bg-surface text-text-muted hover:text-text',
              )}
            >
              {t('blockIcon.packAll')}
            </button>
            {packs.map((pack) => (
              <button
                key={pack.key}
                type="button"
                data-testid={`${testIdPrefix}-pack-${pack.key}`}
                aria-pressed={packKey === pack.key}
                onClick={() => setPackKey(pack.key)}
                className={cn(
                  'cursor-pointer rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                  packKey === pack.key
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border bg-surface text-text-muted hover:text-text',
                )}
              >
                {pack.label}
              </button>
            ))}
          </div>

          <input
            type="search"
            value={query}
            data-testid={`${testIdPrefix}-search`}
            placeholder={t('blockIcon.searchPlaceholder')}
            onChange={(event) => setQuery(event.target.value)}
            className="h-9 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 text-xs text-text focus-visible:outline-2 focus-visible:outline-primary"
          />

          {visible.length === 0 ? (
            <p className="py-2 text-center text-xs text-text-muted" data-testid={`${testIdPrefix}-empty`}>
              {loading ? t('blockIcon.loading') : t('blockIcon.empty')}
            </p>
          ) : (
            <div
              className="grid max-h-56 grid-cols-6 gap-1.5 overflow-y-auto sm:grid-cols-10"
              data-testid={`${testIdPrefix}-options`}
            >
              {visible.map((entry, index) => {
                const selected = trimmed === entry.url;
                return (
                  <button
                    key={`${entry.name}-${index}`}
                    type="button"
                    disabled={disabled}
                    data-testid={`${testIdPrefix}-option-${index}`}
                    data-icon-name={entry.name}
                    aria-pressed={selected}
                    title={entry.name}
                    onClick={() => onChange(entry.url)}
                    className={cn(
                      'cursor-pointer rounded-[var(--radius-sm)] p-0.5 transition-colors disabled:cursor-not-allowed',
                      selected ? 'bg-primary/15 ring-1 ring-primary' : 'hover:bg-surface-muted',
                    )}
                  >
                    <PackThumb url={entry.url} name={entry.name} />
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={disabled}
              data-testid={`${testIdPrefix}-auto`}
              onClick={() => onChange('')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 py-1.5 text-[11px] text-text transition-colors hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              <span>{t('blockIcon.auto')}</span>
            </button>
            <span className="text-[11px] text-text-muted" data-testid={`${testIdPrefix}-count`}>
              {loading
                ? t('blockIcon.loading')
                : t('blockIcon.count').replace('{count}', String(visible.length)).replace('{total}', String(total))}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
