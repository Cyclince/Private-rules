import {
  builtinModuleMetadataSchema,
  builtinTemplateEditableSchema,
  type BuiltinEditOp,
  type BuiltinModuleMetadataRecord,
  type BuiltinTemplateEditable,
  type EditableBuiltinKind,
} from '../../shared/schemas/builtin-edit';
import { appCardSchema, type AppCard } from '../../shared/schemas/card';
import type { UpdateNodePoolInput } from '../../shared/schemas/pool';
import { nodePoolSchema, type NodePool } from '../../shared/schemas/template';

export const ORPHANED_OP_DEFAULT_REASON = '此项已不存在';

export type EditableBuiltinObject = NodePool | AppCard | BuiltinModuleMetadataRecord | BuiltinTemplateEditable;

export type BuiltinEditOpStatus = {
  index: number;
  op: BuiltinEditOp;
  status: 'applied' | 'orphaned';
  error?: string;
};

export type BuiltinEditApplyResult<T> = {
  resolved: T;
  opResults: BuiltinEditOpStatus[];
  errors: Array<{ index: number; op: BuiltinEditOp; message: string }>;
  ok: boolean;
};

export type BuiltinEditUpstreamReplayResult<T> = {
  resolved: T;
  survivingOps: BuiltinEditOp[];
  appliedOps: BuiltinEditOp[];
  orphanedOps: Array<{ index: number; op: BuiltinEditOp; reason: string }>;
  opResults: BuiltinEditOpStatus[];
};

const POOL_SET_PATHS = new Set([
  'name',
  'icon',
  'sources',
  'include',
  'exclude',
  'region',
  'kind',
  'type',
  'members',
  'test',
  'test.url',
  'test.intervalSec',
  'test.toleranceMs',
  'hidden',
]);

const POOL_ARRAY_PATHS = new Set(['members', 'sources']);
const POOL_OPTIONAL_SCALAR_PATHS = new Set([
  'icon',
  'include',
  'exclude',
  'region',
  'members',
  'test',
  'test.toleranceMs',
]);

const CARD_SET_PATHS = new Set([
  'name',
  'icon',
  'category',
  'stage',
  'group',
  'group.type',
  'group.candidates',
  'group.test',
  'group.test.url',
  'group.test.intervalSec',
  'group.test.toleranceMs',
  'matchers',
  'hidden',
]);

const CARD_ARRAY_PATHS = new Set(['group.candidates', 'matchers']);
const CARD_OPTIONAL_SCALAR_PATHS = new Set(['icon', 'hidden', 'group.test', 'group.test.toleranceMs']);

const MODULE_SET_PATHS = new Set([
  'name',
  'icon',
  'group',
  'description',
  'defaultEnabled',
  'tierDefaults',
  'tierDefaults.simple',
  'tierDefaults.advanced',
  'tierDefaults.pro',
  'order',
  'affects',
  'conflictsWith',
  'conflictReasons',
  'supportedClients',
]);
const MODULE_ARRAY_PATHS = new Set(['affects', 'conflictsWith', 'supportedClients']);
const MODULE_OPTIONAL_SCALAR_PATHS = new Set(['conflictsWith', 'conflictReasons']);

const TEMPLATE_SET_PATHS = new Set([
  'name',
  'description',
  'baseBody.slots',
  'baseBody.poolRefs',
  'baseBody.pools',
  'baseBody.cards',
  'baseBody.groupMode',
  'baseBody.complexity',
  'baseBody.combineMode',
  'baseBody.final',
  'baseBody.output',
  'baseBody.dns',
  'baseBody.dns.mode',
  'baseBody.dns.enable',
  'baseBody.dns.ipv6',
  'baseBody.dns.nameserver',
  'baseBody.dns.fallback',
  'baseBody.dns.defaultNameserver',
  'baseBody.dns.proxyServerNameserver',
  'baseBody.dns.fakeIpFilter',
  'baseBody.dns.respectRules',
  'baseBody.general',
  'baseBody.general.testUrl',
  'baseBody.general.testIntervalSec',
  'baseBody.general.ipv6',
  'baseBody.general.allowLan',
  'baseBody.general.mixedPort',
  'baseBody.general.logLevel',
  'baseBody.modules',
  'baseBody.legacyGeodata',
]);
const TEMPLATE_ARRAY_PATHS = new Set([
  'baseBody.slots',
  'baseBody.poolRefs',
  'baseBody.pools',
  'baseBody.cards',
  'baseBody.modules',
  'baseBody.dns.nameserver',
  'baseBody.dns.fallback',
  'baseBody.dns.defaultNameserver',
  'baseBody.dns.proxyServerNameserver',
  'baseBody.dns.fakeIpFilter',
]);
const TEMPLATE_OPTIONAL_SCALAR_PATHS = new Set([
  'description',
  'baseBody.poolRefs',
  'baseBody.pools',
  'baseBody.complexity',
  'baseBody.combineMode',
  'baseBody.dns.enable',
  'baseBody.dns.ipv6',
  'baseBody.dns.nameserver',
  'baseBody.dns.fallback',
  'baseBody.dns.defaultNameserver',
  'baseBody.dns.proxyServerNameserver',
  'baseBody.dns.fakeIpFilter',
  'baseBody.dns.respectRules',
  'baseBody.general',
  'baseBody.general.testUrl',
  'baseBody.general.testIntervalSec',
  'baseBody.general.ipv6',
  'baseBody.general.allowLan',
  'baseBody.general.mixedPort',
  'baseBody.general.logLevel',
  'baseBody.legacyGeodata',
]);

