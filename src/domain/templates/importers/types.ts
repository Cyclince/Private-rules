import type { AppCard } from '../../../shared/schemas/card';
import type { TemplateBody } from '../../../shared/schemas/template';
import type { TemplateImportFormat } from '../../../shared/template-import-formats';

export type ImportSourceFormat = TemplateImportFormat;

export type ImportCompatibilityItem = {
  severity: 'warning' | 'info' | 'block';
  code: string;
  source: string;
  raw?: string;
  message: string;
};

export type ImportCompatibilityReport = {
  sourceFormat: ImportSourceFormat;
  importedCards: number;
  importedRegionGroups: number;
  importedMatchers: number;
  skippedCount: number;
  unrecognizedCount: number;
  native?: {
    target: 'mihomo' | 'quantumult-x' | 'loon' | 'surge' | 'shadowrocket' | 'stash' | 'sing-box';
    ruleCount: number;
    remoteCount: number;
    contentHash?: string;
  };
  items: ImportCompatibilityItem[];
};

export type ImportedTemplateResult = {
  baseKind: ImportSourceFormat;
  name: string;
  body: TemplateBody;
  cards: AppCard[];
  report: ImportCompatibilityReport;
  /**
   * Optional native group ids declared by the source format (keyed by imported card id).
   * Only populated when the format really carries such a field; the application layer uses
   * it to stamp `AppCard.sourceIdentity.nativeId` for rename-stable alignment (C4).
   */
  cardNativeIds?: Record<string, string>;
};

export type ImportTemplateOptions = {
  /** Optional display name override for the imported template. */
  name?: string;
  routingOnly?: boolean;
};
