import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicationWithLinks } from '../../src/server/routes/publications';
import type { TemplateRecord } from '../../src/shared/schemas/template';
import {
  buildWizardPublicationSlug,
  buildWizardTemplateSlug,
  executeCommunityWizardDelivery,
  findRecoveredWizardPublication,
  findRecoveredWizardTemplate,
  resolveWizardAccessPolicy,
  toWizardDoneLinks,
} from '../../src/web/lib/community-wizard-delivery';
import {
  canAdvanceFromBindStep,
  clearCommunityWizardCompletedResult,
  clearCommunityWizardDraft,
  clearMemoryDraftFallbackForTests,
  COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION,
  communityWizardReducer,
  createInitialCommunityWizardDraft,
  dedupeTemplateClients,
  DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY,
  DEFAULT_COMMUNITY_WIZARD_DRAFT_TTL_MS,
  loadCommunityWizardCompletedResult,
  loadCommunityWizardDraft,
  maskSubscriptionUrlForDisplay,
  parseCommunityWizardDraft,
  saveCommunityWizardCompletedResult,
  saveCommunityWizardDraft,
  validateCommunitySubscriptionUrl,
  type CommunityWizardDraft,
  type StorageLike,
} from '../../src/web/lib/community-wizard-draft';

function createMockStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe('C3a2a community-wizard-draft', () => {
  beforeEach(() => {
    clearMemoryDraftFallbackForTests();
  });

  it('restores a valid draft from sessionStorage and supports multi-key isolation', () => {
    const storage = createMockStorage();
    const nowIso = '2026-12-03T00:00:00.000Z';
    const nowMs = Date.parse(nowIso);

    let draftA = createInitialCommunityWizardDraft(nowIso);
    draftA = communityWizardReducer(draftA, {
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
      nowIso,
    });
    draftA = communityWizardReducer(draftA, {
      type: 'SET_TEMPLATE_NAME',
      name: 'My Custom ACL',
      nowIso,
    });
    draftA = communityWizardReducer(draftA, {
      type: 'SET_CLIENTS',
      clients: ['mihomo', 'loon', 'mihomo'],
      nowIso,
    });

    let draftB = createInitialCommunityWizardDraft(nowIso);
    draftB = communityWizardReducer(draftB, {
      type: 'SELECT_CATALOG',
      catalogId: 'aethersailor-standard',
      catalogName: 'Aethersailor Standard',
      nowIso,
    });

    expect(saveCommunityWizardDraft(draftA, { draftKey: 'draft-a', storage })).toEqual({
      persistedTo: 'sessionStorage',
    });
    expect(saveCommunityWizardDraft(draftB, { draftKey: 'draft-b', storage })).toEqual({
      persistedTo: 'sessionStorage',
    });

    const restoredA = loadCommunityWizardDraft({ draftKey: 'draft-a', storage, nowMs });
    const restoredB = loadCommunityWizardDraft({ draftKey: 'draft-b', storage, nowMs });

    expect(restoredA.catalogId).toBe('acl4ssr-online-mini');
    expect(restoredA.templateName).toBe('My Custom ACL');
    expect(restoredA.selectedClients).toEqual(['mihomo', 'loon']);
    expect(restoredA.step).toBe('bind');

    expect(restoredB.catalogId).toBe('aethersailor-standard');
    expect(restoredB.templateName).toBe('Aethersailor Standard');

    clearCommunityWizardDraft({ draftKey: 'draft-a', storage });
    expect(loadCommunityWizardDraft({ draftKey: 'draft-a', storage, nowMs }).catalogId).toBeNull();
    expect(loadCommunityWizardDraft({ draftKey: 'draft-b', storage, nowMs }).catalogId).toBe('aethersailor-standard');
  });

  it('safely falls back to initial draft on corrupted JSON, unknown schema, or expired timestamp', () => {
    const nowMs = Date.parse('2026-12-03T12:00:00.000Z');

    expect(parseCommunityWizardDraft('{not-valid-json', { nowMs }).step).toBe('start');
    expect(parseCommunityWizardDraft('[]', { nowMs }).catalogId).toBeNull();
    expect(
      parseCommunityWizardDraft(
        JSON.stringify({
          schemaVersion: 999,
          updatedAt: '2026-12-03T11:00:00.000Z',
          step: 'bind',
          catalogId: 'acl4ssr-online-mini',
        }),
        { nowMs },
      ).step,
    ).toBe('start');

    const expiredIso = new Date(nowMs - DEFAULT_COMMUNITY_WIZARD_DRAFT_TTL_MS - 1000).toISOString();
    expect(
      parseCommunityWizardDraft(
        JSON.stringify({
          schemaVersion: COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION,
          updatedAt: expiredIso,
          step: 'bind',
          catalogId: 'acl4ssr-online-mini',
        }),
        { nowMs },
      ).catalogId,
    ).toBeNull();

    // Missing catalogId cannot stay on bind/confirm
    expect(
      parseCommunityWizardDraft(
        JSON.stringify({
          schemaVersion: COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION,
          updatedAt: '2026-12-03T11:00:00.000Z',
          step: 'confirm',
          catalogId: null,
          selectedClients: ['mihomo'],
        }),
        { nowMs },
      ).step,
    ).toBe('start');
  });

  it('degrades gracefully to in-memory fallback when storage throws or is unavailable', () => {
    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };

    const nowIso = '2026-12-03T00:00:00.000Z';
    const nowMs = Date.parse(nowIso);
    let draft = createInitialCommunityWizardDraft(nowIso);
    draft = communityWizardReducer(draft, {
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
      nowIso,
    });

    expect(saveCommunityWizardDraft(draft, { draftKey: 'throw-key', storage: throwingStorage })).toEqual({
      persistedTo: 'memory',
    });

    const restored = loadCommunityWizardDraft({ draftKey: 'throw-key', storage: throwingStorage, nowMs });
    expect(restored.catalogId).toBe('acl4ssr-online-mini');
    expect(restored.step).toBe('bind');

    // SSR / null storage
    expect(saveCommunityWizardDraft(draft, { draftKey: 'ssr-key', storage: null })).toEqual({
      persistedTo: 'memory',
    });
    expect(loadCommunityWizardDraft({ draftKey: 'ssr-key', storage: null, nowMs }).catalogId).toBe(
      'acl4ssr-online-mini',
    );
  });

  it('deduplicates clients and enforces step transition guards', () => {
    expect(dedupeTemplateClients(['mihomo', 'invalid-client', 'loon', 'mihomo', 'sing-box'])).toEqual([
      'mihomo',
      'loon',
      'sing-box',
    ]);

    let draft = createInitialCommunityWizardDraft();
    // Cannot jump to bind/confirm before selecting catalog
    draft = communityWizardReducer(draft, { type: 'SET_STEP', step: 'bind' });
    expect(draft.step).toBe('start');

    draft = communityWizardReducer(draft, {
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
    });
    expect(draft.step).toBe('bind');

    // Deselecting the explicitly selected client blocks advancing to confirm.
    expect(draft.selectedClients).toEqual([]);
    draft = communityWizardReducer(draft, { type: 'TOGGLE_CLIENT', clientId: 'mihomo' });
    draft = communityWizardReducer(draft, { type: 'TOGGLE_CLIENT', clientId: 'mihomo' });
    expect(draft.selectedClients).toEqual([]);
    expect(canAdvanceFromBindStep(draft)).toEqual({ ok: false, reason: 'client_required' });
    expect(communityWizardReducer(draft, { type: 'SET_STEP', step: 'confirm' }).step).toBe('bind');

    // Select client, advance to confirm, go back to bind & start without losing fields
    draft = communityWizardReducer(draft, { type: 'TOGGLE_CLIENT', clientId: 'quantumult-x' });
    draft = communityWizardReducer(draft, { type: 'SET_SUBSCRIPTION_NAME', name: 'Main Airport' });
    draft = communityWizardReducer(draft, { type: 'SET_STEP', step: 'confirm' });
    expect(draft.step).toBe('confirm');

    draft = communityWizardReducer(draft, { type: 'SET_STEP', step: 'bind' });
    expect(draft.step).toBe('bind');
    expect(draft.subscriptionName).toBe('Main Airport');
    expect(draft.selectedClients).toEqual(['quantumult-x']);

    draft = communityWizardReducer(draft, { type: 'SET_CREATED_TEMPLATE', templateId: 'tpl-123' });
    expect(draft.operationResult.templateId).toBe('tpl-123');
  });

  it('validates subscription URLs in browser form and masks secrets for display', () => {
    expect(validateCommunitySubscriptionUrl('')).toEqual({ ok: true });
    expect(validateCommunitySubscriptionUrl('https://sub.example.com/api/v1?token=secret')).toEqual({ ok: true });
    expect(validateCommunitySubscriptionUrl('ftp://example.com/sub')).toEqual({
      ok: false,
      code: 'INVALID_FORMAT',
    });
    expect(validateCommunitySubscriptionUrl('https://user:pass@example.com/sub')).toEqual({
      ok: false,
      code: 'CREDENTIALS_FORBIDDEN',
    });
    expect(validateCommunitySubscriptionUrl('http://127.0.0.1:8080/sub')).toEqual({
      ok: false,
      code: 'PRIVATE_HOST_FORBIDDEN',
    });
    expect(validateCommunitySubscriptionUrl('http://192.168.1.10/sub')).toEqual({
      ok: false,
      code: 'PRIVATE_HOST_FORBIDDEN',
    });
    expect(validateCommunitySubscriptionUrl('http://localhost/sub')).toEqual({
      ok: false,
      code: 'PRIVATE_HOST_FORBIDDEN',
    });

    expect(maskSubscriptionUrlForDisplay('https://sub.example.com/api/v1?token=secret123')).toBe(
      'https://sub.example.com/…',
    );
  });

  it('recovers latest memory draft when only setItem fails with quota while getItem still returns null or stale data, and clear prevents resurrection', () => {
    const staleMap = new Map<string, string>();
    const quotaStorage: StorageLike = {
      getItem: (key) => staleMap.get(key) ?? null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: (key) => {
        staleMap.delete(key);
      },
    };

    const nowIso = '2026-12-03T00:00:00.000Z';
    const nowMs = Date.parse(nowIso);
    let draft = createInitialCommunityWizardDraft(nowIso);
    draft = communityWizardReducer(draft, {
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
      nowIso,
    });
    draft = communityWizardReducer(draft, {
      type: 'SET_TEMPLATE_NAME',
      name: 'saved-name',
      nowIso,
    });

    expect(saveCommunityWizardDraft(draft, { draftKey: 'quota-key', storage: quotaStorage })).toEqual({
      persistedTo: 'memory',
    });

    const restored = loadCommunityWizardDraft({ draftKey: 'quota-key', storage: quotaStorage, nowMs });
    expect(restored.templateName).toBe('saved-name');
    expect(restored.step).toBe('bind');

    clearCommunityWizardDraft({ draftKey: 'quota-key', storage: quotaStorage });
    const afterClear = loadCommunityWizardDraft({ draftKey: 'quota-key', storage: quotaStorage, nowMs });
    expect(afterClear.templateName).toBe('');
    expect(afterClear.catalogId).toBeNull();
  });

  it('downgrades invalid confirm drafts to bind, discards malformed preview objects, and guards SET_CREATED_TEMPLATE against catalog mismatch', () => {
    const nowIso = '2026-12-03T11:00:00.000Z';
    const nowMs = Date.parse('2026-12-03T12:00:00.000Z');

    // confirm with empty selectedClients -> bind
    const emptyClientsConfirm = parseCommunityWizardDraft(
      JSON.stringify({
        schemaVersion: COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION,
        updatedAt: nowIso,
        step: 'confirm',
        catalogId: 'acl4ssr-online-mini',
        selectedClients: [],
      }),
      { nowMs },
    );
    expect(emptyClientsConfirm.step).toBe('bind');

    // confirm with private subscriptionUrl -> bind
    const badUrlConfirm = parseCommunityWizardDraft(
      JSON.stringify({
        schemaVersion: COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION,
        updatedAt: nowIso,
        step: 'confirm',
        catalogId: 'acl4ssr-online-mini',
        selectedClients: ['mihomo'],
        skipSubscription: false,
        subscriptionUrl: 'http://127.0.0.1:8080/sub',
      }),
      { nowMs },
    );
    expect(badUrlConfirm.step).toBe('bind');

    // malformed preview object is discarded safely
    const malformedPreview = parseCommunityWizardDraft(
      JSON.stringify({
        schemaVersion: COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION,
        updatedAt: nowIso,
        step: 'bind',
        catalogId: 'acl4ssr-online-mini',
        selectedClients: ['mihomo'],
        preview: {
          source: { sourceName: { nested: true } },
          summary: { groupCount: 'bad', groups: 'not-array', pools: [] },
          report: { items: [] },
        },
      }),
      { nowMs },
    );
    expect(malformedPreview.preview).toBeNull();
    expect(malformedPreview.catalogId).toBe('acl4ssr-online-mini');

    // expectedCatalogId guard prevents stale response from overwriting switched starter
    let switched = createInitialCommunityWizardDraft(nowIso);
    switched = communityWizardReducer(switched, {
      type: 'SELECT_CATALOG',
      catalogId: 'new-starter',
      catalogName: 'New Starter',
      nowIso,
    });
    switched = communityWizardReducer(switched, {
      type: 'SET_CREATED_TEMPLATE',
      expectedCatalogId: 'old-starter',
      templateId: 'tpl-old',
      nowIso,
    });
    expect(switched.operationResult.templateId).toBeNull();

    // draftKey has no v1/v2 suffix
    expect(DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY).not.toMatch(/[:_-]v[12]\b/i);
  });

  it('keeps an empty memory tombstone when only removeItem throws while getItem still returns old-sensitive-draft, and lifts it after a successful save', () => {
    const backingMap = new Map<string, string>();
    const removeFailsStorage: StorageLike = {
      getItem: (key) => backingMap.get(key) ?? null,
      setItem: (key, value) => {
        backingMap.set(key, value);
      },
      removeItem: () => {
        throw new Error('RemoveFailedError');
      },
    };

    const nowIso = '2026-12-03T00:00:00.000Z';
    const nowMs = Date.parse(nowIso);
    let oldDraft = createInitialCommunityWizardDraft(nowIso);
    oldDraft = communityWizardReducer(oldDraft, {
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
      nowIso,
    });
    oldDraft = communityWizardReducer(oldDraft, {
      type: 'SET_TEMPLATE_NAME',
      name: 'old-sensitive-draft',
      nowIso,
    });

    expect(saveCommunityWizardDraft(oldDraft, { draftKey: 'tombstone-key', storage: removeFailsStorage })).toEqual({
      persistedTo: 'sessionStorage',
    });

    // Clear fails on storage.removeItem -> storage.getItem still holds old-sensitive-draft
    clearCommunityWizardDraft({ draftKey: 'tombstone-key', storage: removeFailsStorage });
    const afterClear = loadCommunityWizardDraft({
      draftKey: 'tombstone-key',
      storage: removeFailsStorage,
      nowMs,
    });
    expect(afterClear.templateName).toBe('');
    expect(afterClear.catalogId).toBeNull();

    // Subsequent successful save overwrites storage and lifts the tombstone
    let freshDraft = createInitialCommunityWizardDraft(nowIso);
    freshDraft = communityWizardReducer(freshDraft, {
      type: 'SELECT_CATALOG',
      catalogId: 'aethersailor-standard',
      catalogName: 'Aethersailor Standard',
      nowIso,
    });
    freshDraft = communityWizardReducer(freshDraft, {
      type: 'SET_TEMPLATE_NAME',
      name: 'fresh-draft',
      nowIso,
    });
    expect(saveCommunityWizardDraft(freshDraft, { draftKey: 'tombstone-key', storage: removeFailsStorage })).toEqual({
      persistedTo: 'sessionStorage',
    });
    const afterResave = loadCommunityWizardDraft({
      draftKey: 'tombstone-key',
      storage: removeFailsStorage,
      nowMs,
    });
    expect(afterResave.templateName).toBe('fresh-draft');
    expect(afterResave.catalogId).toBe('aethersailor-standard');
  });

  it('invalidates stale operationResult on templateName/clients/accessMode changes while preserving publicationId on subscription URL edit', () => {
    const nowIso = '2026-12-03T00:00:00.000Z';
    let draft = createInitialCommunityWizardDraft(nowIso);
    draft = communityWizardReducer(draft, {
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
      catalogAuthor: 'ACL4SSR',
      catalogSpdx: 'CC-BY-SA-4.0',
      nowIso,
    });
    draft = communityWizardReducer(draft, {
      type: 'SET_CREATED_TEMPLATE',
      templateId: 'tpl-1',
      templateName: 'ACL4SSR Online Mini',
      nowIso,
    });
    draft = communityWizardReducer(draft, {
      type: 'SET_CREATED_PUBLICATION',
      publicationId: 'pub-1',
      publicationSlug: 'cw-acl4ssr-12345678',
      publicationAccess: 'token',
      slotId: 'slot-1',
      slotName: 'Primary',
      nowIso,
    });
    draft = communityWizardReducer(draft, {
      type: 'SET_SLOT_BINDING_STATUS',
      status: 'failed',
      nowIso,
    });

    // Editing subscriptionUrl resets only slotBindingStatus so retry can bind to existing pub-1
    const afterUrlEdit = communityWizardReducer(draft, {
      type: 'SET_SUBSCRIPTION_URL',
      url: 'https://sub.example.com/fixed?token=abc',
      nowIso,
    });
    expect(afterUrlEdit.operationResult.templateId).toBe('tpl-1');
    expect(afterUrlEdit.operationResult.publicationId).toBe('pub-1');
    expect(afterUrlEdit.operationResult.slotBindingStatus).toBe('idle');

    // Toggling client resets publication fields while keeping templateId
    const afterClientEdit = communityWizardReducer(draft, {
      type: 'TOGGLE_CLIENT',
      clientId: 'loon',
      nowIso,
    });
    expect(afterClientEdit.operationResult.templateId).toBe('tpl-1');
    expect(afterClientEdit.operationResult.publicationId).toBeNull();
    expect(afterClientEdit.operationResult.pendingPublicationSlug).toBeNull();

    // Changing accessMode resets publication fields and publicAccessConfirmed
    const afterPublic = communityWizardReducer(draft, {
      type: 'SET_ACCESS_MODE',
      access: 'public',
      nowIso,
    });
    expect(afterPublic.accessMode).toBe('public');
    expect(afterPublic.publicAccessConfirmed).toBe(false);
    expect(afterPublic.operationResult.publicationId).toBeNull();

    // Changing templateName resets the whole operationResult
    const afterNameEdit = communityWizardReducer(draft, {
      type: 'SET_TEMPLATE_NAME',
      name: 'Different Name',
      nowIso,
    });
    expect(afterNameEdit.operationResult.templateId).toBeNull();
    expect(afterNameEdit.operationResult.publicationId).toBeNull();
  });

  it('persists secret-free completed results separately and never stores subscriptionUrl', () => {
    const storage = createMockStorage();
    const nowIso = '2026-12-03T00:00:00.000Z';
    const nowMs = Date.parse(nowIso);

    const dirtyInput = {
      schemaVersion: 1 as const,
      completedAt: nowIso,
      publicationId: 'pub-done-1',
      templateId: 'tpl-done-1',
      templateName: 'My ACL',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
      catalogAuthor: 'ACL4SSR',
      catalogSpdx: 'CC-BY-SA-4.0',
      slotBindingStatus: 'bound' as const,
      boundSlotName: 'Primary',
      subscriptionName: 'Main Airport',
      subscriptionUrl: 'https://secret.example.com/sub?token=do-not-save',
    };

    saveCommunityWizardCompletedResult(dirtyInput, { draftKey: 'res-key', storage });
    const raw = storage.getItem('res-key');
    expect(raw).not.toContain('do-not-save');
    expect(raw).not.toContain('subscriptionUrl');

    const loaded = loadCommunityWizardCompletedResult({ draftKey: 'res-key', storage, nowMs });
    expect(loaded?.publicationId).toBe('pub-done-1');
    expect(loaded?.templateId).toBe('tpl-done-1');
    expect(loaded?.catalogAuthor).toBe('ACL4SSR');

    clearCommunityWizardCompletedResult({ draftKey: 'res-key', storage });
    expect(loadCommunityWizardCompletedResult({ draftKey: 'res-key', storage, nowMs })).toBeNull();
  });
});

