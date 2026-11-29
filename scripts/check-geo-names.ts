import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUILTIN_CARDS } from '../src/builtin/cards';
import { BUILTIN_CATALOG } from '../src/builtin/catalog';
import { BUILTIN_POLICY_GROUPS } from '../src/builtin/policy-groups';

const GEOSITE_TREE_URL = 'https://api.github.com/repos/MetaCubeX/meta-rules-dat/git/trees/meta:geo/geosite';
const GEOIP_TREE_URL = 'https://api.github.com/repos/MetaCubeX/meta-rules-dat/git/trees/meta:geo/geoip';
const FIXTURE_PATH = resolve('tests/fixtures/metacubex-geo-names.txt');
const REQUEST_TIMEOUT_MS = 30_000;

type TreeResponse = {
  sha?: string;
  truncated?: boolean;
  tree?: Array<{ path?: string; type?: string }>;
};

function collectBuiltinGeoNames(): { geosites: Set<string>; geoips: Set<string> } {
  const geosites = new Set<string>();
  const geoips = new Set<string>();

  for (const card of [...BUILTIN_POLICY_GROUPS, ...BUILTIN_CARDS]) {
    for (const matcher of card.matchers) {
      if (matcher.kind === 'geosite') geosites.add(matcher.name.trim());
      else if (matcher.kind === 'geoip') geoips.add(matcher.name.trim());
    }
  }

  for (const entry of BUILTIN_CATALOG) {
    if (entry.upstreamStatus === 'archived') continue;
    if (entry.geosite) geosites.add(entry.geosite.trim());
    if (entry.geoip) geoips.add(entry.geoip.trim());
  }

  return { geosites, geoips };
}

function buildSortedFixtureContent(
  geosites: ReadonlySet<string>,
  geoips: ReadonlySet<string>,
  dateIso: string,
): string {
  const header = [
    '# Source: MetaCubeX/meta-rules-dat (branch: meta)',
    `# URL: ${GEOSITE_TREE_URL} & ${GEOIP_TREE_URL}`,
    `# Date: ${dateIso}`,
    '# Format: geosite:<name> / geoip:<name> (entries where both .list and .mrs exist)',
  ];
  const lines = [
    ...[...geoips].sort((a, b) => a.localeCompare(b)).map((name) => `geoip:${name}`),
    ...[...geosites].sort((a, b) => a.localeCompare(b)).map((name) => `geosite:${name}`),
  ];
  return `${[...header, ...lines].join('\n')}\n`;
}

async function fetchDirNames(url: string, headers: Record<string, string>): Promise<Set<string>> {
  const response = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`MetaCubeX GitHub API returned HTTP ${response.status} ${response.statusText} for ${url}`);
  }

  const payload = (await response.json()) as TreeResponse;
  if (!Array.isArray(payload.tree)) {
    throw new Error(`Unexpected GitHub tree response for ${url}: missing tree array`);
  }
  if (payload.truncated) {
    throw new Error(`MetaCubeX GitHub tree response was truncated for ${url}`);
  }

  const extsByName = new Map<string, Set<string>>();
  for (const item of payload.tree) {
    if (item.type !== 'blob' || typeof item.path !== 'string') continue;
    const match = /^(.+)\.(list|mrs)$/.exec(item.path);
    if (!match) continue;
    const [, name, ext] = match;
    const set = extsByName.get(name!) ?? new Set<string>();
    set.add(ext!);
    extsByName.set(name!, set);
  }

  const names = new Set<string>();
  for (const [name, exts] of extsByName) {
    if (exts.has('list') && exts.has('mrs')) names.add(name);
  }
  return names;
}

async function fetchMetaCubeXNames(): Promise<{ geosites: Set<string>; geoips: Set<string> }> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'private-rules-geo-check',
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const [geosites, geoips] = await Promise.all([
    fetchDirNames(GEOSITE_TREE_URL, headers),
    fetchDirNames(GEOIP_TREE_URL, headers),
  ]);

  return { geosites, geoips };
}

async function run(): Promise<void> {
  const writeFixture = process.argv.includes('--write') || process.argv.includes('--refresh');
  const upstream = await fetchMetaCubeXNames();
  const required = collectBuiltinGeoNames();

  const missingGeosites = [...required.geosites].filter((name) => !upstream.geosites.has(name)).sort();
  const missingGeoips = [...required.geoips].filter((name) => !upstream.geoips.has(name)).sort();

  for (const name of missingGeosites) {
    console.error(`[FAIL] Missing MetaCubeX geosite (.list & .mrs): ${name}`);
  }
  for (const name of missingGeoips) {
    console.error(`[FAIL] Missing MetaCubeX geoip (.list & .mrs): ${name}`);
  }

  if (missingGeosites.length > 0 || missingGeoips.length > 0) {
    console.error(
      `Geo name check failed: ${missingGeosites.length} missing geosite(s), ${missingGeoips.length} missing geoip(s).`,
    );
    process.exit(1);
  }

  if (writeFixture) {
    const today = new Date().toISOString().slice(0, 10);
    const content = buildSortedFixtureContent(upstream.geosites, upstream.geoips, today);
    writeFileSync(FIXTURE_PATH, content, 'utf8');
    console.info(
      `Updated ${FIXTURE_PATH} with ${upstream.geosites.size} geosite and ${upstream.geoips.size} geoip names (${today}).`,
    );
  } else {
    try {
      const existing = readFileSync(FIXTURE_PATH, 'utf8');
      const existingSet = new Set(
        existing
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith('#')),
      );
      const stale =
        [...required.geosites].some((name) => !existingSet.has(`geosite:${name}`)) ||
        [...required.geoips].some((name) => !existingSet.has(`geoip:${name}`));
      if (stale) {
        console.warn('Local fixture tests/fixtures/metacubex-geo-names.txt is missing new names; run with --write.');
      }
    } catch {
      console.warn('Local fixture tests/fixtures/metacubex-geo-names.txt not found; run with --write to generate it.');
    }
  }

  console.info(
    `Geo name check passed: ${required.geosites.size} geosite and ${required.geoips.size} geoip references verified against MetaCubeX (${upstream.geosites.size} geosite / ${upstream.geoips.size} geoip available).`,
  );
}

void run();
