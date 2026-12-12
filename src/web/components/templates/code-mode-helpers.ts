import { isMap, isPair, isSeq, LineCounter, parseDocument, stringify, type Node } from 'yaml';
import { applyOverlay } from '../../../domain/templates/overlay';
import { computeOverlayFromBodies as domainComputeOverlayFromBodies } from '../../../domain/templates/simple-view';
import { templateBodySchema, type TemplateBody, type TemplateOverlay } from '../../../shared/schemas/template';

export type CodeValidationIssue = {
  line: number;
  path: string;
  message: string;
};

export type CodeApplyResult =
  | {
      ok: true;
      mode: 'overlay';
      nextOverlay: TemplateOverlay;
      nextResolved: TemplateBody;
    }
  | {
      ok: true;
      mode: 'baseBody';
      nextBaseBody: TemplateBody;
      nextOverlay: TemplateOverlay;
      nextResolved: TemplateBody;
    }
  | {
      ok: false;
      issues: CodeValidationIssue[];
    };

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

export function serializeTemplateBodyToYaml(body: TemplateBody): string {
  return stringify(body, { lineWidth: 120 });
}

function isNode(value: unknown): value is Node {
  return Boolean(value && typeof value === 'object' && 'range' in value);
}

function getAstNodeLine(
  doc: ReturnType<typeof parseDocument>,
  lineCounter: LineCounter,
  path: readonly (string | number)[],
): number {
  let current: unknown = doc.contents;
  let lastValidNode: Node | null = isNode(current) ? current : null;

  for (const segment of path) {
    if (isMap(current) && typeof segment === 'string') {
      const pair = current.items.find(
        (item) => isPair(item) && isNode(item.key) && 'value' in item.key && item.key.value === segment,
      );
      if (pair) {
        if (isNode(pair.key)) lastValidNode = pair.key;
        current = pair.value;
        if (isNode(current)) lastValidNode = current;
        continue;
      }
    } else if (isSeq(current) && typeof segment === 'number') {
      const item = current.items[segment];
      if (item !== undefined) {
        current = item;
        if (isNode(current)) lastValidNode = current;
        continue;
      }
    }
    break;
  }

  const offset = lastValidNode?.range?.[0];
  if (typeof offset === 'number') {
    return lineCounter.linePos(offset).line;
  }
  return 1;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/**
 * Recursively detects keys present in the raw YAML object that were stripped by
 * `templateBodySchema.safeParse`, covering all nested objects, `matchers` and `conditions`.
 */
function collectStrippedKeyIssues(
  raw: unknown,
  parsed: unknown,
  path: Array<string | number>,
  doc: ReturnType<typeof parseDocument>,
  lineCounter: LineCounter,
  issues: CodeValidationIssue[],
): void {
  if (Array.isArray(raw) && Array.isArray(parsed)) {
    const len = Math.min(raw.length, parsed.length);
    for (let i = 0; i < len; i += 1) {
      collectStrippedKeyIssues(raw[i], parsed[i], [...path, i], doc, lineCounter, issues);
    }
    return;
  }

  if (isPlainObject(raw) && isPlainObject(parsed)) {
    for (const key of Object.keys(raw)) {
      const nextPath = [...path, key];
      if (!Object.prototype.hasOwnProperty.call(parsed, key)) {
        issues.push({
          line: getAstNodeLine(doc, lineCounter, nextPath),
          path: nextPath.join('.'),
          message: `Unknown or unsupported field "${key}"`,
        });
      } else {
        collectStrippedKeyIssues(raw[key], parsed[key], nextPath, doc, lineCounter, issues);
      }
    }
  }
}

export function parseAndValidateTemplateYaml(
  yamlText: string,
):
  | { ok: true; body: TemplateBody; doc: ReturnType<typeof parseDocument>; lineCounter: LineCounter }
  | { ok: false; issues: CodeValidationIssue[] } {
  const lineCounter = new LineCounter();
  const doc = parseDocument(yamlText, { lineCounter });

  if (doc.errors.length > 0) {
    return {
      ok: false,
      issues: doc.errors.map((err) => ({
        line: err.linePos?.[0]?.line ?? 1,
        path: 'yaml',
        message: err.message.split('\n')[0] ?? err.message,
      })),
    };
  }

  const raw = doc.toJS();
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      issues: [{ line: 1, path: 'root', message: 'Template YAML root must be a mapping object.' }],
    };
  }

  const parsed = templateBodySchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => {
        const pathSegments = issue.path.filter(
          (p): p is string | number => typeof p === 'string' || typeof p === 'number',
        );
        return {
          line: getAstNodeLine(doc, lineCounter, pathSegments),
          path: pathSegments.join('.') || 'root',
          message: issue.message,
        };
      }),
    };
  }

  const strippedIssues: CodeValidationIssue[] = [];
  collectStrippedKeyIssues(raw, parsed.data, [], doc, lineCounter, strippedIssues);
  if (strippedIssues.length > 0) {
    return { ok: false, issues: strippedIssues };
  }

  return { ok: true, body: parsed.data, doc, lineCounter };
}

export function computeOverlayFromBodies(
  baseBody: TemplateBody,
  nextResolved: TemplateBody,
): { ok: true; overlay: TemplateOverlay } | { ok: false; unexpressibleFields: string[] } {
  const ops = domainComputeOverlayFromBodies(baseBody, nextResolved);
  const check = applyOverlay(baseBody, ops);
  if (check.conflicts.length === 0 && deepEqual(check.resolved, nextResolved)) {
    return { ok: true, overlay: ops };
  }

  const unexpressibleFields: string[] = [];
  const checkFields: Array<keyof TemplateBody> = [
    'poolRefs',
    'poolLocalIds',
    'cardLibrary',
    'embeddedCards',
    'slots',
    'pools',
    'regionGroups',
    'modules',
    'cards',
  ];
  for (const field of checkFields) {
    if (!deepEqual(check.resolved[field], nextResolved[field])) {
      unexpressibleFields.push(field);
    }
  }
  if (unexpressibleFields.length === 0) {
    unexpressibleFields.push('root');
  }
  return { ok: false, unexpressibleFields };
}

export function applyTemplateYamlToWorkspace(params: {
  yamlText: string;
  baseBody: TemplateBody;
  allowBaseBodyUpdate: boolean;
}): CodeApplyResult {
  const parsed = parseAndValidateTemplateYaml(params.yamlText);
  if (!parsed.ok) {
    return parsed;
  }

  const overlayResult = computeOverlayFromBodies(params.baseBody, parsed.body);
  if (overlayResult.ok) {
    return {
      ok: true,
      mode: 'overlay',
      nextOverlay: overlayResult.overlay,
      nextResolved: parsed.body,
    };
  }

  if (params.allowBaseBodyUpdate) {
    return {
      ok: true,
      mode: 'baseBody',
      nextBaseBody: parsed.body,
      nextOverlay: [],
      nextResolved: parsed.body,
    };
  }

  return {
    ok: false,
    issues: overlayResult.unexpressibleFields.map((field) => ({
      line: field === 'root' ? 1 : getAstNodeLine(parsed.doc, parsed.lineCounter, [field]),
      path: field,
      message: `Field "${field}" cannot be losslessly expressed in local overlay for this upstream/community template without altering baseBody.`,
    })),
  };
}
