import type { PublicationWithLinks } from '../../server/routes/publications';
import type { TemplateClientId } from '../../shared/clients';
import type { PublicationAccess } from '../../shared/schemas/publication';
import type { TemplateRecord } from '../../shared/schemas/template';
import type { WizardDoneLinkItem } from '../components/templates/WizardDoneLinks';
import {
  dedupeTemplateClients,
  type CommunityWizardAction,
  type CommunityWizardDraft,
  type SlotBindingStatus,
} from './community-wizard-draft';

function defaultRandomHex8(): string {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(4);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
}

function buildPrefixedWizardSlug(prefix: 'cw' | 'cwt', catalogId: string, randomHex = defaultRandomHex8()): string {
  const cleanHex =
    randomHex
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 8) || '00000000';
  const base =
    catalogId
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'template';
  return `${prefix}-${base}-${cleanHex}`.slice(0, 80);
}

/**
 * Generates a stable, wizard-owned publication slug (`cw-<catalog>-<hex8>`)
 * that satisfies `publicationFormSchema.slug` (<= 80 chars, `[a-z0-9_-]`).
 */
export function buildWizardPublicationSlug(catalogId: string, randomHex = defaultRandomHex8()): string {
  return buildPrefixedWizardSlug('cw', catalogId, randomHex);
}

/**
 * Generates a stable, wizard-owned template slug (`cwt-<catalog>-<hex8>`)
 * for idempotent `from-community` creation and lost-response recovery.
 */
export function buildWizardTemplateSlug(catalogId: string, randomHex = defaultRandomHex8()): string {
  return buildPrefixedWizardSlug('cwt', catalogId, randomHex);
}

export type WizardAccessPolicyState = {
  effectiveAccess: 'token' | 'public';
  requiresPublicConfirmation: boolean;
  canSubmit: boolean;
};

/**
 * Resolves the effective publication access mode without ever silently switching to `public`.
 * - `ruleTokenConfigured === null`: blocked (status unknown).
 * - `accessMode === 'token'`: requires `ruleTokenConfigured === true`.
 * - `accessMode === 'public'`: requires explicit `publicAccessConfirmed === true`.
 */
export function resolveWizardAccessPolicy(params: {
  ruleTokenConfigured: boolean | null;
  accessMode: 'token' | 'public';
  publicAccessConfirmed: boolean;
}): WizardAccessPolicyState {
  if (params.ruleTokenConfigured === null) {
    return {
      effectiveAccess: params.accessMode,
      requiresPublicConfirmation: params.accessMode === 'public',
      canSubmit: false,
    };
  }
  if (params.accessMode === 'token') {
    return {
      effectiveAccess: 'token',
      requiresPublicConfirmation: false,
      canSubmit: params.ruleTokenConfigured === true,
    };
  }
  return {
    effectiveAccess: 'public',
    requiresPublicConfirmation: true,
    canSubmit: params.publicAccessConfirmed === true,
  };
}

function haveSameClientSet(a: readonly TemplateClientId[], b: readonly TemplateClientId[]): boolean {
  const normA = dedupeTemplateClients(a);
  const normB = dedupeTemplateClients(b);
  if (normA.length !== normB.length) return false;
  const setB = new Set<TemplateClientId>(normB);
  return normA.every((client) => setB.has(client));
}

/**
 * Verifies that a server publication matches the wizard's expected templateId,
 * selected clients set, and access mode before any recovery or slot binding.
 */
export function doesPublicationMatchDraft(
  publication: Pick<PublicationWithLinks, 'templateId' | 'clients' | 'access'>,
  expectedTemplateId: string,
  expectedClients: readonly TemplateClientId[],
  expectedAccess: PublicationAccess,
): boolean {
  return (
    publication.templateId === expectedTemplateId &&
    publication.access === expectedAccess &&
    haveSameClientSet(publication.clients, expectedClients)
  );
}

/**
 * Matches a server publication only if the wizard-owned slug, templateId,
 * clients set, and access mode all match.
 */
