export const NATIVE_INI_IMPORT_TARGETS = {
  'quantumult-x-conf': 'quantumult-x',
  'loon-conf': 'loon',
  'surge-conf': 'surge',
  'shadowrocket-conf': 'shadowrocket',
  'stash-yaml': 'stash',
  'sing-box-json': 'sing-box',
} as const;
export type NativeIniImportFormat = keyof typeof NATIVE_INI_IMPORT_TARGETS;

export const TEMPLATE_IMPORT_FORMATS = [
  'acl4ssr-ini',
  'mihomo-yaml',
  'quantumult-x-conf',
  'loon-conf',
  'surge-conf',
  'shadowrocket-conf',
  'stash-yaml',
  'sing-box-json',
] as const;
export type TemplateImportFormat = (typeof TEMPLATE_IMPORT_FORMATS)[number];

export function isNativeIniImportFormat(format: TemplateImportFormat): format is NativeIniImportFormat {
  return Object.hasOwn(NATIVE_INI_IMPORT_TARGETS, format);
}
