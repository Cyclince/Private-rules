/**
 * B4-POLISH1: the geo-source reachability probe returns the raw reason from the
 * server. Those strings are written for operators ("远程来源地址被 SSRF 安全策略拒绝。"),
 * which must never reach the settings screen. The API returns no error code for a
 * check result, so the front-end maps the known private-target wording to plain
 * language here and keeps every other reason as-is (e.g. "HTTP 404").
 */

export const SSRF_REJECTION_MARKERS = /SSRF|内网|內網|保留地址|loopback|private address/i;

export function isPrivateTargetRejection(error: string | undefined | null): boolean {
  const text = error?.trim() ?? '';
  if (!text) return false;
  return SSRF_REJECTION_MARKERS.test(text);
}

export type GeoCheckTranslator = (key: 'settings.geoCheckPrivateBlocked' | 'settings.geoCheckErrorUnknown') => string;

/** Plain-language reason shown next to "暂时打不开" in the geo address check list. */
export function geoCheckErrorMessage(error: string | null | undefined, t: GeoCheckTranslator): string {
  const text = error?.trim() ?? '';
  if (!text) return t('settings.geoCheckErrorUnknown');
  if (isPrivateTargetRejection(text)) return t('settings.geoCheckPrivateBlocked');
  return text;
}
