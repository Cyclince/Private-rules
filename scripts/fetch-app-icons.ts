/**
 * Developer-only app-icon fetcher (design revision r3 §1.2, task B4-W1b).
 *
 * Run manually with `pnpm exec tsx scripts/fetch-app-icons.ts [app-id ...]`.
 * It never runs during `pnpm build`, in CI, or at runtime: the committed PNG files under
 * `public/app-icons/` are what ships, and the app itself never touches the network for icons.
 *
 * Source priority per app (r3 §1.2):
 *   1. official artwork: App Store artwork via the iTunes Search API, or the logo committed in the
 *      project's own repository (image files only, no code is copied);
 *   2. the Qure / lige icon packs when they happen to contain the same app;
 *   3. nothing at all - the UI keeps the letter badge.
 *
 * Conversion uses the macOS `sips` tool (no new dependency): every app yields a 64px and a 128px
 * PNG. When a variant exceeds its byte budget the raster size is reduced step by step before the
 * variant is dropped.
 */
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { APPS } from '../src/shared/apps';

const execFileAsync = promisify(execFile);

const FETCHED_ON = '2026-11-28';
const ORIGINAL_CREATED_ON = '2026-12-11';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT_DIR = join(ROOT, 'public', 'app-icons');
const SOURCES_FILE = join(OUT_DIR, 'SOURCES.md');
const REQUEST_TIMEOUT_MS = 20_000;
const SIPS_TIMEOUT_MS = 30_000;

/** Byte budgets from r3 §1.2 / the task card. */
const VARIANTS = [
  { size: 128, limitBytes: 12 * 1024, ladder: [128, 112, 96, 80, 72] },
  { size: 64, limitBytes: 6 * 1024, ladder: [64, 56, 52, 48, 40] },
] as const;

/**
 * Hosts this script is allowed to talk to. Anything else is a bug, not a new source:
 * the task card whitelists the iTunes Search API, official repositories and the two icon packs.
 */
const ALLOWED_HOSTS = [/^itunes\.apple\.com$/, /^is\d?-ssl\.mzstatic\.com$/, /^raw\.githubusercontent\.com$/];

type AppStoreCandidate = {
  kind: 'app-store';
  /** Search term sent to the iTunes Search API. */
  term: string;
  /** Exact App Store track name; guards against same-name apps. */
  trackName: string;
  /** Exact App Store seller name; the second half of that guard. */
  sellerName: string;
  /** Bundle id, logged in SOURCES.md as extra evidence. */
  bundleId: string;
  entity?: 'software' | 'macSoftware';
};

type RepoCandidate = { kind: 'repo'; url: string };
type IconPackCandidate = { kind: 'icon-pack'; pack: 'qure' | 'lige'; url: string };

type IconCandidate = AppStoreCandidate | RepoCandidate | IconPackCandidate;

const raw = (path: string) => `https://raw.githubusercontent.com/${path}`;

/**
 * Candidates per app id, in priority order. Apps missing from this table simply keep the letter
 * badge: no third-party icon sites, no guessing by name.
 */
