import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRepositories, serializeCardBody } from '../../src/data/repositories';
import { importMihomoYaml } from '../../src/domain/templates';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { createApp } from '../../src/server/app';
import { TEMPLATE_CLIENTS } from '../../src/shared/clients';
import type { Env } from '../../src/types';

/**
 * PI-C2b4a-W real-subscription wiring regression.
 *
 * The body is produced by the real importer (`importMihomoYaml`) and served through the real
 * publication HTTP route on a real SQLite database, so the only seam is the outbound fetch that
 * materialises the GeoSite inline body (`HOSTED_REMOTE_RULESET_OPTIONS`).
 *
 * It pins the two things the helper-level tests could not see:
 * 1. A fresh mihomo import (cards without `tier`/`parent`, i.e. the legacy order model) still gets
 *    the prepared GeoSite body *consumed* by the Loon / Quantumult X emitters, positioned before the
 *    following card's `DOMAIN` rule.
 * 2. The upstream body is fetched exactly once and then reused from the source cache by the second
 *    client, instead of being re-fetched (or silently dropped) per compile.
 */

type TestEnv = Env & {
  HOSTED_REMOTE_RULESET_OPTIONS: {
    readonly now: number;
    fetchImpl: typeof fetch;
    resolveDns: (hostname: string) => Promise<string[]>;
  };
};

const MIHOMO_YAML = [
  'mixed-port: 7890',
  'proxies: []',
  'proxy-groups:',
  '  - name: Main',
  '    type: select',
  '    proxies:',
  '      - DIRECT',
  '  - name: Other',
  '    type: select',
  '    proxies:',
  '      - DIRECT',
  'rules:',
  '  - GEOSITE,openai,Main',
  '  - DOMAIN,later.example,Other',
  '  - MATCH,DIRECT',
  '',
].join('\n');

const GEOSITE_BODY = ['geo.example', '+.geo.example', ''].join('\n');

