import type { CommunityPreviewResult } from '../../application/templates/community';
import { TEMPLATE_CLIENT_IDS, type TemplateClientId } from '../../shared/clients';

export const COMMUNITY_WIZARD_STEPS = ['start', 'bind', 'confirm'] as const;
export type CommunityWizardStep = (typeof COMMUNITY_WIZARD_STEPS)[number];

export const COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION = 1 as const;
export const DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY = 'private-rules:community-wizard-draft';
export const DEFAULT_COMMUNITY_WIZARD_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export type CommunityWizardOperationResult = {
  templateId: string | null;
  templateSlug: string | null;
  templateName: string | null;
  createdAt: string | null;
};

export type CommunityWizardDraft = {
  schemaVersion: typeof COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION;
  updatedAt: string;
  step: CommunityWizardStep;
  catalogId: string | null;
  catalogName: string | null;
  templateName: string;
  selectedClients: TemplateClientId[];
  subscriptionName: string;
  subscriptionUrl: string;
  skipSubscription: boolean;
  preview: CommunityPreviewResult | null;
  operationResult: CommunityWizardOperationResult;
};

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const VALID_CLIENT_SET = new Set<string>(TEMPLATE_CLIENT_IDS);
const VALID_STEP_SET = new Set<string>(COMMUNITY_WIZARD_STEPS);
const memoryDraftFallback = new Map<string, string>();
const memoryFallbackAuthoritativeKeys = new Set<string>();

/** Deduplicates and filters client IDs to the 7 supported template kernels. */
export function dedupeTemplateClients(clients: readonly unknown[]): TemplateClientId[] {
  const seen = new Set<TemplateClientId>();
  const result: TemplateClientId[] = [];
  for (const item of clients) {
    if (typeof item !== 'string' || !VALID_CLIENT_SET.has(item)) continue;
    const client = item as TemplateClientId;
    if (seen.has(client)) continue;
    seen.add(client);
    result.push(client);
  }
  return result;
}

export function createInitialCommunityWizardDraft(nowIso = new Date().toISOString()): CommunityWizardDraft {
  return {
    schemaVersion: COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION,
    updatedAt: nowIso,
    step: 'start',
    catalogId: null,
    catalogName: null,
    templateName: '',
    selectedClients: ['mihomo'],
    subscriptionName: '',
    subscriptionUrl: '',
    skipSubscription: false,
    preview: null,
    operationResult: {
      templateId: null,
      templateSlug: null,
      templateName: null,
      createdAt: null,
    },
  };
}

export type SubscriptionUrlValidationErrorCode = 'INVALID_FORMAT' | 'CREDENTIALS_FORBIDDEN' | 'PRIVATE_HOST_FORBIDDEN';

export type SubscriptionUrlValidationResult = { ok: true } | { ok: false; code: SubscriptionUrlValidationErrorCode };

function isObviousPrivateHost(rawHost: string): boolean {
  const host = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
  ) {
    return true;
  }

  // IPv6 ULA (fc00::/7) and link-local (fe80::/10)
  if (host.includes(':')) {
    const firstHextet = host.split(':')[0] ?? '';
    if (/^(fc|fd)[0-9a-f]{2}$/i.test(firstHextet) || /^fe[89ab][0-9a-f]$/i.test(firstHextet)) {
      return true;
    }
    return false;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4Match) return false;

  const octets = ipv4Match.slice(1).map((part) => Number(part));
  if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;

  const [a, b] = octets as [number, number, number, number];
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * Browser-side form validation for subscription URLs.
 * Does NOT replace server-side SSRF protections.
 */
export function validateCommunitySubscriptionUrl(rawUrl: string): SubscriptionUrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: true };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, code: 'INVALID_FORMAT' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'INVALID_FORMAT' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, code: 'CREDENTIALS_FORBIDDEN' };
  }

  if (isObviousPrivateHost(parsed.hostname)) {
    return { ok: false, code: 'PRIVATE_HOST_FORBIDDEN' };
  }

  return { ok: true };
}

/** Masks path/query/credentials so subscription secrets never leak into summaries or logs. */
export function maskSubscriptionUrlForDisplay(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return `${parsed.protocol}//${parsed.host}/…`;
  } catch {
    return '***';
  }
}

