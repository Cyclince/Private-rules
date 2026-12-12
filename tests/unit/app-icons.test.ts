import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPS } from '../../src/shared/apps';
import { appIconSources } from '../../src/web/components/apps/AppIcon';

/**
 * B4-W1b: the committed icon files are the runtime contract (design r3 §1.2).
 * The catalog must never point at a missing file, an unregistered source or an oversized bitmap,
 * because the browser would silently fall back to the letter badge and the source record would rot.
 */
const ICON_DIR = join(process.cwd(), 'public', 'app-icons');
const ORIGINAL_SVG_DIR = join(process.cwd(), 'assets', 'app-icons', 'original');
const SOURCES_FILE = join(ICON_DIR, 'SOURCES.md');
const FETCHED_ON = '2026-11-28';
const ORIGINAL_CREATED_ON = '2026-12-11';
const LIMITS: Readonly<Record<64 | 128, number>> = { 64: 6 * 1024, 128: 12 * 1024 };
const SOURCE_TYPES = ['App Store', 'official repository', 'Qure', 'lige'] as const;
const ORIGINAL_ICON_IDS = new Set(['nikki', 'shellcrash', 'homeproxy']);

const appsWithIcon = APPS.filter((app) => app.icon);
const originalApps = appsWithIcon.filter((app) => ORIGINAL_ICON_IDS.has(app.id));
const remoteApps = appsWithIcon.filter((app) => !ORIGINAL_ICON_IDS.has(app.id));
const appsWithoutIcon = APPS.filter((app) => !app.icon);

type SourceRow = { appId: string; url: string; type: string; fetched: string };
type OriginalRow = { appId: string; svgPath: string; type: string; created: string };

