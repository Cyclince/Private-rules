import type { CSSProperties, SyntheticEvent } from 'react';
import { prefersReducedMotion, supportsViewTransitions } from './motion';

/**
 * Shared-element + list entrance helpers (M4a). Kept out of `motion.ts` because
 * they are only used by lazy route chunks and must not weigh down the entry shell.
 */

export const SHARED_ELEMENT_NAMES = {
  rulesIcon: 'shared-rules-icon',
  rulesTitle: 'shared-rules-title',
  subscriptionIcon: 'shared-subscription-icon',
  subscriptionTitle: 'shared-subscription-title',
  templatesIcon: 'shared-templates-icon',
  templatesTitle: 'shared-templates-title',
} as const;

/** Inline style helper: only names elements when the API exists (keeps the fallback DOM clean). */
export function sharedElementStyle(name: string): { viewTransitionName: string } | undefined {
  return supportsViewTransitions() ? { viewTransitionName: name } : undefined;
}

type PrimedElement = { element: HTMLElement; previous: string };
let activePrimed: PrimedElement[] = [];
let activePrimedTimer: number | null = null;

function clearActivePrimed(): void {
  if (activePrimedTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(activePrimedTimer);
    activePrimedTimer = null;
  }
  for (const { element, previous } of activePrimed) {
    if (previous) element.style.setProperty('view-transition-name', previous);
    else element.style.removeProperty('view-transition-name');
  }
  activePrimed = [];
}

/**
 * Assigns `view-transition-name` to the list card icon/title that was just
 * activated so it morphs into the detail header. Names stay unique because only
 * the clicked card is primed, any prior primed card is cleared immediately,
 * and the inline style is cleared right after the transition window.
 */
export function primeSharedElements(
  event: Pick<SyntheticEvent, 'currentTarget'>,
  names: { icon?: string; title?: string },
): void {
  if (!supportsViewTransitions() || prefersReducedMotion()) return;
  const root = event.currentTarget as HTMLElement | null;
  if (!root?.querySelectorAll) return;

  clearActivePrimed();

  const primed: PrimedElement[] = [];
  const pairs: ReadonlyArray<[string, string | undefined]> = [
    ['[data-shared-icon]', names.icon],
    ['[data-shared-title]', names.title],
  ];
  for (const [selector, name] of pairs) {
    if (!name) continue;
    const element = root.querySelector<HTMLElement>(selector);
    if (!element) continue;
    primed.push({ element, previous: element.style.getPropertyValue('view-transition-name') });
    element.style.setProperty('view-transition-name', name);
  }
  if (primed.length === 0) return;

  activePrimed = primed;
  activePrimedTimer = window.setTimeout(() => {
    clearActivePrimed();
  }, 240);
}

const MAX_STAGGER_INDEX = 5;

/** Adds the `--stagger-index` custom property used by the list entrance animation (capped). */
export function staggerStyle(index: number): CSSProperties {
  const safeIndex = Number.isFinite(index) ? Math.min(Math.max(Math.trunc(index), 0), MAX_STAGGER_INDEX) : 0;
  return { '--stagger-index': String(safeIndex) } as unknown as CSSProperties;
}
