import { z } from 'zod';
import { createRepositories } from '../../data/repositories';
import { parseNodeSubscription, type ParsedNode } from '../../domain/nodes/parse';
import { id } from '../../domain/rules/slug';
import { decryptNodeSecret, encryptNodeSecret } from '../../infrastructure/crypto/node-secrets';
import { resolveSessionSecret } from '../../lib/runtime-secrets';
import { AppError } from '../../shared/errors';
import type { Env } from '../../types';
import { now } from '../rulesets';

/**
 * Share-link schemes accepted by the standalone custom node library.
 * `hy2://` is the short form of Hysteria2 and normalizes to the `hysteria2`
 * protocol, which is what gets persisted.
 */
export const CUSTOM_NODE_URI_SCHEMES = ['ss', 'vless', 'hy2', 'hysteria2'] as const;

/** Protocols the pure parser may report for an accepted share link. */
const CUSTOM_NODE_PARSED_PROTOCOLS: ReadonlySet<string> = new Set(['ss', 'vless', 'hysteria2']);

const UNSUPPORTED_PROTOCOL_MESSAGE = '暂不支持该协议，自定义节点仅支持 ss、vless、hy2/hysteria2 单节点链接。';
const UNPARSABLE_MESSAGE = '未能从该链接解析出节点，请检查链接是否完整。';
const MULTI_NODE_MESSAGE = '每次只能提交一个节点链接，请勿提交订阅地址或多行内容。';
const SCHEME_REQUIRED_MESSAGE = '节点链接必须是以 ss://、vless://、hy2:// 或 hysteria2:// 开头的单节点链接。';
const NOT_FOUND_MESSAGE = '自定义节点不存在。';
const DECRYPT_FAILED_MESSAGE = '自定义节点原文解密失败。';

/**
 * AAD for a stored custom node secret. Bound to the stable row id (not to the
 * URI) so an edited link can be re-encrypted in place while a ciphertext moved
 * to another row still fails to decrypt.
 */
export function customNodeAad(nodeId: string): string {
  return `custom-node:${nodeId}:uri`;
}

export const createCustomNodeBodySchema = z.object({
  name: z.string().trim().min(1, '节点名称不能为空。').max(120).optional(),
  uri: z.string().trim().min(1, '节点链接不能为空。').max(8192),
  enabled: z.boolean().optional(),
});
export type CreateCustomNodeInput = z.output<typeof createCustomNodeBodySchema>;

