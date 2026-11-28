import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRepositories } from '../../src/data/repositories';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { addRule, createCategory } from '../../src/lib/db';
import { createApp } from '../../src/server/app';
import type { Env } from '../../src/types';

const PASSWORD = 'access-password';
const LOCAL_ORIGIN = 'http://localhost';
const RULE_TOKEN = 'access-rule-token';

describe('ruleset three-state access (design r3 §3.5)', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let cookie = '';
  const app = createApp();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-access-'));
    database = new SqliteDatabaseAdapter(join(directory, 'access.db'));
    await migrateSqliteDatabase(database);
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) },
      ADMIN_PASSWORD: PASSWORD,
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN,
      RUNTIME: 'node',
    };
    cookie = '';
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  const request = (path: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const csrfHeaders =
      cookie && !['GET', 'HEAD', 'OPTIONS'].includes(method)
        ? { origin: LOCAL_ORIGIN, 'content-type': 'application/json' }
        : {};
    return app.request(
      path,
      { ...init, headers: { ...csrfHeaders, ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) } },
      env,
    );
  };

  const signIn = async () => {
    const response = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: LOCAL_ORIGIN },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    cookie = response.headers.get('set-cookie')!.split(';')[0];
  };

  const setFlags = async (id: string, flags: { publicLinksEnabled: boolean; tokenLinksEnabled: boolean }) => {
    const response = await request(`/api/rulesets/${id}`, { method: 'PATCH', body: JSON.stringify(flags) });
    expect(response.status).toBe(200);
  };

  it('keeps a legacy token-on + public-on ruleset private, then follows the three states', async () => {
    await signIn();
    const stamp = Date.now().toString(36);
    const id = `legacy-both-${stamp}`;
    const slug = `LegacyBoth-${stamp}`;
    const timestamp = new Date().toISOString();
    // Bypass createCategory's normalization to model a legacy row that has both
    // flags on in the database. 1.0.7 treats it as private, so the public URL
    // must stay 404 after the upgrade.
    await createRepositories(env.DB).rulesets.create({
      id,
      name: `LegacyBoth-${stamp}`,
      slug,
      icon: 'LB',
      description: '',
      note: '',
      sortOrder: 0,
      enabled: 1,
      publicLinksEnabled: 1,
      tokenLinksEnabled: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await addRule(env, id, { value: 'legacy-both.example.com', type: 'DOMAIN-SUFFIX' });

    const publicPath = `/rules/${slug}.yaml`;
    const tokenPath = `/sub/${RULE_TOKEN}/${slug}.yaml`;

    // Regression guard (red line): token on => public link is not readable.
    expect((await request(publicPath)).status).toBe(404);
    expect((await request(tokenPath)).status).toBe(200);

    // 私密: token on, public off.
    await setFlags(id, { publicLinksEnabled: false, tokenLinksEnabled: true });
    expect((await request(publicPath)).status).toBe(404);
    expect((await request(tokenPath)).status).toBe(200);

    // 公开: token off, public on.
    await setFlags(id, { publicLinksEnabled: true, tokenLinksEnabled: false });
    expect((await request(publicPath)).status).toBe(200);
    expect((await request(tokenPath)).status).toBe(404);

    // 禁止访问: both off.
    await setFlags(id, { publicLinksEnabled: false, tokenLinksEnabled: false });
    expect((await request(publicPath)).status).toBe(404);
    expect((await request(tokenPath)).status).toBe(404);
  });

  it('keeps the global public-links setting off the fetch path (1.0.x behavior)', async () => {
    await signIn();
    const name = `Global-${Date.now().toString(36)}`;
    const created = await createCategory(env, { name, tokenLinksEnabled: false, publicLinksEnabled: true });
    const category = created.categories.find((item) => item.name === name)!;
    await addRule(env, category.id, { value: 'global.example.com', type: 'DOMAIN-SUFFIX' });

    const publicPath = `/rules/${category.slug}.yaml`;
    expect((await request(publicPath)).status).toBe(200);

    const patched = await request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ publicLinksEnabled: false }),
    });
    expect(patched.status).toBe(200);

    // The global switch remains a stored preference only; it does not gate
    // public subscription links (matching 1.0.7).
    expect((await request(publicPath)).status).toBe(200);
  });
});