export function findRecoveredWizardPublication(
  publications: readonly PublicationWithLinks[],
  expectedSlug: string,
  expectedTemplateId: string,
  expectedClients?: readonly TemplateClientId[],
  expectedAccess?: PublicationAccess,
): PublicationWithLinks | null {
  for (const pub of publications) {
    if (pub.slug !== expectedSlug || pub.templateId !== expectedTemplateId) {
      continue;
    }
    if (
      expectedClients &&
      expectedAccess &&
      !doesPublicationMatchDraft(pub, expectedTemplateId, expectedClients, expectedAccess)
    ) {
      continue;
    }
    return pub;
  }
  return null;
}

/**
 * Matches a server template only if BOTH the wizard-owned slug and source `upstreamMeta.catalogId` match,
 * preventing accidental attachment to another template with the same display name.
 */
export function findRecoveredWizardTemplate(
  templates: readonly TemplateRecord[],
  expectedSlug: string,
  expectedCatalogId: string,
): TemplateRecord | null {
  for (const tpl of templates) {
    if (tpl.slug === expectedSlug && tpl.upstreamMeta?.catalogId === expectedCatalogId) {
      return tpl;
    }
  }
  return null;
}

/** Converts server-returned `PublicationWithLinks` & `links` into `WizardDoneLinkItem` entries without fabricating URLs. */
export function toWizardDoneLinks(publication: PublicationWithLinks): WizardDoneLinkItem[] {
  return publication.links.map((link) => ({
    id: `${publication.id}:${link.client}`,
    slug: publication.slug,
    client: link.client,
    clientLabel: link.label,
    fileName: link.fileName,
    supported: link.supported,
    access: publication.access,
    experimentalFullConfig: publication.experimentalFullConfig,
    url: link.url,
  }));
}

export type WizardDeliveryStage = 'create_template' | 'create_publication' | 'bind_slot' | 'fetch_links';

export type WizardDeliveryFailureReason = 'access_policy_blocked' | 'no_slot' | 'publication_mismatch' | 'api_error';

export type WizardDeliveryApi = {
  listTemplatesBySlug: (slug: string) => Promise<{ templates: TemplateRecord[] }>;
  createTemplate: (payload: {
    catalogId: string;
    slug: string;
    name?: string;
    expectedContentHash?: string;
  }) => Promise<{ template: TemplateRecord }>;
  listPublicationsBySlug: (templateId: string, slug: string) => Promise<{ publications: PublicationWithLinks[] }>;
  createPublication: (payload: {
    slug: string;
    templateId: string;
    clients: TemplateClientId[];
    access: PublicationAccess;
  }) => Promise<{ publication: PublicationWithLinks; ruleTokenConfigured: boolean }>;
  bindSlot: (publicationId: string, slotId: string, subscriptionUrl: string) => Promise<unknown>;
  getPublication: (publicationId: string) => Promise<{
    publication: PublicationWithLinks;
    ruleTokenConfigured: boolean;
  }>;
};

export type WizardDeliveryOutcome =
  | {
      ok: true;
      templateId: string;
      templateName: string;
      publication: PublicationWithLinks;
      ruleTokenConfigured: boolean;
      slotBindingStatus: SlotBindingStatus;
      boundSlotName: string | null;
    }
  | {
      ok: false;
      stage: WizardDeliveryStage;
      reason: WizardDeliveryFailureReason;
      error: unknown;
      templateId: string | null;
      publicationId: string | null;
      slotId: string | null;
      slotName: string | null;
      slotBindingStatus: SlotBindingStatus;
    };

/**
 * Idempotent 4-step delivery pipeline for CommunityTemplateWizard Step 3:
 *   1. Enforce access policy gating (`token` requires `ruleTokenConfigured === true`; `public` requires confirmation)
 *   2. Reuse, recover by wizard-owned template slug, or create template (`POST /api/templates/from-community`)
 *   3. Reuse (with identity check), recover by wizard-owned slug, or create publication (`POST /api/publications`)
 *   4. Optionally bind single airport subscription (`PUT /api/publications/:id/slots/:slotId`)
 *      — `no_slot` returns a recoverable failure without clearing the draft
 *   5. Re-read authoritative publication & links (`GET /api/publications/:id`)
 */
