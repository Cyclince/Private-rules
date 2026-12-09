import type { MessageKey } from './zh-CN';

/**
 * Manual terminology polish layered on top of OpenCC `cn -> twp` conversion
 * during `scripts/generate-zh-tw.ts` so UI copy matches natural Traditional
 * Chinese (Taiwan) software terminology (design §13.5).
 */
export const ZH_TW_TERM_OVERRIDES: ReadonlyArray<readonly [string, string]> = [
  ['緩存', '快取'],
  ['配置', '設定'],
  ['默認', '預設'],
  ['組件', '元件'],
  ['刷新', '重新整理'],
  ['信息', '資訊'],
  ['支持', '支援'],
  ['鏈接', '連結'],
  ['網絡', '網路'],
  ['端口', '連接埠'],
  ['服務器', '伺服器'],
  ['服務端', '伺服器端'],
  ['訪問', '存取'],
  ['退出登入', '登出'],
  ['退出登錄', '登出'],
  ['登錄', '登入'],
  ['用戶', '使用者'],
  ['文件', '檔案'],
  ['新建', '新增'],
  ['校驗', '驗證'],
  ['悬停', '懸停'],
  // Beta.4 W4 makes 「发布」 the user-visible product name (发布中心). OpenCC turns it into 釋出,
  // which reads like a software release in Taiwan, so the publish wording uses 發布 instead.
  ['釋出', '發布'],
];

/**
 * Per-key exact overrides when automatic conversion + term polish needs
 * manual phrasing.
 */
export const ZH_TW_KEY_OVERRIDES: Partial<Record<MessageKey, string>> = {
  'error.DNS_LOOKUP_FAILED': '伺服器無法解析來源網域，請檢查網域是否正確，以及伺服器的 DNS 或代理是否可用。',
  'error.DNS_LOOKUP_TIMEOUT': '伺服器解析來源網域逾時，請檢查伺服器的 DNS 或代理後再試一次。',
  'lang.zh-CN': '简体中文',
  'lang.zh-TW': '繁體中文',
  'lang.en': 'English',
  'app.name': 'Private Rules',
  'layout.installPwa': '安裝 PWA 應用',
  'error.TEMPLATE_CONFLICT': '模板已被其他操作更新，請重新整理後重試（您的修改已保留）。',
};
