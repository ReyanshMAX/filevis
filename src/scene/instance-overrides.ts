/**
 * Per-node animation overrides. Written by animation modules, read by Nodes.tsx
 * each frame. Absent means 1.
 *
 * nodeScales: multiplier on the node's own size (0 hides it)
 * nodeEmissive: brightness multiplier
 */
export const nodeScales = new Map<string, number>();
export const nodeEmissive = new Map<string, number>();

export function clearInstanceOverrides(): void {
  nodeScales.clear();
  nodeEmissive.clear();
}