/** Serializes any JSON-compatible object with sorted object keys (omitting undefined). */
export function canonicalBuiltinJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalBuiltinJson).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalBuiltinJson(v)}`).join(',')}}`;
}

/** Deep value equality ignoring object property order and undefined properties. */
export function deepEqualBuiltinValue(a: unknown, b: unknown): boolean {
  return canonicalBuiltinJson(a) === canonicalBuiltinJson(b);
}

function getAllowedPathSets(kind: EditableBuiltinKind) {
  switch (kind) {
    case 'pool':
      return {
        setPaths: POOL_SET_PATHS,
        arrayPaths: POOL_ARRAY_PATHS,
        optionalPaths: POOL_OPTIONAL_SCALAR_PATHS,
      };
    case 'card':
      return {
        setPaths: CARD_SET_PATHS,
        arrayPaths: CARD_ARRAY_PATHS,
        optionalPaths: CARD_OPTIONAL_SCALAR_PATHS,
      };
    case 'module':
      return {
        setPaths: MODULE_SET_PATHS,
        arrayPaths: MODULE_ARRAY_PATHS,
        optionalPaths: MODULE_OPTIONAL_SCALAR_PATHS,
      };
    case 'template':
      return {
        setPaths: TEMPLATE_SET_PATHS,
        arrayPaths: TEMPLATE_ARRAY_PATHS,
        optionalPaths: TEMPLATE_OPTIONAL_SCALAR_PATHS,
      };
  }
}

function validateResolvedBuiltin(kind: EditableBuiltinKind, resolved: Record<string, unknown>) {
  switch (kind) {
    case 'pool':
      return nodePoolSchema.safeParse(resolved);
    case 'card':
      return appCardSchema.safeParse(resolved);
    case 'module':
      return builtinModuleMetadataSchema.safeParse(resolved);
    case 'template':
      return builtinTemplateEditableSchema.safeParse(resolved);
  }
}

function resolveParent(
  root: Record<string, unknown>,
  path: string,
): { parent: Record<string, unknown>; key: string } | null {
  const segments = path.split('.');
  let current: unknown = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      return null;
    }
    current = (current as Record<string, unknown>)[segments[i]];
  }
  if (!current || typeof current !== 'object' || Array.isArray(current)) {
    return null;
  }
  return {
    parent: current as Record<string, unknown>,
    key: segments[segments.length - 1],
  };
}

/**
 * Purely applies `ops` on top of a built-in (`card`, `pool`, `module`, or `template`) base without mutating inputs.
 * Validates field existence, array bounds, target matching, and resulting schema invariants.
 */