export const updateCustomNodeBodySchema = z
  .object({
    name: z.string().trim().min(1, '节点名称不能为空。').max(120).optional(),
    uri: z.string().trim().min(1, '节点链接不能为空。').max(8192).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => value.name !== undefined || value.uri !== undefined || value.enabled !== undefined, {
    message: '至少需要提供 name、uri 或 enabled 中的一项。',
  });
export type UpdateCustomNodeInput = z.output<typeof updateCustomNodeBodySchema>;

/**
 * Sanitized public metadata. Deliberately excludes the raw URI, any password /
 * UUID, server, port and transport keys.
 */
export type CustomNodeSummary = {
  id: string;
  name: string;
  protocol: string;
  enabled: boolean;
  /** How many publication slots reference this node (deletion is blocked while > 0). */
  referencedCount: number;
  createdAt: string;
  updatedAt: string;
};

function toSummary(
  row: {
    id: string;
    name: string;
    protocol: string;
    enabled: number;
    createdAt: string;
    updatedAt: string;
  },
  referencedCount = 0,
): CustomNodeSummary {
  return {
    id: row.id,
    name: row.name,
    protocol: row.protocol,
    enabled: row.enabled === 1,
    referencedCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Trims and gate-keeps a submitted share link. Never echoes it back. */
function normalizeCustomNodeUri(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new AppError('VALIDATION_FAILED', '节点链接不能为空。');
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new AppError('VALIDATION_FAILED', MULTI_NODE_MESSAGE);
  }
  const scheme = /^([a-z][a-z0-9+.-]{0,31}):\/\//i.exec(trimmed)?.[1]?.toLowerCase();
  if (!scheme) {
    throw new AppError('VALIDATION_FAILED', SCHEME_REQUIRED_MESSAGE);
  }
  if (!(CUSTOM_NODE_URI_SCHEMES as readonly string[]).includes(scheme)) {
    throw new AppError('VALIDATION_FAILED', UNSUPPORTED_PROTOCOL_MESSAGE);
  }
  return trimmed;
}

/**
 * Offline parse of a single share link. No outbound fetch is performed: the
 * pure parser only reads the submitted string.
 */
function parseSingleCustomNode(uri: string): ParsedNode {
  let parsed: ReturnType<typeof parseNodeSubscription>;
  try {
    parsed = parseNodeSubscription(uri);
  } catch {
    // Never surface parser internals: they can quote fragments of the link.
    throw new AppError('VALIDATION_FAILED', UNPARSABLE_MESSAGE);
  }

  const { nodes, report } = parsed;
  if (nodes.length === 0) {
    if (Object.keys(report.unsupportedProtocols).length > 0) {
      throw new AppError('VALIDATION_FAILED', UNSUPPORTED_PROTOCOL_MESSAGE);
    }
    throw new AppError('VALIDATION_FAILED', UNPARSABLE_MESSAGE);
  }
  if (nodes.length > 1) {
    throw new AppError('VALIDATION_FAILED', MULTI_NODE_MESSAGE);
  }

  const node = nodes[0];
  if (!CUSTOM_NODE_PARSED_PROTOCOLS.has(node.type)) {
    throw new AppError('VALIDATION_FAILED', UNSUPPORTED_PROTOCOL_MESSAGE);
  }
  return node;
}

function resolveCustomNodeName(explicitName: string | undefined, parsedName: string): string {
  const explicit = explicitName?.trim();
  if (explicit) return explicit.slice(0, 120);
  const fallback = parsedName.replace(/\s+/g, ' ').trim().slice(0, 120);
  return fallback || '自定义节点';
}

export async function listCustomNodes(env: Env): Promise<CustomNodeSummary[]> {
  const repos = createRepositories(env.DB);
  const [rows, counts] = await Promise.all([
    repos.customNodes.listAll(),
    repos.customNodeBindings.countGroupedByNode(),
  ]);
  return rows.map((row) => toSummary(row, counts.get(row.id) ?? 0));
}

export async function getCustomNodeById(env: Env, rawId: string): Promise<CustomNodeSummary> {
  const repos = createRepositories(env.DB);
  const nodeId = rawId.trim();
  const row = await repos.customNodes.findById(nodeId);
  if (!row) throw new AppError('NOT_FOUND', NOT_FOUND_MESSAGE);
  return toSummary(row, await repos.customNodeBindings.countByNode(nodeId));
}

export async function createCustomNode(env: Env, input: CreateCustomNodeInput): Promise<CustomNodeSummary> {
  const repos = createRepositories(env.DB);
  const uri = normalizeCustomNodeUri(input.uri);
  const parsed = parseSingleCustomNode(uri);

  // The id is allocated before encryption: it is the AAD scope of the secret.
  const nodeId = id('cnode');
  const timestamp = now();
  const secret = await resolveSessionSecret(env);
  const uriEnc = await encryptNodeSecret(uri, secret, customNodeAad(nodeId));

  const name = resolveCustomNodeName(input.name, parsed.name);
  const enabled = input.enabled === false ? 0 : 1;

  await repos.customNodes.create({
    id: nodeId,
    name,
    protocol: parsed.type,
    enabled,
    uriEnc,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  return {
    id: nodeId,
    name,
    protocol: parsed.type,
    enabled: enabled === 1,
    referencedCount: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export type UpdateCustomNodeResult = {
  node: CustomNodeSummary;
  /**
   * Publications whose compiled output changed (name / enable flag / link). The
   * route layer purges their subscription caches with these ids.
   */
  affectedPublicationIds: string[];
};

export async function updateCustomNode(
  env: Env,
  rawId: string,
  input: UpdateCustomNodeInput,
): Promise<UpdateCustomNodeResult> {
  const repos = createRepositories(env.DB);
  const nodeId = rawId.trim();
  const existing = await repos.customNodes.findById(nodeId);
  if (!existing) throw new AppError('NOT_FOUND', NOT_FOUND_MESSAGE);

  const patch: {
    name?: string;
    protocol?: string;
    enabled?: number;
    uriEnc?: string;
    updatedAt: string;
  } = { updatedAt: now() };

  let name = existing.name;
  let protocol = existing.protocol;
  let enabled = existing.enabled === 1;

  if (input.name !== undefined) {
    name = input.name.slice(0, 120);
    patch.name = name;
  }
  if (input.enabled !== undefined) {
    enabled = input.enabled;
    patch.enabled = enabled ? 1 : 0;
  }
  if (input.uri !== undefined) {
    // A replacement link is re-validated and re-encrypted under the same
    // stable node id, so the AAD binding survives link rotation.
    const uri = normalizeCustomNodeUri(input.uri);
    const parsed = parseSingleCustomNode(uri);
    const secret = await resolveSessionSecret(env);
    patch.uriEnc = await encryptNodeSecret(uri, secret, customNodeAad(nodeId));
    protocol = parsed.type;
    patch.protocol = protocol;
  }

  // A bound node is part of a publication's compiled output, so the node row and
  // the timestamps of every publication that still references it have to move
  // together: the repository writes both in a single `DatabasePort.batch`, with
  // the publication rows resolved in SQL by node id. A second, separate commit
  // could leave the new name / enable flag / ciphertext in place while the
  // publication fingerprint still described the old output, so a failed touch
  // now rolls the node edit back as well.
  //
  // The affected ids are read up front only for the caller: the route purges
  // those subscription cache entries once this resolves.
  const affectedPublicationIds = await repos.customNodeBindings.listPublicationIdsByNode(nodeId);
  await repos.customNodes.update(nodeId, patch);

  return {
    node: {
      id: nodeId,
      name,
      protocol,
      enabled,
      referencedCount: affectedPublicationIds.length,
      createdAt: existing.createdAt,
      updatedAt: patch.updatedAt,
    },
    affectedPublicationIds,
  };
}

export async function deleteCustomNode(env: Env, rawId: string): Promise<{ ok: true; id: string }> {
  const repos = createRepositories(env.DB);
  const nodeId = rawId.trim();
  const existing = await repos.customNodes.findById(nodeId);
  if (!existing) throw new AppError('NOT_FOUND', NOT_FOUND_MESSAGE);

  // Deleting a referenced node would silently strip it from a published config,
  // so deletion is refused with the reference count instead (disabling is allowed).
  const referencedCount = await repos.customNodeBindings.countByNode(nodeId);
  if (referencedCount > 0) {
    throw new AppError(
      'CONFLICT',
      `自定义节点「${existing.name}」仍被 ${referencedCount} 个发布槽位引用，无法删除；请先在相应发布的节点槽位中移除该节点，或改为禁用。`,
      { referencedCount },
    );
  }

  await repos.customNodes.deleteById(nodeId);
  return { ok: true, id: nodeId };
}

/** Admin-session-only read of the stored plaintext share link. */
export async function revealCustomNode(env: Env, rawId: string): Promise<{ id: string; uri: string }> {
  const repos = createRepositories(env.DB);
  const nodeId = rawId.trim();
  const row = await repos.customNodes.findById(nodeId);
  if (!row) throw new AppError('NOT_FOUND', NOT_FOUND_MESSAGE);

  const secret = await resolveSessionSecret(env);
  try {
    const uri = await decryptNodeSecret(row.uriEnc, secret, customNodeAad(nodeId));
    return { id: nodeId, uri };
  } catch {
    throw new AppError('INTERNAL', DECRYPT_FAILED_MESSAGE);
  }
}
