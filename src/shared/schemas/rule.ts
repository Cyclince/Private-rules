import { z } from 'zod';
import { RULE_INPUT_TYPE_VALUES, RULE_TYPE_VALUES, type RuleType } from './rule-types';

// The canonical rule types live in the zod-free `./rule-types` module so browser bundles that
// only need the constants (mihomo importer, client capability tables) never load zod.
// Re-exported here so every existing `schemas/rule` import path keeps working unchanged.
export { RULE_INPUT_TYPE_VALUES, RULE_TYPE_VALUES };
export type { RuleInputType, RuleType } from './rule-types';

export const storedRuleTypeSchema = z.enum(RULE_TYPE_VALUES);

export const ruleTypeSchema = z
  .enum(RULE_INPUT_TYPE_VALUES)
  .transform((type): RuleType => (type === 'IP-CIDR6' ? 'IP-CIDR' : type));

export const ruleOptionsSchema = z.object({
  noResolve: z.boolean().optional(),
});
export type RuleOptions = z.infer<typeof ruleOptionsSchema>;

const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined);

export const ruleSchema = z.object({
  id: z.string().min(1).optional(),
  value: z.string().trim().min(1),
  type: ruleTypeSchema,
  displayType: optionalText,
  options: ruleOptionsSchema
    .nullish()
    .transform((value) => (value && Object.keys(value).length > 0 ? value : undefined)),
  note: optionalText,
  enabled: z
    .boolean()
    .nullish()
    .transform((value) => value !== false),
  sortOrder: z
    .number()
    .finite()
    .nullish()
    .transform((value) => value ?? undefined),
  sourceId: optionalText,
  createdAt: optionalText,
  updatedAt: optionalText,
});
export type RuleInput = z.input<typeof ruleSchema>;
export type Rule = z.output<typeof ruleSchema>;

/** Shared form schema for adding or editing a single manual rule. */
export const manualRuleFormSchema = z.object({
  value: z.string().trim().min(1),
  type: z.enum(['AUTO', ...RULE_INPUT_TYPE_VALUES]),
  note: z.string().max(500),
  enabled: z.boolean(),
  noResolve: z.boolean(),
});
export type ManualRuleFormValues = z.infer<typeof manualRuleFormSchema>;

/** Shared form schema for the 3-step bulk import wizard. */
export const bulkImportFormSchema = z.object({
  text: z.string().trim().min(1),
  replaceConflicts: z.boolean(),
});
export type BulkImportFormValues = z.infer<typeof bulkImportFormSchema>;