const ICON_CANDIDATES: Readonly<Record<string, readonly IconCandidate[]>> = {
  shadowrocket: [
    {
      kind: 'app-store',
      term: 'Shadowrocket',
      trackName: 'Shadowrocket',
      sellerName: 'Shadow Launch Technology Limited',
      bundleId: 'com.liguangming.Shadowrocket',
    },
  ],
  'quantumult-x': [
    {
      kind: 'app-store',
      term: 'Quantumult X',
      trackName: 'Quantumult X',
      sellerName: 'Cross Utility Ltd',
      bundleId: 'com.crossutility.quantumult-x',
    },
  ],
  loon: [
    {
      kind: 'app-store',
      term: 'Loon',
      trackName: 'Loon',
      sellerName: 'Loon Lab Limited',
      bundleId: 'com.ruikq.decar',
    },
  ],
  surge: [
    {
      kind: 'app-store',
      term: 'Surge',
      trackName: 'Surge 6',
      sellerName: 'Surge Networks Inc.',
      bundleId: 'com.nssurge.inc.surge-ios',
    },
  ],
  stash: [
    {
      kind: 'app-store',
      term: 'Stash',
      trackName: 'Stash - Rule Based Proxy',
      sellerName: 'Stash Networks Limited',
      bundleId: 'ws.stash.app',
    },
  ],
  egern: [
    {
      kind: 'app-store',
      term: 'Egern',
      trackName: 'Egern',
      sellerName: 'BYTE CROSSING LTD',
      bundleId: 'com.bytecrossing.Egern',
    },
  ],
  'clash-verge-rev': [repo(raw('clash-verge-rev/clash-verge-rev/dev/src-tauri/icons/icon.png'))],
  'clash-party': [repo(raw('mihomo-party-org/clash-party/smart_core/build/icon.png'))],
  flclash: [repo(raw('Vialibrex/FlClash/main/assets/images/icon.png'))],
  'clash-meta-android': [repo(raw('MetaCubeX/ClashMetaForAndroid/main/app/src/main/ic_launcher-playstore.png'))],
  // The official sing-box app is not listed on the App Store, so the repository logo is the official
  // artwork. It is an SVG; sips rasterises it and the script pads it to a square.
  'sing-box': [repo(raw('SagerNet/sing-box/testing/docs/assets/icon.svg'))],
  karing: [
    {
      kind: 'app-store',
      term: 'Karing',
      trackName: 'Karing',
      sellerName: 'SUPERNOVA NEBULA LLC',
      bundleId: 'com.nebula.karing',
    },
  ],
  openclash: [repo(raw('vernesong/OpenClash/master/img/logo.png'))],
  clashmi: [
    {
      kind: 'app-store',
      term: 'ClashMi',
      trackName: 'Clash Mi',
      sellerName: 'SUPERNOVA NEBULA LLC',
      bundleId: 'com.nebula.clashmi',
    },
  ],
  hiddify: [
    {
      kind: 'app-store',
      term: 'Hiddify',
      trackName: 'Hiddify Proxy & VPN',
      sellerName: 'Holistic Resilience',
      bundleId: 'apple.hiddify.com',
    },
  ],
  'clashx-meta': [repo(raw('MetaCubeX/ClashX.Meta/master/ClashX/Images.xcassets/AppIcon.appiconset/icon_512x512.png'))],
  'gui-for-clash': [repo(raw('GUI-for-Cores/GUI.for.Clash/main/build/appicon.png'))],
  'gui-for-singbox': [repo(raw('GUI-for-Cores/GUI.for.SingBox/main/build/appicon.png'))],
  surfboard: [
    {
      // Closed-source Android app: no App Store listing and no public repository, so r3 §1.2 step 2
      // (the lige icon pack) is the first usable source. Qure has no proxy-software logos at all.
      kind: 'icon-pack',
      pack: 'lige',
      url: raw('lige47/QuanX-icon-rule/main/icon/02ProxySoftLogo/Surfboard.png'),
    },
  ],
  'clash-by-hako': [
    {
      // The App Store entry is titled "Clash - Rule Based Proxy"; the bundle id `com.hako.network`
      // is the identifier that ties it to Hako, so the id is part of the verification below.
      kind: 'app-store',
      term: 'Clash - Rule Based Proxy',
      trackName: 'Clash - Rule Based Proxy',
      sellerName: 'OmniWide Media Limited',
      bundleId: 'com.hako.network',
    },
  ],
  'loon-lite': [
    {
      kind: 'app-store',
      term: 'Loon Lite',
      trackName: 'Loon Lite',
      sellerName: 'Loon Lab Limited',
      bundleId: 'com.loon.LoonLite',
    },
  ],
};

function repo(url: string): RepoCandidate {
  return { kind: 'repo', url };
}

type AppStoreResult = {
  trackName?: string;
  sellerName?: string;
  bundleId?: string;
  artworkUrl512?: string;
  artworkUrl100?: string;
};

type FetchedIcon = {
  appId: string;
  appName: string;
  sourceUrl: string;
  sourceType: 'App Store' | 'official repository' | 'Qure' | 'lige';
  sizes: number[];
};

type OriginalIconEntry = {
  svgPath: string;
  created: string;
};

type OriginalIcon = {
  appId: string;
  appName: string;
  svgPath: string;
  created: string;
};

/**
 * Project-original identification icons (non-official, created for this project).
 * Pre-rendered offline from local SVGs; never fetched from the network and never pruned.
 */
const ORIGINAL_ICONS: Readonly<Record<string, OriginalIconEntry>> = {
  nikki: { svgPath: 'assets/app-icons/original/nikki.svg', created: ORIGINAL_CREATED_ON },
  shellcrash: { svgPath: 'assets/app-icons/original/shellcrash.svg', created: ORIGINAL_CREATED_ON },
  homeproxy: { svgPath: 'assets/app-icons/original/homeproxy.svg', created: ORIGINAL_CREATED_ON },
};

