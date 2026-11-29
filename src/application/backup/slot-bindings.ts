import type { DatabasePort, DatabaseStatement } from '../ports/database';

/**
 * Node slot bindings live in `node_bindings`, together with the per-slot caches
 * in `node_snapshots`, `node_subscription_usage`, and
 * `node_subscription_alerts`. None of them are part of the backup JSON:
 * `subscription_url_enc` is write-only encrypted data, so it is excluded from
 * export by design (see `getBackupData`).
 *
 * A backup import replaces `publications`, and `DELETE FROM publications`
 * cascades into all four tables. Without the helpers below, every publication
 * that the backup still describes would come back unbound and its subscription
 * link would keep serving without nodes until an admin re-enters the URL.
 *
 * So the import snapshots those rows before the delete and re-inserts them for
 * the publications that survive the import, matched strictly by publication ID.
 *
 * Only an identical publication ID qualifies: the encrypted binding (and node
 * snapshot) ciphertext is bound to the AAD `publication:<id>:slot:<slotId>`, so
 * carrying a row over to a different publication ID would silently produce
 * undecryptable blobs. A backup publication with another (or no) ID is a new
 * publication as far as this database is concerned, and starts unbound.
 */

export type NodeBindingRowSnapshot = {
  publicationId: string;
  slotId: string;
  subscriptionUrlEnc: string;
  userAgent: string | null;
  lastFetchedAt: string | null;
  lastStatus: string | null;
  lastNodeCount: number | null;
};

export type NodeSnapshotRowSnapshot = {
  publicationId: string;
  slotId: string;
  nodesEnc: string;
  fetchedAt: string;
  expiresAt: string;
};

export type SubscriptionUsageRowSnapshot = {
  publicationId: string;
  slotId: string;
  uploadBytes: number | null;
  downloadBytes: number | null;
  totalBytes: number | null;
  expireAt: string | null;
  periodKey: string;
  observedAt: string;
};

export type SubscriptionAlertRowSnapshot = {
  publicationId: string;
  slotId: string;
  kind: string;
  periodKey: string;
  sentAt: string;
};

/**
 * All rows keyed by the existing `(publication_id, slot_id)` binding identity.
 * The plaintext subscription URL is never stored here — only the encrypted form.
 */
export type PublicationSlotOwnedRows = {
  bindings: NodeBindingRowSnapshot[];
  nodeSnapshots: NodeSnapshotRowSnapshot[];
  usage: SubscriptionUsageRowSnapshot[];
  alerts: SubscriptionAlertRowSnapshot[];
};

type RawBindingRow = {
  publication_id: string;
  slot_id: string;
  subscription_url_enc: string;
  user_agent: string | null;
  last_fetched_at: string | null;
  last_status: string | null;
  last_node_count: number | null;
};

type RawNodeSnapshotRow = {
  publication_id: string;
  slot_id: string;
  nodes_enc: string;
  fetched_at: string;
  expires_at: string;
};

type RawUsageRow = {
  publication_id: string;
  slot_id: string;
  upload_bytes: number | null;
  download_bytes: number | null;
  total_bytes: number | null;
  expire_at: string | null;
  period_key: string;
  observed_at: string;
};

type RawAlertRow = {
  publication_id: string;
  slot_id: string;
  kind: string;
  period_key: string;
  sent_at: string;
};

