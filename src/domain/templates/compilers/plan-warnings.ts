import type { PlannerWarning } from '../planner';
import type { CompatibilityItem, CompatibilityItemCode, CompatibilitySeverity } from './types';

const WARNING_MAP: Readonly<
  Record<PlannerWarning['code'], { code: CompatibilityItemCode; severity: CompatibilitySeverity }>
> = {
  CATALOG_ENTRY_MISSING: { code: 'CATALOG_ENTRY_MISSING', severity: 'warning' },
  GEOSITE_CONVERTED_TO_SELF_HOSTED: { code: 'GEOSITE_CONVERTED_TO_SELF_HOSTED', severity: 'info' },
  REMOTE_INLINED_FOR_LOCAL_FIRST_CLIENT: { code: 'REMOTE_INLINED_FOR_LOCAL_FIRST_CLIENT', severity: 'info' },
  UNSUPPORTED_BINARY_RULESET: { code: 'UNSUPPORTED_BINARY_RULESET', severity: 'warning' },
  HOSTED_TRANSLATION_UNAVAILABLE: { code: 'HOSTED_TRANSLATION_UNAVAILABLE', severity: 'warning' },
};

/** Converts planner warnings into client compatibility items without losing structured codes. */
export function plannerWarningsToItems(warnings: readonly PlannerWarning[]): CompatibilityItem[] {
  return warnings.map((warning) => {
    const mapped = WARNING_MAP[warning.code];
    return {
      code: mapped.code,
      severity: mapped.severity,
      message: warning.message,
      location: { cardId: warning.cardId },
    };
  });
}
