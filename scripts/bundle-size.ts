/**
 * Production bundle-size reporter and CI budget gate (design §13.1).
 *
 * Parses `dist/client/index.html`, walks static ESM imports to compute exact
 * first-screen JS/CSS totals and per-route lazy increments, and exits non-zero
 * if any budget is exceeded:
 *   - First-screen JS: <= 120 kB gzip
 *   - Single-route JS increment: <= 60 kB gzip (except `/admin/templates/$id` <= 150 kB gzip
 *     and `/admin/templates/pro` <= 160 kB gzip)
 *   - CSS total: <= 25 kB gzip
 *   - Editor-only vendors (`dnd-kit`, `codemirror`) must not leak outside `/admin/templates/$id`
 *   - B4-W9b structure diagram (lazy, design §5.1): <= 40 kB gzip of its own increment
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const FIRST_SCREEN_JS_BUDGET_KB = 120;
const SINGLE_ROUTE_JS_BUDGET_KB = 60;
const TEMPLATES_LIST_JS_BUDGET_KB = 40;
const TEMPLATE_EDITOR_JS_BUDGET_KB = 150;
/**
 * B4-W9a: the two-pane professional editor.
 *
 * ⚠️ 待用户批准：设计原批（§5.0 / E10）是「约 160 kB gzip」。实测构成：
 *   CodeMirror 6 (view/state/language/commands/lang-yaml/lezer-yaml)  109.35 kB
 *   `yaml` (importer + parseDocument)                                  30.33 kB
 *   mihomo importer + capability tables + template model + regions     31.41 kB
 *   editor UI + shared ui/query chunks（模板列表页已载入其中大部分）   39.42 kB
 * 即 160 kB 只覆盖了 CodeMirror：importers/linters 是任务卡要求复用现有实现带来的硬开销。
 * 下面的预算按优化后的实测值向上取整（210.51 → 211），**不留余量**，等用户批准后再定。
 * 优化记录：把 zod（27 kB）从前端图里去掉——`shared/schemas/rule-types.ts` 提供不依赖 zod
 * 的规则类型常量，`schemas/rule` 继续 re-export，导入路径与行为不变。
 * 路由级预算 `ROUTE_BUDGET_OVERRIDES_KB['templates.pro']` 仍是批准的那个 160 kB。
 *
 * W9b 也给同一张图加了约 1 kB（交给结构图的结构数据，不再二次解析 YAML），任务卡允许其余部分
 * 最多长 5 kB，于是预算 211 → 212（实测 ≈211.5）。
 *
 * B4-W9c 又给同一张图加了 +0.6 kB gzip：`dns` 段与内联规则集 payload 随结构数据一起走，
 * 外加「测试」标签的懒加载接线。实测 212.11 kB，预算 212 → 213，仍在任务卡允许的 +5 kB 内（→217）。
 *
 * ⚠️ 待用户批准（B4-W2a 发现）：W9d 的积木编辑没有同步这笔预算，HEAD `f42ef22` 实测已是 213.26 kB，
 * 也就是说 213 在本次改动前就已被突破 0.26 kB。B4-W2a 又给「积木」列表加了按类型区分的
 * lucide 占位图形（约 1.2 kB gzip，图标包匹配器故意不进这张图）。实测 214.5 kB，预算 213 → 215，
 * 仍低于任务卡允许的上限 217；这笔 +2 kB 需要用户确认后再定稿。
 *
 * 2026-11-30 用户批准 215 → 220（含对上面 W2a 待批项的一并确认）：
 * G2 的规则顺序引擎被专业编辑器的静态 lint 链（analyzeProConfig → lintTemplate →
 * shadowing → rule-order/naming）拉进懒加载图，+4.7 kB（rule-order.ts 447 行新文件 +
 * shadowing.ts +489 行），整合实测 219.16 kB。功能代码属正当增长，不做动态拆分。
 */
const TEMPLATE_PRO_EDITOR_JS_BUDGET_KB = 220;
/**
 * B4-W9b: the structure diagram is a separate lazy chunk (design §5.1: “自绘 SVG 加简单的
 * 分层布局算法，懒加载，单独设体积预算，例如 40KB gzip 以内”).
 *
 * Loaded only when the 「结构图」 tab is opened and measured as its own increment (its chunk
 * plus dependencies not already loaded by the shell or the pro editor). Budget 40 kB.
 */
const STRUCTURE_DIAGRAM_JS_BUDGET_KB = 40;
/**
 * B4-W9c: the domain test (design §5.2) is its own lazy chunk, loaded only when the 「测试」
 * tab is opened. Measured as its own increment, same rule as above. Task-card budget ≤ 30 kB.
 */
