/**
 * Per-instance override maps for animation.
 * Written by animation modules; read by Nodes.tsx in useFrame.
 *
 * nodeScales: multiplier on top of NODE_SCALE (default = absent → 1.0)
 * nodeEmissive: 0-3+ emissive intensity multiplier (approximated via diffuse brightness)
 * nodeAlphas: 0–1 visibility (< 0.01 → zero-scale matrix, 1.0 = full)
 */
export const nodeScales = new Map<string, number>();
export const nodeEmissive = new Map<string, number>();
export const nodeAlphas = new Map<string, number>();

export function clearInstanceOverrides(): void {
  nodeScales.clear();
  nodeEmissive.clear();
  nodeAlphas.clear();
}
