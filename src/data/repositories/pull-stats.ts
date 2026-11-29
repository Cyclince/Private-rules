import type { PullClientKind } from '../../domain/stats/client-kind';
import type { PullObjectType } from '../../domain/stats/pull-identity';
import type { DatabasePort } from '../../application/ports/database';

export type PullStatsRow = {
  objectType: PullObjectType;
  objectId: string;
  day: string;
  clientKind: PullClientKind;
  pullCount: number;
  notModifiedCount: number;
  lastPulledAt: string;
};

export type PullLastPullRow = {
  objectType: PullObjectType;
  objectId: string;
  clientKind: PullClientKind;
  lastPulledAt: string;
};

type RawPullStatsRow = {
  object_type: string;
  object_id: string;
  day: string;
  client_kind: string;
  pull_count: number;
  not_modified_count: number;
  last_pulled_at: string;
};

type RawLastPullRow = {
  object_type: string;
  object_id: string;
  client_kind: string;
  last_pulled_at: string;
};

/**
 * Aggregate pull counters and the "first time this client category arrived"
 * ledger. Rows never contain an IP address, a raw User-Agent or a token: the
 * caller passes an already-classified client category.
 */
export class PullStatsRepository {
  constructor(private readonly rawDb: DatabasePort) {}

  /** Increments one (object, day, client category) bucket and returns true when the category is new for that object. */
  async record(input: {
    objectType: PullObjectType;
    objectId: string;
    day: string;
    clientKind: PullClientKind;
    notModified: boolean;
    at: string;
  }): Promise<boolean> {
    const results = await this.rawDb.batch([
      this.rawDb
        .prepare(
          `INSERT INTO pull_stats
             (object_type, object_id, day, client_kind, pull_count, not_modified_count, last_pulled_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)
           ON CONFLICT(object_type, object_id, day, client_kind) DO UPDATE SET
             pull_count = pull_stats.pull_count + 1,
             not_modified_count = pull_stats.not_modified_count + excluded.not_modified_count,
             last_pulled_at = max(pull_stats.last_pulled_at, excluded.last_pulled_at)`,
        )
        .bind(input.objectType, input.objectId, input.day, input.clientKind, input.notModified ? 1 : 0, input.at),
      this.rawDb
        .prepare(
          `INSERT OR IGNORE INTO pull_client_kinds (object_type, object_id, client_kind, first_pulled_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(input.objectType, input.objectId, input.clientKind, input.at),
    ]);
    return (results[1]?.changes ?? 0) > 0;
  }

  async listSince(day: string): Promise<PullStatsRow[]> {
    const rows = await this.rawDb
      .prepare(
        `SELECT object_type, object_id, day, client_kind, pull_count, not_modified_count, last_pulled_at
         FROM pull_stats WHERE day >= ? ORDER BY day ASC`,
      )
      .bind(day)
      .all<RawPullStatsRow>();
    return (rows.results ?? []).map((row) => ({
      objectType: row.object_type === 'publication' ? 'publication' : 'ruleset',
      objectId: row.object_id,
      day: row.day,
      clientKind: row.client_kind as PullClientKind,
      pullCount: row.pull_count,
      notModifiedCount: row.not_modified_count,
      lastPulledAt: row.last_pulled_at,
    }));
  }

  /** Latest pull per object across all retained days (used by the publish center and `/links`). */
  async listLastPulls(): Promise<PullLastPullRow[]> {
    const rows = await this.rawDb
      .prepare(
        `SELECT s.object_type, s.object_id, s.client_kind, s.last_pulled_at
         FROM pull_stats s
         JOIN (
           SELECT object_type, object_id, MAX(last_pulled_at) AS latest
           FROM pull_stats GROUP BY object_type, object_id
         ) latest
           ON s.object_type = latest.object_type
          AND s.object_id = latest.object_id
          AND s.last_pulled_at = latest.latest
         GROUP BY s.object_type, s.object_id
         ORDER BY s.last_pulled_at DESC`,
      )
      .all<RawLastPullRow>();
    return (rows.results ?? []).map((row) => ({
      objectType: row.object_type === 'publication' ? 'publication' : 'ruleset',
      objectId: row.object_id,
      clientKind: row.client_kind as PullClientKind,
      lastPulledAt: row.last_pulled_at,
    }));
  }

  /** Deletes daily counters older than `day` (inclusive cutoff), keeping the 30-day window. */
  async deleteOlderThan(day: string): Promise<number> {
    const result = await this.rawDb.prepare('DELETE FROM pull_stats WHERE day < ?').bind(day).run();
    return result.changes ?? 0;
  }

  async countRows(): Promise<number> {
    const row = await this.rawDb.prepare('SELECT COUNT(*) AS c FROM pull_stats').first<{ c: number }>();
    return row?.c ?? 0;
  }
}
