import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PublicationWithLinks } from '../../src/server/routes/publications';
import { CLIENT_IMPORTS } from '../../src/shared/client-import';
import type { QuickCreatePublicationLink } from '../../src/application/templates/quick-create';
import { PublicationDetailPage } from '../../src/web/components/publish/PublicationDetailPage';
import { WizardDoneLinks } from '../../src/web/components/templates/WizardDoneLinks';
import { queryKeys } from '../../src/web/lib/query';
import { coreQueryKeys } from '../../src/web/lib/query-core';
import type * as I18nModule from '../../src/web/i18n';

vi.mock('../../src/web/i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof I18nModule>();
  const { zhCN } = await import('../../src/web/i18n/zh-CN');
  return { ...actual, useI18n: () => ({ locale: 'zh-CN', t: (key: keyof typeof zhCN) => zhCN[key] }) };
});
vi.mock('../../src/web/lib/toast', () => ({ useToast: () => ({ notify: vi.fn() }) }));

const url = 'https://rules.example/t/token%2Bsecret/My%20Config/mihomo.yaml?token=a%26b&other=one';
const name = '流媒体 配置';
const publication: QuickCreatePublicationLink = {
  id: 'output',
  slug: 'My Config',
  client: 'mihomo',
  clientLabel: 'Clash Verge Rev',
  fileName: 'mihomo.yaml',
  supported: true,
  access: 'token',
  experimentalFullConfig: false,
  url,
};

/**
 * The one-click import button lives on the publication detail page (using ClientImportButton)
 * alongside the wizard completion links, so the verification gate is exercised on both.
 */
function publishDetail(linkUrl: string | null = url, disabled = false): PublicationWithLinks {
  return {
    id: 'pub-1',
    slug: 'my-config',
    templateId: 'tpl',
    templateName: name,
    templateSlug: 'my-config',
    templateCurrentVersion: 1,
    effectiveVersion: 1,
    effectiveOutput: 'full',
    clients: ['mihomo'],
    access: disabled ? 'disabled' : 'token',
    experimentalFullConfig: false,
    slots: [],
    bindings: [],
    sessionSecretConfigured: true,
    links: [{ client: 'mihomo', label: 'Clash Verge Rev', fileName: 'mihomo.yaml', supported: true, url: linkUrl }],
  } as unknown as PublicationWithLinks;
}

function renderWizard(linkUrl: string | null = url) {
  return renderToStaticMarkup(
    createElement(WizardDoneLinks, {
      publications: [{ ...publication, url: linkUrl }],
      name,
      copiedKey: null,
      onCopy: vi.fn(),
      onUrlElement: vi.fn(),
    }),
  );
}
async function renderDetail(linkUrl: string | null = url, disabled = false) {
  const pub = publishDetail(linkUrl, disabled);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(coreQueryKeys.auth.me(), {
    authenticated: true,
    authType: 'session',
    passwordConfigured: true,
    ruleTokenConfigured: true,
    sessionSecretConfigured: true,
    apiKeyConfigured: false,
    d1Ready: true,
    appVersion: '1.1.0-beta.4',
  });
  queryClient.setQueryData(queryKeys.publications.detail(pub.id), {
    publication: pub,
    ruleTokenConfigured: true,
  });
  queryClient.setQueryData(['stats', 'pulls'], {
    days: [],
    daily: [],
    total: 0,
    totalNotModified: 0,
    top: [],
    lastPull: [],
  });

  const rootRoute = createRootRoute();
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/subscriptions/publications/$id',
    validateSearch: (search: Record<string, unknown>): { app?: string } =>
      typeof search.app === 'string' && search.app ? { app: search.app } : {},
    component: PublicationDetailPage,
  });
  const routeTree = rootRoute.addChildren([detailRoute]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [`/subscriptions/publications/${pub.id}?app=clash-verge-rev`] }),
  });
  await router.load();

  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client: queryClient }, createElement(RouterProvider, { router })),
  );
}

async function withVerification(verified: boolean, assertion: () => Promise<void> | void) {
  const original = CLIENT_IMPORTS.mihomo;
  CLIENT_IMPORTS.mihomo = { ...original, verified };
  try {
    await assertion();
  } finally {
    CLIENT_IMPORTS.mihomo = original;
  }
}

function importHref(html: string, testId: string) {
  const anchor = html.match(new RegExp('<a[^>]*data-testid="' + testId + '"[^>]*>'))?.[0];
  expect(anchor).toBeTruthy();
  return anchor!.match(/href="([^"]+)"/)![1].replaceAll('&amp;', '&');
}

describe('template import button verification gate in actual client rows', () => {
  it('does not render a button in either completion or publication detail when unverified', async () => {
    await withVerification(false, async () => {
      expect(renderWizard()).not.toContain('wizard-done-import-mihomo');
      expect(await renderDetail()).not.toContain('publication-import-app');
    });
  });

  it('temporarily verified metadata renders real anchors with the correct encoded URL and Chinese name in both places', async () => {
    await withVerification(true, async () => {
      for (const [html, testId] of [
        [renderWizard(), 'wizard-done-import-mihomo'],
        [await renderDetail(), 'publication-import-app'],
      ] as const) {
        const href = importHref(html, testId);
        expect(href.startsWith('clash://install-config?url=')).toBe(true);
        const parsed = new URL(href);
        expect(parsed.searchParams.get('url')).toBe(url);
        expect(parsed.searchParams.get('name')).toBe(name);
        expect(html).toContain('一键导入');
        expect(html).not.toContain('target="_blank"');
      }
    });
  });

  it('does not render import links without a usable URL or for disabled outputs', async () => {
    await withVerification(true, async () => {
      expect(renderWizard(null)).not.toContain('wizard-done-import-mihomo');
      expect(await renderDetail(null)).not.toContain('publication-import-app');
      expect(await renderDetail(null, true)).not.toContain('publication-import-app');
      expect(await renderDetail(url, true)).not.toContain('publication-import-app');
    });
  });
});