function assertAllowedUrl(url: string): void {
  const host = new URL(url).hostname;
  if (!ALLOWED_HOSTS.some((pattern) => pattern.test(host))) {
    throw new Error(`refusing to download from ${host}: not a whitelisted icon source`);
  }
}

async function download(url: string): Promise<Uint8Array> {
  assertAllowedUrl(url);
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { 'user-agent': 'private-rules-app-icon-fetcher' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** App Store artwork, matched on track name, seller name and bundle id so namesakes are skipped. */
async function resolveAppStore(candidate: AppStoreCandidate): Promise<{ url: string; note: string }> {
  const entity = candidate.entity ?? 'software';
  const endpoint = `https://itunes.apple.com/search?term=${encodeURIComponent(candidate.term)}&entity=${entity}&country=us&limit=25`;
  const response = await fetch(endpoint, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { 'user-agent': 'private-rules-app-icon-fetcher' },
  });
  if (response.status === 429) throw new Error('App Store rate limited (429), retry later');
  if (!response.ok) throw new Error(`iTunes Search API HTTP ${response.status}`);
  const payload = (await response.json()) as { results?: AppStoreResult[] };
  const match = (payload.results ?? []).find(
    (result) =>
      result.trackName === candidate.trackName &&
      result.sellerName === candidate.sellerName &&
      result.bundleId === candidate.bundleId,
  );
  if (!match) throw new Error(`no App Store result matched ${candidate.trackName} / ${candidate.sellerName}`);
  if (!match.artworkUrl512) throw new Error(`App Store result for ${candidate.trackName} has no artworkUrl512`);
  return { url: match.artworkUrl512, note: match.bundleId ?? '' };
}

async function sips(args: readonly string[]): Promise<void> {
  await execFileAsync('sips', [...args], { timeout: SIPS_TIMEOUT_MS });
}

async function imageSize(file: string): Promise<{ width: number; height: number }> {
  const { stdout } = await execFileAsync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file], {
    timeout: SIPS_TIMEOUT_MS,
  });
  const width = Number(/pixelWidth:\s*(\d+)/.exec(stdout)?.[1] ?? 0);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(stdout)?.[1] ?? 0);
  return { width, height };
}

/** Normalises any source image to a square PNG master so every raster keeps the original aspect. */
async function toSquareMaster(sourceFile: string, workDir: string): Promise<string> {
  const master = join(workDir, 'master.png');
  await sips(['-s', 'format', 'png', '-Z', '512', sourceFile, '--out', master]);
  const { width, height } = await imageSize(master);
  if (!width || !height) throw new Error(`sips could not read ${sourceFile}`);
  if (width === height) return master;
  const edge = Math.max(width, height);
  const padded = join(workDir, 'master-square.png');
  await sips([
    '-s',
    'format',
    'png',
    '--padToHeightWidth',
    String(edge),
    String(edge),
    '--padColor',
    'ffffff',
    master,
    '--out',
    padded,
  ]);
  return padded;
}

type VariantResult = { size: number; bytes: number };

async function writeVariants(
  master: string,
  appId: string,
  workDir: string,
): Promise<{ produced: VariantResult[]; dropped: number[] }> {
  const produced: VariantResult[] = [];
  const dropped: number[] = [];
  for (const variant of VARIANTS) {
    let written: VariantResult | null = null;
    for (const edge of variant.ladder) {
      const target = join(workDir, `${appId}-${variant.size}.png`);
      await sips(['-s', 'format', 'png', '--resampleHeightWidth', String(edge), String(edge), master, '--out', target]);
      const bytes = (await stat(target)).size;
      if (bytes <= variant.limitBytes) {
        written = { size: variant.size, bytes };
        break;
      }
    }
    if (!written) {
      dropped.push(variant.size);
      continue;
    }
    const destination = join(OUT_DIR, `${appId}-${variant.size}.png`);
    await copyFile(join(workDir, `${appId}-${variant.size}.png`), destination);
    produced.push(written);
  }
  return { produced, dropped };
}

