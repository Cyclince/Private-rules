import { beforeEach, describe, expect, it } from 'vitest';
import {
  canAdvanceFromBindStep,
  clearCommunityWizardDraft,
  clearMemoryDraftFallbackForTests,
  COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION,
  communityWizardReducer,
  createInitialCommunityWizardDraft,
  dedupeTemplateClients,
  DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY,
  DEFAULT_COMMUNITY_WIZARD_DRAFT_TTL_MS,
  loadCommunityWizardDraft,
  maskSubscriptionUrlForDisplay,
  parseCommunityWizardDraft,
  saveCommunityWizardDraft,
  validateCommunitySubscriptionUrl,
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

    // Deselecting last client blocks advancing to confirm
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
});