export function applyBuiltinEditOps<T extends EditableBuiltinObject>(
  kind: EditableBuiltinKind,
  base: T,
  ops: readonly BuiltinEditOp[],
): BuiltinEditApplyResult<T> {
  const resolved = structuredClone(base) as unknown as Record<string, unknown>;
  const { setPaths, arrayPaths, optionalPaths } = getAllowedPathSets(kind);
  const opResults: BuiltinEditOpStatus[] = [];
  const errors: Array<{ index: number; op: BuiltinEditOp; message: string }> = [];

  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    const fail = (message: string) => {
      opResults.push({ index, op, status: 'orphaned', error: message });
      errors.push({ index, op, message });
    };

    if (op.op === 'set') {
      if (!setPaths.has(op.path)) {
        fail(`字段「${op.path}」不存在或不支持修改。`);
        continue;
      }
      const target = resolveParent(resolved, op.path);
      if (!target) {
        fail(`字段「${op.path}」所属的上级结构不存在。`);
        continue;
      }
      if (op.value === undefined || op.value === null) {
        if (!optionalPaths.has(op.path)) {
          fail(`必填字段「${op.path}」不能为空。`);
          continue;
        }
        delete target.parent[target.key];
      } else {
        target.parent[target.key] = structuredClone(op.value);
      }
      opResults.push({ index, op, status: 'applied' });
      continue;
    }

    if (op.op === 'add') {
      if (!arrayPaths.has(op.path)) {
        fail(`字段「${op.path}」不存在或不支持添加条目。`);
        continue;
      }
      const target = resolveParent(resolved, op.path);
      if (!target) {
        fail(`字段「${op.path}」所属的上级结构不存在。`);
        continue;
      }
      if (target.parent[target.key] === undefined && optionalPaths.has(op.path)) {
        target.parent[target.key] = [];
      }
      if (!Array.isArray(target.parent[target.key])) {
        fail(`字段「${op.path}」当前不是列表，无法添加条目。`);
        continue;
      }
      const arr = target.parent[target.key] as unknown[];
      const insertAt = op.index ?? arr.length;
      if (insertAt < 0 || insertAt > arr.length) {
        fail(`添加位置 ${insertAt} 超出列表范围。`);
        continue;
      }
      arr.splice(insertAt, 0, structuredClone(op.value));
      opResults.push({ index, op, status: 'applied' });
      continue;
    }

    if (op.op === 'remove') {
      if (!arrayPaths.has(op.path) && !optionalPaths.has(op.path)) {
        fail(`字段「${op.path}」不存在或不支持移除。`);
        continue;
      }
      const target = resolveParent(resolved, op.path);
      if (!target) {
        fail(`字段「${op.path}」所属的上级结构不存在。`);
        continue;
      }
      const currentVal = target.parent[target.key];
      if (Array.isArray(currentVal) && (op.index !== undefined || op.value !== undefined)) {
        if (op.index !== undefined) {
          if (op.index < 0 || op.index >= currentVal.length) {
            fail(`要移除的条目索引 ${op.index} 不存在。`);
            continue;
          }
          currentVal.splice(op.index, 1);
          opResults.push({ index, op, status: 'applied' });
          continue;
        }
        const matchIdx = currentVal.findIndex((item) => deepEqualBuiltinValue(item, op.value));
        if (matchIdx === -1) {
          fail(`要移除的条目在「${op.path}」中已不存在。`);
          continue;
        }
        currentVal.splice(matchIdx, 1);
        opResults.push({ index, op, status: 'applied' });
        continue;
      }

      if (op.index !== undefined || op.value !== undefined) {
        fail(`字段「${op.path}」当前不是列表，无法按索引或值移除。`);
        continue;
      }
      if (!optionalPaths.has(op.path) || currentVal === undefined) {
        fail(`字段「${op.path}」当前未设置或不可清空。`);
        continue;
      }
      delete target.parent[target.key];
      opResults.push({ index, op, status: 'applied' });
      continue;
    }

    // move
    if (!arrayPaths.has(op.path)) {
      fail(`字段「${op.path}」不存在或不支持排序。`);
      continue;
    }
    const target = resolveParent(resolved, op.path);
    if (!target || !Array.isArray(target.parent[target.key])) {
      fail(`字段「${op.path}」当前不是列表，无法调整顺序。`);
      continue;
    }
    const arr = target.parent[target.key] as unknown[];
    const fromIdx =
      op.fromIndex !== undefined
        ? op.fromIndex
        : op.value !== undefined
          ? arr.findIndex((item) => deepEqualBuiltinValue(item, op.value))
          : -1;
    if (fromIdx < 0 || fromIdx >= arr.length) {
      fail(`要移动的条目在「${op.path}」中不存在。`);
      continue;
    }
    if (op.toIndex < 0 || op.toIndex >= arr.length) {
      fail(`目标位置 ${op.toIndex} 超出列表范围。`);
      continue;
    }
    const [moved] = arr.splice(fromIdx, 1);
    arr.splice(op.toIndex, 0, moved);
    opResults.push({ index, op, status: 'applied' });
  }

  if (errors.length === 0) {
    const schemaCheck = validateResolvedBuiltin(kind, resolved);
    if (!schemaCheck.success) {
      const issue = schemaCheck.error.issues[0];
      const msg = issue ? `${issue.path.join('.') || '字段'}：${issue.message}` : '修改后的内容不符合格式要求。';
      errors.push({
        index: ops.length - 1,
        op: ops[ops.length - 1] ?? { op: 'set', path: 'name', value: '' },
        message: msg,
      });
    }
  }

  return {
    resolved: resolved as unknown as T,
    opResults,
    errors,
    ok: errors.length === 0,
  };
}

/**
 * Replays existing user `ops` sequentially against a newly updated built-in `newBase`.
 * Ops whose target item/path no longer exists in `newBase` are preserved in the report with
 * `status: 'orphaned'` (and reason `'此项已不存在'`) instead of failing the whole adopt or being silently lost.
 */