function extensionFor(bytes: Uint8Array, url: string): string {
  const path = new URL(url).pathname;
  const ext = extname(path).toLowerCase();
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.svg' || ext === '.webp') return ext;
  // App Store artwork URLs end in `/512x512bb.jpg`; keep a sane default for extensionless paths.
  return '.jpg';
}

async function fetchOne(
  appId: string,
  appName: string,
  candidates: readonly IconCandidate[],
): Promise<FetchedIcon | null> {
  for (const candidate of candidates) {
    const workDir = await mkdtemp(join(tmpdir(), `app-icon-${appId}-`));
    try {
      let sourceUrl: string;
      let sourceType: FetchedIcon['sourceType'];
      if (candidate.kind === 'app-store') {
        const resolved = await resolveAppStore(candidate);
        sourceUrl = resolved.url;
        sourceType = 'App Store';
      } else {
        sourceUrl = candidate.url;
        sourceType = candidate.kind === 'repo' ? 'official repository' : candidate.pack === 'qure' ? 'Qure' : 'lige';
      }
      const bytes = await download(sourceUrl);
      const sourceFile = join(workDir, `source${extensionFor(bytes, sourceUrl)}`);
      await writeFile(sourceFile, bytes);
      const master = await toSquareMaster(sourceFile, workDir);
      const { produced, dropped } = await writeVariants(master, appId, workDir);
      if (!produced.length) throw new Error('every size exceeded its byte budget');
      if (dropped.length) console.warn(`[warn] ${appId}: dropped ${dropped.join(', ')}px variant (over budget)`);
      console.info(
        `[ok] ${appId} (${appName}) <- ${sourceType}: ${sourceUrl} [${produced
          .map((item) => `${item.size}px ${(item.bytes / 1024).toFixed(1)}KB`)
          .join(', ')}]`,
      );
      return { appId, appName, sourceUrl, sourceType, sizes: produced.map((item) => item.size) };
    } catch (error) {
      console.warn(`[skip] ${appId}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }
  return null;
}

/** Removes leftovers for apps that lost their icon source, so the folder always matches SOURCES.md. */
async function pruneStale(appIdsWithIcons: ReadonlySet<string>): Promise<void> {
  const files = await readdir(OUT_DIR);
  for (const file of files) {
    const match = /^(.+)-(64|128)\.png$/.exec(file);
    if (!match) continue;
    if (!appIdsWithIcons.has(match[1])) {
      await rm(join(OUT_DIR, file), { force: true });
      console.info(`[prune] removed stale ${file}`);
    }
  }
}

async function verifyOriginalIcon(appId: string, appName: string, entry: OriginalIconEntry): Promise<OriginalIcon> {
  const svgFile = join(ROOT, entry.svgPath);
  const svgStat = await stat(svgFile).catch(() => null);
  if (!svgStat || svgStat.size === 0) {
    throw new Error(`missing or empty original SVG ${entry.svgPath} for ${appId}`);
  }
  for (const variant of VARIANTS) {
    const pngName = `${appId}-${variant.size}.png`;
    const pngStat = await stat(join(OUT_DIR, pngName)).catch(() => null);
    if (!pngStat || pngStat.size === 0) {
      throw new Error(
        `missing pre-rendered original PNG public/app-icons/${pngName}; render from ${entry.svgPath} offline rather than downloading`,
      );
    }
  }
  console.info(`[original] ${appId} (${appName}) <- ${entry.svgPath} [64px, 128px preserved]`);
  return { appId, appName, svgPath: entry.svgPath, created: entry.created };
}

/**
 * Why the remaining apps have no artwork. Kept next to the fetch table so a future reviewer does not
 * retry the same dead ends: no App Store listing, no logo file in the official repository, and no
 * same-name entry in Qure or lige (both indexes were checked by name on 2026-11-28).
 */
const BADGE_REASONS: Readonly<Record<string, string>> = {
  sparkle: 'no verified official repository, no App Store listing, not in Qure or lige',
};

type BadgeApp = { appId: string; appName: string; reason: string };

function renderSources(
  icons: readonly FetchedIcon[],
  originalIcons: readonly OriginalIcon[],
  withoutIcon: readonly BadgeApp[],
): string {
  const lines = [
    '# App icon sources',
    '',
    'Icons are used only to indicate which software this project is compatible with (nominative use).',
    'They are never recoloured or turned into this project’s own identity, and all rights stay with the',
    'respective app owners. Generated by `pnpm exec tsx scripts/fetch-app-icons.ts`; do not edit by hand.',
    '',
    `Fetched on ${FETCHED_ON}. Files are PNG (r3 §1.2 asked for WebP; no WebP encoder is available here`,
    'and adding a dependency is out of scope), 64px and 128px, ≤ 6KB and ≤ 12KB per file.',
    '',
    '| App | Source URL | Source type | Fetched |',
    '| --- | --- | --- | --- |',
  ];
  for (const icon of [...icons].sort((a, b) => a.appId.localeCompare(b.appId))) {
    lines.push(`| ${icon.appName} (\`${icon.appId}\`) | ${icon.sourceUrl} | ${icon.sourceType} | ${FETCHED_ON} |`);
  }
  lines.push('');
  lines.push('## Project-original identification icons');
  lines.push('');
  lines.push(
    'The following icons are original identification illustrations created for this project (source SVGs in `assets/app-icons/original/`), not official logos, trademarks, or endorsed artwork of the respective upstream projects.',
  );
  lines.push('');
  lines.push('| App | Source SVG | Source type | Created |');
  lines.push('| --- | --- | --- | --- |');
  for (const entry of [...originalIcons].sort((a, b) => a.appId.localeCompare(b.appId))) {
    lines.push(
      `| ${entry.appName} (\`${entry.appId}\`) | \`${entry.svgPath}\` | project-original (non-official) | ${entry.created} |`,
    );
  }
  lines.push('');
  lines.push('## Apps that keep the letter badge');
  lines.push('');
  if (!withoutIcon.length) {
    lines.push('None: every app in the catalog has artwork.');
  } else {
    lines.push('No official artwork could be fetched for these apps, and no Qure/lige match was found.');
    lines.push('They keep the letter badge rather than borrowing artwork from a third-party site.');
    lines.push('');
    for (const entry of [...withoutIcon].sort((a, b) => a.appId.localeCompare(b.appId))) {
      lines.push(`- ${entry.appName} (\`${entry.appId}\`): ${entry.reason}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

async function run(): Promise<void> {
  const only = new Set(process.argv.slice(2).filter((argument) => !argument.startsWith('-')));
  await mkdir(OUT_DIR, { recursive: true });

  const targets = APPS.filter((app) => only.size === 0 || only.has(app.id));
  const icons: FetchedIcon[] = [];
  const originalIcons: OriginalIcon[] = [];
  const withoutIcon: BadgeApp[] = [];

  for (const app of targets) {
    const original = ORIGINAL_ICONS[app.id];
    if (original) {
      originalIcons.push(await verifyOriginalIcon(app.id, app.name, original));
      continue;
    }
    const candidates = ICON_CANDIDATES[app.id] ?? [];
    const reason = BADGE_REASONS[app.id] ?? 'no official artwork and no Qure/lige match';
    if (!candidates.length) {
      withoutIcon.push({ appId: app.id, appName: app.name, reason });
      console.info(`[badge] ${app.id} (${app.name}): ${reason}`);
      continue;
    }
    const icon = await fetchOne(app.id, app.name, candidates);
    if (icon) icons.push(icon);
    else withoutIcon.push({ appId: app.id, appName: app.name, reason });
  }

  // A filtered run only refreshes the named apps; pruning or rewriting SOURCES.md then would delete
  // the rest of the set and corrupt the full manifest.
  if (only.size === 0) {
    const keepIds = new Set([...icons.map((icon) => icon.appId), ...originalIcons.map((icon) => icon.appId)]);
    await pruneStale(keepIds);
    await writeFile(SOURCES_FILE, renderSources(icons, originalIcons, withoutIcon), 'utf8');
  }

  console.info('');
  console.info(
    `Wrote ${icons.length} fetched app icons and preserved ${originalIcons.length} project-original icons in public/app-icons (${withoutIcon.length} keep the letter badge).`,
  );
  console.info(`Sources: ${SOURCES_FILE}${only.size > 0 ? ' (preserved on filtered run)' : ''}`);
  const mismatched = icons.filter((icon) => {
    const app = APPS.find((entry) => entry.id === icon.appId);
    const expected = `/app-icons/${icon.appId}-128.png`;
    return app && app.icon !== expected;
  });
  if (mismatched.length) {
    console.info('');
    console.info('Register these paths in src/shared/apps.ts `icon`:');
    for (const icon of mismatched) console.info(`  ${icon.appId}: '/app-icons/${icon.appId}-128.png'`);
  }
}

run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
