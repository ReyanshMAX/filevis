/**
 * Where a level's nodes go and from which side it opens. The places are even over the sphere.
 * Of a few dozen views, the one is taken in which the fewest things hide each other, names
 * included. The most recently changed items get the places in front.
 *
 * The same level at the same time always gives the same answer.
 */
import * as THREE from 'three';
import { CENTRE_NAME_BELOW, MAX_NAMES, NAME_BELOW, NAME_HEIGHT, nameWidth } from '../scene/names';
import { ROOT_SCALE, crowdScale, nodeSize, recency } from '../scene/node-visuals';
import { DEFAULT_DISTANCE, FOV } from '../scene/viewport';
import { capNodes } from '../state/store';
import type { Level } from '../state/store';
import { TRUNCATED_ID } from '../state/types';
import type { Node } from '../state/types';
import { SPHERE_RADIUS, sphereDirections } from './spherical-force';

/** How the world is turned, in radians: first around its own axis, then towards the viewer. */
export interface View {
  yaw: number;
  pitch: number;
}

export interface Plan {
  positions: Map<string, THREE.Vector3>;
  view: View;
}

/**
 * Judged for the smallest window, where names are largest beside the nodes. A larger one only
 * has more room. Once as is, and once from farther back, as with panels open.
 */
const HEIGHT = 700;
const FOCAL = HEIGHT / 2 / Math.tan((FOV * Math.PI) / 360);
const BACK = [1, 1.25];
/** The footer covers this much at the bottom. */
const FOOTER = 80;
/** Extra room around things in pixels, since nodes settle near their place, not on it. */
const SPARE = 5;
/** Slightly from above, like looking at a table. */
const TILT = 0.18;
const TILTS = [0.18, 0.05, 0.31, -0.08, 0.44, -0.21];
/** Pairs of nodes looked at in all, which bounds the time for a full level. */
const MAX_PAIRS = 200_000;

/** Most recent first, in steps that people would call the same age. Larger first among equals. */
function byProminence(nodes: Node[], nowSeconds: number): Node[] {
  return nodes
    .map((node) => ({
      node,
      age: node.id === TRUNCATED_ID ? -1 : Math.round(recency(node, nowSeconds) * 5),
      size: nodeSize(node),
    }))
    .sort((a, b) => b.age - a.age || b.size - a.size || (a.node.id < b.node.id ? -1 : 1))
    .map(({ node }) => node);
}

interface Shape {
  /** Position with the world turned, and radius, in scene units. */
  x: number;
  y: number;
  z: number;
  r: number;
  nameWidth: number;
  nameBelow: number;
}

/** What is wrong with a view, roughly in numbers of items that can't be seen or read. */
function badness(shapes: Shape[], distance: number): number {
  // The centre comes first in the list, and its name is always drawn.
  const seen = shapes.map(({ x, y, z, r, nameWidth: w, nameBelow }) => {
    const scale = FOCAL / (distance - z);
    return { x: x * scale, y: -y * scale, z, r: r * scale, w, top: (nameBelow - y) * scale };
  });
  let bad = 0;
  const named: typeof seen = [];
  const inFront = seen.slice(1).sort((a, b) => b.z - a.z);
  for (const a of [seen[0], ...inFront]) {
    if (named.length >= MAX_NAMES) break;
    const clash = named.some(
      (b) =>
        Math.abs(a.x - b.x) < (a.w + b.w) / 2 + SPARE &&
        Math.abs(a.top - b.top) < NAME_HEIGHT + SPARE
    );
    if (clash || a.top + NAME_HEIGHT > HEIGHT / 2 - FOOTER) bad += 1;
    else named.push(a);
  }
  for (let i = 0; i < seen.length; i++) {
    const a = seen[i];
    for (let j = i + 1; j < seen.length; j++) {
      const b = seen[j];
      const reach = a.r + b.r + SPARE;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const apart2 = dx * dx + dy * dy;
      if (apart2 >= reach * reach) continue;
      const back = a.z < b.z ? a : b;
      const front = back === a ? b : a;
      const covered = Math.min(1, (reach - Math.sqrt(apart2)) / (2 * back.r));
      // Worst when the middle is covered: then it can't be clicked either.
      bad += apart2 < front.r * front.r ? 2 + covered : covered;
    }
  }
  // A name across something else reads as that thing's name.
  for (const a of named) {
    for (const b of seen) {
      if (b === a) continue;
      const dx = Math.max(0, Math.abs(a.x - b.x) - a.w / 2);
      const dy = Math.max(0, a.top - b.y, b.y - a.top - NAME_HEIGHT);
      if (dx * dx + dy * dy < b.r * b.r) bad += 0.5;
    }
  }
  return bad;
}

/** Give every node of a level a place, and choose the view the level opens with. */
export function planLevel(level: Level, nowSeconds = Date.now() / 1000): Plan {
  const nodes = byProminence(capNodes(level), nowSeconds);
  const positions = new Map([[level.root.id, new THREE.Vector3()]]);
  const plan: Plan = { positions, view: { yaw: 0, pitch: TILT } };
  if (nodes.length === 0) return plan;

  const places = sphereDirections(nodes.length);
  const crowd = crowdScale(nodes.length);
  const centre: Shape = {
    x: 0,
    y: 0,
    z: 0,
    r: nodeSize(level.root) * ROOT_SCALE,
    nameWidth: nameWidth(level.root.label),
    nameBelow: CENTRE_NAME_BELOW,
  };
  const looks = nodes.map((node) => ({
    r: nodeSize(node) * crowd,
    nameWidth: nameWidth(node.label),
    nameBelow: NAME_BELOW,
  }));

  const pairs = (BACK.length * nodes.length ** 2) / 2;
  const views = Math.min(360, Math.max(12, Math.floor(MAX_PAIRS / pairs)));
  const tilts = TILTS.slice(0, views < 60 ? 2 : TILTS.length);
  const turns = Math.floor(views / tilts.length);
  let least = Infinity;
  let order: number[] = [];
  for (const pitch of tilts) {
    for (let i = 0; i < turns; i++) {
      const yaw = (i / turns) * 2 * Math.PI - Math.PI;
      const [cosYaw, sinYaw, cosPitch, sinPitch] = [
        Math.cos(yaw),
        Math.sin(yaw),
        Math.cos(pitch),
        Math.sin(pitch),
      ];
      const turned = places.map(([x, y, z], place) => {
        const depth = z * cosYaw - x * sinYaw;
        return {
          place,
          x: SPHERE_RADIUS * (x * cosYaw + z * sinYaw),
          y: SPHERE_RADIUS * (y * cosPitch - depth * sinPitch),
          z: SPHERE_RADIUS * (y * sinPitch + depth * cosPitch),
        };
      });
      turned.sort((a, b) => b.z - a.z || a.place - b.place);
      const shapes = [centre, ...turned.map((at, k) => ({ ...at, ...looks[k] }))];
      let bad = 0.6 * Math.abs(pitch - TILT);
      for (const back of BACK) bad += badness(shapes, DEFAULT_DISTANCE * back) / back ** 4;
      if (bad >= least) continue;
      least = bad;
      plan.view = { yaw, pitch };
      order = turned.map((at) => at.place);
    }
  }
  nodes.forEach((node, k) => {
    const [x, y, z] = places[order[k]];
    positions.set(node.id, new THREE.Vector3(x, y, z).multiplyScalar(SPHERE_RADIUS));
  });
  return plan;
}
