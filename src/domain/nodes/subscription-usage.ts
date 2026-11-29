/**
 * Airport subscription traffic / expiry (`subscription-userinfo` response header).
 *
 * Pure, dependency-free helpers shared by the subscription fetcher, the Telegram
 * bot, notifications, and the web overview. Everything here is best-effort: a
 * malformed header never throws and never blocks node retrieval (design §C.2/C.3).
 */

export type SubscriptionUsage = {
  uploadBytes: number | null;
  downloadBytes: number | null;
  totalBytes: number | null;
  /** ISO-8601 timestamp of the billing expiry, or null when the provider omits it. */
  expireAt: string | null;
};

export type StoredSubscriptionUsage = SubscriptionUsage & {
  periodKey: string;
  observedAt: string;
};

export const SUBSCRIPTION_ALERT_KINDS = [
  'traffic80',
  'traffic95',
  'expire7',
  'expire1',
  'sync_failed',
  'node_drop',
] as const;

export type SubscriptionAlertKind = (typeof SUBSCRIPTION_ALERT_KINDS)[number];

export type SubscriptionAlertEvaluation = {
  /** Every threshold this observation has crossed (used to mark them handled). */
  reached: SubscriptionAlertKind[];
  /** Alerts worth sending now: at most one per family, highest severity first. */
  send: SubscriptionAlertKind[];
};

