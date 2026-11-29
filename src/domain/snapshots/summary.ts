import { summarizeChangedFields } from './diff';

export type SnapshotLocale = 'zh-CN' | 'zh-TW' | 'en';

export type StructuredSnapshotSummary =
  | { key: 'initialCreate' }
  | { key: 'manualSave' }
  | { key: 'imported' }
  | { key: 'migratedInlinePools' }
  | { key: 'beforeResetDefault' }
  | { key: 'beforeAdoptUpstream' }
  | { key: 'adoptedUpstreamDefault' }
  | { key: 'beforeBuiltinDefault' }
  | { key: 'beforeBuiltinEdit' }
  | { key: 'beforeRestore' }
  | { key: 'beforeRestoreBackup' }
  | { key: 'restoredFrom'; timestamp: string }
  | { key: 'changedFields'; fields: string[] }
  | { key: 'builtinPoolModified'; poolName: string }
  | { key: 'builtinPoolUpdatedUpstream'; poolName: string }
  | { key: 'poolCreated'; name: string }
  | { key: 'simpleViewSave' }
  | { key: 'quickCreate' }
  | { key: 'i18n'; zhCN: string; zhTW: string; en: string };

const STRUCTURED_SUMMARY_MARKER = '__i18nSummaryV1';

/**
 * Normalizes any locale string (query parameter or Accept-Language header) to
 * one of the supported locales (`zh-CN`, `zh-TW`, `en`).
 */
export function normalizeSnapshotLocale(raw?: string | null): SnapshotLocale {
  if (!raw) return 'zh-CN';
  const lowered = raw.trim().toLowerCase();
  if (!lowered) return 'zh-CN';
  if (lowered.includes('zh-tw') || lowered.includes('zh-hk') || lowered.includes('zh-hant')) {
    return 'zh-TW';
  }
  if (lowered.startsWith('en') || /\ben(?:-[a-z]+)?\b/.test(lowered)) {
    // Check explicit priority if Accept-Language contains multiple languages
    if (!lowered.startsWith('zh')) {
      return 'en';
    }
  }
  if (lowered.startsWith('zh')) return 'zh-CN';
  return 'en';
}

/** Resolves preferred snapshot summary locale from `?locale=` or `Accept-Language`. */
export function resolveSnapshotLocaleFromRequest(
  queryLocale?: string | null,
  acceptLanguage?: string | null,
): SnapshotLocale {
  if (queryLocale && queryLocale.trim().length > 0) {
    return normalizeSnapshotLocale(queryLocale);
  }
  if (acceptLanguage && acceptLanguage.trim().length > 0) {
    // Parse weighted Accept-Language list by first highest-priority token
    const firstLang = acceptLanguage.split(',')[0]?.split(';')[0]?.trim();
    if (firstLang) {
      return normalizeSnapshotLocale(firstLang);
    }
  }
  return 'zh-CN';
}

/** Encodes a structured i18n snapshot summary into the existing string `summary` column. */
export function encodeStructuredSummary(summary: StructuredSnapshotSummary): string {
  return JSON.stringify({ [STRUCTURED_SUMMARY_MARKER]: 1, ...summary });
}

