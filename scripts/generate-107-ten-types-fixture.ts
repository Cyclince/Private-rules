/**
 * Generates `tests/fixtures/legacy-db/expected-10-types/` from the **real 1.0.7
 * build** (`../drill-107`, commit `5cb9012`, read-only).
 *
 * Why: the W15 matrix originally only kept the seven rule types that happen to
 * appear in the existing golden files, so 1.0.7 users lost `GEOSITE` / `GEOIP` /
 * `IP-ASN` rows on upgrade. The ten types 1.0.7 accepts (DOMAIN, DOMAIN-SUFFIX,
 * DOMAIN-KEYWORD, IP-CIDR, SRC-IP-CIDR, IP-ASN, DST-PORT, SRC-PORT, GEOSITE,
 * GEOIP) must keep their 1.0.7 output byte for byte, so the regression test
 * compares against bodies produced by 1.0.7 itself — never by the 1.1 code.
 *
 * What it does:
 *   1. boots `drill-107/dist/server/node.js` on 127.0.0.1:5282 with a scratch DB,
 *   2. creates one token-protected ruleset through 1.0.7's HTTP API, imports one
 *      rule of every 1.0.7 type (IPv6 CIDRs, port ranges, notes, one disabled
 *      rule) and sets `policyName`, so the Quantumult X rows carry a policy,
 *   3. pins `created_at` / `updated_at` so the `# UPDATED:` header is stable,
 *   4. downloads all 18 subscription files through `/sub/<token>/<file>`,
 *   5. writes each body plus `manifest.json` and `README.md`.
 *
 * Nothing outside this repository is written; the scratch database lives under
 * `.tasks/drills/db/`. The 1.0.7 checkout itself is never modified.
 *
 * Usage: `pnpm exec tsx scripts/generate-107-ten-types-fixture.ts`
 */
import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';

const ROOT = resolve(process.cwd());
const DRILL_107 = resolve(ROOT, '../drill-107');
const PORT = 5282;
const DB_PATH = join(ROOT, '.tasks', 'drills', 'db', 'b4-w15-fix3-107.db');
const OUT_DIR = join(ROOT, 'tests', 'fixtures', 'legacy-db', 'expected-10-types');

const ADMIN_PASSWORD = 'legacy-10-types-admin';
const SESSION_SECRET = '0123456789abcdef0123456789abcdef';
const RULE_TOKEN = 'legacy-10-types-token';
const BASE_URL = 'http://legacy10.invalid';
const FIXED_AT = '2026-11-15T12:30:00.000Z';
const GENERATED_ON = '2026-11-29';

const CATEGORY_NAME = 'Legacy 10 Types';
const CATEGORY_NOTE = '1.0.7 ten rule types';
const POLICY_NAME = 'LEGACY-DIRECT';

/** Every 1.0.7 rule type, with the edge values that matter for the matrix. */
const RULE_TEXT = `# exact host
DOMAIN,legacy10.example
DOMAIN-SUFFIX,suffix.legacy10.example
DOMAIN-KEYWORD,legacy10kw
# IPv4 network
IP-CIDR,192.0.2.0/24
# IPv6 network
IP-CIDR,2001:db8::/32
SRC-IP-CIDR,198.51.100.0/24
SRC-IP-CIDR,2001:db8:1::/48
# ASN
IP-ASN,13335
DST-PORT,8080
DST-PORT,8000-8010
SRC-PORT,8443
SRC-PORT,9000-9100
GEOSITE,cn
GEOSITE,geolocation-!cn
GEOIP,cn
GEOIP,us
DOMAIN,disabled.legacy10.example
`;

const DISABLED_RULE = { type: 'DOMAIN', value: 'disabled.legacy10.example' } as const;

const ALL_FORMAT_SUFFIXES = [
  '.yaml',
  '.yml',
  '_Classical.yaml',
  '_Domain.yaml',
  '_Domian.yaml',
  '_IPCIDR.yaml',
  '.list',
  '.conf',
  '.txt',
  '-loon.list',
  '-qx.list',
  '-surge.list',
  '-shadowrocket.list',
  '-egern.list',
  '-surfboard.list',
  '-sing-box.json',
  '-v2ray.list',
  '.json',
] as const;

const ORIGIN = `http://127.0.0.1:${PORT}`;