export type BindStepValidationResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'client_required' | 'invalid_subscription_url';
      urlErrorCode?: SubscriptionUrlValidationErrorCode;
    };

export function canAdvanceFromBindStep(draft: CommunityWizardDraft): BindStepValidationResult {
  if (dedupeTemplateClients(draft.selectedClients).length === 0) {
    return { ok: false, reason: 'client_required' };
  }
  if (!draft.skipSubscription && draft.subscriptionUrl.trim().length > 0) {
    const urlCheck = validateCommunitySubscriptionUrl(draft.subscriptionUrl);
    if (!urlCheck.ok) {
      return { ok: false, reason: 'invalid_subscription_url', urlErrorCode: urlCheck.code };
    }
  }
  return { ok: true };
}

export type CommunityWizardAction =
  | {
      type: 'SELECT_CATALOG';
      catalogId: string;
      catalogName: string;
      preview?: CommunityPreviewResult | null;
      nowIso?: string;
    }
  | { type: 'SET_STEP'; step: CommunityWizardStep; nowIso?: string }
  | { type: 'SET_TEMPLATE_NAME'; name: string; nowIso?: string }
  | { type: 'TOGGLE_CLIENT'; clientId: TemplateClientId; nowIso?: string }
  | { type: 'SET_CLIENTS'; clients: readonly TemplateClientId[]; nowIso?: string }
  | { type: 'SET_SUBSCRIPTION_NAME'; name: string; nowIso?: string }
  | { type: 'SET_SUBSCRIPTION_URL'; url: string; nowIso?: string }
  | { type: 'SET_SKIP_SUBSCRIPTION'; skip: boolean; nowIso?: string }
  | {
      type: 'SET_CREATED_TEMPLATE';
      templateId: string;
      expectedCatalogId?: string;
      templateSlug?: string | null;
      templateName?: string | null;
      createdAt?: string;
      nowIso?: string;
    }
  | { type: 'RESET'; nowIso?: string };

export function communityWizardReducer(
  state: CommunityWizardDraft,
  action: CommunityWizardAction,
): CommunityWizardDraft {
  const nowIso = action.nowIso ?? new Date().toISOString();

  switch (action.type) {
    case 'SELECT_CATALOG': {
      const switched = state.catalogId !== action.catalogId;
      const nextTemplateName = !state.templateName.trim() || switched ? action.catalogName : state.templateName;
      return {
        ...state,
        updatedAt: nowIso,
        step: 'bind',
        catalogId: action.catalogId,
        catalogName: action.catalogName,
        templateName: nextTemplateName,
        preview: action.preview ?? (switched ? null : state.preview),
        operationResult: switched
          ? { templateId: null, templateSlug: null, templateName: null, createdAt: null }
          : state.operationResult,
      };
    }

    case 'SET_STEP': {
      if (action.step === 'start') {
        return { ...state, updatedAt: nowIso, step: 'start' };
      }
      if (!state.catalogId) {
        return { ...state, updatedAt: nowIso, step: 'start' };
      }
      if (action.step === 'confirm' && !canAdvanceFromBindStep(state).ok) {
        return state;
      }
      return { ...state, updatedAt: nowIso, step: action.step };
    }

    case 'SET_TEMPLATE_NAME':
      return { ...state, updatedAt: nowIso, templateName: action.name };

    case 'TOGGLE_CLIENT': {
      const current = dedupeTemplateClients(state.selectedClients);
      const exists = current.includes(action.clientId);
      const nextClients = exists
        ? current.filter((id) => id !== action.clientId)
        : dedupeTemplateClients([...current, action.clientId]);
      return { ...state, updatedAt: nowIso, selectedClients: nextClients };
    }

    case 'SET_CLIENTS':
      return {
        ...state,
        updatedAt: nowIso,
        selectedClients: dedupeTemplateClients(action.clients),
      };

    case 'SET_SUBSCRIPTION_NAME':
      return { ...state, updatedAt: nowIso, subscriptionName: action.name };

    case 'SET_SUBSCRIPTION_URL':
      return { ...state, updatedAt: nowIso, subscriptionUrl: action.url };

    case 'SET_SKIP_SUBSCRIPTION':
      return { ...state, updatedAt: nowIso, skipSubscription: action.skip };

    case 'SET_CREATED_TEMPLATE':
      if (action.expectedCatalogId && state.catalogId !== action.expectedCatalogId) {
        return state;
      }
      return {
        ...state,
        updatedAt: nowIso,
        operationResult: {
          templateId: action.templateId,
          templateSlug: action.templateSlug ?? null,
          templateName: action.templateName ?? (state.templateName.trim() || state.catalogName || null),
          createdAt: action.createdAt ?? nowIso,
        },
      };

    case 'RESET':
      return createInitialCommunityWizardDraft(nowIso);
  }
}

