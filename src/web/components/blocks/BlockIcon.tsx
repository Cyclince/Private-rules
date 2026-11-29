import { Blocks, FileText, Layers, ListFilter, Puzzle, Rss } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import {
  blockIconImageCandidates,
  ICON_IMAGE_PROXY_PATH,
  markIconImageProxyUnavailable,
  resolveBlockIcon,
  type BlockIconKind,
} from '../../lib/block-icon';
import { useBlockIconCatalog } from './use-block-icon-catalog';

/** Neutral, type-specific placeholder (design §1.3) — a lucide glyph, never a letter or emoji. */
export const BLOCK_PLACEHOLDER_ICONS: Readonly<Record<BlockIconKind, LucideIcon>> = {
  pool: Layers,
  group: Blocks,
  module: Puzzle,
  ruleset: ListFilter,
  source: Rss,
  preserved: FileText,
};

type BlockIconProps = {
  kind: BlockIconKind;
  /** Block name; used only for keyword matching, never searched for emoji. */
  name: string;
  icon?: string | null;
  category?: string | null;
  region?: string | null;
  slug?: string | null;
  /** Variant-specific keywords (pools/groups pass region terms); see `RegionBlockIcon`. */
  extraKeywords?: readonly string[];
  size?: number;
  className?: string;
  testId?: string;
};

const DEFAULT_SIZE = 44;

/**
 * The single icon tile used by node pools, policy groups, modules and rule sets (r3 §1.3).
 *
 * Renders the user's icon or a keyword match from the enabled packs; otherwise a neutral
 * placeholder chosen by block type. Images go through the project's icon cache proxy path and
 * fall back to the source address while that back-end route is still missing; a final load
 * failure falls back to the placeholder, so a broken link never shows a broken-image glyph.
 */
export function BlockIcon({
  kind,
  name,
  icon,
  category,
  region,
  slug,
  extraKeywords,
  size = DEFAULT_SIZE,
  className,
  testId = 'block-icon',
}: BlockIconProps) {
  const { entries } = useBlockIconCatalog();
  const resolution = useMemo(
    () => resolveBlockIcon({ kind, name, icon, category, region, slug, extraKeywords }, entries),
    [kind, name, icon, category, region, slug, extraKeywords, entries],
  );
  const candidates = useMemo(
    () => (resolution.type === 'image' ? blockIconImageCandidates(resolution.url) : []),
    [resolution],
  );
  const [attempt, setAttempt] = useState(0);

  const resolvedUrl = resolution.type === 'image' ? resolution.url : '';
  useEffect(() => {
    setAttempt(0);
  }, [resolvedUrl]);

  const src = candidates[attempt];
  const Placeholder = BLOCK_PLACEHOLDER_ICONS[kind];

  const handleError = () => {
    if (!src) return;
    // Remember a missing proxy endpoint once per session so later tiles load the source address
    // directly instead of paying for a 404 each time.
    if (src.startsWith(ICON_IMAGE_PROXY_PATH)) markIconImageProxyUnavailable();
    setAttempt((previous) => previous + 1);
  };

  return (
    <span
      aria-hidden="true"
      data-testid={testId}
      data-icon-kind={kind}
      data-icon-source={resolution.type === 'image' ? resolution.source : 'placeholder'}
      data-icon-state={src ? 'image' : 'placeholder'}
      data-icon-url={resolvedUrl || undefined}
      style={{ width: size, height: size }}
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-md)] border border-border bg-surface-muted/60',
        className,
      )}
    >
      {src ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          data-testid={`${testId}-img`}
          onError={handleError}
          className="h-full w-full object-cover"
        />
      ) : (
        <Placeholder
          data-testid={`${testId}-placeholder`}
          className="h-1/2 w-1/2 text-text-muted"
          strokeWidth={1.6}
          aria-hidden="true"
        />
      )}
    </span>
  );
}
