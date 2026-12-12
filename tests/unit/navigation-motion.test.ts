import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detailParentPath,
  isDetailPath,
  isSectionPath,
  normalizePathname,
  pathDepth,
  readHistoryIndex,
  resolveNavigationMotion,
  type NavigationLocation,
} from '../../src/web/lib/navigation-motion';
import { installViewTransitionTuning } from '../../src/web/lib/motion';
import { staggerStyle } from '../../src/web/lib/shared-element';

const at = (pathname: string, historyIndex: number | null = null): NavigationLocation => ({ pathname, historyIndex });

describe('M4a direction-aware navigation motion', () => {
  it('normalizes the admin basepath, trailing slashes and empty paths', () => {
    expect(normalizePathname('/admin')).toBe('/');
    expect(normalizePathname('/admin/')).toBe('/');
    expect(normalizePathname('/admin/rules/')).toBe('/rules');
    expect(normalizePathname('/rules/abc')).toBe('/rules/abc');
    expect(pathDepth('/')).toBe(0);
    expect(pathDepth('/rules')).toBe(1);
    expect(pathDepth('/rules/abc')).toBe(2);
  });

  it('classifies section and detail paths', () => {
    for (const path of ['/', '/admin/', '/rules', '/subscriptions', '/templates', '/settings']) {
      expect(isSectionPath(path)).toBe(true);
    }
    expect(isSectionPath('/rules/abc')).toBe(false);

    expect(isDetailPath('/rules/abc')).toBe(true);
    expect(isDetailPath('/admin/subscriptions/xyz')).toBe(true);
    expect(isDetailPath('/admin/subscriptions/publications/pub-1')).toBe(true);
    expect(isDetailPath('/templates/tpl-1')).toBe(true);
    expect(isDetailPath('/templates/new')).toBe(false);
    expect(isDetailPath('/templates/groups')).toBe(false);
    expect(isDetailPath('/templates/scenes')).toBe(false);
    expect(isDetailPath('/templates/modules')).toBe(false);
    expect(isDetailPath('/templates/pro')).toBe(false);
    expect(isDetailPath('/templates/pools')).toBe(false);
    expect(isDetailPath('/templates')).toBe(false);

    expect(detailParentPath('/rules/rule-1')).toBe('/rules');
    expect(detailParentPath('/admin/subscriptions/rule-1')).toBe('/subscriptions');
    expect(detailParentPath('/admin/subscriptions/publications/pub-1')).toBe('/subscriptions');
    expect(detailParentPath('/templates/tpl-1')).toBe('/templates');
    expect(detailParentPath('/templates/new')).toBeNull();
    expect(detailParentPath('/templates/modules')).toBeNull();
    expect(detailParentPath('/settings')).toBeNull();
  });

  it('fades when there is no previous page, the path is unchanged, or sections switch', () => {
    expect(resolveNavigationMotion(null, at('/rules'))).toBe('fade');
    expect(resolveNavigationMotion(at('/rules'), at('/rules'))).toBe('fade');
    // Overview and sidebar/bottom-nav switches are same-level pages.
    expect(resolveNavigationMotion(at('/', 1), at('/rules', 2))).toBe('fade');
    expect(resolveNavigationMotion(at('/rules', 2), at('/subscriptions', 3))).toBe('fade');
    expect(resolveNavigationMotion(at('/templates', 3), at('/settings', 4))).toBe('fade');
    expect(resolveNavigationMotion(at('/settings', 4), at('/', 5))).toBe('fade');
  });

  it('slides forward into rule, subscription and template detail pages', () => {
    expect(resolveNavigationMotion(at('/rules', 2), at('/rules/rule-1', 3))).toBe('forward');
    expect(resolveNavigationMotion(at('/subscriptions', 2), at('/subscriptions/rule-1', 3))).toBe('forward');
    expect(resolveNavigationMotion(at('/subscriptions', 2), at('/subscriptions/publications/pub-1', 3))).toBe(
      'forward',
    );
    expect(resolveNavigationMotion(at('/subscriptions/publications/pub-1', 3), at('/subscriptions', 4))).toBe('back');
    expect(resolveNavigationMotion(at('/templates', 2), at('/templates/tpl-1', 3))).toBe('forward');
    expect(resolveNavigationMotion(at('/', 1), at('/rules/rule-1', 2))).toBe('forward');
  });

  it('reverses when returning from a detail page, including pushed back links', () => {
    expect(resolveNavigationMotion(at('/rules/rule-1', 3), at('/rules', 4))).toBe('back');
    expect(resolveNavigationMotion(at('/subscriptions/rule-1', 3), at('/subscriptions', 2))).toBe('back');
    expect(resolveNavigationMotion(at('/templates/tpl-1', 3), at('/templates', 4))).toBe('back');
    // Switching from a detail to an unrelated section is a lateral fade, not a return.
    expect(resolveNavigationMotion(at('/rules/rule-1', 3), at('/settings', 4))).toBe('fade');
    expect(resolveNavigationMotion(at('/rules/rule-1', 3), at('/', 4))).toBe('fade');
    expect(resolveNavigationMotion(at('/subscriptions/rule-1', 3), at('/settings', 4))).toBe('fade');
  });

  it('uses the history index to reverse browser back even between sub pages', () => {
    expect(resolveNavigationMotion(at('/rules/rule-1', 5), at('/rules/rule-2', 4))).toBe('back');
    expect(resolveNavigationMotion(at('/settings', 5), at('/rules', 4))).toBe('back');
    expect(resolveNavigationMotion(at('/rules/rule-2', 4), at('/rules/rule-1', 5))).toBe('fade');
  });

  it('falls back to depth for sub pages such as the template wizard and groups', () => {
    expect(resolveNavigationMotion(at('/templates', 2), at('/templates/new', 3))).toBe('forward');
    expect(resolveNavigationMotion(at('/templates/new', 3), at('/templates', 4))).toBe('back');
    expect(resolveNavigationMotion(at('/templates/groups', 3), at('/templates', 4))).toBe('back');
    expect(resolveNavigationMotion(at('/rules/rule-1', 3), at('/subscriptions/rule-1', 4))).toBe('fade');
  });

  it('reads the TanStack history index defensively', () => {
    expect(readHistoryIndex({ __TSR_index: 7 })).toBe(7);
    expect(readHistoryIndex({ __TSR_index: '7' })).toBeNull();
    expect(readHistoryIndex({})).toBeNull();
    expect(readHistoryIndex(null)).toBeNull();
    expect(readHistoryIndex(undefined)).toBeNull();
  });

  it('caps staggerStyle index so long list tails are never delayed unboundedly', () => {
    expect((staggerStyle(-3) as Record<string, string>)['--stagger-index']).toBe('0');
    expect((staggerStyle(Number.NaN) as Record<string, string>)['--stagger-index']).toBe('0');
    expect((staggerStyle(2.9) as Record<string, string>)['--stagger-index']).toBe('2');
    expect((staggerStyle(5) as Record<string, string>)['--stagger-index']).toBe('5');
    expect((staggerStyle(40) as Record<string, string>)['--stagger-index']).toBe('5');
  });
});