function makeMockPublication(overrides: Partial<PublicationWithLinks> = {}): PublicationWithLinks {
  return {
    id: 'pub-1',
    slug: 'cw-acl4ssr-online-mini-a1b2c3d4',
    templateId: 'tpl-1',
    templateName: 'My ACL',
    templateSlug: 'my-acl',
    templateCurrentVersion: 1,
    effectiveVersion: 1,
    clients: ['mihomo'],
    access: 'token',
    effectiveOutput: 'full',
    experimentalFullConfig: false,
    slots: [{ id: 'slot-1', name: 'Primary', excludeInfo: true }],
    bindings: [],
    sessionSecretConfigured: true,
    links: [
      {
        client: 'mihomo',
        label: 'mihomo',
        fileName: 'mihomo.yaml',
        supported: true,
        url: 'https://rules.example.com/t/tok/cw-acl4ssr-online-mini-a1b2c3d4/mihomo.yaml',
      },
    ],
    ...overrides,
  };
}

describe('C3a2b community-wizard-delivery', () => {
  it('builds valid wizard-owned slugs, enforces strict token/public access gating, and matches recovered publications & templates strictly', () => {
    const pubSlug = buildWizardPublicationSlug('ACL4SSR/Online Mini', 'deadbeef');
    expect(pubSlug).toBe('cw-acl4ssr-online-mini-deadbeef');
    expect(pubSlug.length).toBeLessThanOrEqual(80);
    expect(pubSlug).toMatch(/^[a-z0-9][a-z0-9_-]*$/i);

    const tplSlug = buildWizardTemplateSlug('ACL4SSR/Online Mini', 'cafebabe');
    expect(tplSlug).toBe('cwt-acl4ssr-online-mini-cafebabe');
    expect(tplSlug.length).toBeLessThanOrEqual(80);
    expect(tplSlug).toMatch(/^[a-z0-9][a-z0-9_-]*$/i);

    // Unknown ruleTokenConfigured blocks submission
    expect(
      resolveWizardAccessPolicy({
        ruleTokenConfigured: null,
        accessMode: 'token',
        publicAccessConfirmed: false,
      }).canSubmit,
    ).toBe(false);

    // Token mode requires ruleTokenConfigured === true (never silently switches to public)
    expect(
      resolveWizardAccessPolicy({
        ruleTokenConfigured: false,
        accessMode: 'token',
        publicAccessConfirmed: false,
      }),
    ).toEqual({
      effectiveAccess: 'token',
      requiresPublicConfirmation: false,
      canSubmit: false,
    });

    expect(
      resolveWizardAccessPolicy({
        ruleTokenConfigured: true,
        accessMode: 'token',
        publicAccessConfirmed: false,
      }),
    ).toEqual({
      effectiveAccess: 'token',
      requiresPublicConfirmation: false,
      canSubmit: true,
    });

    // Public mode requires explicit confirmation
    expect(
      resolveWizardAccessPolicy({
        ruleTokenConfigured: false,
        accessMode: 'public',
        publicAccessConfirmed: false,
      }).canSubmit,
    ).toBe(false);

    expect(
      resolveWizardAccessPolicy({
        ruleTokenConfigured: false,
        accessMode: 'public',
        publicAccessConfirmed: true,
      }).canSubmit,
    ).toBe(true);

    const otherTemplatePub = makeMockPublication({ id: 'pub-other', templateId: 'tpl-other', slug: pubSlug });
    const wrongAccessPub = makeMockPublication({ id: 'pub-pub', templateId: 'tpl-1', slug: pubSlug, access: 'public' });
    const wrongClientsPub = makeMockPublication({
      id: 'pub-clients',
      templateId: 'tpl-1',
      slug: pubSlug,
      clients: ['mihomo', 'loon'],
    });
    const ownPub = makeMockPublication({ id: 'pub-own', templateId: 'tpl-1', slug: pubSlug, access: 'token' });
    expect(findRecoveredWizardPublication([otherTemplatePub], pubSlug, 'tpl-1', ['mihomo'], 'token')).toBeNull();
    expect(findRecoveredWizardPublication([wrongAccessPub], pubSlug, 'tpl-1', ['mihomo'], 'token')).toBeNull();
    expect(findRecoveredWizardPublication([wrongClientsPub], pubSlug, 'tpl-1', ['mihomo'], 'token')).toBeNull();
    expect(
      findRecoveredWizardPublication(
        [otherTemplatePub, wrongAccessPub, wrongClientsPub, ownPub],
        pubSlug,
        'tpl-1',
        ['mihomo'],
        'token',
      )?.id,
    ).toBe('pub-own');

    const wrongCatalogTpl = {
      id: 'tpl-wrong',
      slug: tplSlug,
      name: 'Same Name',
      upstreamMeta: { catalogId: 'other-catalog' },
    } as unknown as TemplateRecord;
    const ownTpl = {
      id: 'tpl-own',
      slug: tplSlug,
      name: 'Same Name',
      upstreamMeta: { catalogId: 'acl4ssr-online-mini' },
    } as unknown as TemplateRecord;
    expect(findRecoveredWizardTemplate([wrongCatalogTpl], tplSlug, 'acl4ssr-online-mini')).toBeNull();
    expect(findRecoveredWizardTemplate([wrongCatalogTpl, ownTpl], tplSlug, 'acl4ssr-online-mini')?.id).toBe('tpl-own');

    const doneLinks = toWizardDoneLinks(ownPub);
    expect(doneLinks).toEqual([
      {
        id: 'pub-own:mihomo',
        slug: pubSlug,
        client: 'mihomo',
        clientLabel: 'mihomo',
        fileName: 'mihomo.yaml',
        supported: true,
        access: 'token',
        experimentalFullConfig: false,
        url: 'https://rules.example.com/t/tok/cw-acl4ssr-online-mini-a1b2c3d4/mihomo.yaml',
      },
    ]);
  });

  it('blocks pipeline creation with zero API calls when ruleTokenConfigured is false in token mode', async () => {
    let draft: CommunityWizardDraft = createInitialCommunityWizardDraft('2026-12-03T00:00:00.000Z');
    const dispatch = (action: Parameters<typeof communityWizardReducer>[1]) => {
      draft = communityWizardReducer(draft, action);
    };
    dispatch({
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
    });

    const listTemplatesBySlug = vi.fn();
    const createTemplate = vi.fn();
    const listPublicationsBySlug = vi.fn();
    const createPublication = vi.fn();
    const bindSlot = vi.fn();
    const getPublication = vi.fn();

    const outcome = await executeCommunityWizardDelivery({
      draft,
      ruleTokenConfigured: false,
      onDispatch: dispatch,
      api: { listTemplatesBySlug, createTemplate, listPublicationsBySlug, createPublication, bindSlot, getPublication },
    });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reason).toBe('access_policy_blocked');
    }
    expect(createTemplate).not.toHaveBeenCalled();
    expect(createPublication).not.toHaveBeenCalled();
    expect(bindSlot).not.toHaveBeenCalled();
  });

  it('retries failed slot binding without recreating template or publication', async () => {
    let draft: CommunityWizardDraft = createInitialCommunityWizardDraft('2026-12-03T00:00:00.000Z');
    const dispatch = (action: Parameters<typeof communityWizardReducer>[1]) => {
      draft = communityWizardReducer(draft, action);
    };
    dispatch({
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
    });
    dispatch({ type: 'SET_CLIENTS', clients: ['mihomo'] });
    dispatch({
      type: 'SET_SUBSCRIPTION_URL',
      url: 'https://sub.example.com/api/v1?token=secret',
    });

    const listTemplatesBySlug = vi.fn(async () => ({ templates: [] }));
    const createTemplate = vi.fn(async () => ({
      template: { id: 'tpl-1', slug: 'cwt-acl4ssr-11112222', name: 'ACL4SSR Online Mini' } as unknown as TemplateRecord,
    }));
    const listPublicationsBySlug = vi.fn(async () => ({ publications: [] }));
    const createPublication = vi.fn(async () => ({
      publication: makeMockPublication({ id: 'pub-1', templateId: 'tpl-1' }),
      ruleTokenConfigured: true,
    }));
    let bindAttempt = 0;
    const bindSlot = vi.fn(async () => {
      bindAttempt += 1;
      if (bindAttempt === 1) throw new Error('Upstream fetch failed');
      return { binding: { bound: true } };
    });
    const getPublication = vi.fn(async () => ({
      publication: makeMockPublication({
        id: 'pub-1',
        templateId: 'tpl-1',
        bindings:
          bindAttempt >= 2
            ? [
                {
                  publicationId: 'pub-1',
                  slotId: 'slot-1',
                  maskedUrl: 'https://sub.example.com/…',
                  bound: true,
                  needsRebind: false,
                },
              ]
            : [],
      }),
      ruleTokenConfigured: true,
    }));

    const firstOutcome = await executeCommunityWizardDelivery({
      draft,
      ruleTokenConfigured: true,
      onDispatch: dispatch,
      templateSlugGenerator: () => 'cwt-acl4ssr-11112222',
      slugGenerator: () => 'cw-acl4ssr-11112222',
      api: { listTemplatesBySlug, createTemplate, listPublicationsBySlug, createPublication, bindSlot, getPublication },
    });

    expect(firstOutcome.ok).toBe(false);
    if (!firstOutcome.ok) {
      expect(firstOutcome.stage).toBe('bind_slot');
      expect(firstOutcome.templateId).toBe('tpl-1');
      expect(firstOutcome.publicationId).toBe('pub-1');
    }
    expect(draft.operationResult.slotBindingStatus).toBe('failed');
    expect(createTemplate).toHaveBeenCalledTimes(1);
    expect(createPublication).toHaveBeenCalledTimes(1);
    expect(bindSlot).toHaveBeenCalledTimes(1);

    // Retry: must NOT call createTemplate or createPublication again
    const retryOutcome = await executeCommunityWizardDelivery({
      draft,
      ruleTokenConfigured: true,
      onDispatch: dispatch,
      templateSlugGenerator: () => 'cwt-acl4ssr-11112222',
      slugGenerator: () => 'cw-acl4ssr-11112222',
      api: { listTemplatesBySlug, createTemplate, listPublicationsBySlug, createPublication, bindSlot, getPublication },
    });

    expect(retryOutcome.ok).toBe(true);
    expect(createTemplate).toHaveBeenCalledTimes(1);
    expect(createPublication).toHaveBeenCalledTimes(1);
    expect(bindSlot).toHaveBeenCalledTimes(2);
  });

  it('keeps draft and publicationId on zero-slot templates, then reuses publicationId after slot is added and retried', async () => {
    let draft: CommunityWizardDraft = createInitialCommunityWizardDraft('2026-12-03T00:00:00.000Z');
    const dispatch = (action: Parameters<typeof communityWizardReducer>[1]) => {
      draft = communityWizardReducer(draft, action);
    };
    dispatch({
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
    });
    dispatch({ type: 'SET_CLIENTS', clients: ['mihomo'] });
    dispatch({
      type: 'SET_SUBSCRIPTION_URL',
      url: 'https://sub.example.com/api/v1?token=secret',
    });

    const listTemplatesBySlug = vi.fn(async () => ({ templates: [] }));
    const createTemplate = vi.fn(async () => ({
      template: { id: 'tpl-noslot', slug: 'cwt-noslot', name: 'No Slot ACL' } as unknown as TemplateRecord,
    }));
    const listPublicationsBySlug = vi.fn(async () => ({ publications: [] }));
    const zeroSlotPub = makeMockPublication({
      id: 'pub-noslot',
      slug: 'cw-noslot',
      templateId: 'tpl-noslot',
      slots: [],
    });
    const createPublication = vi.fn(async () => ({
      publication: zeroSlotPub,
      ruleTokenConfigured: true,
    }));

    let hasAddedSlot = false;
    const getPublication = vi.fn(async () => ({
      publication: hasAddedSlot
        ? makeMockPublication({
            id: 'pub-noslot',
            slug: 'cw-noslot',
            templateId: 'tpl-noslot',
            slots: [{ id: 'slot-added', name: 'Added Slot', excludeInfo: true }],
          })
        : zeroSlotPub,
      ruleTokenConfigured: true,
    }));
    const bindSlot = vi.fn(async () => ({ binding: { bound: true } }));

    const firstOutcome = await executeCommunityWizardDelivery({
      draft,
      ruleTokenConfigured: true,
      onDispatch: dispatch,
      templateSlugGenerator: () => 'cwt-noslot',
      slugGenerator: () => 'cw-noslot',
      api: { listTemplatesBySlug, createTemplate, listPublicationsBySlug, createPublication, bindSlot, getPublication },
    });

    expect(firstOutcome.ok).toBe(false);
    if (!firstOutcome.ok) {
      expect(firstOutcome.reason).toBe('no_slot');
      expect(firstOutcome.publicationId).toBe('pub-noslot');
    }
    expect(draft.operationResult.slotBindingStatus).toBe('no_slot');
    expect(draft.operationResult.publicationId).toBe('pub-noslot');
    expect(draft.subscriptionUrl).toBe('https://sub.example.com/api/v1?token=secret');
    expect(bindSlot).not.toHaveBeenCalled();

    // User adds slot in template editor and retries -> reuses pub-noslot without recreating
    hasAddedSlot = true;
    const retryOutcome = await executeCommunityWizardDelivery({
      draft,
      ruleTokenConfigured: true,
      onDispatch: dispatch,
      api: { listTemplatesBySlug, createTemplate, listPublicationsBySlug, createPublication, bindSlot, getPublication },
    });

    expect(retryOutcome.ok).toBe(true);
    if (retryOutcome.ok) {
      expect(retryOutcome.publication.id).toBe('pub-noslot');
      expect(retryOutcome.slotBindingStatus).toBe('bound');
    }
    expect(createTemplate).toHaveBeenCalledTimes(1);
    expect(createPublication).toHaveBeenCalledTimes(1);
    expect(bindSlot).toHaveBeenCalledTimes(1);
    expect(bindSlot).toHaveBeenCalledWith('pub-noslot', 'slot-added', 'https://sub.example.com/api/v1?token=secret');
  });

  it('recovers lost POST /api/templates/from-community response via pendingTemplateSlug and catalogId with zero duplicate creation', async () => {
    let draft: CommunityWizardDraft = createInitialCommunityWizardDraft('2026-12-03T00:00:00.000Z');
    const dispatch = (action: Parameters<typeof communityWizardReducer>[1]) => {
      draft = communityWizardReducer(draft, action);
    };
    dispatch({
      type: 'SELECT_CATALOG',
      catalogId: 'acl4ssr-online-mini',
      catalogName: 'ACL4SSR Online Mini',
    });
    dispatch({
      type: 'SET_SKIP_SUBSCRIPTION',
      skip: true,
    });

    let serverCreatedTemplate = false;
    const createTemplate = vi.fn(async () => {
      serverCreatedTemplate = true;
      throw new Error('Network connection lost');
    });
    const listTemplatesBySlug = vi.fn(async (slug: string) => ({
      templates: serverCreatedTemplate
        ? [
            {
              id: 'tpl-lost-resp',
              slug,
              name: 'ACL4SSR Online Mini',
              upstreamMeta: { catalogId: 'acl4ssr-online-mini' },
            } as unknown as TemplateRecord,
          ]
        : [],
    }));
    const listPublicationsBySlug = vi.fn(async () => ({ publications: [] }));
    const pub = makeMockPublication({ id: 'pub-after-tpl-recover', templateId: 'tpl-lost-resp' });
    const createPublication = vi.fn(async () => ({ publication: pub, ruleTokenConfigured: true }));
    const bindSlot = vi.fn();
    const getPublication = vi.fn(async () => ({ publication: pub, ruleTokenConfigured: true }));

    const outcome = await executeCommunityWizardDelivery({
      draft,
      ruleTokenConfigured: true,
      onDispatch: dispatch,
      templateSlugGenerator: () => 'cwt-acl4ssr-lost',
      slugGenerator: () => 'cw-acl4ssr-lost',
      api: { listTemplatesBySlug, createTemplate, listPublicationsBySlug, createPublication, bindSlot, getPublication },
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.templateId).toBe('tpl-lost-resp');
    }
    expect(createTemplate).toHaveBeenCalledTimes(1);
    expect(createPublication).toHaveBeenCalledTimes(1);
  });

  it('fails closed and never binds slot when stored publicationId has wrong templateId, access, or clients', async () => {
    const baseDraft = () => {
      let d: CommunityWizardDraft = createInitialCommunityWizardDraft('2026-12-03T00:00:00.000Z');
      d = communityWizardReducer(d, {
        type: 'SELECT_CATALOG',
        catalogId: 'acl4ssr-online-mini',
        catalogName: 'ACL4SSR Online Mini',
      });
      d = communityWizardReducer(d, {
        type: 'SET_SUBSCRIPTION_URL',
        url: 'https://sub.example.com/api/v1?token=secret',
      });
      d = communityWizardReducer(d, {
        type: 'SET_CREATED_TEMPLATE',
        templateId: 'tpl-expected',
      });
      d = communityWizardReducer(d, {
        type: 'SET_CREATED_PUBLICATION',
        publicationId: 'pub-stale',
      });
      return d;
    };

    const mismatchCases: Array<Partial<PublicationWithLinks>> = [
      { id: 'pub-stale', templateId: 'tpl-other', access: 'token', clients: ['mihomo'] },
      { id: 'pub-stale', templateId: 'tpl-expected', access: 'public', clients: ['mihomo'] },
      { id: 'pub-stale', templateId: 'tpl-expected', access: 'token', clients: ['mihomo', 'loon'] },
    ];

    for (const override of mismatchCases) {
      let draft = baseDraft();
      const dispatch = (action: Parameters<typeof communityWizardReducer>[1]) => {
        draft = communityWizardReducer(draft, action);
      };
      const bindSlot = vi.fn();
      const createPublication = vi.fn();
      const getPublication = vi.fn(async () => ({
        publication: makeMockPublication(override),
        ruleTokenConfigured: true,
      }));

      const outcome = await executeCommunityWizardDelivery({
        draft,
        ruleTokenConfigured: true,
        onDispatch: dispatch,
        api: {
          listTemplatesBySlug: vi.fn(),
          createTemplate: vi.fn(),
          listPublicationsBySlug: vi.fn(),
          createPublication,
          bindSlot,
          getPublication,
        },
      });

      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.reason).toBe('publication_mismatch');
      }
      expect(bindSlot).not.toHaveBeenCalled();
      expect(createPublication).not.toHaveBeenCalled();
    }
  });
});
