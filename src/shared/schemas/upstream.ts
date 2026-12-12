import { z } from 'zod';
import { TEMPLATE_IMPORT_FORMATS } from '../template-import-formats';

/** Transport validation only; callers must still use the SSRF-safe HTTP client. */
const upstreamUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
  }, 'Upstream URLs must use HTTP(S) without embedded credentials.');

export const templateUpstreamMetaSchema = z.object({
  catalogId: z.string().trim().min(1).optional(),
  sourceName: z.string().trim().min(1),
  author: z.string().trim().min(1).optional(),
  repoUrl: upstreamUrlSchema.optional(),
  license: z.string().trim().min(1).optional(),
  format: z.enum(TEMPLATE_IMPORT_FORMATS),
  sourceUrl: upstreamUrlSchema,
  etag: z.string().optional(),
  contentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  lastCheckedAt: z.iso.datetime().optional(),
  lastSyncedAt: z.iso.datetime().optional(),
  lastSyncStatus: z.enum(['ok', 'up-to-date', 'error']).optional(),
  lastSyncErrorCode: z.string().trim().min(1).optional(),
  hasUpdate: z.boolean().optional(),
});

export type TemplateUpstreamMeta = z.output<typeof templateUpstreamMetaSchema>;
