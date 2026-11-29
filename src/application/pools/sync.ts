import { createRepositories } from '../../data/repositories';
import type { StructuredSnapshotSummary } from '../../domain/snapshots';
import { applyOverlay, serializeTemplateBodyForStorage } from '../../domain/templates';
import type { NodePoolRecord } from '../../shared/schemas/pool';
import type { SnapshotReason } from '../../shared/schemas/snapshot';
import type { TemplateBody } from '../../shared/schemas/template';
import type { Env } from '../../types';
import { now } from '../rulesets';
import { recordSnapshot } from '../snapshots/record';

/**
 * Propagates a pool modification (user pool or `builtin:<key>` ref) into every template
 * referencing `poolRef` via `poolRefs`, keeping dual-written `base_body.pools` in sync
 * and recording one template snapshot per affected template.
 */
export async function syncTemplatesReferencingPool(
  env: Env,
  poolOrRef: NodePoolRecord | string,
  options: {
    snapshotSummary: string | StructuredSnapshotSummary;
    snapshotReason?: SnapshotReason;
    timestamp?: string;
  },
): Promise<{ updatedTemplateIds: string[] }> {
  const targetRef = typeof poolOrRef === 'string' ? poolOrRef : poolOrRef.id;
  const repos = createRepositories(env.DB);
  const allTemplates = await repos.templates.listAll();
  const timestamp = options.timestamp ?? now();
  const updatedTemplateIds: string[] = [];

  for (const tpl of allTemplates) {
    if (!tpl.baseBody.poolRefs?.includes(targetRef)) continue;

    // `repos.templates.listAll()` already resolved `tpl.baseBody.pools` with the latest user/builtin edits.
    const nextBaseBody: TemplateBody = {
      ...tpl.baseBody,
      pools: tpl.baseBody.pools ?? [],
    };
    const storedBaseBodyJson = serializeTemplateBodyForStorage(nextBaseBody, { slug: tpl.slug });
    const resolvedBody = applyOverlay(nextBaseBody, tpl.overlay).resolved;

    await repos.templates.saveSnapshotState({
      id: tpl.id,
      slug: tpl.slug,
      name: tpl.name,
      description: tpl.description,
      baseKind: tpl.baseKind,
      baseSourceUrl: tpl.baseSourceUrl ?? null,
      baseBody: storedBaseBodyJson,
      overlay: JSON.stringify(tpl.overlay),
      updatedAt: timestamp,
    });

    await recordSnapshot(env, {
      kind: 'template',
      objectId: tpl.id,
      reason: options.snapshotReason ?? 'save',
      body: resolvedBody,
      summary: options.snapshotSummary,
      createdAt: timestamp,
    });

    updatedTemplateIds.push(tpl.id);
  }

  return { updatedTemplateIds };
}