function delay(ms: number) {
  return new Promise((done) => setTimeout(done, ms));
}

async function portOpen(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port });
    const finish = (open: boolean) => {
      socket.destroy();
      done(open);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    setTimeout(() => finish(false), 500);
  });
}

async function waitPortClosed(port: number, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (await portOpen(port)) {
    if (Date.now() > deadline) throw new Error(`port ${port} still open`);
    await delay(150);
  }
}

function startServer(logPath: string) {
  const out = openSync(logPath, 'w');
  return spawn(process.execPath, ['dist/server/node.js'], {
    cwd: DRILL_107,
    stdio: ['ignore', out, out],
    env: {
      ...process.env,
      DATABASE_PATH: DB_PATH,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      ADMIN_PASSWORD,
      SESSION_SECRET,
      RULE_TOKEN,
      NODE_ENV: 'production',
      SCHEDULER_ENABLED: 'false',
      BASE_URL,
      TRUST_PROXY: 'false',
      TELEGRAM_BOT_TOKEN: '',
      TELEGRAM_WEBHOOK_SECRET: '',
    },
  });
}

async function waitHealthy(timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${ORIGIN}/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return (await response.json()) as Record<string, unknown>;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(200);
  }
  throw new Error(`1.0.7 not healthy: ${lastError}`);
}

let cookie = '';

async function api(method: string, path: string, body?: unknown): Promise<any> {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers.origin = BASE_URL;
  }
  const response = await fetch(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} -> HTTP ${response.status}: ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}

