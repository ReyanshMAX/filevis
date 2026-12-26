import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useAtlasStore } from '../state/store';
import type { Node } from '../state/types';
import { glowOf } from './edit-glow';
import { marker } from './EditMarker';
import { nodeScales } from './instance-overrides';
import { positionsMap } from './positions-map';

const MAX_LABELS = 30;
const MAX_CHARS = 28;
const CHAR_W = 7.3;
const LINE_H = 17;

interface Candidate {
  node: Node;
  x: number;
  y: number;
  z: number;
  rank: number;
}

const _v = new THREE.Vector3();

let placed: { id: string; x: number; y: number; w: number }[] = [];

/** Node whose label is under a viewport point, so names are as clickable as shapes. */
export function labelAt(x: number, y: number): string | null {
  const hit = placed.find((p) => Math.abs(p.x - x) <= p.w / 2 && y >= p.y && y <= p.y + LINE_H);
  return hit?.id ?? null;
}

function clip(label: string): string {
  return label.length > MAX_CHARS ? `${label.slice(0, MAX_CHARS - 1)}…` : label;
}

/**
 * Labels as a DOM overlay, repositioned every frame. At most MAX_LABELS are shown:
 * hovered, selected and centre nodes first, then whatever faces the camera, skipping
 * any that would overlap one already placed.
 */
export function Labels({ worldRef }: { worldRef: React.RefObject<THREE.Group | null> }) {
  const { gl, camera, size } = useThree();
  const pool = useRef<HTMLDivElement[]>([]);
  const leader = useRef<SVGPolylineElement | null>(null);
  const shown = useRef(new Set<string>());

  useEffect(() => {
    const parent = gl.domElement.parentElement;
    if (!parent) return;
    const layer = document.createElement('div');
    layer.className = 'labels';
    layer.setAttribute('aria-hidden', 'true');
    pool.current = Array.from({ length: MAX_LABELS }, () => {
      const el = document.createElement('div');
      el.style.display = 'none';
      layer.appendChild(el);
      return el;
    });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'leader');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    svg.appendChild(line);
    leader.current = line;
    parent.append(layer, svg);
    return () => {
      layer.remove();
      svg.remove();
      leader.current = null;
      pool.current = [];
    };
  }, [gl]);

  useFrame(() => {
    const world = worldRef.current;
    if (!world || pool.current.length === 0) return;
    camera.updateMatrixWorld();
    world.updateWorldMatrix(true, false);

    const { currentRoot, currentNodes, hoveredId, selectedId, detailNode } =
      useAtlasStore.getState();

    // Leader line: ties the detail panel to its node.
    const anchor = detailNode && positionsMap.get(detailNode.id);
    const panel = anchor && document.querySelector('.detail');
    if (anchor && panel) {
      _v.copy(anchor).applyMatrix4(world.matrixWorld).project(camera);
      const x = ((_v.x + 1) / 2) * size.width;
      const y = ((1 - _v.y) / 2) * size.height;
      const box = panel.getBoundingClientRect();
      leader.current?.setAttribute(
        'points',
        `${x},${y} ${box.left - 28},${box.top + 28} ${box.left},${box.top + 28}`
      );
    } else {
      leader.current?.removeAttribute('points');
    }

    const now = Date.now();
    const candidates: Candidate[] = [];
    const consider = (node: Node, offset: number) => {
      const pos = positionsMap.get(node.id);
      if (!pos || (nodeScales.get(node.id) ?? 1) < 0.5) return;
      _v.copy(pos).applyMatrix4(world.matrixWorld);
      const z = _v.z;
      const pinned = node.id === hoveredId || node.id === selectedId;
      const edited = glowOf(node.id, now) > 0.15;
      // The file Follow turns to ends up in front of the centre, and its name matters more.
      const visited = edited && node.id === marker.nodeId;
      if (!pinned && !edited && node !== currentRoot && z < 0 && currentNodes.length > MAX_LABELS)
        return;
      _v.y -= offset;
      _v.project(camera);
      if (!Number.isFinite(_v.x + _v.y) || _v.z > 1) return;
      candidates.push({
        node,
        x: ((_v.x + 1) / 2) * size.width,
        y: ((1 - _v.y) / 2) * size.height,
        z,
        // A label already on screen gets a small bonus, so neighbours do not flicker.
        rank:
          (pinned ? 100 : visited ? 60 : node === currentRoot ? 50 : edited ? z + 20 : z) +
          (shown.current.has(node.id) ? 0.5 : 0),
      });
    };
    if (currentRoot) consider(currentRoot, 0.75);
    for (const n of currentNodes) consider(n, 0.5);
    candidates.sort((a, b) => b.rank - a.rank);

    placed = [];
    shown.current.clear();
    for (const c of candidates) {
      if (placed.length >= MAX_LABELS) break;
      const w = Math.min(c.node.label.length, MAX_CHARS) * CHAR_W + 8;
      const clash = placed.some(
        (p) => Math.abs(p.x - c.x) < (p.w + w) / 2 && Math.abs(p.y - c.y) < LINE_H
      );
      if (clash) continue;
      const el = pool.current[placed.length];
      const text = clip(c.node.label);
      if (el.textContent !== text) el.textContent = text;
      el.style.display = 'block';
      el.style.opacity = c.rank >= 10 ? '1' : (0.45 + 0.055 * (c.z + 5)).toFixed(2);
      el.style.transform = `translate(${c.x.toFixed(1)}px,${c.y.toFixed(1)}px) translate(-50%,0)`;
      placed.push({ id: c.node.id, x: c.x, y: c.y, w });
      shown.current.add(c.node.id);
    }
    for (let i = placed.length; i < pool.current.length; i++)
      pool.current[i].style.display = 'none';
  });

  return null;
}