export function replayBuiltinEditOpsOnUpstream<T extends EditableBuiltinObject>(
  kind: EditableBuiltinKind,
  newBase: T,
  ops: readonly BuiltinEditOp[],
): BuiltinEditUpstreamReplayResult<T> {
  let working = structuredClone(newBase);
  const survivingOps: BuiltinEditOp[] = [];
  const appliedOps: BuiltinEditOp[] = [];
  const orphanedOps: Array<{ index: number; op: BuiltinEditOp; reason: string }> = [];
  const opResults: BuiltinEditOpStatus[] = [];

  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    const step = applyBuiltinEditOps(kind, working, [op]);
    if (step.ok) {
      working = step.resolved;
      survivingOps.push(structuredClone(op));
      appliedOps.push(structuredClone(op));
      opResults.push({ index, op, status: 'applied' });
    } else {
      orphanedOps.push({ index, op, reason: ORPHANED_OP_DEFAULT_REASON });
      opResults.push({ index, op, status: 'orphaned', error: ORPHANED_OP_DEFAULT_REASON });
    }
  }

  return {
    resolved: working,
    survivingOps,
    appliedOps,
    orphanedOps,
    opResults,
  };
}

/**
 * Merges a partial `UpdateNodePoolInput` patch into minimal compacted `BuiltinEditOp[]`
 * relative to the built-in pool base. Dropping fields reverted to their original values.
 */
export function buildPoolEditOpsFromPatch(
  basePool: NodePool,
  existingOps: readonly BuiltinEditOp[],
  patch: UpdateNodePoolInput,
): { nextOps: BuiltinEditOp[]; applied: BuiltinEditApplyResult<NodePool> } {
  const current = applyBuiltinEditOps('pool', basePool, existingOps);
  const currentPool = current.ok ? current.resolved : structuredClone(basePool);
  const nextOps = [...existingOps];

  const upsertSetOp = (path: string, nextVal: unknown, baseVal: unknown) => {
    const filtered = nextOps.filter(
      (op) => !(op.op === 'set' && op.path === path) && !(op.op === 'remove' && op.path === path),
    );
    nextOps.length = 0;
    nextOps.push(...filtered);
    if (deepEqualBuiltinValue(nextVal, baseVal)) {
      return;
    }
    if (nextVal === undefined || nextVal === null) {
      nextOps.push({ op: 'remove', path });
    } else {
      nextOps.push({ op: 'set', path, value: structuredClone(nextVal) });
    }
  };

  if (patch.name !== undefined) {
    upsertSetOp('name', patch.name.trim(), basePool.name);
  }
  if (patch.icon !== undefined) {
    const nextIcon = patch.icon === null ? undefined : patch.icon?.trim() || undefined;
    upsertSetOp('icon', nextIcon, basePool.icon);
  }
  if (patch.sources !== undefined) {
    upsertSetOp('sources', patch.sources, basePool.sources);
  }
  if (patch.include !== undefined) {
    upsertSetOp('include', patch.include ?? undefined, basePool.include);
  }
  if (patch.exclude !== undefined) {
    upsertSetOp('exclude', patch.exclude ?? undefined, basePool.exclude);
  }
  if (patch.region !== undefined) {
    upsertSetOp('region', patch.region ?? undefined, basePool.region);
  }
  if (patch.kind !== undefined) {
    upsertSetOp('kind', patch.kind, basePool.kind);
  }
  if (patch.type !== undefined) {
    upsertSetOp('type', patch.type, basePool.type);
  }
  if (patch.members !== undefined) {
    upsertSetOp('members', patch.members ?? undefined, basePool.members);
  }
  if (patch.hidden !== undefined) {
    upsertSetOp('hidden', patch.hidden, basePool.hidden);
  }
  if (patch.test !== undefined) {
    if (patch.test === null) {
      // Remove any granular test.* ops and clear test
      const withoutTest = nextOps.filter((op) => op.path !== 'test' && !op.path.startsWith('test.'));
      nextOps.length = 0;
      nextOps.push(...withoutTest);
      if (basePool.test !== undefined) {
        nextOps.push({ op: 'remove', path: 'test' });
      }
    } else if (currentPool.test === undefined || basePool.test === undefined) {
      const withoutTest = nextOps.filter((op) => op.path !== 'test' && !op.path.startsWith('test.'));
      nextOps.length = 0;
      nextOps.push(...withoutTest);
      if (!deepEqualBuiltinValue(patch.test, basePool.test)) {
        nextOps.push({ op: 'set', path: 'test', value: structuredClone(patch.test) });
      }
    } else {
      upsertSetOp('test.url', patch.test.url, basePool.test.url);
      upsertSetOp('test.intervalSec', patch.test.intervalSec, basePool.test.intervalSec);
      upsertSetOp('test.toleranceMs', patch.test.toleranceMs, basePool.test.toleranceMs);
    }
  }

  const applied = applyBuiltinEditOps('pool', basePool, nextOps);
  return { nextOps, applied };
}
