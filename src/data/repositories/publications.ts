import { and, desc, eq, isNotNull } from 'drizzle-orm';
import type { DatabasePort } from '../../application/ports/database';
import type { OutputProfile, TemplateClientId } from '../../shared/clients';
import { AppError } from '../../shared/errors';
import type { Publication, PublicationAccess } from '../../shared/schemas/publication';
import type { AppDatabase } from '../db';
import { publications } from '../schema';

export type PublicationRow = typeof publications.$inferSelect;
export type NewPublicationRow = typeof publications.$inferInsert;

function parseClients(raw: string): TemplateClientId[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as TemplateClientId[]) : [];
  } catch {
    return [];
  }
}

export function mapPublicationRow(row: PublicationRow): Publication {
  return {
    id: row.id,
    slug: row.slug,
    templateId: row.templateId,
    pinnedVersion: row.pinnedVersion ?? undefined,
    pinnedSnapshotId: row.pinnedSnapshotId ?? undefined,
    clients: parseClients(row.clients),
    access: row.access as PublicationAccess,
    output: row.output === 'full' || row.output === 'minimal' ? (row.output as OutputProfile) : undefined,
    experimentalFullConfig: Boolean(row.experimentalFullConfig),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const PUBLICATION_COLUMN_MAP = {
  slug: 'slug',
  templateId: 'template_id',
  pinnedVersion: 'pinned_version',
  pinnedSnapshotId: 'pinned_snapshot_id',
  clients: 'clients',
  access: 'access',
  output: 'output',
  experimentalFullConfig: 'experimental_full_config',
  updatedAt: 'updated_at',
} as const;

export class PublicationsRepository {
  constructor(
    private readonly db: AppDatabase,
    private readonly rawDb: DatabasePort,
  ) {}

  async listAll(): Promise<Publication[]> {
    const rows = await this.db
      .select()
      .from(publications)
      .orderBy(desc(publications.updatedAt), desc(publications.createdAt));
    return rows.map(mapPublicationRow);
  }

  async listByTemplateId(templateId: string): Promise<Publication[]> {
    const rows = await this.db
      .select()
      .from(publications)
      .where(eq(publications.templateId, templateId))
      .orderBy(desc(publications.updatedAt));
    return rows.map(mapPublicationRow);
  }

  async findById(id: string): Promise<Publication | null> {
    const rows = await this.db.select().from(publications).where(eq(publications.id, id)).limit(1);
    return rows[0] ? mapPublicationRow(rows[0]) : null;
  }

  async findBySlug(slug: string): Promise<Publication | null> {
    const rows = await this.db.select().from(publications).where(eq(publications.slug, slug)).limit(1);
    return rows[0] ? mapPublicationRow(rows[0]) : null;
  }

  async create(row: NewPublicationRow): Promise<void> {
    if (!row.pinnedSnapshotId) {
      await this.db.insert(publications).values(row);
      return;
    }
    // Atomic conditional insert: avoids leaving a dangling pinned_snapshot_id if a concurrent prune deleted the snapshot.
    const result = await this.rawDb
      .prepare(
        `INSERT INTO publications (
          id, slug, template_id, pinned_version, pinned_snapshot_id,
          clients, access, output, experimental_full_config, created_at, updated_at
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM snapshots s
          WHERE s.id = ? AND s.kind = 'template' AND s.object_id = ?
        )`,
      )
      .bind(
        row.id,
        row.slug,
        row.templateId,
        row.pinnedVersion ?? null,
        row.pinnedSnapshotId,
        row.clients,
        row.access ?? 'token',
        row.output ?? null,
        row.experimentalFullConfig ?? 0,
        row.createdAt,
        row.updatedAt,
        row.pinnedSnapshotId,
        row.templateId,
      )
      .run();
    if ((result.changes ?? 0) === 0) {
      throw new AppError('VALIDATION_FAILED', '指定的模板快照不存在或已被清理，无法固定发布。');
    }
  }

  async listPinnedSnapshotIds(templateId?: string): Promise<string[]> {
    const condition = templateId
      ? and(eq(publications.templateId, templateId), isNotNull(publications.pinnedSnapshotId))
      : isNotNull(publications.pinnedSnapshotId);
    const rows = await this.db
      .select({ pinnedSnapshotId: publications.pinnedSnapshotId })
      .from(publications)
      .where(condition);
    const ids = new Set<string>();
    for (const row of rows) {
      if (row.pinnedSnapshotId) ids.add(row.pinnedSnapshotId);
    }
    return [...ids];
  }

  async update(
    id: string,
    patch: Partial<
      Pick<
        PublicationRow,
        | 'slug'
        | 'templateId'
        | 'pinnedVersion'
        | 'pinnedSnapshotId'
        | 'clients'
        | 'access'
        | 'output'
        | 'experimentalFullConfig'
        | 'updatedAt'
      >
    >,
  ): Promise<void> {
    if (!patch.pinnedSnapshotId) {
      await this.db.update(publications).set(patch).where(eq(publications.id, id));
      return;
    }

    const assignments: string[] = [];
    const values: unknown[] = [];
    for (const [key, column] of Object.entries(PUBLICATION_COLUMN_MAP)) {
      const value = patch[key as keyof typeof PUBLICATION_COLUMN_MAP];
      if (value !== undefined) {
        assignments.push(`${column} = ?`);
        values.push(value);
      }
    }
    if (assignments.length === 0) return;

    const result = await this.rawDb
      .prepare(
        `UPDATE publications
         SET ${assignments.join(', ')}
         WHERE id = ?
           AND EXISTS (
             SELECT 1 FROM snapshots s
             WHERE s.id = ? AND s.kind = 'template' AND s.object_id = COALESCE(?, publications.template_id)
           )`,
      )
      .bind(...values, id, patch.pinnedSnapshotId, patch.templateId ?? null)
      .run();
    if ((result.changes ?? 0) === 0) {
      throw new AppError('VALIDATION_FAILED', '指定的模板快照不存在或已被清理，无法固定发布。');
    }
  }

  async touch(id: string, updatedAt: string): Promise<void> {
    await this.db.update(publications).set({ updatedAt }).where(eq(publications.id, id));
  }

  async deleteById(id: string): Promise<void> {
    await this.db.delete(publications).where(eq(publications.id, id));
  }
}
