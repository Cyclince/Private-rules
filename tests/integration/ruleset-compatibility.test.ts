import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteDatabaseAdapter } from '../../src/infrastructure/database/sqlite/adapter';
import { migrateSqliteDatabase } from '../../src/infrastructure/database/sqlite/migrations';
import { addRule, createCategory } from '../../src/lib/db';
import { createApp } from '../../src/server/app';
import type { Env } from '../../src/types';

const PASSWORD = 'compat-password';
const LOCAL_ORIGIN = 'http://localhost';

describe('ruleset compatibility report endpoint (beta.4 W15)', () => {
  let directory: string;
  let database: SqliteDatabaseAdapter;
  let env: Env;
  let cookie = '';
  const app = createApp();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'private-rules-compat-'));
    database = new SqliteDatabaseAdapter(join(directory, 'compat.db'));
    await migrateSqliteDatabase(database);
    env = {
      DB: database,
      ASSETS: { fetch: async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) },
      ADMIN_PASSWORD: PASSWORD,
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      RULE_TOKEN: 'compat-token',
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

  it('lists per-client skipped rules for the ruleset detail page', async () => {
    const created = await createCategory(env, {
      name: 'compat-set',
      tokenLinksEnabled: false,
      publicLinksEnabled: true,
    });
    const category = created.categories[0];
    await addRule(env, category.id, { value: 'Telegram.exe', type: 'PROCESS-NAME' });
    await addRule(env, category.id, { value: '^ads\\..*\\.example$', type: 'DOMAIN-REGEX' });
    await addRule(env, category.id, { value: 'MyBot/1.0', type: 'USER-AGENT' });
    await addRule(env, category.id, { value: 'example.com', type: 'DOMAIN-SUFFIX' });

    expect((await request(`/api/rulesets/${category.id}/compatibility`)).status).toBe(401);

    await signIn();
    const response = await request(`/api/rulesets/${category.id}/compatibility`);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      report: Array<{
        formatterId: string;
        label: string;
        skippedCount: number;
        skipped: Array<{ type: string; value: string }>;
      }>;
    };

    const byFormatter = new Map(payload.report.map((entry) => [entry.formatterId, entry]));
    // Surge and Loon both lack DOMAIN-REGEX; process rules are kept for Surge (iOS ignores them safely).
    expect(
      byFormatter
        .get('surge')
        ?.skipped.map((item) => item.type)
        .sort(),
    ).toEqual(['DOMAIN-REGEX']);
    expect(
      byFormatter
        .get('loon')
        ?.skipped.map((item) => item.type)
        .sort(),
    ).toEqual(['DOMAIN-REGEX', 'PROCESS-NAME']);
    expect(byFormatter.get('surge-mac')?.skipped.map((item) => item.type)).toEqual(['DOMAIN-REGEX']);
    // Stash and the mihomo family share `.yaml`, so USER-AGENT is reported for Stash as well.
    expect(
      byFormatter
        .get('stash')
        ?.skipped.map((item) => item.type)
        .sort(),
    ).toEqual(['USER-AGENT']);
    expect(byFormatter.get('shadowrocket')?.skippedCount).toBe(3);
  });

  it('returns an empty report when every rule is universally supported', async () => {
    const created = await createCategory(env, {
      name: 'compat-clean',
      tokenLinksEnabled: false,
      publicLinksEnabled: true,
    });
    const category = created.categories[0];
    await addRule(env, category.id, { value: 'example.com', type: 'DOMAIN-SUFFIX' });
    await signIn();
    const response = await request(`/api/rulesets/${category.id}/compatibility`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ report: [] });
  });
});
