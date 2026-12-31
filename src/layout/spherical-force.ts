import { forceSimulation, forceManyBody, forceCollide } from 'd3-force-3d';

export const SPHERE_RADIUS = 5;
export const ALPHA_MIN = 0.002;

export interface SimNode {
  id: string;
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
}

type Place = Pick<SimNode, 'x' | 'y' | 'z'>;

export interface Simulation {
  tick(): void;
  alpha(): number;
}

/** Even directions over a sphere. The stride keeps neighbours in list order apart. */
export function sphereDirections(count: number): [number, number, number][] {
  const golden = (1 + Math.sqrt(5)) / 2;
  let stride = Math.max(1, Math.round(count / golden));
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  while (gcd(stride, count) !== 1) stride++;
  return Array.from({ length: count }, (_, i) => {
    const n = (i * stride) % count;
    const theta = (2 * Math.PI * n) / golden;
    const phi = Math.acos(1 - (2 * (n + 0.5)) / count);
    return [Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)];
  });
}

/** Pulls every node onto the sphere. Not scaled by alpha, so it always wins. */
function sphereConstraint(radius: number, strength: number) {
  let nodes: SimNode[] = [];
  function force() {
    for (const n of nodes) {
      const r = Math.hypot(n.x, n.y, n.z) || 1e-6;
      const k = ((radius - r) / r) * strength;
      n.vx = (n.vx ?? 0) + n.x * k;
      n.vy = (n.vy ?? 0) + n.y * k;
      n.vz = (n.vz ?? 0) + n.z * k;
    }
  }
  force.initialize = (n: SimNode[]) => {
    nodes = n;
  };
  return force;
}

/** Pulls every node towards its planned place, so a level settles in the view chosen for it. */
function homing(homes: Place[], strength: number) {
  let nodes: SimNode[] = [];
  function force() {
    nodes.forEach((n, i) => {
      n.vx = (n.vx ?? 0) + (homes[i].x - n.x) * strength;
      n.vy = (n.vy ?? 0) + (homes[i].y - n.y) * strength;
      n.vz = (n.vz ?? 0) + (homes[i].z - n.z) * strength;
    });
  }
  force.initialize = (n: SimNode[]) => {
    nodes = n;
  };
  return force;
}

/** Caps speed, so repulsion inside the initial tight ball cannot fling nodes away. */
function speedLimit(maxPerTick: number) {
  let nodes: SimNode[] = [];
  function force() {
    for (const n of nodes) {
      const speed = Math.hypot(n.vx ?? 0, n.vy ?? 0, n.vz ?? 0);
      if (speed <= maxPerTick) continue;
      const k = maxPerTick / speed;
      n.vx = (n.vx ?? 0) * k;
      n.vy = (n.vy ?? 0) * k;
      n.vz = (n.vz ?? 0) * k;
    }
  }
  force.initialize = (n: SimNode[]) => {
    nodes = n;
  };
  return force;
}

/**
 * The dimension must go to the constructor. `forceSimulation(nodes).numDimensions(3)`
 * initialises the nodes in 2D and never sets vz, so every z is NaN after one tick.
 *
 * Total charge is constant: at a fixed per-node charge the repulsion grows with the
 * node count and overpowers the sphere constraint (201 nodes settled at radius 22).
 *
 * `homes` are the planned places, in the order of the nodes. Without them the nodes only
 * make room for each other.
 */
export function createSimulation(
  nodes: SimNode[],
  nodeRadius: number,
  homes: Place[] | null
): Simulation {
  // SPEC-DEFER: d3-force-3d ships no types
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (forceSimulation as any)(nodes, 3)
    .force(
      'charge',
      forceManyBody()
        .strength(-8 / Math.max(nodes.length, 4))
        .distanceMin(0.5)
    )
    .force('sphere', sphereConstraint(SPHERE_RADIUS, 0.05))
    .force('collide', forceCollide(nodeRadius).strength(0.5))
    .force('homing', homes && homing(homes, 0.05))
    .force('limit', speedLimit(0.22))
    .velocityDecay(0.3)
    .alphaDecay(0.035)
    .stop();
}
