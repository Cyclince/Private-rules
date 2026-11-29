import { Hono } from 'hono';
import {
  getPullStatsSummary,
  PULL_STATS_MAX_WINDOW_DAYS,
  PULL_STATS_WINDOW_DAYS,
  type PullStatsSummary,
} from '../../application/stats/pull-stats';
import { requireAuth } from '../../lib/auth';
import { json } from '../../lib/response';
import type { AppBindings } from '../helpers';

function parseDays(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return PULL_STATS_WINDOW_DAYS;
  return Math.min(PULL_STATS_MAX_WINDOW_DAYS, parsed);
}

/**
 * Read-only aggregate pull statistics (beta.4 W3b). Returns only daily totals,
 * per-link totals and the latest pull per link — never an IP address, a raw
 * User-Agent or a token. Readable by every authenticated role, including
 * Telegram sessions, because it contains no secrets or infrastructure settings.
 */
export const statsRoutes = new Hono<AppBindings>().get('/api/stats/pulls', requireAuth, async (c) => {
  const summary: PullStatsSummary = await getPullStatsSummary(c.env, {
    days: parseDays(c.req.query('days')),
  });
  return json(summary);
});
