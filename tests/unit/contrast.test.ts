import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  auditTokensCss,
  contrastRatio,
  contrastRatioFromCssColors,
  WCAG_AA_NORMAL_TEXT,
} from '../../scripts/check-contrast';

describe('Miku theme WCAG AA contrast audit', () => {
  it('computes known reference contrast ratios accurately', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 2);
    expect(contrastRatio('#39c5bb', '#06201e')).toBeGreaterThanOrEqual(7);
  });

  it('reads browser rgb()/rgba() colours so rendered UI states can be audited', () => {
    expect(contrastRatioFromCssColors('rgb(6, 32, 30)', 'rgb(57, 197, 187)')).toBeCloseTo(8.01, 1);
    expect(contrastRatioFromCssColors('rgba(255, 255, 255, 1)', 'rgb(19, 122, 127)')).toBeGreaterThanOrEqual(
      WCAG_AA_NORMAL_TEXT,
    );
    expect(contrastRatioFromCssColors('rgb(143, 169, 176)', 'rgb(57, 197, 187)')).toBeLessThan(WCAG_AA_NORMAL_TEXT);
    expect(contrastRatioFromCssColors('not-a-colour', 'rgb(0, 0, 0)')).toBeNull();
  });

  it('keeps the section sub-nav active colour out of the shared class string', async () => {
    const source = await readFile(resolve(process.cwd(), 'src/web/components/layout/SectionSubNav.tsx'), 'utf8');
    // The regression: base `text-text-muted` and active `text-primary-foreground` are both
    // text-colour utilities; in one class string the generated CSS order decides the winner.
    expect(source).toMatch(/inactiveProps=\{\{\s*className:\s*'[^']*text-text-muted/);
    const baseClass = /className="([^"]*motion-press[^"]*)"/.exec(source)?.[1] ?? '';
    expect(baseClass).not.toContain('text-text-muted');
    const activeClass = /(?<!in)activeProps=\{\{[\s\S]*?className:\s*'([^']+)'/.exec(source)?.[1] ?? '';
    expect(activeClass).toContain('text-primary-foreground');
  });

  it('passes WCAG AA (>= 4.5:1) for every foreground/background pair in dark and light themes', async () => {
    const css = await readFile(resolve(process.cwd(), 'src/web/theme/tokens.css'), 'utf8');
    const results = auditTokensCss(css, WCAG_AA_NORMAL_TEXT);
    expect(results.length).toBeGreaterThanOrEqual(50);

    const failures = results.filter((entry) => !entry.pass);
    expect(failures).toEqual([]);
  });
});
