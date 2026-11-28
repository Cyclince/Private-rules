import type { QueryClient } from '@tanstack/react-query';

/**
 * First-run onboarding (B4-W8, design r3 §4.3).
 *
 * The beginner/expert choice is a normal user setting. It is only *asked* when the user has
 * never made the choice (`experienceMode` absent) and has no templates yet. Existing users
 * upgrading with data in place are treated as "already chosen" (beginner density) so the
 * choice page never interrupts them.
 */
export type FirstRunState = {
  /** True only when the choice page should be shown once after login. */
  showChoice: boolean;
  templateCount: number;
  experienceMode?: 'beginner' | 'expert';
};

export function shouldShowFirstRunChoice(input: {
  experienceMode?: 'beginner' | 'expert' | null;
  templateCount: number;
}): boolean {
  const chosen = input.experienceMode === 'beginner' || input.experienceMode === 'expert';
  return !chosen && input.templateCount === 0;
}

/**
 * Loads the two facts needed by the gate. Loaded lazily so the dashboard's first-screen
 * chunk does not pull in the full query module; both queries are shared with the pages
 * that need them, so no extra request is made beyond the first visit.
 */
export async function loadFirstRunState(queryClient: QueryClient): Promise<FirstRunState> {
  const { settingsDetailQueryOptions, templatesListQueryOptions } = await import('./query');
  const templates = await queryClient.ensureQueryData(templatesListQueryOptions({ limit: 1 }));
  if (templates.total > 0) {
    return { showChoice: false, templateCount: templates.total };
  }
  const settings = await queryClient.fetchQuery(settingsDetailQueryOptions());
  const experienceMode = settings.settings.experienceMode;
  return {
    showChoice: shouldShowFirstRunChoice({ experienceMode, templateCount: templates.total }),
    templateCount: templates.total,
    ...(experienceMode ? { experienceMode } : {}),
  };
}