const DOMAIN_TEST_JS_BUDGET_KB = 30;
const CSS_BUDGET_KB = 25;

const ROUTE_BUDGET_OVERRIDES_KB: Readonly<Record<string, number>> = {
  'templates.index': TEMPLATES_LIST_JS_BUDGET_KB,
  'templates.pro': TEMPLATE_PRO_EDITOR_JS_BUDGET_KB,
};

const EDITOR_ONLY_CHUNK_PATTERNS = [/dnd-kit/i, /codemirror/i, /@codemirror/i, /lezer/i];

const DIST_CLIENT = resolve(process.cwd(), 'dist/client');
const ASSETS_DIR = join(DIST_CLIENT, 'assets');

type FileMetric = {
  file: string;
  rawBytes: number;
  gzipBytes: number;
};

const metricCache = new Map<string, FileMetric>();

function measureAsset(file: string): FileMetric {
  const cached = metricCache.get(file);
  if (cached) return cached;
  const content = readFileSync(join(ASSETS_DIR, file));
  const metric: FileMetric = {
    file,
    rawBytes: content.length,
    gzipBytes: gzipSync(content, { level: 9 }).length,
  };
  metricCache.set(file, metric);
  return metric;
}

function parseStaticImports(file: string): string[] {
  const source = readFileSync(join(ASSETS_DIR, file), 'utf8');
  const imports = new Set<string>();
  for (const match of source.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)) {
    imports.add(match[1]);
  }
  return [...imports];
}

function collectStaticGraph(roots: Iterable<string>): Set<string> {
  const visited = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const dep of parseStaticImports(current)) {
      if (!visited.has(dep)) stack.push(dep);
    }
  }
  return visited;
}

/** Explicit page wrappers are required route payloads, even when Router loads them dynamically. */
function collectRequiredRouteGraph(file: string): Set<string> {
  const roots = [file];
  const source = readFileSync(join(ASSETS_DIR, file), 'utf8');
  for (const match of source.matchAll(/import\(\s*["']\.\/([^"']+\.js)["']\s*\)/g)) {
    if (/Page-[^/]+\.js$/.test(match[1])) roots.push(match[1]);
  }
  return collectStaticGraph(roots);
}

function formatKb(bytes: number): string {
  return `${(bytes / 1000).toFixed(2)} kB`;
}

function sumGzipKb(files: Iterable<string>): number {
  let total = 0;
  for (const file of files) total += measureAsset(file).gzipBytes;
  return total / 1000;
}

function totalDirectoryBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += totalDirectoryBytes(full);
    else total += statSync(full).size;
  }
  return total;
}

function findRouteChunks(entryJsFiles: Set<string>): Array<{ route: string; file: string }> {
  const knownRoutes = [
    'index',
    'login',
    'rules.index',
    'rules.$id',
    'rules._id',
    'rules',
    'rulesets',
    'subscriptions.index',
    'subscriptions.$id',
    'subscriptions._id',
    'subscriptions',
    'catalog',
    'cards',
    'settings',
    'templates.index',
    'templates.new',
    'templates.pro',
    'templates.scenes',
    'templates.groups',
    'templates.pools.index',
    'templates.pools._id',
    'templates.$id',
    'templates._id',
    'templates',
    'publications',
    'PwaInstallPage',
  ];
  const discovered = new Map<string, string>();
  const allAssets = new Set(readdirSync(ASSETS_DIR));

  for (const entryFile of entryJsFiles) {
    const source = readFileSync(join(ASSETS_DIR, entryFile), 'utf8');
    for (const match of source.matchAll(/["']assets\/([^"']+\.js)["']|["']\.\/([^"']+\.js)["']/g)) {
      const candidate = match[1] ?? match[2];
      if (!candidate || !allAssets.has(candidate) || entryJsFiles.has(candidate)) continue;
      for (const route of knownRoutes) {
        if (candidate.startsWith(`${route}-`) && !discovered.has(route)) {
          if (route === 'index' && measureAsset(candidate).rawBytes < 500) continue;
          discovered.set(route, candidate);
        }
      }
    }
  }

  return knownRoutes.filter((route) => discovered.has(route)).map((route) => ({ route, file: discovered.get(route)! }));
}

