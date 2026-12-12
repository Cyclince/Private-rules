import { useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

type NavigationMotion = 'fade' | 'forward' | 'back';

type RouterLocationLike = {
  pathname: string;
  state?: { __TSR_index?: unknown } | null;
};

/**
 * Direction rules are pure data + path matching, only needed once the user
 * navigates for the first time. Loading them beside the entry chunk keeps the
 * first-screen bundle small; until they arrive a page switch fades through.
 */
type MotionResolver = (
  previous: { pathname: string; historyIndex: number | null },
  next: { pathname: string; historyIndex: number | null },
) => NavigationMotion;
let resolveNavigationMotion: MotionResolver | null = null;
let pendingMotionLoader: Promise<MotionResolver | null> | null = null;

function loadNavigationMotion(): Promise<MotionResolver | null> {
  if (resolveNavigationMotion) return Promise.resolve(resolveNavigationMotion);
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (!pendingMotionLoader) {
    pendingMotionLoader = import('./navigation-motion')
      .then((module) => {
        resolveNavigationMotion = module.resolveNavigationMotion as MotionResolver;
        return resolveNavigationMotion;
      })
      .catch(() => {
        pendingMotionLoader = null;
        return null;
      });
  }
  return pendingMotionLoader;
}

void loadNavigationMotion();

function readHistoryIndex(state: RouterLocationLike['state']): number | null {
  const raw = state?.__TSR_index;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function toNavigationLocation(location: RouterLocationLike | undefined | null) {
  if (!location) return null;
  return { pathname: location.pathname, historyIndex: readHistoryIndex(location.state) };
}

/**
 * Router bridge for M4a page transitions.
 *
 * The router wraps navigations in `document.startViewTransition` (see
 * `defaultViewTransition` in router.ts). This hook runs on `onBeforeNavigate`,
 * which fires before the transition snapshot is taken, and:
 *   - publishes the direction on `<html data-motion-nav>` for the VT pseudo CSS,
 *   - returns the direction for the keyed page wrapper (CSS fallback),
 *   - disables View Transitions for search-only updates (tabs, filters) so those
 *     screens keep their own local motion.
 */
export function useRouteMotion(): NavigationMotion {
  const router = useRouter();
  const [motion, setMotion] = useState<NavigationMotion>('fade');

  useEffect(() => {
    let active = true;
    let latestNavSeq = 0;

    // Disable full-page View Transitions for route navigations so Chromium's
    // ::view-transition overlay never blocks rapid consecutive clicks or
    // keyboard focus; directional motion uses lightweight CSS transforms on `.motion-page`.
    router.shouldViewTransition = false;
    void loadNavigationMotion();

    const unsubscribe = router.subscribe('onBeforeNavigate', ({ fromLocation, toLocation }) => {
      const previous = toNavigationLocation(fromLocation);
      const next = toNavigationLocation(toLocation);
      if (!next) return;

      router.shouldViewTransition = false;
      const navSeq = ++latestNavSeq;

      const applyKind = (kind: NavigationMotion) => {
        if (!active || navSeq !== latestNavSeq) return;
        setMotion(kind);
        if (typeof document !== 'undefined') {
          document.documentElement.dataset.motionNav = kind;
        }
      };

      if (previous && previous.pathname === next.pathname) {
        applyKind('fade');
        return;
      }

      if (previous && resolveNavigationMotion) {
        applyKind(resolveNavigationMotion(previous, next));
        return;
      }

      applyKind('fade');
      if (previous) {
        void loadNavigationMotion().then((resolver) => {
          if (resolver) applyKind(resolver(previous, next));
        });
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [router]);

  return motion;
}