describe('PI-C2b4a-W prepared GeoSite body reaches Loon / Quantumult X subscriptions', () => {
  const app = createApp();
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: TestEnv;
  let clock = 0;
  let fetchCalls = 0;
  let fetchedUrls: string[] = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-wiring-'));
    database = new SqliteDatabaseAdapter(join(directory, 'wiring.db'));
    await migrateSqliteDatabase(database);
    clock = Date.parse('2025-01-01T00:00:00.000Z');
    fetchCalls = 0;
    fetchedUrls = [];

    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'test-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'wiring-token',
      BASE_URL: 'https://rules.example.com',
      RUNTIME: 'cloudflare',
      HOSTED_REMOTE_RULESET_OPTIONS: {
        get now() {
          return clock;
        },
        fetchImpl: async (input) => {
          fetchCalls += 1;
          fetchedUrls.push(String(input));
          return new Response(GEOSITE_BODY, { status: 200, headers: { etag: '"geosite-openai-1"' } });
        },
        resolveDns: async () => ['93.184.216.34'],
      },
    };

    await seed();
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  /**
   * Seeds exactly what the product does for a fresh import: every card body comes from the importer
   * (no hand-written `tier`/`parent`, which keeps the legacy order model in play) and the template
   * base body is the importer's `body`.
   */
  async function seed(): Promise<void> {
    const repos = createRepositories(env.DB);
    const timestamp = new Date(clock).toISOString();
    const imported = importMihomoYaml(MIHOMO_YAML);

    expect(imported.body.cards.length).toBeGreaterThan(0);
    for (const card of imported.cards) {
      await repos.cards.create({
        id: card.id,
        slug: card.slug,
        name: card.name,
        category: card.category,
        ...(card.icon ? { icon: card.icon } : {}),
        body: serializeCardBody(card),
        origin: 'user',
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }

    await repos.templates.create({
      id: 'tpl-wiring',
      slug: 'tpl-wiring',
      name: 'Wiring',
      description: '',
      baseKind: 'mihomo-yaml',
      baseSourceUrl: null,
      baseBody: JSON.stringify(imported.body),
      overlay: '[]',
      currentVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    await repos.publications.create({
      id: 'pub-wiring',
      slug: 'wiring',
      templateId: 'tpl-wiring',
      clients: JSON.stringify(['loon', 'quantumult-x']),
      access: 'public',
      output: 'full',
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  }

  const fetchPublication = async (fileName: string): Promise<Response> => app.request('/p/wiring/' + fileName, {}, env);

  it('inlines the prepared body for Loon ahead of the following card DOMAIN rule', async () => {
    const response = await fetchPublication(TEMPLATE_CLIENTS.loon.fileName);
    expect(response.status).toBe(200);

    const body = await response.text();
    const geoIdx = body.indexOf('geo.example');
    const laterIdx = body.indexOf('later.example');

    // The prepared body must be consumed, not replaced by a placeholder comment.
    expect(geoIdx).toBeGreaterThan(-1);
    expect(laterIdx).toBeGreaterThan(-1);
    expect(geoIdx).toBeLessThan(laterIdx);
    // A consumed body writes the inline header; an unconsumed one writes the placeholder comment
    // `# <prefix> geosite-openai (<url>) -> Main` instead.
    expect(body).toContain('# Inlined for priority: geosite-openai -> Main');
    expect(body).not.toContain('geosite-openai (');

    // The GeoSite body was materialised through the real source-cache path, once.
    expect(fetchCalls).toBe(1);
    expect(fetchedUrls.some((url) => url.includes('/geosite/openai.list'))).toBe(true);
  });

  it('keeps the same order for Quantumult X and reuses the cached body instead of re-fetching', async () => {
    const loon = await fetchPublication(TEMPLATE_CLIENTS.loon.fileName);
    expect(loon.status).toBe(200);
    await loon.text();
    expect(fetchCalls).toBe(1);

    const response = await fetchPublication(TEMPLATE_CLIENTS['quantumult-x'].fileName);
    expect(response.status).toBe(200);

    const body = await response.text();
    const geoIdx = body.indexOf('geo.example');
    const laterIdx = body.indexOf('later.example');

    expect(geoIdx).toBeGreaterThan(-1);
    expect(laterIdx).toBeGreaterThan(-1);
    expect(geoIdx).toBeLessThan(laterIdx);
    expect(body).toContain('# Inlined for priority: geosite-openai -> Main');

    // Second client: the 12h source cache serves the body, no second outbound request.
    expect(fetchCalls).toBe(1);
  });
});

/**
 * PI-C2b4a-S same-card regression.
 *
 * The block above covers the *priority* inline path: a second card follows, so the planner flags the
 * GeoSite binding `inlinedForPriority`. A single imported card that lists `GEOSITE,openai,Main` and then
 * `DOMAIN,later.example,Main` never becomes a priority binding — the legacy local-first order model
 * keeps `provider.inlineForPriority === false` — so the emitters used to write only the remote-URL
 * comment and drop the body that the prep layer had already materialised.
 *
 * This block pins same-card consumption end to end: the importer's own body is seeded (no hand-written
 * `tier`/`parent`), the real publication route serves Loon and Quantumult X, and the real, non-comment
 * domain rules keep the GeoSite rules ahead of the same card's later `DOMAIN` rule.
 */
const SAME_CARD_MIHOMO_YAML = [
  'mixed-port: 7890',
  'proxies: []',
  'proxy-groups:',
  '  - name: Main',
  '    type: select',
  '    proxies:',
  '      - DIRECT',
  'rules:',
  '  - GEOSITE,openai,Main',
  '  - DOMAIN,later.example,Main',
  '  - MATCH,DIRECT',
  '',
].join('\n');

/** Rule lines of a compiled config: no comments, no `[Section]` headers, trimmed. */
const ruleLinesOnly = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith('['));

describe('PI-C2b4a-S same-card GeoSite body is consumed at its matcher position', () => {
  const app = createApp();
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: TestEnv;
  let clock = 0;
  let fetchCalls = 0;
  let fetchedUrls: string[] = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-same-card-'));
    database = new SqliteDatabaseAdapter(join(directory, 'same-card.db'));
    await migrateSqliteDatabase(database);
    clock = Date.parse('2025-01-01T00:00:00.000Z');
    fetchCalls = 0;
    fetchedUrls = [];

    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'test-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'same-card-token',
      BASE_URL: 'https://rules.example.com',
      RUNTIME: 'cloudflare',
      HOSTED_REMOTE_RULESET_OPTIONS: {
        get now() {
          return clock;
        },
        fetchImpl: async (input) => {
          fetchCalls += 1;
          fetchedUrls.push(String(input));
          return new Response(GEOSITE_BODY, { status: 200, headers: { etag: '"geosite-openai-same-card-1"' } });
        },
        resolveDns: async () => ['93.184.216.34'],
      },
    };

    await seed();
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  /** Seeds one imported card whose GeoSite matcher is followed by a DOMAIN matcher in the same card. */
  async function seed(): Promise<void> {
    const repos = createRepositories(env.DB);
    const timestamp = new Date(clock).toISOString();
    const imported = importMihomoYaml(SAME_CARD_MIHOMO_YAML);

    // Same-card premise: the only imported card owns both the GeoSite matcher and the later DOMAIN.
    expect(imported.body.cards.length).toBeGreaterThan(0);
    for (const card of imported.cards) {
      await repos.cards.create({
        id: card.id,
        slug: card.slug,
        name: card.name,
        category: card.category,
        ...(card.icon ? { icon: card.icon } : {}),
        body: serializeCardBody(card),
        origin: 'user',
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }

    await repos.templates.create({
      id: 'tpl-same-card',
      slug: 'tpl-same-card',
      name: 'SameCard',
      description: '',
      baseKind: 'mihomo-yaml',
      baseSourceUrl: null,
      baseBody: JSON.stringify(imported.body),
      overlay: '[]',
      currentVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    await repos.publications.create({
      id: 'pub-same-card',
      slug: 'same-card',
      templateId: 'tpl-same-card',
      clients: JSON.stringify(['loon', 'quantumult-x']),
      access: 'public',
      output: 'full',
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  }

  const fetchPublication = async (fileName: string): Promise<Response> =>
    app.request('/p/same-card/' + fileName, {}, env);

  it('consumes the prepared body for Loon before the same-card later DOMAIN rule', async () => {
    const response = await fetchPublication(TEMPLATE_CLIENTS.loon.fileName);
    expect(response.status).toBe(200);

    const body = await response.text();
    const rules = ruleLinesOnly(body);

    const geoIdx = rules.findIndex((line) => /^DOMAIN(-SUFFIX)?,geo\.example,Main$/.test(line));
    const laterIdx = rules.findIndex((line) => /^DOMAIN,later\.example,Main$/.test(line));

    // Real domain rules on both sides: the GeoSite body is consumed, not reduced to a comment.
    expect(geoIdx).toBeGreaterThan(-1);
    expect(laterIdx).toBeGreaterThan(-1);
    expect(geoIdx).toBeLessThan(laterIdx);

    // A consumed body writes the inline header; an unconsumed one writes
    // `# [Inlined Remote Rule Required] geosite-openai (<url>) -> Main` instead.
    expect(body).toContain('# Inlined for priority: geosite-openai -> Main');
    expect(body).not.toMatch(/geosite-openai \(/);

    // The body was materialised through the real source-cache path, once, from the GeoSite endpoint.
    expect(fetchCalls).toBe(1);
    expect(fetchedUrls.some((url) => url.includes('/geosite/openai.list'))).toBe(true);
  });

  it('keeps the same-card order for Quantumult X and reuses the cached body', async () => {
    const loon = await fetchPublication(TEMPLATE_CLIENTS.loon.fileName);
    expect(loon.status).toBe(200);
    await loon.text();
    expect(fetchCalls).toBe(1);

    const response = await fetchPublication(TEMPLATE_CLIENTS['quantumult-x'].fileName);
    expect(response.status).toBe(200);

    const body = await response.text();
    const rules = ruleLinesOnly(body);

    const geoIdx = rules.findIndex((line) => /^host(-suffix)?, geo\.example, Main$/.test(line));
    const laterIdx = rules.findIndex((line) => /^host, later\.example, Main$/.test(line));

    expect(geoIdx).toBeGreaterThan(-1);
    expect(laterIdx).toBeGreaterThan(-1);
    expect(geoIdx).toBeLessThan(laterIdx);

    expect(body).toContain('# Inlined for priority: geosite-openai -> Main');
    expect(body).not.toMatch(/geosite-openai \(/);

    // Both clients share one cache entry: no second outbound request for the same GeoSite body.
    expect(fetchCalls).toBe(1);
    expect(fetchedUrls.some((url) => url.includes('/geosite/openai.list'))).toBe(true);
  });
});

/**
 * PI-C2b4a-E authoritative-empty regression.
 *
 * A GeoSite whose local body is *authoritatively* empty — the operator disabled the source, disabled
 * every `Geo domain` rule of it, or a finished sync stored a zero-rule body — must stay empty. Before
 * the fix the context treated the empty local body as "never cached", remembered the name as
 * `localEmptyGeositeNames`, and the inline prep silently materialised the public MetaCubeX body, which
 * re-enabled exactly the rules the operator had dropped (and, in the experimental full config, kept a
 * remote entry pointing at the hosted GeoSite file for the client to pull later).
 *
 * The block runs through the real publication route on a real SQLite database and the real
 * `HOSTED_REMOTE_RULESET_OPTIONS` fetch seam, so "zero fetch" means no outbound request was attempted
 * at all — not that a helper returned early.
 */
const emptyGeositeYaml = (geoName: string): string =>
  [
    'mixed-port: 7890',
    'proxies: []',
    'proxy-groups:',
    '  - name: Main',
    '    type: select',
    '    proxies:',
    '      - DIRECT',
    'rules:',
    `  - GEOSITE,${geoName},Main`,
    '  - DOMAIN,later.example,Main',
    '  - MATCH,DIRECT',
    '',
  ].join('\n');

type GeoScenarioSeed = {
  /** Publication slug served by `/p/<slug>/<file>`. */
  slug: string;
  /** GeoSite name referenced by the imported card. */
  geoName: string;
  /** Local category holding the GeoSite source; `enabled: 0` disables the whole ruleset. */
  category?: { enabled: number; publicLinksEnabled: number; tokenLinksEnabled: number };
  /** GeoSite source row; `enabled: 0` is the operator switch, `lastStatus` is the sync verdict. */
  source: { enabled: number; lastStatus: 'success' | 'error' | 'pending'; lastCount?: number };
  /** Rule rows stored for the source; `enabled: false` is a rule the operator disabled by hand. */
  rules?: { value: string; enabled: boolean }[];
};

describe('PI-C2b4a-E locally authoritative empty GeoSite is never resurrected from upstream', () => {
  const app = createApp();
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: TestEnv;
  let clock = 0;
  let fetchCalls = 0;
  let fetchedUrls: string[] = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-authoritative-empty-'));
    database = new SqliteDatabaseAdapter(join(directory, 'authoritative-empty.db'));
    await migrateSqliteDatabase(database);
    clock = Date.parse('2025-01-01T00:00:00.000Z');
    fetchCalls = 0;
    fetchedUrls = [];

    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>') },
      ADMIN_PASSWORD: 'test-password',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'authoritative-empty-token',
      BASE_URL: 'https://rules.example.com',
      RUNTIME: 'cloudflare',
      HOSTED_REMOTE_RULESET_OPTIONS: {
        get now() {
          return clock;
        },
        fetchImpl: async (input) => {
          fetchCalls += 1;
          fetchedUrls.push(String(input));
          return new Response(GEOSITE_BODY, { status: 200, headers: { etag: '"geosite-openai-empty-1"' } });
        },
        resolveDns: async () => ['93.184.216.34'],
      },
    };
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  /**
   * Seeds what the product really stores: the importer's own card body (legacy order model, no
   * hand-written `tier`/`parent`), an experimental full publication so `[Remote Rule]` /
   * `filter_remote` entries are real output lines, and the local GeoSite library state under test.
   */
  async function seedScenario(scenario: GeoScenarioSeed): Promise<void> {
    const repos = createRepositories(env.DB);
    const timestamp = new Date(clock).toISOString();
    const imported = importMihomoYaml(emptyGeositeYaml(scenario.geoName));

    expect(imported.body.cards.length).toBeGreaterThan(0);
    for (const card of imported.cards) {
      await repos.cards.create({
        id: card.id,
        slug: card.slug,
        name: card.name,
        category: card.category,
        ...(card.icon ? { icon: card.icon } : {}),
        body: serializeCardBody(card),
        origin: 'user',
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    }

    await repos.templates.create({
      id: `tpl-${scenario.slug}`,
      slug: `tpl-${scenario.slug}`,
      name: scenario.slug,
      description: '',
      baseKind: 'mihomo-yaml',
      baseSourceUrl: null,
      baseBody: JSON.stringify(imported.body),
      overlay: '[]',
      currentVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    // Rules-only (safe default) publication: this is where a hosted GeoSite provider turns into a
    // real `# [Remote Rule] …` / `filter_remote` reference that the client would pull later, so it
    // is the mode in which an upstream resurrection would actually reach the user.
    await repos.publications.create({
      id: `pub-${scenario.slug}`,
      slug: scenario.slug,
      templateId: `tpl-${scenario.slug}`,
      clients: JSON.stringify(['loon', 'quantumult-x']),
      access: 'public',
      output: 'full',
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    // Local GeoSite library: a category + a `sourceType: 'geosite'` source carrying the name.
    const category = scenario.category ?? { enabled: 1, publicLinksEnabled: 1, tokenLinksEnabled: 0 };
    const categoryId = `cat-${scenario.slug}`;
    await repos.rulesets.create({
      id: categoryId,
      name: `GeoSite ${scenario.geoName}`,
      slug: `geosite-${scenario.slug}`,
      sortOrder: 0,
      enabled: category.enabled,
      publicLinksEnabled: category.publicLinksEnabled,
      tokenLinksEnabled: category.tokenLinksEnabled,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    const sourceId = `src-${scenario.slug}`;
    await repos.sources.create({
      id: sourceId,
      categoryId,
      name: `GeoSite ${scenario.geoName}`,
      url: `https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/${scenario.geoName}`,
      enabled: scenario.source.enabled,
      lastSyncedAt: scenario.source.lastStatus === 'pending' ? null : timestamp,
      lastSuccessAt: scenario.source.lastStatus === 'success' ? timestamp : null,
      lastStatus: scenario.source.lastStatus,
      lastCount: scenario.source.lastCount ?? 0,
      lastOriginalCount: scenario.source.lastCount ?? 0,
      lastError: null,
      syncIntervalMinutes: 60,
      userAgent: 'clash-verge/v2.5.1',
      sourceType: 'geosite',
      geositeName: scenario.geoName,
      geoipName: null,
      ruleOptimization: 'none',
      coverageDedup: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    let sortOrder = 1;
    for (const rule of scenario.rules ?? []) {
      await repos.rules.insertOne(
        categoryId,
        {
          id: `rule-${scenario.slug}-${sortOrder}`,
          type: 'DOMAIN',
          value: rule.value,
          enabled: rule.enabled,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        sortOrder,
        sourceId,
      );
      sortOrder += 1;
    }
    await repos.rulesets.touch(categoryId, timestamp);
  }

  const fetchFile = async (slug: string, fileName: string): Promise<Response> =>
    app.request(`/p/${slug}/${fileName}`, {}, env);

  /** Asserts the delivered config carries the local verdict and no way back to the upstream body. */
  const expectNoUpstreamResurrection = (body: string, localDomains: readonly string[]): void => {
    // Nothing was fetched from MetaCubeX, so the upstream body cannot have been inlined.
    expect(body).not.toContain('geo.example');
    expect(body).not.toContain('meta-rules-dat');
    // No hosted GeoSite provider survives, so no `# [Remote Rule]` / `filter_remote` entry can pull
    // the upstream body later and re-enable what the local library dropped.
    expect(body).not.toContain('geosite-openai');
    // The standard QX mode comment contains `filter_remote`; only an actual section is a remote entry.
    expect(body).not.toMatch(/^\s*\[filter_remote\]\s*$/m);
    // The disabled local rules are not emitted either: the name stays empty, it is not re-enabled.
    for (const domain of localDomains) {
      expect(body).not.toContain(domain);
    }
  };

  it('keeps the local verdict when the operator disabled the GeoSite source', async () => {
    await seedScenario({
      slug: 'empty-disabled-source',
      geoName: 'openai',
      source: { enabled: 0, lastStatus: 'success', lastCount: 1 },
      rules: [{ value: 'api.openai.example', enabled: true }],
    });

    const loon = await fetchFile('empty-disabled-source', TEMPLATE_CLIENTS.loon.fileName);
    expect(loon.status).toBe(200);
    const loonBody = await loon.text();
    expect(fetchCalls).toBe(0);
    expect(loonBody).toContain('DOMAIN,later.example,Main');
    expectNoUpstreamResurrection(loonBody, ['api.openai.example']);

    const qx = await fetchFile('empty-disabled-source', TEMPLATE_CLIENTS['quantumult-x'].fileName);
    expect(qx.status).toBe(200);
    const qxBody = await qx.text();
    expect(fetchCalls).toBe(0);
    expect(qxBody).toContain('host, later.example, Main');
    expectNoUpstreamResurrection(qxBody, ['api.openai.example']);
  });

  it('keeps the local verdict when every rule of the GeoSite source was disabled by hand', async () => {
    await seedScenario({
      slug: 'empty-disabled-rules',
      geoName: 'openai',
      source: { enabled: 1, lastStatus: 'success', lastCount: 2 },
      rules: [
        { value: 'api.openai.example', enabled: false },
        { value: 'chat.openai.example', enabled: false },
      ],
    });

    const loon = await fetchFile('empty-disabled-rules', TEMPLATE_CLIENTS.loon.fileName);
    expect(loon.status).toBe(200);
    const loonBody = await loon.text();
    expect(fetchCalls).toBe(0);
    expect(loonBody).toContain('DOMAIN,later.example,Main');
    expectNoUpstreamResurrection(loonBody, ['api.openai.example', 'chat.openai.example']);

    const qx = await fetchFile('empty-disabled-rules', TEMPLATE_CLIENTS['quantumult-x'].fileName);
    expect(qx.status).toBe(200);
    const qxBody = await qx.text();
    expect(fetchCalls).toBe(0);
    expect(qxBody).toContain('host, later.example, Main');
    expectNoUpstreamResurrection(qxBody, ['api.openai.example', 'chat.openai.example']);
  });

  it('keeps the local verdict when a finished sync stored a zero-rule body', async () => {
    await seedScenario({
      slug: 'empty-synced-zero',
      geoName: 'openai',
      source: { enabled: 1, lastStatus: 'success', lastCount: 0 },
    });

    const loon = await fetchFile('empty-synced-zero', TEMPLATE_CLIENTS.loon.fileName);
    expect(loon.status).toBe(200);
    const loonBody = await loon.text();
    expect(fetchCalls).toBe(0);
    expect(loonBody).toContain('DOMAIN,later.example,Main');
    expectNoUpstreamResurrection(loonBody, []);

    const qx = await fetchFile('empty-synced-zero', TEMPLATE_CLIENTS['quantumult-x'].fileName);
    expect(qx.status).toBe(200);
    expect(fetchCalls).toBe(0);
    expectNoUpstreamResurrection(await qx.text(), []);
  });

  it('still loads the upstream body for a source the local library never synced', async () => {
    await seedScenario({
      slug: 'empty-never-synced',
      geoName: 'openai',
      source: { enabled: 1, lastStatus: 'pending' },
    });

    const loon = await fetchFile('empty-never-synced', TEMPLATE_CLIENTS.loon.fileName);
    expect(loon.status).toBe(200);
    const loonBody = await loon.text();
    // A never-synced name is not an authoritative verdict: the real HTTP path still runs.
    expect(fetchCalls).toBe(1);
    expect(fetchedUrls.some((url) => url.includes('/geosite/openai.list'))).toBe(true);
    expect(loonBody).toContain('geo.example');
    expect(loonBody).toContain('DOMAIN,later.example,Main');

    const qx = await fetchFile('empty-never-synced', TEMPLATE_CLIENTS['quantumult-x'].fileName);
    expect(qx.status).toBe(200);
    const qxBody = await qx.text();
    expect(qxBody).toContain('geo.example');
    // Second client: the source cache serves the body, no second outbound request.
    expect(fetchCalls).toBe(1);
  });

  it('uses the re-enabled local body and never touches the upstream', async () => {
    await seedScenario({
      slug: 'local-body-wins',
      geoName: 'openai',
      source: { enabled: 1, lastStatus: 'success', lastCount: 1 },
      rules: [{ value: 'local.openai.example', enabled: true }],
    });

    const loon = await fetchFile('local-body-wins', TEMPLATE_CLIENTS.loon.fileName);
    expect(loon.status).toBe(200);
    const loonBody = await loon.text();
    expect(fetchCalls).toBe(0);
    expect(loonBody).toContain('local.openai.example');
    expect(loonBody).toContain('# Inlined for priority: geosite-openai -> Main');
    expect(loonBody).not.toContain('geo.example');
  });

  it('answers a denied private GeoSite with a real 403 and never touches the upstream', async () => {
    await seedScenario({
      slug: 'private-zero-rules',
      geoName: 'openai',
      category: { enabled: 1, publicLinksEnabled: 0, tokenLinksEnabled: 1 },
      source: { enabled: 1, lastStatus: 'success', lastCount: 0 },
    });

    // Denied is a permission verdict, not an empty one (C2b4a-P). The caller must be able to tell a
    // forbidden body from a normal 200 that silently lost the rules, so the delivery is a real 403
    // carrying RULESET_ACCESS_DENIED error items — never the empty/warning path, and never a file the
    // client could use to pull the upstream MetaCubeX rules back in.
    const loon = await fetchFile('private-zero-rules', TEMPLATE_CLIENTS.loon.fileName);
    expect(loon.status).toBe(403);
    const loonError = (await loon.json()) as {
      ok: boolean;
      error: string;
      code: string;
      details?: { items?: Array<{ code: string; severity: string; message: string }> };
    };
    expect(loonError.ok).toBe(false);
    expect(loonError.code).toBe('FORBIDDEN');
    const loonItems = loonError.details?.items ?? [];
    expect(loonItems.length).toBeGreaterThan(0);
    // Every error must stay in the permission vocabulary: a mixed error set would degrade to 409.
    expect(loonItems.every((item) => item.code === 'RULESET_ACCESS_DENIED')).toBe(true);
    expect(loonItems.every((item) => item.severity === 'error')).toBe(true);
    expect(loonItems.some((item) => item.message.includes('openai'))).toBe(true);
    expect(loonError.error).not.toContain('geo.example');
    expect(fetchCalls).toBe(0);

    const qx = await fetchFile('private-zero-rules', TEMPLATE_CLIENTS['quantumult-x'].fileName);
    expect(qx.status).toBe(403);
    const qxError = (await qx.json()) as {
      ok: boolean;
      code: string;
      details?: { items?: Array<{ code: string; severity: string }> };
    };
    expect(qxError.code).toBe('FORBIDDEN');
    const qxItems = qxError.details?.items ?? [];
    expect(qxItems.length).toBeGreaterThan(0);
    expect(qxItems.every((item) => item.code === 'RULESET_ACCESS_DENIED')).toBe(true);
    expect(fetchCalls).toBe(0);
  });
});
