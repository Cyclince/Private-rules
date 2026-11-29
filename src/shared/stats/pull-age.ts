/**
 * Relative "last pulled" age as a language-neutral value. The web UI and the
 * Telegram bot render it with their own translations, so this stays a pure
 * function with no Intl/locale dependency.
 */
export type PullAge = { unit: 'justNow' | 'minutes' | 'hours' | 'days'; value: number };

export function describePullAge(iso: string | null | undefined, nowMs: number): PullAge | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  const diffMs = Math.max(0, nowMs - time);
  if (diffMs < 60_000) return { unit: 'justNow', value: 0 };
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return { unit: 'minutes', value: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: 'hours', value: hours };
  return { unit: 'days', value: Math.floor(hours / 24) };
}

/** UTC day key (`YYYY-MM-DD`) used by the daily counters and the 30-day cleanup. */
export function pullDayKey(timeMs: number): string {
  return new Date(timeMs).toISOString().slice(0, 10);
}

/** Ascending list of the last `days` UTC day keys, ending with today. */
export function pullDayKeys(nowMs: number, days: number): string[] {
  const count = Math.max(1, Math.floor(days));
  const startOfToday = Date.parse(`${pullDayKey(nowMs)}T00:00:00.000Z`);
  const keys: string[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    keys.push(pullDayKey(startOfToday - offset * 86_400_000));
  }
  return keys;
}
