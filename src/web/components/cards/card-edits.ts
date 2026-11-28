import type { BuiltinEditOp } from '../../../shared/schemas/builtin-edit';
import type { AppCard } from '../../../shared/schemas/card';
import type { CardSubmitPayload } from './CardFormDialog';

/** Policy-group key for `builtin-edits(kind='card')`: built-in cards are keyed by their id. */
export function builtinCardKey(cardId: string): string {
  return cardId.replace(/^builtin:/, '');
}

/**
 * History rows for a built-in policy group live under the built-in edit object
 * (`card:<key>`), because built-ins have no `app_cards` row. Self-made groups use `kind='card'`.
 */
export function cardHistoryTarget(card: Pick<AppCard, 'id' | 'origin'>): {
  kind: 'card' | 'builtin-edit';
  objectId: string;
} {
  if ((card.origin ?? 'builtin') === 'builtin') {
    return { kind: 'builtin-edit', objectId: `card:${builtinCardKey(card.id)}` };
  }
  return { kind: 'card', objectId: card.id };
}

/** Stable JSON with sorted keys, so value comparison ignores key order. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
}

function sameValue(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/**
 * Turns an edit of a built-in policy group into "my changes" operations (design r3 §4.2).
 * Only fields that actually changed become operations, and each one is an absolute `set`
 * so the plain-language list reads like "把『X』的名称改为 Y". Identity fields (id, slug)
 * are never emitted: the server does not allow a built-in object to change them.
 */
export function buildBuiltinCardOps(base: AppCard, payload: CardSubmitPayload): BuiltinEditOp[] {
  const ops: BuiltinEditOp[] = [];
  const name = payload.name.trim();
  const icon = payload.icon?.trim() || null;
  const group = payload.group;

  if (name !== base.name) ops.push({ op: 'set', path: 'name', value: name });
  if (icon !== (base.icon ?? null)) ops.push({ op: 'set', path: 'icon', value: icon });
  if (payload.category !== base.category) ops.push({ op: 'set', path: 'category', value: payload.category });
  if (payload.stage !== base.stage) ops.push({ op: 'set', path: 'stage', value: payload.stage });
  if (group.type !== base.group.type) ops.push({ op: 'set', path: 'group.type', value: group.type });
  if (!sameValue(group.candidates, base.group.candidates)) {
    ops.push({ op: 'set', path: 'group.candidates', value: group.candidates });
  }
  if (!sameValue(group.test ?? null, base.group.test ?? null)) {
    ops.push({ op: 'set', path: 'group.test', value: group.test ?? null });
  }
  if (!sameValue(payload.matchers, base.matchers)) {
    ops.push({ op: 'set', path: 'matchers', value: payload.matchers });
  }
  return ops;
}

/**
 * Combines earlier "my changes" operations with the ones from this save. The API replaces
 * the stored list with what we send, and one field can only keep the newest operation, so
 * older operations for the same field are dropped (the same rule the node-pool editor uses).
 */
export function mergeBuiltinCardOps(
  existing: readonly BuiltinEditOp[],
  next: readonly BuiltinEditOp[],
): BuiltinEditOp[] {
  const nextPaths = new Set(next.map((op) => op.path));
  const kept = existing.filter((op) => !nextPaths.has(op.path));
  return [...kept, ...next];
}

/** True when two operation lists would produce the same saved state. */
export function sameBuiltinCardOps(a: readonly BuiltinEditOp[], b: readonly BuiltinEditOp[]): boolean {
  return canonical(a) === canonical(b);
}