async function login() {
  const response = await fetch(`${ORIGIN}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ password: ADMIN_PASSWORD }),
  });
  if (!response.ok) throw new Error(`login failed: HTTP ${response.status}`);
  const cookies = response.headers.getSetCookie?.() ?? [];
  cookie = cookies.map((item) => item.split(';')[0]).find((item) => item.startsWith('private_rules_session=')) ?? '';
  if (!cookie) throw new Error(`login returned no session cookie: ${cookies.join(' | ')}`);
  await response.text();
}

function captureDbSnapshot(categoryId: string) {
  const db = new Database(DB_PATH);
  try {
    db.pragma('journal_mode = WAL');
    db.prepare('UPDATE categories SET created_at = ?, updated_at = ? WHERE id = ?').run(FIXED_AT, FIXED_AT, categoryId);
    db.prepare('UPDATE rules SET created_at = ?, updated_at = ? WHERE category_id = ?').run(
      FIXED_AT,
      FIXED_AT,
      categoryId,
    );
    db.prepare('UPDATE rules SET enabled = 0 WHERE category_id = ? AND type = ? AND value = ?').run(
      categoryId,
      DISABLED_RULE.type,
      DISABLED_RULE.value,
    );
    const category = db.prepare('SELECT name, note, slug, updated_at FROM categories WHERE id = ?').get(categoryId) as {
      name: string;
      note: string | null;
      slug: string;
      updated_at: string;
    };
    const rules = db
      .prepare('SELECT type, value, note, enabled, sort_order FROM rules WHERE category_id = ? ORDER BY sort_order ASC')
      .all(categoryId) as Array<{
      type: string;
      value: string;
      note: string | null;
      enabled: number;
      sort_order: number;
    }>;
    return { category, rules };
  } finally {
    db.close();
  }
}

/** Longest suffix wins, so `_Classical.yaml` is not reported as plain `.yaml`. */
function membershipOf(fileName: string) {
  const suffix = [...ALL_FORMAT_SUFFIXES]
    .sort((left, right) => right.length - left.length)
    .find((candidate) => fileName.endsWith(candidate));
  if (!suffix) throw new Error(`unexpected file name: ${fileName}`);
  return suffix;
}

async function main() {
  if (await portOpen(PORT)) throw new Error(`port ${PORT} is already in use; refusing to start 1.0.7`);

  for (const suffix of ['', '-wal', '-shm']) await rm(`${DB_PATH}${suffix}`, { force: true });
  await mkdir(join(ROOT, '.tasks', 'drills', 'db'), { recursive: true });
  await mkdir(OUT_DIR, { recursive: true });

  const server = startServer(join(ROOT, '.tasks', 'drills', 'logs', 'b4-w15-fix3-107.log'));
  console.info(`[10-types] started 1.0.7 (pid ${server.pid}) on ${ORIGIN}`);
  let exitCode: number | null = null;
  server.once('exit', (code) => {
    exitCode = code;
  });

  try {
    const health = await waitHealthy();
    if (String(health.version) !== '1.0.7') throw new Error(`unexpected version: ${String(health.version)}`);
    console.info(`[10-types] health ${JSON.stringify(health)}`);

    await login();

    const created = await api('POST', '/api/categories', { name: CATEGORY_NAME });
    const categories: any[] = created.data?.categories ?? created.categories ?? [];
    const category = categories.find((item) => item.name === CATEGORY_NAME) ?? categories[0];
    if (!category) throw new Error('ruleset was not created');

    await api('PATCH', `/api/categories/${category.id}`, {
      slug: 'legacy-10-types',
      tokenLinksEnabled: true,
      publicLinksEnabled: false,
      note: CATEGORY_NOTE,
    });
    await api('POST', `/api/categories/${category.id}/rules/bulk-import`, {
      text: RULE_TEXT,
      confirm: true,
      replaceConflicts: false,
    });
    await api('PATCH', '/api/settings', { policyName: POLICY_NAME, baseUrl: '', publicLinksEnabled: false });

    const snapshot = captureDbSnapshot(category.id);
    if (snapshot.rules.length !== 17) throw new Error(`expected 17 rules, got ${snapshot.rules.length}`);

    const links = await api('GET', '/api/links');
    const linked: string[] = [
      ...new Set<string>((links.links?.[category.id] ?? []).map((link: any) => String(link.fileName))),
    ];
    // 1.0.7 only lists the per-client files in /api/links; the generic `.yml` / `.conf` /
    // `_Domian.yaml` aliases are served as well, so fetch the full suffix matrix from the slug.
    const base = snapshot.category.slug;
    const fileNames = ALL_FORMAT_SUFFIXES.map((suffix) => `${base}${suffix}`);
    for (const linkedFile of linked) {
      if (!fileNames.includes(linkedFile)) throw new Error(`unexpected linked file: ${linkedFile}`);
    }
    if (ALL_FORMAT_SUFFIXES.length !== fileNames.length) throw new Error('duplicate file names');

    const files: Array<{ suffix: string; fileName: string; path: string; file: string }> = [];
    for (const fileName of fileNames) {
      const path = `/sub/${encodeURIComponent(RULE_TOKEN)}/${encodeURIComponent(fileName)}`;
      const response = await fetch(`${ORIGIN}${path}`);
      const body = await response.text();
      if (!response.ok) throw new Error(`GET ${path} -> HTTP ${response.status}`);
      await writeFile(join(OUT_DIR, fileName), body, 'utf8');
      files.push({ suffix: membershipOf(fileName), fileName, path, file: fileName });
    }

    const manifest = {
      purpose: '1.0.7 output for the ten rule types 1.0.7 accepts (B4-W15-fix3)',
      sourceVersion: String(health.version),
      sourceCommit: '5cb9012',
      generatedAt: GENERATED_ON,
      generator: 'scripts/generate-107-ten-types-fixture.ts',
      access: 'token',
      ruleToken: RULE_TOKEN,
      category: {
        name: snapshot.category.name,
        slug: snapshot.category.slug,
        note: snapshot.category.note,
        updatedAt: snapshot.category.updated_at,
      },
      settings: { policyName: POLICY_NAME },
      importText: RULE_TEXT,
      rules: snapshot.rules.map((rule) => ({
        type: rule.type,
        value: rule.value,
        note: rule.note,
        enabled: rule.enabled !== 0,
      })),
      files,
    };
    await writeFile(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.info(`[10-types] wrote ${files.length} files + manifest.json to ${OUT_DIR}`);
  } finally {
    if (exitCode === null) server.kill('SIGTERM');
    const deadline = Date.now() + 8000;
    while (exitCode === null && Date.now() < deadline) await delay(100);
    if (exitCode === null) {
      server.kill('SIGKILL');
      const hardDeadline = Date.now() + 5000;
      while (exitCode === null && Date.now() < hardDeadline) await delay(100);
    }
    await waitPortClosed(PORT).catch(() => undefined);
    console.info(`[10-types] stopped 1.0.7 (pid ${server.pid})`);
  }
}

await main();
