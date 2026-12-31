import * as THREE from 'three';
import { TRUNCATED_ID, isContainer, metaNumber } from '../state/types';
import type { Node } from '../state/types';
import { NODE_SCALE } from './geometry-registry';

const FOLDER = new THREE.Color('#2196F3');
const FILE = new THREE.Color('#4CDFE9');
const STALE = new THREE.Color('#23617A');
const TRUNCATED = new THREE.Color('#7C8B95');
export const HOVER = new THREE.Color('#FFF5E1');
export const SELECTED = new THREE.Color('#FFE066');

const DAY = 86_400;

/** The open node is drawn larger than it was among its neighbours. */
export const ROOT_SCALE = 1.35;

/** Shrinks nodes as a level fills up, so 200 of them still leave gaps on the sphere. */
export function crowdScale(count: number): number {
  return Math.min(1, Math.max(0.5, Math.sqrt(40 / Math.max(count, 1))));
}

/**
 * Size encodes mass: bytes for files, number of entries for folders, both on a log
 * scale so one huge file does not flatten the rest.
 */
export function nodeSize(node: Node): number {
  const base = NODE_SCALE[node.node_type];
  if (node.id === TRUNCATED_ID) return base * 0.8;
  if (isContainer(node)) {
    const children = metaNumber(node, 'child_count');
    return children === null ? base : base * (0.75 + 0.2 * Math.min(Math.log10(children + 1), 2.5));
  }
  const bytes = metaNumber(node, 'size');
  if (bytes === null) return base;
  const t = (Math.log10(Math.max(bytes, 100)) - 2) / 6; // 100 B to 100 MB
  return base * (0.65 + 0.75 * Math.min(t, 1));
}

/** Brightness encodes recency: full within a day, dim by about three months. */
export function recency(node: Node, nowSeconds: number): number {
  const modified = metaNumber(node, 'modified');
  if (modified === null) return 0.7;
  const days = Math.max(0, nowSeconds - modified) / DAY;
  return Math.max(0, 1 - Math.log10(1 + days) / 2);
}

export function nodeColor(node: Node, nowSeconds: number, out: THREE.Color): THREE.Color {
  if (node.id === TRUNCATED_ID) return out.copy(TRUNCATED);
  return out
    .copy(STALE)
    .lerp(isContainer(node) ? FOLDER : FILE, 0.35 + 0.65 * recency(node, nowSeconds));
}
