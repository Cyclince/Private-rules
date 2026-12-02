import { describe, expect, it } from 'vitest';
import { shouldShowFirstRunChoice } from '../../src/web/lib/first-run';

describe('B4-W8 first-run choice gate', () => {
  it('asks only when the user never chose and has no templates', () => {
    expect(shouldShowFirstRunChoice({ templateCount: 0 })).toBe(true);
    expect(shouldShowFirstRunChoice({ templateCount: 0, experienceMode: null })).toBe(true);
    expect(shouldShowFirstRunChoice({ templateCount: 0, experienceMode: undefined })).toBe(true);
  });

  it('never asks once the choice was saved, even without templates', () => {
    expect(shouldShowFirstRunChoice({ templateCount: 0, experienceMode: 'beginner' })).toBe(false);
    expect(shouldShowFirstRunChoice({ templateCount: 0, experienceMode: 'expert' })).toBe(false);
  });

  it('never asks existing users who already have templates (upgrade path)', () => {
    expect(shouldShowFirstRunChoice({ templateCount: 1 })).toBe(false);
    expect(shouldShowFirstRunChoice({ templateCount: 12, experienceMode: 'expert' })).toBe(false);
  });

  it('preserves legacy experienceMode values without breaking compatibility', () => {
    expect(shouldShowFirstRunChoice({ templateCount: 5, experienceMode: 'beginner' })).toBe(false);
    expect(shouldShowFirstRunChoice({ templateCount: 0, experienceMode: 'beginner' })).toBe(false);
  });
});