describe('ViewTransition tuning lifecycle', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  afterEach(() => {
    Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true, writable: true });
  });

  it('is idempotent, skips in-flight transitions, and consumes rejected promises', async () => {
    const created: Array<{
      skipTransition: ReturnType<typeof vi.fn>;
      ready: Promise<void>;
      finished: Promise<void>;
      updateCallbackDone: Promise<void>;
    }> = [];

    const startMock = vi.fn(() => {
      const vt = {
        skipTransition: vi.fn(),
        ready: Promise.reject(new Error('AbortError')),
        finished: Promise.reject(new Error('AbortError')),
        updateCallbackDone: Promise.reject(new Error('AbortError')),
      };
      created.push(vt);
      return vt;
    });

    const docStub = { startViewTransition: startMock } as unknown as Document;
    Object.defineProperty(globalThis, 'document', { value: docStub, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'window', {
      value: { matchMedia: () => ({ matches: false }) },
      configurable: true,
      writable: true,
    });

    installViewTransitionTuning();
    const wrappedOnce = docStub.startViewTransition;
    installViewTransitionTuning();
    expect(docStub.startViewTransition).toBe(wrappedOnce);

    docStub.startViewTransition(() => undefined);
    docStub.startViewTransition(() => undefined);

    expect(startMock).toHaveBeenCalledTimes(2);
    expect(created[0].skipTransition).toHaveBeenCalledTimes(1);
    expect(created[1].skipTransition).not.toHaveBeenCalled();

    // Flush microtasks so any unhandled rejection would surface in Vitest.
    await Promise.resolve();
    await Promise.resolve();
  });

  it('immediately skips transitions when prefers-reduced-motion is active', () => {
    const skipTransition = vi.fn();
    const docStub = {
      startViewTransition: vi.fn(() => ({
        skipTransition,
        ready: Promise.resolve(),
        finished: Promise.resolve(),
        updateCallbackDone: Promise.resolve(),
      })),
    } as unknown as Document;

    Object.defineProperty(globalThis, 'document', { value: docStub, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'window', {
      value: { matchMedia: () => ({ matches: true }) },
      configurable: true,
      writable: true,
    });

    installViewTransitionTuning();
    docStub.startViewTransition(() => undefined);
    expect(skipTransition).toHaveBeenCalledTimes(1);
  });
});
