import { validateRemoteSourceUrl } from '../../infrastructure/http/fetch';
import { AppError } from '../../shared/errors';

/**
 * Matches the cap enforced by the shared SSRF validator (`validateRemoteSourceUrl`), so an
 * oversized value is rejected with an explicit "too long" message instead of a generic
 * format error. The API body schema allows up to 4096 bytes; anything above this bound is
 * refused with `订阅地址过长。`.
 */
export const MAX_SUBSCRIPTION_URL_LENGTH = 2048;

/**
 * Maps the shared SSRF validator rejections onto subscription-specific wording.
 * None of the source messages (nor the returned text) contains the submitted URL
 * or its query string, so this never echoes subscription secrets back to clients.
 */
export function describeSubscriptionUrlRejection(error: unknown): string {
  const message = error instanceof AppError ? error.message : '';
  if (message.includes('认证信息')) return '订阅地址不得包含用户名或密码等认证信息。';
  if (message.includes('仅支持 HTTP')) return '订阅地址仅支持 HTTP 或 HTTPS 协议。';
  if (message.includes('SSRF') || message.includes('保留地址')) {
    return '订阅地址指向环回、私网、链路本地或云元数据地址，已被安全策略拒绝。';
  }
  if (message.includes('无法解析') || message.includes('未返回有效 IP')) return '订阅地址的域名无法解析到公网地址。';
  return '订阅地址格式无效。';
}

/**
 * Strict binding-URL validation for node slot subscriptions (design §14, D-01).
 *
 * Delegates to `validateRemoteSourceUrl` so a single SSRF policy governs every
 * outbound fetch: HTTP(S) only, no embedded credentials, and no loopback / RFC 1918 /
 * CGNAT / link-local / cloud-metadata / `.local` / `.internal` host literals.
 * The fake-ip `198.18.0.0/15` range stays accepted by that shared policy so
 * OpenClash / mihomo deployments keep working.
 *
 * Only synchronous URL-level checks run here; DNS answers are validated again at
 * fetch time. The original (trimmed) string is returned untouched so the exact
 * stored binding round-trips into delivered configs.
 */
export function validateSubscriptionUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  // eslint-disable-next-line no-control-regex
  if (!trimmed || /[\r\n\0\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new AppError('VALIDATION_FAILED', '订阅地址格式无效。');
  }
  if (trimmed.length > MAX_SUBSCRIPTION_URL_LENGTH) {
    throw new AppError('VALIDATION_FAILED', '订阅地址过长。');
  }
  try {
    validateRemoteSourceUrl(trimmed);
  } catch (error) {
    throw new AppError('VALIDATION_FAILED', describeSubscriptionUrlRejection(error));
  }
  return trimmed;
}

/** Optional User-Agent header sent with subscription fetches: single-line, <= 256 chars. */
export function validateSubscriptionUserAgent(value?: string | null): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // eslint-disable-next-line no-control-regex
  if (trimmed.length > 256 || /[\r\n\0\x00-\x1f\x7f]/.test(trimmed)) {
    throw new AppError('VALIDATION_FAILED', 'User-Agent 格式无效。');
  }
  return trimmed;
}
