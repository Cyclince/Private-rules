import { useState } from 'react';
import type { AppDefinition } from '../../../shared/apps';

export type AppIconSize = 'sm' | 'md' | 'lg';

const SIZE_CLASS: Record<AppIconSize, string> = {
  sm: 'h-8 w-8 text-xs',
  md: 'h-11 w-11 text-sm',
  lg: 'h-14 w-14 text-lg',
};

/** Rendered edge per size, used for the `sizes` hint so the browser picks 64 or 128 on its own. */
const SIZE_PX: Record<AppIconSize, number> = { sm: 32, md: 44, lg: 56 };

/**
 * Existing design-token accent pairs. Each background has a matching foreground token,
 * and both themes are audited by tests/unit/contrast.test.ts at WCAG AA (>= 4.5:1).
 */
export const APP_ICON_TONES = [
  { background: 'var(--primary)', foreground: 'var(--primary-foreground)' },
  { background: 'var(--accent)', foreground: 'var(--accent-foreground)' },
  { background: 'var(--success)', foreground: 'var(--success-foreground)' },
  { background: 'var(--warning)', foreground: 'var(--warning-foreground)' },
  { background: 'var(--danger)', foreground: 'var(--danger-foreground)' },
] as const;

/** Stable, dependency-free hash so an app always gets the same tone across sessions. */
export function appToneIndex(id: string): number {
  let hash = 0;
  for (const character of id) {
    hash = (Math.imul(hash, 31) + (character.codePointAt(0) ?? 0)) >>> 0;
  }
  return hash % APP_ICON_TONES.length;
}

export function appInitial(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toLocaleUpperCase() : '?';
}

/**
 * Catalog paths are registered at the 128px variant; the 64px sibling lives next to it.
 * Returns the plain `src` when that sibling is unknown (e.g. an externally pasted URL), so an app
 * that only has one raster still renders.
 */
export function appIconSources(icon: string): { src: string; srcSet?: string } {
  const match = /^(.*)-128\.png$/.exec(icon);
  if (!match) return { src: icon };
  return { src: icon, srcSet: `${match[1]}-64.png 64w, ${icon} 128w` };
}

type AppIconProps = {
  app: Pick<AppDefinition, 'id' | 'name'> & { icon?: string };
  size?: AppIconSize;
  className?: string;
};

/**
 * Shows the software's own artwork when we have it, otherwise the letter/Han badge (r3 §1.2).
 * The bitmap is a static file from `public/`, so it never enters the first-screen JS bundle.
 * `alt=""` is deliberate: the badge is decorative because callers always print the name next to it.
 * The tile keeps a neutral plate so artwork with a transparent (often white) background stays
 * legible on a light card; opaque app icons simply cover it.
 */
export function AppIcon({ app, size = 'md', className = '' }: AppIconProps) {
  const tone = APP_ICON_TONES[appToneIndex(app.id)];
  // A broken file (missing, offline host) falls back to the badge instead of a broken-image glyph.
  const [brokenIcon, setBrokenIcon] = useState<string | null>(null);
  const icon = app.icon && app.icon !== brokenIcon ? app.icon : '';
  const edge = SIZE_PX[size];
  const sources = icon ? appIconSources(icon) : null;
  return (
    <span
      data-testid={`app-icon-${app.id}`}
      data-tone={appToneIndex(app.id)}
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-md)] border border-border bg-surface-muted/60 ${SIZE_CLASS[size]} ${className}`}
      style={sources ? undefined : { backgroundColor: tone.background, color: tone.foreground }}
    >
      {sources ? (
        <img
          src={sources.src}
          srcSet={sources.srcSet}
          sizes={`${edge}px`}
          width={edge}
          height={edge}
          alt=""
          loading="lazy"
          decoding="async"
          data-testid={`app-icon-img-${app.id}`}
          onError={() => setBrokenIcon(icon)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span aria-hidden="true" data-testid={`app-icon-fallback-${app.id}`} className="font-semibold leading-none">
          {appInitial(app.name)}
        </span>
      )}
    </span>
  );
}
