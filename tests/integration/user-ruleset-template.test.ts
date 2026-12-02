import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { getBackupData, importBackupWithMetadata } from '../../src/application/backup';
import { listSnapshots } from '../../src/application/snapshots';
import { createRepositories } from '../../src/data/repositories';
import { resolveTemplateCards } from '../../src/domain/templates/model';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { addRule, createCategory } from '../../src/lib/db';
import { ensureRuntimeSecrets } from '../../src/lib/runtime-secrets';
import { createApp } from '../../src/server/app';
import { SUPPORTED_TEMPLATE_CLIENTS, type TemplateClientId } from '../../src/shared/clients';
import type { AppCard } from '../../src/shared/schemas/card';
import type { TemplateBody, TemplateRecord } from '../../src/shared/schemas/template';
import type { Env, SubscriptionCacheStore } from '../../src/types';
import { buildInsertUserRulesetOverlay } from '../../src/web/components/templates/community-routing-helpers';
import { FakeTelegramClient } from '../helpers/fake-telegram-client';

class InMemoryCacheStore implements SubscriptionCacheStore {
  readonly entries = new Map<string, { status: number; headers: Array<[string, string]>; body: string }>();

  private keyOf(request: Request | string): string {
    return typeof request === 'string' ? request : request.url;
  }

  async match(request: Request | string): Promise<Response | undefined> {
    const hit = this.entries.get(this.keyOf(request));
    if (!hit) return undefined;
    return new Response(hit.body, { status: hit.status, headers: new Headers(hit.headers) });
  }

  async put(request: Request | string, response: Response): Promise<void> {
    const body = await response.text();
    const headers: Array<[string, string]> = [];
    response.headers.forEach((value, key) => headers.push([key, value]));
    this.entries.set(this.keyOf(request), { status: response.status, headers, body });
  }

  async delete(request: Request | string): Promise<boolean> {
    return this.entries.delete(this.keyOf(request));
  }
}

function buildCommunityBaseBody(): TemplateBody {
  const embeddedCards: AppCard[] = [
    {
      id: 'tpl:proxy',
      slug: 'tpl-proxy',
      name: '节点选择',
      rawEmoji: '🚀',
      category: 'base',
      stage: 'app',
      group: {
        type: 'select',
        candidates: [
          { kind: 'slot', slotId: 'slot-main' },
          { kind: 'builtin', id: 'DIRECT' },
        ],
      },
      matchers: [],
      origin: 'user',
    },
    {
      id: 'tpl:youtube',
      slug: 'tpl-youtube',
      name: 'YouTube',
      rawEmoji: '▶️',
      category: 'streaming',
      stage: 'app',
      group: {
        type: 'select',
        candidates: [
          { kind: 'card', cardId: 'tpl:proxy' },
          { kind: 'builtin', id: 'DIRECT' },
        ],
      },
      matchers: [
        {
          kind: 'inline',
          conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'youtube.example.test' } }],
        },
      ],
      origin: 'user',
    },
    {
      id: 'tpl:direct',
      slug: 'tpl-direct',
      name: '全球直连',
      rawEmoji: '🎯',
      category: 'domestic',
      stage: 'domestic',
      group: {
        type: 'select',
        candidates: [{ kind: 'builtin', id: 'DIRECT' }],
      },
      matchers: [
        {
          kind: 'inline',
          conditions: [{ op: 'rule', rule: { type: 'DOMAIN-SUFFIX', value: 'direct.example.test' } }],
        },
      ],
      origin: 'user',
    },
  ];

  return {
    slots: [{ id: 'slot-main', name: '主力订阅', excludeInfo: true }],
    pools: [],
    complexity: 'advanced',
    cardLibrary: 'v2',
    emojiPrefix: true,
    cards: [
      { cardId: 'tpl:proxy', enabled: true },
      { cardId: 'tpl:youtube', enabled: true },
      { cardId: 'tpl:direct', enabled: true },
    ],
    embeddedCards,
    groupMode: 'select',
    final: { kind: 'card', cardId: 'tpl:proxy' },
    output: 'full',
    dns: { mode: 'fake-ip' },
    modules: [],
  };
}