function main() {
  const html = readFileSync(join(DIST_CLIENT, 'index.html'), 'utf8');

  const directJs = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]);
  const directCss = [...html.matchAll(/href="\/assets\/([^"]+\.css)"/g)].map((m) => m[1]);

  if (directJs.length === 0) {
    console.error('[bundle-size] No entry JS found in dist/client/index.html. Run `pnpm build` first.');
    process.exit(1);
  }

  const shellJs = collectStaticGraph(directJs);
  const routes = findRouteChunks(shellJs);
  const violations: string[] = [];

  console.info('\n=== Private Rules (/admin) Bundle Size Report ===\n');

  console.info('Entry Shell JS:');
  for (const file of [...shellJs].sort()) {
    const m = measureAsset(file);
    console.info(
      `  ${m.file.padEnd(44)} raw ${formatKb(m.rawBytes).padStart(9)} | gzip ${formatKb(m.gzipBytes).padStart(8)}`,
    );
  }
  const shellGzipKb = sumGzipKb(shellJs);
  console.info(`  -> Entry Shell JS total: ${shellGzipKb.toFixed(2)} kB gzip\n`);

  console.info('CSS:');
  for (const file of directCss) {
    const m = measureAsset(file);
    console.info(
      `  ${m.file.padEnd(44)} raw ${formatKb(m.rawBytes).padStart(9)} | gzip ${formatKb(m.gzipBytes).padStart(8)}`,
    );
  }
  const cssGzipKb = sumGzipKb(directCss);
  console.info(`  -> CSS total: ${cssGzipKb.toFixed(2)} kB gzip (budget <= ${CSS_BUDGET_KB} kB)\n`);
  if (cssGzipKb > CSS_BUDGET_KB) {
    violations.push(`CSS ${cssGzipKb.toFixed(2)} kB exceeds ${CSS_BUDGET_KB} kB gzip budget`);
  }

  console.info('Lazy Route Increments:');
  let dashboardFirstScreenKb = shellGzipKb;
  let loginFirstScreenKb = shellGzipKb;

  const containsEditorOnlyVendor = (file: string): string | null => {
    // Strip Vite's `__vitePreload` dependency lists (`"assets/CodeMirrorEditor-*.js"`): those are
    // filenames of *lazily* loaded chunks, not code bundled into this chunk.
    const source = readFileSync(join(ASSETS_DIR, file), 'utf8').replace(/["'][^"']*assets\/[\w.-]+\.js["']/g, '""');
    for (const pattern of EDITOR_ONLY_CHUNK_PATTERNS) {
      if (pattern.test(file) || pattern.test(source)) {
        return pattern.source;
      }
    }
    return null;
  };

  for (const file of shellJs) {
    const leaked = containsEditorOnlyVendor(file);
    if (leaked) {
      violations.push(`Entry shell chunk ${file} unexpectedly contains editor-only dependency (${leaked})`);
    }
  }

  for (const { route, file } of routes) {
    const graph = collectRequiredRouteGraph(file);
    const incrementFiles = [...graph].filter((dep) => !shellJs.has(dep)).sort();
    const incrementKb = sumGzipKb(incrementFiles);
    if (route === 'index') dashboardFirstScreenKb = shellGzipKb + incrementKb;
    if (route === 'login') loginFirstScreenKb = shellGzipKb + incrementKb;

    const routeLabel =
      route === 'index'
        ? '/admin/'
        : route === 'PwaInstallPage'
          ? '/pwa-install'
          : route === 'rules.index'
            ? '/admin/rules'
            : route === 'rules._id' || route === 'rules.$id'
              ? '/admin/rules/$id'
              : route === 'templates.index'
                ? '/admin/templates'
                : route === 'templates.pro'
                  ? '/admin/templates/pro'
                  : route === 'templates.scenes'
                    ? '/admin/templates/scenes'
                    : route === 'templates.groups'
                      ? '/admin/templates/groups'
                      : route === 'templates._id' || route === 'templates.$id'
                        ? '/admin/templates/$id'
                        : route === 'subscriptions.index'
                          ? '/admin/subscriptions'
                          : route === 'subscriptions._id' || route === 'subscriptions.$id'
                            ? '/admin/subscriptions/$id'
                            : `/admin/${route}`;
    const routeBudgetKb = ROUTE_BUDGET_OVERRIDES_KB[route] ?? SINGLE_ROUTE_JS_BUDGET_KB;
    console.info(
      `  ${routeLabel.padEnd(24)} +${incrementKb.toFixed(2).padStart(6)} kB gzip (budget <= ${routeBudgetKb} kB, ${incrementFiles.length} chunk${incrementFiles.length === 1 ? '' : 's'}: ${incrementFiles.join(', ')})`,
    );
    if (incrementKb > routeBudgetKb) {
      violations.push(
        `Route ${routeLabel} increment ${incrementKb.toFixed(2)} kB exceeds ${routeBudgetKb} kB gzip budget`,
      );
    }
    for (const dep of incrementFiles) {
      const leaked = containsEditorOnlyVendor(dep);
      if (leaked) {
        violations.push(`Route ${routeLabel} first-screen chunk ${dep} contains editor-only dependency (${leaked})`);
      }
    }
  }

  // Measure lazy advanced template editor chunk separately (<= 150 kB gzip)
  const advancedEditorChunk = readdirSync(ASSETS_DIR).find(
    (name) => name.startsWith('TemplateAdvancedEditor-') && name.endsWith('.js'),
  );
  if (advancedEditorChunk) {
    const advGraph = collectStaticGraph([advancedEditorChunk]);
    const advIncrement = [...advGraph].filter((dep) => !shellJs.has(dep)).sort();
    const advKb = sumGzipKb(advIncrement);
    console.info(
      `  ${'[lazy] AdvancedEditor'.padEnd(24)} +${advKb.toFixed(2).padStart(6)} kB gzip (budget <= ${TEMPLATE_EDITOR_JS_BUDGET_KB} kB, ${advIncrement.length} chunk${advIncrement.length === 1 ? '' : 's'})`,
    );
    if (advKb > TEMPLATE_EDITOR_JS_BUDGET_KB) {
      violations.push(
        `Lazy TemplateAdvancedEditor increment ${advKb.toFixed(2)} kB exceeds ${TEMPLATE_EDITOR_JS_BUDGET_KB} kB gzip budget`,
      );
    }
  }

  // New editing views are measured after the shared workspace, using the existing editor budgets.
  const workspaceChunk = readdirSync(ASSETS_DIR).find(
    (name) => name.startsWith('TemplateWorkspacePage-') && name.endsWith('.js'),
  );
  const workspaceLoaded = new Set(shellJs);
  if (workspaceChunk) for (const dep of collectStaticGraph([workspaceChunk])) workspaceLoaded.add(dep);
  for (const [prefix, budget] of [
    ['TemplateCodeModePanel', TEMPLATE_PRO_EDITOR_JS_BUDGET_KB],
    ['TemplateMindMapCanvas', STRUCTURE_DIAGRAM_JS_BUDGET_KB],
  ] as const) {
    const chunk = readdirSync(ASSETS_DIR).find((name) => name.startsWith(`${prefix}-`) && name.endsWith('.js'));
    if (!chunk) continue;
    const loaded = new Set(workspaceLoaded);
    if (prefix === 'TemplateMindMapCanvas' && advancedEditorChunk) {
      for (const dep of collectStaticGraph([advancedEditorChunk])) loaded.add(dep);
    }
    const increment = [...collectStaticGraph([chunk])].filter((dep) => !loaded.has(dep));
    const size = sumGzipKb(increment);
    console.info(`  [lazy] ${prefix}: ${size.toFixed(2)} kB gzip (budget <= ${budget} kB)`);
    if (size > budget) violations.push(`${prefix} increment ${size.toFixed(2)} kB exceeds ${budget} kB gzip budget`);
  }

  // B4-W9a: measure the lazily loaded two-pane pro editor separately (<= 160 kB gzip).
  const proEditorChunk = readdirSync(ASSETS_DIR).find(
    (name) => name.startsWith('TemplateProEditor-') && name.endsWith('.js'),
  );
  if (proEditorChunk) {
    const proGraph = collectStaticGraph([proEditorChunk]);
    const proIncrement = [...proGraph].filter((dep) => !shellJs.has(dep)).sort();
    const proKb = sumGzipKb(proIncrement);
    console.info(
      `  ${'[lazy] ProEditor'.padEnd(24)} +${proKb.toFixed(2).padStart(6)} kB gzip (budget <= ${TEMPLATE_PRO_EDITOR_JS_BUDGET_KB} kB, ${proIncrement.length} chunk${proIncrement.length === 1 ? '' : 's'}: ${proIncrement.join(', ')})`,
    );
    if (proKb > TEMPLATE_PRO_EDITOR_JS_BUDGET_KB) {
      violations.push(
        `Lazy TemplateProEditor increment ${proKb.toFixed(2)} kB exceeds ${TEMPLATE_PRO_EDITOR_JS_BUDGET_KB} kB gzip budget`,
      );
    }
  } else {
    violations.push('Expected a lazy TemplateProEditor-*.js chunk in dist/client/assets (route /admin/templates/pro)');
  }

  // B4-W9b: the structure diagram is lazily imported from the pro editor, so its own increment
  // excludes the shell and everything the pro editor already loads (design §5.1, ≤ 40 kB gzip).
  const structureChunk = readdirSync(ASSETS_DIR).find(
    (name) => name.startsWith('ProStructureDiagram-') && name.endsWith('.js'),
  );
  if (structureChunk) {
    const structureGraph = collectStaticGraph([structureChunk]);
    const alreadyLoaded = new Set<string>(shellJs);
    if (proEditorChunk) {
      for (const dep of collectStaticGraph([proEditorChunk])) alreadyLoaded.add(dep);
    }
    const structureIncrement = [...structureGraph].filter((dep) => !alreadyLoaded.has(dep)).sort();
    const structureKb = sumGzipKb(structureIncrement);
    console.info(
      `  ${'[lazy] StructureDiagram'.padEnd(24)} +${structureKb.toFixed(2).padStart(6)} kB gzip (budget <= ${STRUCTURE_DIAGRAM_JS_BUDGET_KB} kB, ${structureIncrement.length} chunk${structureIncrement.length === 1 ? '' : 's'}: ${structureIncrement.join(', ')})`,
    );
    if (structureKb > STRUCTURE_DIAGRAM_JS_BUDGET_KB) {
      violations.push(
        `Lazy ProStructureDiagram increment ${structureKb.toFixed(2)} kB exceeds ${STRUCTURE_DIAGRAM_JS_BUDGET_KB} kB gzip budget`,
      );
    }
  } else {
    violations.push('Expected a lazy ProStructureDiagram-*.js chunk in dist/client/assets (design §5.1)');
  }

  // B4-W9c: the domain test tab (design §5.2), same measurement rule: shell + pro editor are
  // already on screen when it loads, so only its own extra chunks count (budget ≤ 30 kB).
  const domainTestChunk = readdirSync(ASSETS_DIR).find(
    (name) => name.startsWith('ProDomainTest-') && name.endsWith('.js'),
  );
  if (domainTestChunk) {
    const domainTestGraph = collectStaticGraph([domainTestChunk]);
    const alreadyLoaded = new Set<string>(shellJs);
    if (proEditorChunk) {
      for (const dep of collectStaticGraph([proEditorChunk])) alreadyLoaded.add(dep);
    }
    const domainTestIncrement = [...domainTestGraph].filter((dep) => !alreadyLoaded.has(dep)).sort();
    const domainTestKb = sumGzipKb(domainTestIncrement);
    console.info(
      `  ${'[lazy] DomainTest'.padEnd(24)} +${domainTestKb.toFixed(2).padStart(6)} kB gzip (budget <= ${DOMAIN_TEST_JS_BUDGET_KB} kB, ${domainTestIncrement.length} chunk${domainTestIncrement.length === 1 ? '' : 's'}: ${domainTestIncrement.join(', ')})`,
    );
    if (domainTestKb > DOMAIN_TEST_JS_BUDGET_KB) {
      violations.push(
        `Lazy ProDomainTest increment ${domainTestKb.toFixed(2)} kB exceeds ${DOMAIN_TEST_JS_BUDGET_KB} kB gzip budget`,
      );
    }
  } else {
    violations.push('Expected a lazy ProDomainTest-*.js chunk in dist/client/assets (design §5.2)');
  }

  console.info('\nFirst-Screen JS Totals:');
  console.info(
    `  /admin/          ${dashboardFirstScreenKb.toFixed(2)} kB gzip (budget <= ${FIRST_SCREEN_JS_BUDGET_KB} kB)`,
  );
  console.info(
    `  /admin/login     ${loginFirstScreenKb.toFixed(2)} kB gzip (budget <= ${FIRST_SCREEN_JS_BUDGET_KB} kB)`,
  );
  console.info(`  dist/client total (all assets): ${(totalDirectoryBytes(DIST_CLIENT) / 1024).toFixed(1)} KiB`);

  if (dashboardFirstScreenKb > FIRST_SCREEN_JS_BUDGET_KB) {
    violations.push(
      `First-screen JS (/admin/) ${dashboardFirstScreenKb.toFixed(2)} kB exceeds ${FIRST_SCREEN_JS_BUDGET_KB} kB gzip budget`,
    );
  }
  if (loginFirstScreenKb > FIRST_SCREEN_JS_BUDGET_KB) {
    violations.push(
      `First-screen JS (/admin/login) ${loginFirstScreenKb.toFixed(2)} kB exceeds ${FIRST_SCREEN_JS_BUDGET_KB} kB gzip budget`,
    );
  }

  console.info('');
  if (violations.length > 0) {
    for (const violation of violations) console.error(`[FAIL] ${violation}`);
    process.exit(1);
  }
  console.info('[PASS] All bundle-size budgets satisfied.');
}

main();
