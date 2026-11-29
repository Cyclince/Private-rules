import { and, eq } from 'drizzle-orm';
import type { DatabasePort } from '../../application/ports/database';
import type { AppDatabase } from '../db';
import { nodeSubscriptionAlerts, nodeSubscriptionUsage } from '../schema';

export type SubscriptionUsageRow = typeof nodeSubscriptionUsage.$inferSelect;
export type SubscriptionAlertRow = typeof nodeSubscriptionAlerts.$inferSelect;

/**
 * Re-fetchable cache of the provider's `subscription-userinfo` header plus the
 * alert de-duplication ledger. Rows are keyed by the existing binding identity
 * (`publication_id` + `slot_id`); the subscription URL is never stored here.
 */
export class SubscriptionUsageRepository {
  constructor(
    private readonly db: AppDatabase,
    private readonly rawDb: DatabasePort,
  ) {}

  async findBySlot(publicationId: string, slotId: string): Promise<SubscriptionUsageRow | null> {
    const rows = await this.db
      .select()
      .from(nodeSubscriptionUsage)
      .where(and(eq(nodeSubscriptionUsage.publicationId, publicationId), eq(nodeSubscriptionUsage.slotId, slotId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listByPublication(publicationId: string): Promise<SubscriptionUsageRow[]> {
    return this.db.select().from(nodeSubscriptionUsage).where(eq(nodeSubscriptionUsage.publicationId, publicationId));
  }

  /**
   * Upserts the latest observation and drops alert rows from older billing
   * periods so a renewal can notify again. The usage row itself is only ever a
   * cache: stale periods are removed by `period_key`, not by timestamp.
   */
  async record(input: {
    publicationId: string;
    slotId: string;
    uploadBytes: number | null;
    downloadBytes: number | null;
    totalBytes: number | null;
    expireAt: string | null;
    periodKey: string;
    observedAt: string;
  }): Promise<void> {
    await this.rawDb.batch([
      this.rawDb
        .prepare('DELETE FROM node_subscription_alerts WHERE publication_id = ? AND slot_id = ? AND period_key <> ?')
        .bind(input.publicationId, input.slotId, input.periodKey),
      this.rawDb
        .prepare(
          `INSERT INTO node_subscription_usage
             (publication_id, slot_id, upload_bytes, download_bytes, total_bytes, expire_at, period_key, observed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(publication_id, slot_id) DO UPDATE SET
             upload_bytes = excluded.upload_bytes,
             download_bytes = excluded.download_bytes,
             total_bytes = excluded.total_bytes,
             expire_at = excluded.expire_at,
             period_key = excluded.period_key,
             observed_at = excluded.observed_at`,
        )
        .bind(
          input.publicationId,
          input.slotId,
          input.uploadBytes,
          input.downloadBytes,
          input.totalBytes,
          input.expireAt,
          input.periodKey,
          input.observedAt,
        ),
    ]);
  }

  async listAlertKinds(publicationId: string, slotId: string, periodKey: string): Promise<Set<string>> {
    const rows = await this.db
      .select({ kind: nodeSubscriptionAlerts.kind })
      .from(nodeSubscriptionAlerts)
      .where(
        and(
          eq(nodeSubscriptionAlerts.publicationId, publicationId),
          eq(nodeSubscriptionAlerts.slotId, slotId),
          eq(nodeSubscriptionAlerts.periodKey, periodKey),
        ),
      );
    return new Set(rows.map((row) => row.kind));
  }

  /**
   * Atomically claims alert kinds for a billing period. Returns only the kinds
   * this call actually inserted, so concurrent fetches cannot double-notify.
   */
  async claimAlerts(input: {
    publicationId: string;
    slotId: string;
    periodKey: string;
    kinds: readonly string[];
    sentAt: string;
  }): Promise<string[]> {
    if (input.kinds.length === 0) return [];
    const results = await this.rawDb.batch(
      input.kinds.map((kind) =>
        this.rawDb
          .prepare(
            `INSERT OR IGNORE INTO node_subscription_alerts
               (publication_id, slot_id, kind, period_key, sent_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind(input.publicationId, input.slotId, kind, input.periodKey, input.sentAt),
      ),
    );
    return input.kinds.filter((_, index) => (results[index]?.changes ?? 0) > 0);
  }

  async deleteBySlot(publicationId: string, slotId: string): Promise<void> {
    await this.rawDb.batch([
      this.rawDb
        .prepare('DELETE FROM node_subscription_usage WHERE publication_id = ? AND slot_id = ?')
        .bind(publicationId, slotId),
      this.rawDb
        .prepare('DELETE FROM node_subscription_alerts WHERE publication_id = ? AND slot_id = ?')
        .bind(publicationId, slotId),
    ]);
  }
}
