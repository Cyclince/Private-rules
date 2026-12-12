import type { CreateCustomNodeInput, CustomNodeSummary, UpdateCustomNodeInput } from '../../application/custom-nodes';
import type { PublicationCustomNodeBinding } from '../../application/publications';
import { api, readApiJson } from './api';

export type { CreateCustomNodeInput, CustomNodeSummary, PublicationCustomNodeBinding, UpdateCustomNodeInput };

export type CustomNodesListPayload = {
  nodes: CustomNodeSummary[];
};

export type CustomNodeMutationPayload = {
  node: CustomNodeSummary;
};

export type CustomNodeRevealPayload = {
  id: string;
  uri: string;
};

export type NodeSlotSourceKind = 'airport' | 'custom';

export async function listCustomNodes(): Promise<CustomNodesListPayload> {
  return readApiJson<CustomNodesListPayload>(await api.api['custom-nodes'].$get());
}

export async function createCustomNode(input: CreateCustomNodeInput): Promise<CustomNodeMutationPayload> {
  return readApiJson<CustomNodeMutationPayload>(await api.api['custom-nodes'].$post({ json: input }));
}

export async function updateCustomNode(id: string, input: UpdateCustomNodeInput): Promise<CustomNodeMutationPayload> {
  return readApiJson<CustomNodeMutationPayload>(
    await api.api['custom-nodes'][':id'].$patch({
      param: { id },
      json: input,
    }),
  );
}

export async function deleteCustomNode(id: string): Promise<{ deleted?: boolean }> {
  return readApiJson<{ deleted?: boolean }>(
    await api.api['custom-nodes'][':id'].$delete({
      param: { id },
    }),
  );
}

/**
 * Reveals a single custom node URI on demand. Never cached in React Query or persisted.
 */
export async function revealCustomNode(id: string): Promise<CustomNodeRevealPayload> {
  return readApiJson<CustomNodeRevealPayload>(
    await api.api['custom-nodes'][':id'].reveal.$post({
      param: { id },
    }),
  );
}

export async function putSlotCustomNodes(
  publicationId: string,
  slotId: string,
  nodeIds: string[],
): Promise<{ binding: PublicationCustomNodeBinding }> {
  return readApiJson<{ binding: PublicationCustomNodeBinding }>(
    await api.api.publications[':id'].slots[':slotId']['custom-nodes'].$put({
      param: { id: publicationId, slotId },
      json: { nodeIds },
    }),
  );
}

export async function deleteSlotCustomNodes(
  publicationId: string,
  slotId: string,
): Promise<{ deleted: boolean; publicationId: string; slotId: string }> {
  return readApiJson<{ deleted: boolean; publicationId: string; slotId: string }>(
    await api.api.publications[':id'].slots[':slotId']['custom-nodes'].$delete({
      param: { id: publicationId, slotId },
    }),
  );
}