function parseTableRows(sectionMarkdown: string): string[][] {
  return sectionMarkdown
    .split('\n')
    .filter((line) => line.startsWith('|') && !line.startsWith('| ---') && !line.startsWith('| App '))
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

function sourceRows(): SourceRow[] {
  const markdown = readFileSync(SOURCES_FILE, 'utf8');
  const remoteSection = markdown.split('## Project-original identification icons')[0] ?? '';
  return parseTableRows(remoteSection).map((cells) => ({
    appId: /\(`([^`]+)`\)/.exec(cells[0] ?? '')?.[1] ?? '',
    url: cells[1] ?? '',
    type: cells[2] ?? '',
    fetched: cells[3] ?? '',
  }));
}

function originalSourceRows(): OriginalRow[] {
  const markdown = readFileSync(SOURCES_FILE, 'utf8');
  const afterOriginal = markdown.split('## Project-original identification icons')[1] ?? '';
  const originalSection = afterOriginal.split('## Apps that keep the letter badge')[0] ?? '';
  return parseTableRows(originalSection).map((cells) => ({
    appId: /\(`([^`]+)`\)/.exec(cells[0] ?? '')?.[1] ?? '',
    svgPath: (cells[1] ?? '').replace(/^`|`$/g, ''),
    type: cells[2] ?? '',
    created: cells[3] ?? '',
  }));
}

describe('B4-W1b app icon assets', () => {
  it('register the 128px variant for every app that has artwork', () => {
    // Guards against silent regressions in the fetch script: a large share of the catalog now has art.
    expect(appsWithIcon.length).toBeGreaterThanOrEqual(20);
    expect(originalApps.map((app) => app.id).sort()).toEqual(['homeproxy', 'nikki', 'shellcrash']);
    for (const app of appsWithIcon) {
      expect(app.icon, `${app.id} icon path`).toBe(`/app-icons/${app.id}-128.png`);
    }
    // Only Sparkle lacks both official artwork and a project-original icon, so it keeps the letter badge.
    expect(new Set(appsWithoutIcon.map((app) => app.id))).toEqual(new Set(['sparkle']));
  });

  it('have both PNG variants on disk inside the byte budget and recorded sources for remote icons', () => {
    const rows = sourceRows();
    for (const app of appsWithIcon) {
      for (const size of [64, 128] as const) {
        const file = join(ICON_DIR, `${app.id}-${size}.png`);
        const bytes = statSync(file).size;
        expect(bytes, `${app.id}-${size}.png must not be empty`).toBeGreaterThan(0);
        expect(bytes, `${app.id}-${size}.png exceeds ${LIMITS[size]} bytes`).toBeLessThanOrEqual(LIMITS[size]);
      }
    }

    for (const app of remoteApps) {
      const row = rows.find((entry) => entry.appId === app.id);
      expect(row, `${app.id} is missing from SOURCES.md`).toBeTruthy();
      expect(row?.url).toMatch(/^https:\/\//);
      expect(SOURCE_TYPES).toContain(row?.type);
      expect(row?.fetched).toBe(FETCHED_ON);
    }
  });

  it('keep safe static original SVGs on disk and record them as non-official in SOURCES.md', () => {
    const rows = originalSourceRows();
    expect(rows.length).toBe(originalApps.length);

    for (const app of originalApps) {
      const expectedRelativePath = `assets/app-icons/original/${app.id}.svg`;
      const svgFile = join(ORIGINAL_SVG_DIR, `${app.id}.svg`);
      const svg = readFileSync(svgFile, 'utf8');
      expect(svg.length, `${expectedRelativePath} must not be empty`).toBeGreaterThan(0);
      expect(svg, `${expectedRelativePath} must be an <svg> element`).toContain('<svg');
      expect(svg, `${expectedRelativePath} must use viewBox="0 0 128 128"`).toContain('viewBox="0 0 128 128"');
      expect(svg, `${expectedRelativePath} must not contain <script>`).not.toMatch(/<script\b/i);
      expect(svg, `${expectedRelativePath} must not contain href/xlink:href`).not.toMatch(/\b(?:xlink:)?href\s*=/i);
      expect(svg, `${expectedRelativePath} must not contain <foreignObject>`).not.toMatch(/<foreignObject\b/i);

      const row = rows.find((entry) => entry.appId === app.id);
      expect(row, `${app.id} is missing from original icon section in SOURCES.md`).toBeTruthy();
      expect(row?.svgPath).toBe(expectedRelativePath);
      expect(row?.type).toBe('project-original (non-official)');
      expect(row?.created).toBe(ORIGINAL_CREATED_ON);
    }
  });

  it('record the source host and only the whitelisted sources from the task card', () => {
    const rows = sourceRows();
    expect(rows.length).toBe(remoteApps.length);
    for (const row of rows) {
      const host = new URL(row.url).hostname;
      const allowed =
        host === 'itunes.apple.com' || host === 'raw.githubusercontent.com' || /^is\d?-ssl\.mzstatic\.com$/.test(host);
      expect(allowed, `${row.appId} uses an unapproved source host ${host}`).toBe(true);
      // No icon file may be fetched by a browser at runtime from a third-party site.
      expect(row.url).not.toContain('googleusercontent');
      expect(row.url).not.toContain('iconfont');
    }
  });

  it('leave no orphan or unexpected files in public/app-icons', () => {
    const paired = new Set(appsWithIcon.flatMap((app) => [`${app.id}-64.png`, `${app.id}-128.png`]));
    const unexpected = readdirSync(ICON_DIR).filter((file) => file !== 'SOURCES.md' && !paired.has(file));
    expect(unexpected).toEqual([]);
  });

  it('derives the 64/128 srcset from the registered path and degrades to a plain src', () => {
    expect(appIconSources('/app-icons/loon-128.png')).toEqual({
      src: '/app-icons/loon-128.png',
      srcSet: '/app-icons/loon-64.png 64w, /app-icons/loon-128.png 128w',
    });
    // A single-size or externally hosted path must still render instead of producing a broken srcset.
    expect(appIconSources('/app-icons/loon-64.png')).toEqual({ src: '/app-icons/loon-64.png' });
    expect(appIconSources('https://example.com/icon.png')).toEqual({ src: 'https://example.com/icon.png' });
  });
});
