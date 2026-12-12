/**
 * View Transitions integration helpers (M4a), entry-shell edition.
 *
 * Direction is published on `<html data-motion-nav>` by the route-motion bridge,
 * so CSS can style `::view-transition-old(root)` without relying on
 * `:active-view-transition-type()` support. Shared-element helpers live in
 * `shared-element.ts` so lazy route chunks carry them, not the entry shell.
 */

import { prefersReducedMotion } from './reduced-motion';

export function supportsViewTransitions(): boolean {
  return typeof document !== 'undefined' && typeof document.startViewTransition === 'function';
}

export { prefersReducedMotion } from './reduced-motion';

/** View Transitions are skipped entirely for users who ask for reduced motion. */
export function startThemeViewTransition(update: () => void): boolean {
  if (!supportsViewTransitions() || prefersReducedMotion()) return false;
  document.startViewTransition(update);
  return true;
}

const VT_TUNED_FLAG = Symbol.for('private-rules.vt-tuned');

type TunedStartViewTransition = Document['startViewTransition'] & {
  [VT_TUNED_FLAG]?: boolean;
};

/**
 * Wraps `document.startViewTransition` before the router mounts:
 * - idempotent so repeated calls (HMR, tests) do not double-wrap;
 * - skips an in-flight transition when a new navigation starts, so fast
 *   successive navigations are not delayed by the previous page's animation;
 * - skips immediately when `prefers-reduced-motion: reduce` is active;
 * - consumes `ready`, `finished`, and `updateCallbackDone` rejections raised
 *   for skipped transitions so they never surface as unhandled rejections.
 */
export function installViewTransitionTuning(): void {
  if (!supportsViewTransitions()) return;
  const current = document.startViewTransition as TunedStartViewTransition;
  if (current[VT_TUNED_FLAG]) return;

  type StartViewTransition = Document['startViewTransition'];
  const original = current.bind(document);
  let active: ViewTransition | null = null;

  const wrapped: TunedStartViewTransition = ((callbackOptions?: Parameters<StartViewTransition>[0]) => {
    try {
      active?.skipTransition();
    } catch {
      // Ignore browsers/mocks that throw when skipping an already-settled transition.
    }
    active = null;
    const transition = original(callbackOptions);
    active = transition;
    if (prefersReducedMotion()) {
      try {
        transition.skipTransition();
      } catch {
        // Ignore if already settled.
      }
    }
    void transition.ready?.catch(() => undefined);
    void transition.updateCallbackDone?.catch(() => undefined);
    void transition.finished
      ?.then(() => {
        if (active === transition) active = null;
      })
      .catch(() => {
        if (active === transition) active = null;
      });
    return transition;
  }) as TunedStartViewTransition;

  wrapped[VT_TUNED_FLAG] = true;
  document.startViewTransition = wrapped;
}

/** Marks the document as View-Transitions capable so CSS can pick the right page animation. */
export function markViewTransitionSupport(): void {
  if (typeof document === 'undefined') return;
  if (supportsViewTransitions()) {
    document.documentElement.classList.add('vt-ready');
  } else {
    document.documentElement.classList.remove('vt-ready');
  }
}
