// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { forceSimulation, forceManyBody, forceLink, forceCollide } from 'd3-force-3d';

export interface SimNode {
  id: string;
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  fx?: number | null;
  fy?: number | null;
  fz?: number | null;
}

export interface SimLink {
  source: string;
  target: string;
}

// Custom sphere constraint force per RENDERING.md
function sphereConstraintForce(targetRadius: number, strength: number) {
  let nodes: SimNode[] = [];

  function force(alpha: number) {
    for (const node of nodes) {
      const r = Math.hypot(node.x ?? 0, node.y ?? 0, node.z ?? 0);
      if (r === 0) continue;
      const correction = (targetRadius - r) * strength * alpha;
      node.vx = (node.vx ?? 0) + ((node.x ?? 0) / r) * correction;
      node.vy = (node.vy ?? 0) + ((node.y ?? 0) / r) * correction;
      node.vz = (node.vz ?? 0) + ((node.z ?? 0) / r) * correction;
    }
  }

  force.initialize = (n: SimNode[]) => {
    nodes = n;
  };

  return force;
}

export function initNodePositions(nodes: SimNode[], targetRadius = 5): void {
  for (const node of nodes) {
    // Seed on the sphere surface with small random offset per RENDERING.md
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    node.x = targetRadius * Math.sin(phi) * Math.cos(theta) + (Math.random() - 0.5) * 0.3;
    node.y = targetRadius * Math.sin(phi) * Math.sin(theta) + (Math.random() - 0.5) * 0.3;
    node.z = targetRadius * Math.cos(phi) + (Math.random() - 0.5) * 0.3;
    node.vx = 0;
    node.vy = 0;
    node.vz = 0;
  }
}

export function createSimulation(nodes: SimNode[], links: SimLink[]) {
  // SPEC-DEFER: d3-force-3d missing types — using 'any' casts throughout
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sim = (forceSimulation as any)(nodes)
    .numDimensions(3)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .force('charge', (forceManyBody as any)().strength(-30).distanceMin(0.5).distanceMax(12))
    .force(
      'link',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (forceLink as any)(links)
        .id((d: SimNode) => d.id)
        .distance(1.5)
        .strength(0.5),
    )
    .force('sphere', sphereConstraintForce(5, 0.3))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .force('collide', (forceCollide as any)(0.4))
    .velocityDecay(0.4)
    .alphaDecay(0.02)
    .stop(); // We'll drive it manually per frame for work-budget control

  return sim;
}
