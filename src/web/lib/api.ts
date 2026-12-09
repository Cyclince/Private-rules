import { hc } from 'hono/client';
import type { AppType } from '../../server/app';
import { ERROR_CODES, type ErrorBody, type ErrorCode } from '../../shared/errors';
import { getDictionary, translateErrorCode, type Locale, type MessageKey } from '../i18n';

export type ApiClient = ReturnType<typeof hc<AppType>>;

function isKnownErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ERROR_CODES, value);
}

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export function createApiClient(baseUrl = '', customFetch?: typeof fetch): ApiClient {
  const fetchImpl = customFetch ?? globalThis.fetch.bind(globalThis);
  return hc<AppType>(baseUrl, {
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
      return fetchImpl(input, {
        credentials: 'same-origin',
        ...init,
        headers,
      });
    },
  });
}

export const api: ApiClient = createApiClient();

export type ApiResponseLike = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
};

export async function parseApiError(response: ApiResponseLike): Promise<ApiClientError> {
  const payload = (await response.json().catch(() => null)) as Partial<ErrorBody> | null;
  const code: ErrorCode = isKnownErrorCode(payload?.code)
    ? payload.code
    : response.status === 401
      ? 'UNAUTHENTICATED'
      : response.status === 403
        ? 'FORBIDDEN'
        : response.status === 404
          ? 'NOT_FOUND'
          : response.status === 429
            ? 'RATE_LIMITED'
            : response.status === 400
              ? 'VALIDATION_FAILED'
              : 'INTERNAL';
  const message =
    typeof payload?.error === 'string' && payload.error.trim().length > 0
      ? payload.error
      : `Request failed with status ${response.status}`;
  return new ApiClientError(response.status, code, message, payload?.details);
}

export async function readApiJson<T>(response: ApiResponseLike): Promise<T> {
  if (!response.ok) {
    throw await parseApiError(response);
  }
  return (await response.json()) as T;
}

const GENERIC_VALIDATION_MESSAGES = new Set(['请求参数校验失败。', '请求参数校验失败']);

function isSafeUserMessage(message: string): boolean {
  if (!message || message.length > 200) return false;
  if (/[\r\n]/.test(message)) return false;
  if (/^Request failed with status \d+$/i.test(message)) return false;
  if (GENERIC_VALIDATION_MESSAGES.has(message)) return false;
  if (/https?:\/\/\S+/i.test(message)) return false;
  if (/\bat\s+\S+\s*\(/i.test(message)) return false;
  return true;
}

export function extractValidationMessage(error: ApiClientError, locale: Locale = 'zh-CN'): string | null {
  const details = error.details as
    { reasonCode?: unknown; issues?: Array<{ path?: unknown; message?: unknown }> } | undefined;
  if (details && typeof details === 'object') {
    if (typeof details.reasonCode === 'string' && details.reasonCode.startsWith('RULE_')) {
      const dict = getDictionary(locale);
      const translated = dict[`rules.validation.${details.reasonCode}` as MessageKey];
      if (translated) return translated;
    }
    if (Array.isArray(details.issues)) {
      const messages = details.issues
        .map((issue) => (typeof issue?.message === 'string' ? issue.message.trim() : ''))
        .filter((msg) => isSafeUserMessage(msg))
        .slice(0, 2);
      if (messages.length > 0) {
        return messages.join(locale === 'en' ? '; ' : '；');
      }
    }
  }
  const trimmed = error.message.trim();
  return isSafeUserMessage(trimmed) ? trimmed : null;
}

export function formatApiError(error: unknown, locale: Locale = 'zh-CN'): string {
  if (error instanceof ApiClientError) {
    if (error.code === 'VALIDATION_FAILED') {
      return extractValidationMessage(error, locale) ?? translateErrorCode(error.code, locale);
    }
    if (error.code === 'UPSTREAM_FAILED') {
      const reason = (error.details as { reasonCode?: unknown } | undefined)?.reasonCode;
      if (reason === 'DNS_LOOKUP_FAILED' || reason === 'DNS_LOOKUP_TIMEOUT') {
        return getDictionary(locale)[`error.${reason}`] ?? translateErrorCode(error.code, locale);
      }
    }
    return translateErrorCode(error.code, locale);
  }
  return translateErrorCode('INTERNAL', locale);
}
