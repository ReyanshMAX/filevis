import { invoke } from '@tauri-apps/api/core';
import type { Node, AdapterResult, Edge } from '../state/types';

export async function adapterRoot(): Promise<Node> {
  return invoke<Node>('adapter_root');
}

export async function adapterListChildren(parentId: string): Promise<AdapterResult> {
  const raw = await invoke<AdapterResult>('adapter_list_children', { parent_id: parentId });
  return validateAdapterResult(raw);
}

export async function adapterGetNode(id: string): Promise<Node> {
  return invoke<Node>('adapter_get_node', { id });
}

export async function setAdapter(name: string, config: Record<string, unknown>): Promise<void> {
  return invoke<void>('set_adapter', { name, config });
}

/**
 * Validates an AdapterResult from the backend:
 * - Deduplicates nodes by id (first occurrence wins)
 * - Filters out orphan edges (edges referencing ids not present in the nodes array)
 */
export function validateAdapterResult(result: AdapterResult): AdapterResult {
  // Dedupe nodes by id, keeping first occurrence
  const seen = new Set<string>();
  const nodes: Node[] = [];
  for (const node of result.nodes) {
    if (!seen.has(node.id)) {
      seen.add(node.id);
      nodes.push(node);
    }
  }

  // Filter orphan edges
  const edges: Edge[] = result.edges.filter((edge) => {
    const valid = seen.has(edge.source) && seen.has(edge.target);
    if (!valid) {
      console.warn(
        `[atlas] orphan edge filtered: ${edge.source} -> ${edge.target}`,
      );
    }
    return valid;
  });

  return { nodes, edges };
}