export async function loadPublicationSlotOwnedRows(db: DatabasePort): Promise<PublicationSlotOwnedRows> {
  const [bindings, nodeSnapshots, usage, alerts] = await Promise.all([
    db
      .prepare(
        `SELECT publication_id, slot_id, subscription_url_enc, user_agent, last_fetched_at, last_status, last_node_count
           FROM node_bindings`,
      )
      .all<RawBindingRow>(),
    db
      .prepare(
        `SELECT publication_id, slot_id, nodes_enc, fetched_at, expires_at
           FROM node_snapshots`,
      )
      .all<RawNodeSnapshotRow>(),
    db
      .prepare(
        `SELECT publication_id, slot_id, upload_bytes, download_bytes, total_bytes, expire_at, period_key, observed_at
           FROM node_subscription_usage`,
      )
      .all<RawUsageRow>(),
    db
      .prepare(
        `SELECT publication_id, slot_id, kind, period_key, sent_at
           FROM node_subscription_alerts`,
      )
      .all<RawAlertRow>(),
  ]);

  return {
    bindings: (bindings.results ?? []).map((row) => ({
      publicationId: row.publication_id,
      slotId: row.slot_id,
      subscriptionUrlEnc: row.subscription_url_enc,
      userAgent: row.user_agent,
      lastFetchedAt: row.last_fetched_at,
      lastStatus: row.last_status,
      lastNodeCount: row.last_node_count,
    })),
    nodeSnapshots: (nodeSnapshots.results ?? []).map((row) => ({
      publicationId: row.publication_id,
      slotId: row.slot_id,
      nodesEnc: row.nodes_enc,
      fetchedAt: row.fetched_at,
      expiresAt: row.expires_at,
    })),
    usage: (usage.results ?? []).map((row) => ({
      publicationId: row.publication_id,
      slotId: row.slot_id,
      uploadBytes: row.upload_bytes,
      downloadBytes: row.download_bytes,
      totalBytes: row.total_bytes,
      expireAt: row.expire_at,
      periodKey: row.period_key,
      observedAt: row.observed_at,
    })),
    alerts: (alerts.results ?? []).map((row) => ({
      publicationId: row.publication_id,
      slotId: row.slot_id,
      kind: row.kind,
      periodKey: row.period_key,
      sentAt: row.sent_at,
    })),
  };
}

export type ImportedPublicationIdentity = {
  /** Publication ID the import will write (`BACKUP` id, or a generated one). */
  targetId: string;
  /** Publication ID recorded in the backup, if any. */
  sourceId?: string;
};

/**
 * Returns the existing publication IDs that the import re-creates verbatim, i.e.
 * the ones whose `node_bindings` rows stay valid (same ID ⇒ same AAD).
 */
export function collectSurvivingPublicationIds(
  existingPublications: ReadonlyArray<{ id: string }>,
  importedPublications: ReadonlyArray<ImportedPublicationIdentity>,
): Set<string> {
  const existingIds = new Set(existingPublications.map((publication) => publication.id));
  const surviving: string[] = [];
  for (const imported of importedPublications) {
    if (imported.sourceId && imported.targetId === imported.sourceId && existingIds.has(imported.sourceId)) {
      surviving.push(imported.sourceId);
    }
  }
  return new Set(surviving);
}

/**
 * Statements that re-attach the snapshotted rows to their post-import
 * publications. Must run AFTER the `publications` rows are (re-)inserted.
 */
export function buildCarriedSlotBindingStatements(
  db: DatabasePort,
  owned: PublicationSlotOwnedRows,
  survivingPublicationIds: ReadonlySet<string>,
): DatabaseStatement[] {
  const statements: DatabaseStatement[] = [];

  for (const row of owned.bindings) {
    if (!survivingPublicationIds.has(row.publicationId)) continue;
    statements.push(
      db
        .prepare(
          `INSERT INTO node_bindings
             (publication_id, slot_id, subscription_url_enc, user_agent, last_fetched_at, last_status, last_node_count)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          row.publicationId,
          row.slotId,
          row.subscriptionUrlEnc,
          row.userAgent,
          row.lastFetchedAt,
          row.lastStatus,
          row.lastNodeCount,
        ),
    );
  }

  for (const row of owned.nodeSnapshots) {
    if (!survivingPublicationIds.has(row.publicationId)) continue;
    statements.push(
      db
        .prepare(
          `INSERT INTO node_snapshots (publication_id, slot_id, nodes_enc, fetched_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(row.publicationId, row.slotId, row.nodesEnc, row.fetchedAt, row.expiresAt),
    );
  }

  for (const row of owned.usage) {
    if (!survivingPublicationIds.has(row.publicationId)) continue;
    statements.push(
      db
        .prepare(
          `INSERT INTO node_subscription_usage
             (publication_id, slot_id, upload_bytes, download_bytes, total_bytes, expire_at, period_key, observed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          row.publicationId,
          row.slotId,
          row.uploadBytes,
          row.downloadBytes,
          row.totalBytes,
          row.expireAt,
          row.periodKey,
          row.observedAt,
        ),
    );
  }

  for (const row of owned.alerts) {
    if (!survivingPublicationIds.has(row.publicationId)) continue;
    statements.push(
      db
        .prepare(
          `INSERT INTO node_subscription_alerts (publication_id, slot_id, kind, period_key, sent_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(row.publicationId, row.slotId, row.kind, row.periodKey, row.sentAt),
    );
  }

  return statements;
}