export type UsageAlertInput = {
  usage: Pick<SubscriptionUsage, 'uploadBytes' | 'downloadBytes' | 'totalBytes' | 'expireAt'> | null;
  nowMs: number;
  alreadyHandled: ReadonlySet<SubscriptionAlertKind>;
  /** True when the newly fetched node count dropped by 50% or more. */
  nodeDrop?: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_HEADER_LENGTH = 2048;
const NUMERIC_FIELD = /^\d{1,16}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function toByteCount(value: string): number | null {
  if (!NUMERIC_FIELD.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function toExpireIso(value: string): string | null {
  if (NUMERIC_FIELD.test(value)) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
    // Providers are supposed to send Unix seconds; tolerate millisecond stamps.
    const seconds = parsed > 1e11 ? Math.floor(parsed / 1000) : parsed;
    const date = new Date(seconds * 1000);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (ISO_DATE.test(value)) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }
  return null;
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && (trimmed.startsWith('"') || trimmed.startsWith("'"))) {
    const quote = trimmed[0];
    if (trimmed.endsWith(quote)) return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Parses a `subscription-userinfo` header such as
 * `upload=1024; download=2048; total=107374182400; expire=1798761600`.
 *
 * Field names are matched case-insensitively, unknown or invalid fields are
 * ignored, and a header without any usable field returns null.
 */
export function parseSubscriptionUserInfo(raw: string | null | undefined): SubscriptionUsage | null {
  if (typeof raw !== 'string') return null;
  const header = raw.trim();
  if (!header || header.length > MAX_HEADER_LENGTH) return null;

  let uploadBytes: number | null = null;
  let downloadBytes: number | null = null;
  let totalBytes: number | null = null;
  let expireAt: string | null = null;

  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator <= 0) continue;
    const key = part.slice(0, separator).trim().toLowerCase();
    const value = stripQuotes(part.slice(separator + 1));
    if (!value) continue;

    if (key === 'upload') {
      uploadBytes = toByteCount(value);
    } else if (key === 'download') {
      downloadBytes = toByteCount(value);
    } else if (key === 'total') {
      const parsed = toByteCount(value);
      // `total=0` means "unlimited / unknown" in the wild, so it never becomes a denominator.
      totalBytes = parsed !== null && parsed > 0 ? parsed : null;
    } else if (key === 'expire') {
      expireAt = toExpireIso(value);
    }
  }

  if (uploadBytes === null && downloadBytes === null && totalBytes === null && expireAt === null) return null;
  return { uploadBytes, downloadBytes, totalBytes, expireAt };
}

/** Upload + download, or null when the provider sent neither. */
export function usedBytes(usage: SubscriptionUsage | null | undefined): number | null {
  if (!usage) return null;
  if (usage.uploadBytes === null && usage.downloadBytes === null) return null;
  return (usage.uploadBytes ?? 0) + (usage.downloadBytes ?? 0);
}

/** Used / total as a 0..1+ ratio, or null when either side is unknown. */
export function usageRatio(usage: SubscriptionUsage | null | undefined): number | null {
  const used = usedBytes(usage);
  const total = usage?.totalBytes ?? null;
  if (used === null || total === null || total <= 0) return null;
  return used / total;
}

/**
 * Calendar days left until `expireAt` (rounded up). 0 means "within the last
 * day", negative values are already expired. Null when no expiry is known.
 */
export function remainingDays(expireAt: string | null | undefined, nowMs: number): number | null {
  if (!expireAt) return null;
  const expireMs = Date.parse(expireAt);
  if (!Number.isFinite(expireMs)) return null;
  return Math.ceil((expireMs - nowMs) / DAY_MS);
}

/** Human-readable byte size (binary units, one decimal above 1 KB). */
export function formatByteSize(bytes: number | null | undefined): string | null {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unitIndex]}`;
}

/** Truncated percentage for display, e.g. 82 or 96 (may exceed 100 when over quota). */
export function usagePercent(usage: SubscriptionUsage | null | undefined): number | null {
  const ratio = usageRatio(usage);
  if (ratio === null) return null;
  return Math.round(ratio * 100);
}

/** True when the new node count is at most half of the previous non-zero count. */
export function isNodeCountDrop(
  previousCount: number | null | undefined,
  nextCount: number | null | undefined,
): boolean {
  if (typeof previousCount !== 'number' || typeof nextCount !== 'number') return false;
  if (!Number.isFinite(previousCount) || !Number.isFinite(nextCount)) return false;
  if (previousCount <= 0 || nextCount < 0) return false;
  return nextCount <= previousCount * 0.5;
}

/**
 * Billing-period key used to de-duplicate alerts. A new period starts when the
 * provider reports a different total, a different expiry date, or a usage drop
 * (renewal / reset). Otherwise the previous key is kept.
 */
export function deriveUsagePeriodKey(
  previous:
    | {
        periodKey: string;
        uploadBytes: number | null;
        downloadBytes: number | null;
        totalBytes: number | null;
        expireAt: string | null;
      }
    | null
    | undefined,
  current: SubscriptionUsage,
  observedAt: string,
): string {
  const freshKey = `${current.expireAt ?? 'no-expire'}|${current.totalBytes ?? 'no-total'}|${observedAt}`;
  if (!previous) return freshKey;

  const totalChanged = (previous.totalBytes ?? null) !== (current.totalBytes ?? null);
  const expireChanged = (previous.expireAt ?? null) !== (current.expireAt ?? null);
  const previousUsed = usedBytes(previous);
  const currentUsed = usedBytes(current);
  const usageReset = previousUsed !== null && currentUsed !== null && currentUsed < previousUsed;

  if (totalChanged || expireChanged || usageReset) return freshKey;
  return previous.periodKey || freshKey;
}

/** Deterministic monthly fallback for alerts that arrive without usage data. */
export function fallbackPeriodKey(nowMs: number): string {
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `auto:${year}-${month}`;
}

const SEVERITY: readonly SubscriptionAlertKind[] = [
  'traffic95',
  'traffic80',
  'expire1',
  'expire7',
  'node_drop',
  'sync_failed',
];

function family(kind: SubscriptionAlertKind): 'traffic' | 'expiry' | 'health' {
  if (kind === 'traffic80' || kind === 'traffic95') return 'traffic';
  if (kind === 'expire1' || kind === 'expire7') return 'expiry';
  return 'health';
}

/**
 * Decides which traffic / expiry / health thresholds are newly reached and
 * which single alert per family should be sent. Every reached threshold is
 * reported so callers can mark the whole family handled and never repeat it
 * within the same billing period.
 */
export function evaluateUsageAlerts(input: UsageAlertInput): SubscriptionAlertEvaluation {
  const reached = new Set<SubscriptionAlertKind>();

  const ratio = usageRatio(input.usage);
  if (ratio !== null) {
    if (ratio >= 0.8) reached.add('traffic80');
    if (ratio >= 0.95) reached.add('traffic95');
  }

  const days = remainingDays(input.usage?.expireAt ?? null, input.nowMs);
  if (days !== null) {
    if (days <= 7) reached.add('expire7');
    if (days <= 1) reached.add('expire1');
  }

  if (input.nodeDrop) reached.add('node_drop');

  const reachedList = SEVERITY.filter((kind) => reached.has(kind));
  const pending = reachedList.filter((kind) => !input.alreadyHandled.has(kind));
  const usedFamilies = new Set<string>();
  const send: SubscriptionAlertKind[] = [];
  for (const kind of pending) {
    const key = family(kind);
    if (usedFamilies.has(key)) continue;
    usedFamilies.add(key);
    send.push(kind);
  }

  return { reached: reachedList, send };
}
