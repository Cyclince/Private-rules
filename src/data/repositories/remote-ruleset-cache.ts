import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { templateUpstreamMetaSchema } from '../../shared/schemas/upstream';
import type { AppDatabase } from '../db';
import { remoteRulesetCache } from '../schema';

// Keep a complete row comfortably below D1's per-row limit. Large rulesets need
// a chunked/object-storage implementation before they can be cached here.
export const REMOTE_RULESET_MAX_ENTRY_BYTES = 512 * 1024;
export const REMOTE_RULESET_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
export const REMOTE_RULESET_MAX_ENTRIES = 500;
export const REMOTE_RULESET_STALE_GRACE_MS = 48 * 60 * 60 * 1000;
export type RemoteRulesetCacheRow = typeof remoteRulesetCache.$inferSelect;

const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const identitySchema = z.object({
  urlHash: hashSchema,
  url: templateUpstreamMetaSchema.shape.sourceUrl,
  format: z.enum(['yaml', 'text']),
  fetchedAt: z.iso.datetime(),
});
const successSchema = identitySchema.extend({
  rawContent: z.string(),
  etag: z.string().optional(),
  expiresAt: z.iso.datetime(),
});
const failureSchema = identitySchema.extend({
  // Persist stable codes only, never arbitrary upstream bodies or secret-bearing errors.
  errorCode: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
});
export type RemoteRulesetCacheSuccess = z.input<typeof successSchema>;
export type RemoteRulesetCacheFailure = z.input<typeof failureSchema>;

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function remoteRulesetUrlHash(url: string): Promise<string> {
  return sha256(new TextEncoder().encode(templateUpstreamMetaSchema.shape.sourceUrl.parse(url)));
}

export class RemoteRulesetCacheRepository {
  constructor(private readonly db: AppDatabase) {}

  async findByUrlHash(urlHash: string): Promise<RemoteRulesetCacheRow | null> {
    hashSchema.parse(urlHash);
    const rows = await this.db
      .select()
      .from(remoteRulesetCache)
      .where(eq(remoteRulesetCache.urlHash, urlHash))
      .limit(1);
    return rows[0] ?? null;
  }

  /**
   * Removes a re-fetchable source cache row without touching business rules, templates or
   * publications. Oversized responses use `invalidateOversized` instead so ordering survives.
   */
  async deleteByUrlHash(urlHash: string): Promise<boolean> {
    hashSchema.parse(urlHash);
    const removed = await this.db
      .delete(remoteRulesetCache)
      .where(eq(remoteRulesetCache.urlHash, urlHash))
      .returning({ urlHash: remoteRulesetCache.urlHash });
    return removed.length > 0;
  }

  /**
   * Replaces an older cached body with a timestamp-only marker after a valid response was too
   * large to persist. Keeping the marker (instead of deleting the row) stops an older in-flight
   * request from resurrecting its stale body. The conditional write preserves a newer success.
   */
  async invalidateOversized(input: {
    urlHash: string;
    url: string;
    format: 'yaml' | 'text';
    fetchedAt: string;
  }): Promise<boolean> {
    const parsed = identitySchema.parse(input);
    await this.validateIdentity(parsed);
    const fetchedAt = new Date(parsed.fetchedAt).toISOString();
    const invalidated = await this.db
      .insert(remoteRulesetCache)
      .values({
        urlHash: parsed.urlHash,
        url: parsed.url,
        format: parsed.format,
        rawContent: null,
        etag: null,
        contentHash: null,
        lastFetchedAt: fetchedAt,
        lastSuccessAt: null,
        expiresAt: null,
        lastStatus: 'success',
        lastErrorCode: null,
        byteSize: 0,
      })
      .onConflictDoUpdate({
        target: remoteRulesetCache.urlHash,
        set: {
          format: parsed.format,
          rawContent: null,
          etag: null,
          contentHash: null,
          lastFetchedAt: fetchedAt,
          lastSuccessAt: null,
          expiresAt: null,
          lastStatus: 'success',
          lastErrorCode: null,
          byteSize: 0,
        },
        where: sql`${remoteRulesetCache.url} = ${parsed.url} AND
          (${remoteRulesetCache.lastFetchedAt} IS NULL OR ${remoteRulesetCache.lastFetchedAt} <= ${fetchedAt})`,
      })
      .returning({ urlHash: remoteRulesetCache.urlHash });
    await this.assertStoredIdentity(parsed);
    await this.enforceMaxEntries();
    return invalidated.length > 0;
  }

  private async validateIdentity(input: { urlHash: string; url: string }): Promise<void> {
    if ((await remoteRulesetUrlHash(input.url)) !== input.urlHash) {
      throw new Error('Ruleset cache URL hash mismatch.');
    }
  }

