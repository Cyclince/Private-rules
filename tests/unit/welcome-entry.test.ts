import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getApp } from '../../src/shared/apps';
import { CLIENT_IMPORTS } from '../../src/shared/client-import';
import { communityWizardReducer, createInitialCommunityWizardDraft } from '../../src/web/lib/community-wizard-draft';
import { en } from '../../src/web/i18n/en';
import { zhCNApps } from '../../src/web/i18n/zh-CN.apps';
import { Route as SubscriptionsRoute } from '../../src/web/routes/subscriptions.index';
import { Route as TemplatesNewRoute } from '../../src/web/routes/templates.new';
import {
  WELCOME_DEVICES,
  buildWelcomeEntryTarget,
  guessWelcomeDevice,
  isAppImportVerified,
  isExperimentalFullConfigApp,
  sanitizeWelcomeAppId,
  welcomeAppsForSelection,
  welcomePlatformsForDevice,
} from '../../src/web/components/apps/WelcomePage';

describe('B1 /welcome entry and device directory', () => {
  it('keeps welcome route lazy without eager apps/AppPicker imports while preserving auth and translations', async () => {
    const source = await readFile(resolve('src/web/routes/welcome.tsx'), 'utf8');
    expect(source).not.toMatch(/throw\s+redirect\s*\(\s*\{\s*to:\s*['"]\/['"]\s*\}\s*\)/);
    expect(source).toContain('requireAuthBeforeLoad');
    expect(source).toContain('loadPageTranslations');
    expect(source).toContain('lazyRouteComponent');
    expect(source).not.toMatch(/\bfrom\s+['"][^'"]*(?:shared\/apps|AppPicker|client-import)[^'"]*['"]/);

    const overviewSource = await readFile(resolve('src/web/routes/index.tsx'), 'utf8');
    expect(overviewSource).toContain('to="/welcome"');
    expect(overviewSource).toContain('dashboard-welcome-link');
  });

  it('groups catalog apps under phone, computer, and router without planned apps', () => {
    expect([...WELCOME_DEVICES]).toEqual(['phone', 'computer', 'router']);
    expect(welcomePlatformsForDevice('phone')).toEqual(['ios', 'ipados', 'android']);
    expect(welcomePlatformsForDevice('computer')).toEqual(['macos', 'windows', 'linux']);
    expect(welcomePlatformsForDevice('router')).toEqual(['openwrt']);

    const phoneIds = welcomeAppsForSelection('phone', 'all', '').map((app) => app.id);
    const computerIds = welcomeAppsForSelection('computer', 'all', '').map((app) => app.id);
    const routerApps = welcomeAppsForSelection('router', 'all', '');
    const routerIds = routerApps.map((app) => app.id);

    expect(phoneIds).toContain('quantumult-x');
    expect(phoneIds).toContain('sing-box');
    expect(computerIds).toContain('clash-verge-rev');
    expect(computerIds).toContain('sing-box');
    expect(computerIds).toContain('shellcrash');
    expect(routerIds).toEqual(['openclash', 'nikki', 'shellcrash', 'homeproxy']);

    // Planned apps stay hidden, and HomeProxy is marked as rules-only output.
    expect(phoneIds).not.toContain('hiddify');
    expect(computerIds).not.toContain('hiddify');
    expect(routerApps.find((app) => app.id === 'homeproxy')?.output).toBe('rules');
  });

  it('marks Quantumult X and Loon full config as experimental and keeps unverified imports unverified', () => {
    expect(isExperimentalFullConfigApp(getApp('quantumult-x')!)).toBe(true);
    expect(isExperimentalFullConfigApp(getApp('loon')!)).toBe(true);
    expect(isExperimentalFullConfigApp(getApp('loon-lite')!)).toBe(true);
    expect(isExperimentalFullConfigApp(getApp('clash-verge-rev')!)).toBe(false);
    expect(isExperimentalFullConfigApp(getApp('homeproxy')!)).toBe(false);

    for (const [id, meta] of Object.entries(CLIENT_IMPORTS)) {
      const app = getApp(id);
      if (!app) continue;
      expect(isAppImportVerified(app)).toBe(meta.verified);
    }
    expect(isAppImportVerified(getApp('homeproxy')!)).toBe(false);
  });

  it('only forwards getApp-verified app IDs to fixed in-app targets and validates search on destination routes', async () => {
    expect(sanitizeWelcomeAppId('quantumult-x')).toBe('quantumult-x');
    expect(sanitizeWelcomeAppId('homeproxy')).toBe('homeproxy');
    expect(sanitizeWelcomeAppId('hiddify')).toBeUndefined();
    expect(sanitizeWelcomeAppId('not-an-app')).toBeUndefined();
    expect(sanitizeWelcomeAppId('https://evil.example/redirect')).toBeUndefined();
    expect(sanitizeWelcomeAppId('//evil.example')).toBeUndefined();
    expect(sanitizeWelcomeAppId('../settings')).toBeUndefined();

    expect(buildWelcomeEntryTarget('subscriptions', 'quantumult-x')).toEqual({
      to: '/subscriptions',
      search: { app: 'quantumult-x' },
    });
    expect(buildWelcomeEntryTarget('templates', 'quantumult-x')).toEqual({
      to: '/templates/new',
      search: { app: 'quantumult-x' },
    });
    // Rules-only apps cannot jump to template creation; they stay on the publish/rules target.
    expect(buildWelcomeEntryTarget('templates', 'homeproxy')).toEqual({
      to: '/subscriptions',
      search: { app: 'homeproxy' },
    });
    expect(buildWelcomeEntryTarget('subscriptions', 'https://evil.example')).toEqual({
      to: '/subscriptions',
      search: {},
    });

    // validateSearch stays lightweight (format/length only) so shared/apps.ts stays out of the entry chunk.
    const validateSubSearch = SubscriptionsRoute.options.validateSearch!;
    expect(validateSubSearch({ app: 'quantumult-x' })).toEqual({ app: 'quantumult-x' });
    expect(validateSubSearch({ app: 'homeproxy' })).toEqual({ app: 'homeproxy' });
    expect(validateSubSearch({ app: 'https://evil.example' })).toEqual({});
    expect(validateSubSearch({ app: '../settings' })).toEqual({});
    expect(validateSubSearch({ app: 'a'.repeat(41) })).toEqual({});

    const validateTplSearch = TemplatesNewRoute.options.validateSearch!;
    expect(validateTplSearch({ app: 'quantumult-x' })).toEqual({ app: 'quantumult-x' });
    expect(validateTplSearch({ app: 'https://evil.example' })).toEqual({});
    expect(validateTplSearch({ app: 'a'.repeat(41) })).toEqual({});

    const subSource = await readFile(resolve('src/web/routes/subscriptions.index.tsx'), 'utf8');
    const tplSource = await readFile(resolve('src/web/routes/templates.new.tsx'), 'utf8');
    const subValidateBlock = subSource.slice(subSource.indexOf('validateSearch:'), subSource.indexOf('beforeLoad:'));
    const tplValidateBlock = tplSource.slice(tplSource.indexOf('validateSearch:'), tplSource.indexOf('beforeLoad:'));
    expect(subValidateBlock).not.toContain('getApp(');
    expect(tplValidateBlock).toContain('getApp(');
    expect(validateTplSearch({ app: 'homeproxy' })).toEqual({ app: 'homeproxy' });
    expect(validateTplSearch({ app: 'hiddify' })).toEqual({});
    expect(validateTplSearch({ app: 'not-an-app' })).toEqual({});

    // Selecting a community template preserves a preselected client in the fresh draft.
    const preselectedDraft = { ...createInitialCommunityWizardDraft(), selectedClients: ['quantumult-x' as const] };
    const afterSelect = communityWizardReducer(preselectedDraft, {
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
    });
    expect(afterSelect.selectedClients).toEqual(['quantumult-x']);
  });

  it('guesses initial device cleanly and keeps welcome i18n keys in zh-CN and en', () => {
    expect(guessWelcomeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('phone');
    expect(guessWelcomeDevice('Mozilla/5.0 (Linux; Android 15)')).toBe('phone');
    expect(guessWelcomeDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('computer');
    expect(guessWelcomeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('computer');

    const welcomeKeys = Object.keys(zhCNApps).filter((key) => key.startsWith('apps.welcome.'));
    expect(welcomeKeys.length).toBeGreaterThanOrEqual(23);
    for (const key of welcomeKeys) {
      expect(en[key as keyof typeof en]).toBeTruthy();
    }
  });
});