export async function executeCommunityWizardDelivery(params: {
  draft: CommunityWizardDraft;
  ruleTokenConfigured: boolean | null;
  api: WizardDeliveryApi;
  onDispatch: (action: CommunityWizardAction) => void;
  templateSlugGenerator?: (catalogId: string) => string;
  slugGenerator?: (catalogId: string) => string;
}): Promise<WizardDeliveryOutcome> {
  const { draft, ruleTokenConfigured, api, onDispatch } = params;
  const catalogId = draft.catalogId;
  if (!catalogId) {
    return {
      ok: false,
      stage: 'create_template',
      reason: 'api_error',
      error: new Error('Missing catalogId'),
      templateId: null,
      publicationId: null,
      slotId: null,
      slotName: null,
      slotBindingStatus: 'idle',
    };
  }

  const op = draft.operationResult;

  // Enforce access policy gating at the pipeline level when publication is not yet created.
  if (!op.publicationId) {
    const policy = resolveWizardAccessPolicy({
      ruleTokenConfigured,
      accessMode: draft.accessMode,
      publicAccessConfirmed: draft.publicAccessConfirmed,
    });
    if (!policy.canSubmit) {
      return {
        ok: false,
        stage: 'create_publication',
        reason: 'access_policy_blocked',
        error: new Error('ACCESS_POLICY_BLOCKED'),
        templateId: op.templateId,
        publicationId: null,
        slotId: null,
        slotName: null,
        slotBindingStatus: op.slotBindingStatus,
      };
    }
  }

  const trimmedName = draft.templateName.trim();
  const effectiveTemplateName = trimmedName || op.templateName || draft.catalogName || catalogId;

  // Step 1: Reuse, recover, or create template
  let templateId = op.templateId;
  if (!templateId) {
    const pendingTemplateSlug =
      op.pendingTemplateSlug ?? (params.templateSlugGenerator ?? buildWizardTemplateSlug)(catalogId);
    if (!op.pendingTemplateSlug) {
      onDispatch({
        type: 'SET_PENDING_TEMPLATE_SLUG',
        expectedCatalogId: catalogId,
        slug: pendingTemplateSlug,
      });
    }

    let recoveredTemplate: TemplateRecord | null = null;
    if (op.pendingTemplateSlug) {
      try {
        const listTpl = await api.listTemplatesBySlug(pendingTemplateSlug);
        recoveredTemplate = findRecoveredWizardTemplate(listTpl.templates, pendingTemplateSlug, catalogId);
      } catch {
        // Ignore transient lookup failure and proceed to createTemplate.
      }
    }

    if (recoveredTemplate) {
      templateId = recoveredTemplate.id;
      onDispatch({
        type: 'SET_CREATED_TEMPLATE',
        expectedCatalogId: catalogId,
        templateId: recoveredTemplate.id,
        templateSlug: recoveredTemplate.slug,
        templateName: recoveredTemplate.name,
      });
    } else {
      try {
        const created = await api.createTemplate({
          catalogId,
          slug: pendingTemplateSlug,
          ...(draft.preview?.report.native ? { expectedContentHash: draft.preview.source.contentHash } : {}),
          ...(trimmedName ? { name: trimmedName } : {}),
        });
        templateId = created.template.id;
        onDispatch({
          type: 'SET_CREATED_TEMPLATE',
          expectedCatalogId: catalogId,
          templateId: created.template.id,
          templateSlug: created.template.slug,
          templateName: created.template.name,
        });
      } catch (error) {
        // On lost response or conflict during POST, verify once via slug + catalogId before failing.
        try {
          const listTpl = await api.listTemplatesBySlug(pendingTemplateSlug);
          const raceRecovered = findRecoveredWizardTemplate(listTpl.templates, pendingTemplateSlug, catalogId);
          if (raceRecovered) {
            templateId = raceRecovered.id;
            onDispatch({
              type: 'SET_CREATED_TEMPLATE',
              expectedCatalogId: catalogId,
              templateId: raceRecovered.id,
              templateSlug: raceRecovered.slug,
              templateName: raceRecovered.name,
            });
          } else {
            return {
              ok: false,
              stage: 'create_template',
              reason: 'api_error',
              error,
              templateId: null,
              publicationId: null,
              slotId: null,
              slotName: null,
              slotBindingStatus: 'idle',
            };
          }
        } catch {
          return {
            ok: false,
            stage: 'create_template',
            reason: 'api_error',
            error,
            templateId: null,
            publicationId: null,
            slotId: null,
            slotName: null,
            slotBindingStatus: 'idle',
          };
        }
      }
    }
  }

  // Step 2: Reuse (with strict identity check), recover, or create publication
  let publicationId = op.publicationId;
  let slotId = op.slotId;
  let slotName = op.slotName;
  let slotBindingStatus: SlotBindingStatus = op.slotBindingStatus;
  let knownPublication: PublicationWithLinks | null;

  if (publicationId) {
    // Verify stored publicationId against server state before touching or binding it.
    try {
      const existing = await api.getPublication(publicationId);
      if (!doesPublicationMatchDraft(existing.publication, templateId, draft.selectedClients, draft.accessMode)) {
        return {
          ok: false,
          stage: 'bind_slot',
          reason: 'publication_mismatch',
          error: new Error('PUBLICATION_MISMATCH'),
          templateId,
          publicationId,
          slotId: null,
          slotName: null,
          slotBindingStatus,
        };
      }
      knownPublication = existing.publication;
      const firstSlot = existing.publication.slots[0] ?? null;
      slotId = firstSlot?.id ?? null;
      slotName = firstSlot?.name ?? null;
    } catch (error) {
      return {
        ok: false,
        stage: 'bind_slot',
        reason: 'api_error',
        error,
        templateId,
        publicationId,
        slotId,
        slotName,
        slotBindingStatus,
      };
    }
  } else {
    const pendingSlug = op.pendingPublicationSlug ?? (params.slugGenerator ?? buildWizardPublicationSlug)(catalogId);
    if (!op.pendingPublicationSlug) {
      onDispatch({
        type: 'SET_PENDING_PUBLICATION_SLUG',
        expectedCatalogId: catalogId,
        slug: pendingSlug,
      });
    }

    let recovered: PublicationWithLinks | null = null;
    let mismatchDetected = false;
    if (op.pendingPublicationSlug) {
      try {
        const listRes = await api.listPublicationsBySlug(templateId, pendingSlug);
        recovered = findRecoveredWizardPublication(
          listRes.publications,
          pendingSlug,
          templateId,
          draft.selectedClients,
          draft.accessMode,
        );
        if (!recovered && listRes.publications.some((pub) => pub.slug === pendingSlug)) {
          mismatchDetected = true;
        }
      } catch {
        // Ignore transient lookup error and fall through to createPublication.
      }
    }

    if (mismatchDetected) {
      return {
        ok: false,
        stage: 'create_publication',
        reason: 'publication_mismatch',
        error: new Error('PUBLICATION_MISMATCH'),
        templateId,
        publicationId: null,
        slotId: null,
        slotName: null,
        slotBindingStatus: 'idle',
      };
    }

    if (recovered) {
      knownPublication = recovered;
      publicationId = recovered.id;
      const firstSlot = recovered.slots[0] ?? null;
      slotId = firstSlot?.id ?? null;
      slotName = firstSlot?.name ?? null;
      onDispatch({
        type: 'SET_CREATED_PUBLICATION',
        expectedCatalogId: catalogId,
        publicationId: recovered.id,
        publicationSlug: recovered.slug,
        publicationAccess: recovered.access,
        slotId,
        slotName,
      });
    } else {
      try {
        const createdPub = await api.createPublication({
          slug: pendingSlug,
          templateId,
          clients: draft.selectedClients,
          access: draft.accessMode,
        });
        knownPublication = createdPub.publication;
        publicationId = createdPub.publication.id;
        const firstSlot = createdPub.publication.slots[0] ?? null;
        slotId = firstSlot?.id ?? null;
        slotName = firstSlot?.name ?? null;
        onDispatch({
          type: 'SET_CREATED_PUBLICATION',
          expectedCatalogId: catalogId,
          publicationId: createdPub.publication.id,
          publicationSlug: createdPub.publication.slug,
          publicationAccess: createdPub.publication.access,
          slotId,
          slotName,
        });
      } catch (error) {
        try {
          const listRes = await api.listPublicationsBySlug(templateId, pendingSlug);
          const raceRecovered = findRecoveredWizardPublication(
            listRes.publications,
            pendingSlug,
            templateId,
            draft.selectedClients,
            draft.accessMode,
          );
          if (raceRecovered) {
            knownPublication = raceRecovered;
            publicationId = raceRecovered.id;
            const firstSlot = raceRecovered.slots[0] ?? null;
            slotId = firstSlot?.id ?? null;
            slotName = firstSlot?.name ?? null;
            onDispatch({
              type: 'SET_CREATED_PUBLICATION',
              expectedCatalogId: catalogId,
              publicationId: raceRecovered.id,
              publicationSlug: raceRecovered.slug,
              publicationAccess: raceRecovered.access,
              slotId,
              slotName,
            });
          } else {
            const hasSlugConflict = listRes.publications.some((pub) => pub.slug === pendingSlug);
            return {
              ok: false,
              stage: 'create_publication',
              reason: hasSlugConflict ? 'publication_mismatch' : 'api_error',
              error,
              templateId,
              publicationId: null,
              slotId: null,
              slotName: null,
              slotBindingStatus: 'idle',
            };
          }
        } catch {
          return {
            ok: false,
            stage: 'create_publication',
            reason: 'api_error',
            error,
            templateId,
            publicationId: null,
            slotId: null,
            slotName: null,
            slotBindingStatus: 'idle',
          };
        }
      }
    }
  }

  // Step 3: Optional slot binding
  const trimmedSubUrl = draft.subscriptionUrl.trim();
  const shouldBind = !draft.skipSubscription && trimmedSubUrl.length > 0;

  if (!shouldBind) {
    slotBindingStatus = 'skipped';
    onDispatch({
      type: 'SET_SLOT_BINDING_STATUS',
      expectedCatalogId: catalogId,
      status: 'skipped',
      slotId: null,
      slotName: null,
    });
  } else if (slotBindingStatus !== 'bound') {
    if (!slotId) {
      slotId = knownPublication?.slots[0]?.id ?? null;
      slotName = knownPublication?.slots[0]?.name ?? null;
    }

    if (!slotId) {
      onDispatch({
        type: 'SET_SLOT_BINDING_STATUS',
        expectedCatalogId: catalogId,
        status: 'no_slot',
        slotId: null,
        slotName: null,
      });
      return {
        ok: false,
        stage: 'bind_slot',
        reason: 'no_slot',
        error: new Error('NO_NODE_SLOT'),
        templateId,
        publicationId,
        slotId: null,
        slotName: null,
        slotBindingStatus: 'no_slot',
      };
    }

    try {
      await api.bindSlot(publicationId, slotId, trimmedSubUrl);
      slotBindingStatus = 'bound';
      onDispatch({
        type: 'SET_SLOT_BINDING_STATUS',
        expectedCatalogId: catalogId,
        status: 'bound',
        slotId,
        slotName,
      });
    } catch (error) {
      onDispatch({
        type: 'SET_SLOT_BINDING_STATUS',
        expectedCatalogId: catalogId,
        status: 'failed',
        slotId,
        slotName,
      });
      return {
        ok: false,
        stage: 'bind_slot',
        reason: 'api_error',
        error,
        templateId,
        publicationId,
        slotId,
        slotName,
        slotBindingStatus: 'failed',
      };
    }
  }

  // Step 4: Re-read authoritative publication & links from server
  try {
    const detail = await api.getPublication(publicationId);
    return {
      ok: true,
      templateId,
      templateName: detail.publication.templateName || effectiveTemplateName,
      publication: detail.publication,
      ruleTokenConfigured: detail.ruleTokenConfigured,
      slotBindingStatus,
      boundSlotName: slotName,
    };
  } catch (error) {
    return {
      ok: false,
      stage: 'fetch_links',
      reason: 'api_error',
      error,
      templateId,
      publicationId,
      slotId,
      slotName,
      slotBindingStatus,
    };
  }
}
