import { BUILTIN_CATALOG } from '../src/builtin/catalog';

const CONCURRENCY = 6;
const REQUEST_TIMEOUT_MS = 15_000;

type CheckResult = {
  id: string;
  provider: string;
  sourceUrl: string;
  status: number | null;
  ok: boolean;
  error?: string;
};

async function checkEntry(entry: (typeof BUILTIN_CATALOG)[number]): Promise<CheckResult> {
  try {
    const response = await fetch(entry.sourceUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return {
      id: entry.id,
      provider: entry.provider,
      sourceUrl: entry.sourceUrl,
      status: response.status,
      ok: response.status === 200,
    };
  } catch (err) {
    return {
      id: entry.id,
      provider: entry.provider,
      sourceUrl: entry.sourceUrl,
      status: null,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function run(): Promise<void> {
  const results: CheckResult[] = new Array(BUILTIN_CATALOG.length);
  let cursor = 0;

  async function worker() {
    while (cursor < BUILTIN_CATALOG.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await checkEntry(BUILTIN_CATALOG[idx]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, BUILTIN_CATALOG.length) }, () => worker()));

  const failures = results.filter((item) => !item.ok);
  for (const item of failures) {
    const detail = item.status !== null ? `HTTP ${item.status}` : `ERROR (${item.error ?? 'unknown'})`;
    console.error(`[FAIL] ${item.id} (${item.provider}) -> ${detail} ${item.sourceUrl}`);
  }

  if (failures.length > 0) {
    console.error(`Catalog upstream check failed: ${failures.length}/${results.length} entries returned non-200.`);
    process.exit(1);
  }

  console.info(`Catalog upstream check passed: ${results.length}/${results.length} entries returned HTTP 200.`);
}

void run();