  /** Late responses cannot replace newer attempts. URL identity is checked by the UPSERT too. */
  async upsertSuccess(input: RemoteRulesetCacheSuccess): Promise<void> {
    const parsed = successSchema.parse(input);
    await this.validateIdentity(parsed);
    const bytes = new TextEncoder().encode(parsed.rawContent);
    if (bytes.byteLength > REMOTE_RULESET_MAX_ENTRY_BYTES) {
      throw new Error('Ruleset content exceeds the per-entry cache byte limit.');
    }
    const fetchedAt = new Date(parsed.fetchedAt).toISOString();
    const expiresAt = new Date(parsed.expiresAt).toISOString();
    if (expiresAt < fetchedAt) throw new Error('Ruleset expiry precedes its fetch time.');
    const contentHash = await sha256(bytes);
    await this.db
      .insert(remoteRulesetCache)
      .values({
        urlHash: parsed.urlHash,
        url: parsed.url,
        format: parsed.format,
        rawContent: parsed.rawContent,
        etag: parsed.etag ?? null,
        contentHash,
        lastFetchedAt: fetchedAt,
        lastSuccessAt: fetchedAt,
        expiresAt,
        lastStatus: 'success',
        lastErrorCode: null,
        byteSize: bytes.byteLength,
      })
      .onConflictDoUpdate({
        target: remoteRulesetCache.urlHash,
        set: {
          format: parsed.format,
          rawContent: parsed.rawContent,
          etag: parsed.etag ?? null,
          contentHash,
          lastFetchedAt: fetchedAt,
          lastSuccessAt: fetchedAt,
          expiresAt,
          lastStatus: 'success',
          lastErrorCode: null,
          byteSize: bytes.byteLength,
        },
        where: sql`${remoteRulesetCache.url} = ${parsed.url} AND
          (${remoteRulesetCache.lastFetchedAt} IS NULL OR ${remoteRulesetCache.lastFetchedAt} <= ${fetchedAt})`,
      });
    await this.assertStoredIdentity(parsed);
    await this.enforceMaxEntries();
  }

  /** Preserve last-good content, checksum, ETag and expiry for bounded stale fallback. */
  async recordFailure(input: RemoteRulesetCacheFailure): Promise<void> {
    const parsed = failureSchema.parse(input);
    await this.validateIdentity(parsed);
    const fetchedAt = new Date(parsed.fetchedAt).toISOString();
    await this.db
      .insert(remoteRulesetCache)
      .values({
        urlHash: parsed.urlHash,
        url: parsed.url,
        format: parsed.format,
        lastFetchedAt: fetchedAt,
        lastStatus: 'error',
        lastErrorCode: parsed.errorCode,
      })
      .onConflictDoUpdate({
        target: remoteRulesetCache.urlHash,
        set: { lastFetchedAt: fetchedAt, lastStatus: 'error', lastErrorCode: parsed.errorCode },
        where: sql`${remoteRulesetCache.url} = ${parsed.url} AND
          (${remoteRulesetCache.lastFetchedAt} IS NULL OR ${remoteRulesetCache.lastFetchedAt} < ${fetchedAt})`,
      });
    await this.assertStoredIdentity(parsed);
    await this.enforceMaxEntries();
  }

  private async assertStoredIdentity(input: { urlHash: string; url: string }): Promise<void> {
    const row = await this.findByUrlHash(input.urlHash);
    if (row && row.url !== input.url) throw new Error('Ruleset cache URL hash collision.');
  }

  /** Expiry stops fresh use; deletion waits 48h so upstream outages can use stale content. */
  async pruneExpired(nowIso: string): Promise<number> {
    z.iso.datetime().parse(nowIso);
    const cutoff = new Date(Date.parse(nowIso) - REMOTE_RULESET_STALE_GRACE_MS).toISOString();
    const removed = await this.db
      .delete(remoteRulesetCache)
      .where(
        sql`(${remoteRulesetCache.expiresAt} IS NOT NULL AND ${remoteRulesetCache.expiresAt} <= ${cutoff}) OR
        (${remoteRulesetCache.rawContent} IS NULL AND ${remoteRulesetCache.lastFetchedAt} <= ${cutoff})`,
      )
      .returning({ urlHash: remoteRulesetCache.urlHash });
    return removed.length;
  }

  /** One SQL statement avoids a select/delete race and keeps a deterministic newest-first prefix. */
  async enforceMaxEntries(
    maxEntries = REMOTE_RULESET_MAX_ENTRIES,
    maxBytes = REMOTE_RULESET_MAX_TOTAL_BYTES,
  ): Promise<number> {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 0 || maxEntries > REMOTE_RULESET_MAX_ENTRIES) {
      throw new Error('Invalid ruleset cache entry limit.');
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > REMOTE_RULESET_MAX_TOTAL_BYTES) {
      throw new Error('Invalid ruleset cache total byte limit.');
    }
    const removed = await this.db
      .delete(remoteRulesetCache)
      .where(
        sql`${remoteRulesetCache.urlHash} IN (
        SELECT url_hash FROM (
          SELECT url_hash,
            ROW_NUMBER() OVER (ORDER BY last_fetched_at DESC, url_hash ASC) AS entry_rank,
            SUM(byte_size) OVER (ORDER BY last_fetched_at DESC, url_hash ASC ROWS UNBOUNDED PRECEDING) AS total_bytes
          FROM remote_ruleset_cache
        ) WHERE entry_rank > ${maxEntries} OR total_bytes > ${maxBytes}
      )`,
      )
      .returning({ urlHash: remoteRulesetCache.urlHash });
    return removed.length;
  }
}