function resolveSessionStorage(explicitStorage?: StorageLike | null): StorageLike | null {
  if (explicitStorage !== undefined) return explicitStorage;
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function sanitizeOperationResult(raw: unknown): CommunityWizardOperationResult {
  if (!raw || typeof raw !== 'object') {
    return { templateId: null, templateSlug: null, templateName: null, createdAt: null };
  }
  const obj = raw as Record<string, unknown>;
  return {
    templateId: typeof obj.templateId === 'string' && obj.templateId.trim() ? obj.templateId : null,
    templateSlug: typeof obj.templateSlug === 'string' && obj.templateSlug.trim() ? obj.templateSlug : null,
    templateName: typeof obj.templateName === 'string' && obj.templateName.trim() ? obj.templateName : null,
    createdAt: typeof obj.createdAt === 'string' && obj.createdAt.trim() ? obj.createdAt : null,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizePreview(raw: unknown): CommunityPreviewResult | null {
  if (!isPlainRecord(raw)) return null;
  const { source, summary, report } = raw;
  if (!isPlainRecord(source) || !isPlainRecord(summary) || !isPlainRecord(report)) return null;

  if (
    typeof source.sourceName !== 'string' ||
    typeof source.format !== 'string' ||
    typeof source.sourceUrl !== 'string'
  ) {
    return null;
  }

  if (
    typeof summary.groupCount !== 'number' ||
    !Number.isFinite(summary.groupCount) ||
    typeof summary.ruleSourceCount !== 'number' ||
    !Number.isFinite(summary.ruleSourceCount) ||
    typeof summary.poolCount !== 'number' ||
    !Number.isFinite(summary.poolCount) ||
    !Array.isArray(summary.groups) ||
    !Array.isArray(summary.pools)
  ) {
    return null;
  }

  for (const group of summary.groups) {
    if (
      !isPlainRecord(group) ||
      typeof group.id !== 'string' ||
      typeof group.name !== 'string' ||
      typeof group.type !== 'string' ||
      typeof group.matcherCount !== 'number'
    ) {
      return null;
    }
  }

  for (const pool of summary.pools) {
    if (!isPlainRecord(pool) || typeof pool.id !== 'string' || typeof pool.name !== 'string') {
      return null;
    }
  }

  if (!Array.isArray(report.items)) return null;
  for (const item of report.items) {
    if (
      !isPlainRecord(item) ||
      typeof item.code !== 'string' ||
      typeof item.severity !== 'string' ||
      typeof item.source !== 'string' ||
      typeof item.message !== 'string'
    ) {
      return null;
    }
  }

  return raw as CommunityPreviewResult;
}

export type ParseDraftOptions = {
  nowMs?: number;
  ttlMs?: number;
};

/** Parses and validates a serialized draft; returns a clean initial draft on any corruption, unknown schema, or expiry. */
export function parseCommunityWizardDraft(
  rawJson: string | null | undefined,
  options?: ParseDraftOptions,
): CommunityWizardDraft {
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_COMMUNITY_WIZARD_DRAFT_TTL_MS;
  const fallback = createInitialCommunityWizardDraft(new Date(nowMs).toISOString());

  if (!rawJson || typeof rawJson !== 'string') return fallback;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return fallback;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fallback;
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION) {
    return fallback;
  }

  if (typeof obj.updatedAt !== 'string') {
    return fallback;
  }
  const updatedMs = Date.parse(obj.updatedAt);
  if (Number.isNaN(updatedMs) || nowMs - updatedMs > ttlMs || updatedMs - nowMs > 60_000) {
    return fallback;
  }

  const catalogId = typeof obj.catalogId === 'string' && obj.catalogId.trim() ? obj.catalogId.trim() : null;
  const rawStep =
    typeof obj.step === 'string' && VALID_STEP_SET.has(obj.step) ? (obj.step as CommunityWizardStep) : 'start';
  const initialStep: CommunityWizardStep = catalogId ? rawStep : 'start';

  const selectedClients: TemplateClientId[] = Array.isArray(obj.selectedClients)
    ? dedupeTemplateClients(obj.selectedClients as readonly unknown[])
    : ['mihomo'];

  const candidate: CommunityWizardDraft = {
    schemaVersion: COMMUNITY_WIZARD_DRAFT_SCHEMA_VERSION,
    updatedAt: obj.updatedAt,
    step: initialStep,
    catalogId,
    catalogName: typeof obj.catalogName === 'string' ? obj.catalogName : null,
    templateName: typeof obj.templateName === 'string' ? obj.templateName : '',
    selectedClients,
    subscriptionName: typeof obj.subscriptionName === 'string' ? obj.subscriptionName : '',
    subscriptionUrl: typeof obj.subscriptionUrl === 'string' ? obj.subscriptionUrl : '',
    skipSubscription: typeof obj.skipSubscription === 'boolean' ? obj.skipSubscription : false,
    preview: sanitizePreview(obj.preview),
    operationResult: sanitizeOperationResult(obj.operationResult),
  };

  if (candidate.step === 'confirm' && !canAdvanceFromBindStep(candidate).ok) {
    candidate.step = 'bind';
  }

  return candidate;
}

export type DraftStorageOptions = ParseDraftOptions & {
  draftKey?: string;
  storage?: StorageLike | null;
};

export function loadCommunityWizardDraft(options?: DraftStorageOptions): CommunityWizardDraft {
  const draftKey = options?.draftKey ?? DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY;
  const storage = resolveSessionStorage(options?.storage);

  let raw: string | null;
  if (memoryFallbackAuthoritativeKeys.has(draftKey)) {
    raw = memoryDraftFallback.get(draftKey) ?? null;
  } else if (storage) {
    try {
      raw = storage.getItem(draftKey);
    } catch {
      raw = memoryDraftFallback.get(draftKey) ?? null;
    }
  } else {
    raw = memoryDraftFallback.get(draftKey) ?? null;
  }

  return parseCommunityWizardDraft(raw, options);
}

export function saveCommunityWizardDraft(
  draft: CommunityWizardDraft,
  options?: Omit<DraftStorageOptions, 'nowMs' | 'ttlMs'>,
): { persistedTo: 'sessionStorage' | 'memory' } {
  const draftKey = options?.draftKey ?? DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY;
  const storage = resolveSessionStorage(options?.storage);
  const serialized = JSON.stringify({
    ...draft,
    selectedClients: dedupeTemplateClients(draft.selectedClients),
  });

  memoryDraftFallback.set(draftKey, serialized);

  if (storage) {
    try {
      storage.setItem(draftKey, serialized);
      memoryFallbackAuthoritativeKeys.delete(draftKey);
      return { persistedTo: 'sessionStorage' };
    } catch {
      memoryFallbackAuthoritativeKeys.add(draftKey);
      return { persistedTo: 'memory' };
    }
  }
  memoryFallbackAuthoritativeKeys.add(draftKey);
  return { persistedTo: 'memory' };
}

export function clearCommunityWizardDraft(options?: Omit<DraftStorageOptions, 'nowMs' | 'ttlMs'>): void {
  const draftKey = options?.draftKey ?? DEFAULT_COMMUNITY_WIZARD_DRAFT_KEY;
  memoryDraftFallback.delete(draftKey);

  const storage = resolveSessionStorage(options?.storage);
  if (storage) {
    try {
      storage.removeItem(draftKey);
      memoryFallbackAuthoritativeKeys.delete(draftKey);
    } catch {
      // Keep an empty tombstone in memory so stale storage data cannot resurrect in this session.
      memoryFallbackAuthoritativeKeys.add(draftKey);
    }
  } else {
    memoryFallbackAuthoritativeKeys.delete(draftKey);
  }
}

export function clearMemoryDraftFallbackForTests(): void {
  memoryDraftFallback.clear();
  memoryFallbackAuthoritativeKeys.clear();
}