function renderStructuredSummary(summary: StructuredSnapshotSummary, locale: SnapshotLocale): string {
  switch (summary.key) {
    case 'initialCreate':
      return locale === 'en' ? 'Initial version' : locale === 'zh-TW' ? '初始建立' : '初始创建';
    case 'manualSave':
      return locale === 'en' ? 'Manual save' : locale === 'zh-TW' ? '手動儲存' : '手动保存';
    case 'imported':
      return locale === 'en' ? 'Imported from backup' : locale === 'zh-TW' ? '匯入備份' : '从备份导入';
    case 'migratedInlinePools':
      return locale === 'en'
        ? 'Auto-saved before node pool migration'
        : locale === 'zh-TW'
          ? '節點池遷移前自動儲存'
          : '节点池迁移前自动保存';
    case 'beforeResetDefault':
      return locale === 'en'
        ? 'Saved before resetting to default'
        : locale === 'zh-TW'
          ? '恢復預設前儲存'
          : '恢复默认前保存';
    case 'beforeAdoptUpstream':
      return locale === 'en'
        ? 'Auto-saved before applying upstream defaults'
        : locale === 'zh-TW'
          ? '套用新版預設前自動儲存'
          : '采用新版默认前自动保存';
    case 'adoptedUpstreamDefault':
      return locale === 'en'
        ? 'Applied upstream default settings'
        : locale === 'zh-TW'
          ? '已套用新版預設設定'
          : '已采用新版默认设置';
    case 'beforeBuiltinDefault':
      return locale === 'en' ? 'Default state before edit' : locale === 'zh-TW' ? '修改前預設狀態' : '修改前默认状态';
    case 'beforeBuiltinEdit':
      return locale === 'en' ? 'Auto-saved before edit' : locale === 'zh-TW' ? '修改前自動儲存' : '修改前自动保存';
    case 'beforeRestore':
    case 'beforeRestoreBackup':
      return locale === 'en' ? 'Auto-saved before restore' : locale === 'zh-TW' ? '還原前自動儲存' : '还原前自动保存';
    case 'restoredFrom':
      if (locale === 'en') return `Restored from ${summary.timestamp}`;
      if (locale === 'zh-TW') return `還原自 ${summary.timestamp}`;
      return `还原自 ${summary.timestamp}`;
    case 'changedFields': {
      if (locale === 'zh-CN') return summarizeChangedFields(summary.fields);
      if (summary.fields.length === 0) {
        return locale === 'en' ? 'No content changes' : '無內容變更';
      }
      const preview = summary.fields.slice(0, 5).join(', ');
      const more = summary.fields.length > 5;
      if (locale === 'en') {
        return `Updated ${summary.fields.length} ${summary.fields.length === 1 ? 'field' : 'fields'}: ${preview}${more ? ' etc.' : ''}`;
      }
      return `修改了 ${summary.fields.length} 處：${summary.fields.slice(0, 5).join('、')}${more ? ' 等' : ''}`;
    }
    case 'builtinPoolModified':
      if (locale === 'en') return `Built-in pool "${summary.poolName}" updated`;
      if (locale === 'zh-TW') return `內建節點池「${summary.poolName}」已修改`;
      return `内置节点池「${summary.poolName}」已修改`;
    case 'builtinPoolUpdatedUpstream':
      if (locale === 'en') return `Built-in pool "${summary.poolName}" updated to upstream defaults`;
      if (locale === 'zh-TW') return `內建節點池「${summary.poolName}」已更新至新版預設`;
      return `内置节点池「${summary.poolName}」已更新到新版默认`;
    case 'poolCreated':
      if (locale === 'en') return `Created node pool "${summary.name}"`;
      if (locale === 'zh-TW') return `建立節點池「${summary.name}」`;
      return `创建节点池「${summary.name}」`;
    case 'simpleViewSave':
      return locale === 'en'
        ? 'Saved via simple routing view'
        : locale === 'zh-TW'
          ? '簡易分流檢視儲存'
          : '精简分流视图保存';
    case 'quickCreate':
      return locale === 'en'
        ? 'Created via Quick Setup Wizard'
        : locale === 'zh-TW'
          ? '透過快速建立精靈建立'
          : '通过快速创建向导生成';
    case 'i18n':
      if (locale === 'en') return summary.en;
      if (locale === 'zh-TW') return summary.zhTW;
      return summary.zhCN;
  }
}

/**
 * Formats either a structured JSON-encoded snapshot summary or a legacy plain-text summary
 * into the target request locale. Legacy plain-text summaries and custom user notes are returned verbatim.
 */
export function formatSnapshotSummary(rawSummary: string, locale: SnapshotLocale = 'zh-CN'): string {
  const trimmed = rawSummary.trim();
  if (trimmed.startsWith('{') && trimmed.includes(STRUCTURED_SUMMARY_MARKER)) {
    try {
      const parsed = JSON.parse(trimmed) as { [STRUCTURED_SUMMARY_MARKER]?: number } & StructuredSnapshotSummary;
      if (parsed && parsed[STRUCTURED_SUMMARY_MARKER] === 1 && typeof parsed.key === 'string') {
        return renderStructuredSummary(parsed, locale) ?? rawSummary;
      }
    } catch {
      // Fall through to returning raw summary string for non-structured content
    }
  }
  return rawSummary;
}