describe('C3b2b user ruleset insertion: storage isolation, 7-client compilation, access control, backup/snapshot', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let cache: InMemoryCacheStore;
  let env: Env;
  let adminCookie = '';
  let privateRulesetId = '';
  const app = createApp();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-c3b2b-int-'));
    database = new SqliteDatabaseAdapter(join(directory, 'integration.db'));
    await migrateSqliteDatabase(database);
    cache = new InMemoryCacheStore();
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'admin-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'pub-secret-token',
      BASE_URL: 'https://rules.example.com',
      RUNTIME: 'cloudflare',
      SUBSCRIPTION_CACHE: cache,
      TELEGRAM_CLIENT: new FakeTelegramClient(),
      TELEGRAM: {
        enabled: false,
        botToken: '',
        webhookSecret: '',
        webhookUrl: '',
        miniAppUrl: '',
        userId: '',
        notificationChatId: '',
        updateMaxAgeSeconds: 300,
        sessionTtlSeconds: 1800,
        sessionMaxLifetimeSeconds: 604800,
        rateLimitPerMinute: 30,
        syncNotificationEnabled: false,
        production: false,
      },
    };
    await ensureRuntimeSecrets(env);

    const createdPrivate = await createCategory(env, {
      name: 'my-private-rules',
      tokenLinksEnabled: true,
      publicLinksEnabled: false,
    });
    privateRulesetId = createdPrivate.categories.find((c) => c.name === 'my-private-rules')!.id;
    await addRule(env, privateRulesetId, { value: 'private-only.example.test', type: 'DOMAIN-SUFFIX' });

    const login = await app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://rules.example.com' },
        body: JSON.stringify({ password: 'admin-password' }),
      },
      env,
    );
    expect(login.status).toBe(200);
    adminCookie = login.headers.get('set-cookie')!.split(';')[0];
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  const adminRequest = (path: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const needsCsrf = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    return app.request(
      path,
      {
        ...init,
        headers: {
          ...(needsCsrf ? { origin: 'https://rules.example.com', 'content-type': 'application/json' } : {}),
          cookie: adminCookie,
          ...(init.headers ?? {}),
        },
      },
      env,
    );
  };

  it('keeps baseBody and global app_cards untouched, compiles all 7 clients cleanly, enforces private/public access, and round-trips backup/snapshot', async () => {
    const repos = createRepositories(env.DB);
    const globalCardsBefore = await repos.cards.listAll();

    const baseBody = buildCommunityBaseBody();
    const createRes = await adminRequest('/api/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: 'C3b2b 社区模板',
        slug: 'c3b2b-community',
        baseKind: 'mihomo-yaml',
        baseBody,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      template: TemplateRecord;
      resolvedBody: TemplateBody;
    };
    const templateId = createdJson.template.id;
    const baseBodyBefore = structuredClone(createdJson.template.baseBody);

    const resolvedBefore = resolveTemplateCards(createdJson.resolvedBody, globalCardsBefore);
    const { overlay: nextOverlay } = buildInsertUserRulesetOverlay({
      latestOverlay: createdJson.template.overlay,
      latestBody: createdJson.resolvedBody,
      latestResolvedCards: resolvedBefore.cards,
      cardId: 'user-rule-private-1',
      rulesetId: privateRulesetId,
      rulesetName: 'my-private-rules',
      targetCardId: 'tpl:proxy',
      position: 'before',
      anchorCardId: 'tpl:youtube',
    });

    const patchRes = await adminRequest(`/api/templates/${templateId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        overlay: nextOverlay,
        note: '插入自建私有规则集',
      }),
    });
    expect(patchRes.status).toBe(200);
    const patchedJson = (await patchRes.json()) as {
      template: TemplateRecord;
      resolvedBody: TemplateBody;
    };

    // 1. baseBody & global app_cards remain unchanged
    expect(patchedJson.template.baseBody).toEqual(baseBodyBefore);
    const globalCardsAfter = await repos.cards.listAll();
    expect(globalCardsAfter.length).toBe(globalCardsBefore.length);
    expect(globalCardsAfter.some((c) => c.id === 'user-rule-private-1')).toBe(false);
    expect(patchedJson.resolvedBody.embeddedCards?.some((c) => c.id === 'user-rule-private-1')).toBe(true);

    // 2. Preview / compile across all 7 clients: no duplicate policy group, user rule appears before YouTube & points to Main group
    for (const client of SUPPORTED_TEMPLATE_CLIENTS as readonly TemplateClientId[]) {
      const previewRes = await adminRequest(
        `/api/templates/${templateId}/preview?client=${encodeURIComponent(client)}`,
        {
          method: 'POST',
          body: JSON.stringify({
            output: 'full',
            inlineNodes: [
              { name: 'HK-01', type: 'ss', server: '198.51.100.1', port: 443, cipher: 'aes-128-gcm', password: 'pw' },
            ],
          }),
        },
      );
      expect(previewRes.status, `preview for ${client}`).toBe(200);
      const previewJson = (await previewRes.json()) as { preview: { content: string } };
      const content = previewJson.preview.content;

      if (client === 'sing-box') {
        const parsed = JSON.parse(content) as {
          outbounds?: Array<{ tag?: string; type?: string }>;
          route?: {
            rule_set?: Array<{ tag?: string; url?: string }>;
            rules?: Array<Record<string, unknown>>;
          };
        };
        const outbounds = parsed.outbounds ?? [];
        expect(outbounds.some((o) => o.tag === 'my-private-rules')).toBe(false);
        expect(outbounds.some((o) => o.tag === '🚀 节点选择')).toBe(true);

        const ruleSets = parsed.route?.rule_set ?? [];
        const userRuleSet = ruleSets.find(
          (rs) =>
            rs.url?.includes('my-private-rules') ||
            rs.url?.includes(privateRulesetId) ||
            rs.tag?.includes('my-private-rules'),
        );
        const rules = parsed.route?.rules ?? [];
        const userRuleIdx = rules.findIndex((rule) => {
          const rsField = rule.rule_set;
          const matchesTag =
            Boolean(userRuleSet?.tag) &&
            (rsField === userRuleSet?.tag || (Array.isArray(rsField) && rsField.includes(userRuleSet?.tag)));
          return matchesTag || JSON.stringify(rule).includes('private-only.example.test');
        });
        const youtubeRuleIdx = rules.findIndex((rule) => JSON.stringify(rule).includes('youtube.example.test'));
        expect(userRuleIdx, 'user rule in sing-box route.rules').toBeGreaterThan(-1);
        expect(youtubeRuleIdx, 'youtube rule in sing-box route.rules').toBeGreaterThan(-1);
        expect(userRuleIdx, 'user rule before youtube in sing-box route.rules').toBeLessThan(youtubeRuleIdx);
        expect(rules[userRuleIdx]?.outbound).toBe('🚀 节点选择');
      } else if (client === 'mihomo' || client === 'stash') {
        const parsed = parseYaml(content) as {
          'proxy-groups'?: Array<{ name?: string }>;
          rules?: string[];
        };
        const groups = parsed['proxy-groups'] ?? [];
        expect(groups.some((g) => g.name === 'my-private-rules')).toBe(false);
        expect(groups.some((g) => g.name === '🚀 节点选择')).toBe(true);

        const rules = parsed.rules ?? [];
        const userRuleIdx = rules.findIndex(
          (line) =>
            (line.includes('my-private-rules') ||
              line.includes(privateRulesetId) ||
              line.includes('private-only.example.test')) &&
            line.endsWith(',🚀 节点选择'),
        );
        const youtubeRuleIdx = rules.findIndex((line) => line.includes('youtube.example.test'));
        expect(userRuleIdx, `user rule in ${client} rules`).toBeGreaterThan(-1);
        expect(youtubeRuleIdx, `youtube rule in ${client} rules`).toBeGreaterThan(-1);
        expect(userRuleIdx, `user rule before youtube in ${client} rules`).toBeLessThan(youtubeRuleIdx);
      } else {
        // Text-based clients (surge, loon, shadowrocket, quantumult-x).
        // Safe rules-only snippets (e.g. Loon / Quantumult X) omit [Rule]/[filter_*] headers.
        expect(content).not.toContain('my-private-rules =');
        expect(content).toContain('🚀 节点选择');

        const rawLines = content.split('\n').map((l) => l.trim());
        const ruleSectionIdx = rawLines.findIndex((l) => /^\[(Rule|filter_remote|filter_local)\]$/i.test(l));
        const candidateLines = ruleSectionIdx >= 0 ? rawLines.slice(ruleSectionIdx + 1) : rawLines;
        const ruleLines = candidateLines.filter(
          (l) => l.length > 0 && !l.startsWith('#') && !l.startsWith(';') && !l.startsWith('//') && !l.startsWith('['),
        );
        const userRuleIdx = ruleLines.findIndex(
          (l) => l.includes('private-only.example.test') || l.includes('my-private-rules'),
        );
        const youtubeRuleIdx = ruleLines.findIndex((l) => l.includes('youtube.example.test'));
        expect(userRuleIdx, `user rule emitted for ${client}`).toBeGreaterThan(-1);
        expect(youtubeRuleIdx, `youtube rule emitted for ${client}`).toBeGreaterThan(-1);
        expect(userRuleIdx, `user rule before youtube for ${client}`).toBeLessThan(youtubeRuleIdx);
        expect(ruleLines[userRuleIdx]).toContain('🚀 节点选择');
      }
    }

    // 3. Access control: private ruleset must be denied on public publication and allowed on token publication
    const pubPublicRes = await adminRequest('/api/publications', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Public Pub',
        slug: 'c3b2b-public-pub',
        templateId,
        clients: ['mihomo'],
        access: 'public',
      }),
    });
    expect(pubPublicRes.status).toBe(201);
    const pubPublicJson = (await pubPublicRes.json()) as {
      publication: { links: Array<{ client: string; url: string | null }> };
    };
    const publicLink = pubPublicJson.publication.links.find((l) => l.client === 'mihomo')?.url;
    expect(publicLink).toBeTruthy();

    const publicFetch = await app.request(new URL(publicLink!).pathname, {}, env);
    expect(publicFetch.status, await publicFetch.clone().text()).toBe(403);

    const pubTokenRes = await adminRequest('/api/publications', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Token Pub',
        slug: 'c3b2b-token-pub',
        templateId,
        clients: ['mihomo'],
        access: 'token',
      }),
    });
    expect(pubTokenRes.status).toBe(201);
    const pubTokenJson = (await pubTokenRes.json()) as {
      publication: { links: Array<{ client: string; url: string | null }> };
    };
    const tokenLink = pubTokenJson.publication.links.find((l) => l.client === 'mihomo')?.url;
    expect(tokenLink).toBeTruthy();
    expect(new URL(tokenLink!).pathname).toBe(`/t/${env.RULE_TOKEN}/c3b2b-token-pub/mihomo.yaml`);

    const tokenFetch = await app.request(new URL(tokenLink!).pathname, {}, env);
    expect(tokenFetch.status).toBe(200);
    const tokenYaml = await tokenFetch.text();
    const parsedToken = parseYaml(tokenYaml) as {
      'rule-providers'?: Record<string, { url?: string }>;
      rules?: string[];
    };
    const tokenRules = parsedToken.rules ?? [];
    expect(tokenRules.some((line) => line.endsWith(',🚀 节点选择'))).toBe(true);

    const hasInlinePrivateRule = tokenRules.some(
      (line) => line.includes('private-only.example.test') && line.endsWith(',🚀 节点选择'),
    );
    if (!hasInlinePrivateRule) {
      const providers = Object.entries(parsedToken['rule-providers'] ?? {});
      const userProvider = providers.find(
        ([key, p]) =>
          key.includes('my-private-rules') || p.url?.includes('my-private-rules') || p.url?.includes(privateRulesetId),
      );
      expect(userProvider?.[1]?.url, 'token delivery must emit a ruleset provider URL or inline rules').toBeTruthy();
      const providerUrl = new URL(userProvider![1].url!);
      expect(providerUrl.pathname).toMatch(/^\/sub\/pub-secret-token\/my-private-rules_/);
      const providerFetch = await app.request(`${providerUrl.pathname}${providerUrl.search}`, {}, env);
      expect(providerFetch.status).toBe(200);
      expect(await providerFetch.text()).toContain('private-only.example.test');
    }

    // 4. Snapshot & Backup round-trip preserve resolved embeddedCards and overlay embeddedCard payload
    const snaps = await listSnapshots(env, 'template', templateId);
    expect(snaps.length).toBeGreaterThan(0);

    const exported = await getBackupData(env, { includeSnapshots: true });
    const exportedTpl = exported.templates.find((t) => t.id === templateId)!;
    expect(exportedTpl.overlay.some((op) => op.op === 'addCard' && op.embeddedCard?.id === 'user-rule-private-1')).toBe(
      true,
    );

    const importResult = await importBackupWithMetadata(env, exported);
    expect(importResult.beforeRestoreSnapshotId).toBeTruthy();
    expect(importResult.overview).toBeDefined();
    const restoredTpl = await repos.templates.findById(templateId);
    expect(
      restoredTpl?.overlay.some((op) => op.op === 'addCard' && op.embeddedCard?.id === 'user-rule-private-1'),
    ).toBe(true);
    expect(restoredTpl?.baseBody).toEqual(baseBodyBefore);

    // 5. Modifications list & single-op undo removes both ref and embeddedCard
    const modsRes = await adminRequest(`/api/templates/${templateId}/modifications`);
    expect(modsRes.status).toBe(200);
    const modsJson = (await modsRes.json()) as {
      modifications: Array<{ opIndex: number; op: string; params: Record<string, unknown> }>;
    };
    const addMod = modsJson.modifications.find((m) => m.op === 'addCard');
    expect(addMod?.params.cardName).toBe('my-private-rules');

    const undoRes = await adminRequest(`/api/templates/${templateId}/modifications/${addMod!.opIndex}`, {
      method: 'DELETE',
    });
    expect(undoRes.status).toBe(200);
    const undoJson = (await undoRes.json()) as { resolvedBody: TemplateBody };
    expect(undoJson.resolvedBody.cards.some((c) => c.cardId === 'user-rule-private-1')).toBe(false);
    expect(undoJson.resolvedBody.embeddedCards?.some((c) => c.id === 'user-rule-private-1')).toBe(false);
  });
});
