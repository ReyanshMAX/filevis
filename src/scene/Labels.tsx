import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { useAtlasStore } from '../state/store';
import type { Node } from '../state/types';
import { detailBox, isCovered, watchCovers } from './covers';
import { glowOf } from './edit-glow';
import { marker } from './EditMarker';
import {
  CENTRE_NAME_BELOW,
  MAX_NAMES,
  NAME_BELOW,
  NAME_HEIGHT,
  clipName,
  nameWidth,
} from './names';
import { spotOf } from './spot';
import type { Spot } from './spot';

interface Candidate {
  node: Node;
  /** Middle of the name, and its top edge. */
  x: number;
  y: number;
  z: number;
  rank: number;
}

let placed: { id: string; x: number; y: number; w: number }[] = [];

/** Node whose label is under a viewport point, so names are as clickable as shapes. */
export function labelAt(x: number, y: number): string | null {
  const hit = placed.find(
    (p) => Math.abs(p.x - x) <= p.w / 2 && y >= p.y && y <= p.y + NAME_HEIGHT
  );
  return hit?.id ?? null;
}

/** Whether a name `w` wide at a candidate's place touches a node's shape. */
function crosses(c: Candidate, w: number, spot: Spot): boolean {
  const dx = Math.max(0, Math.abs(c.x - spot.x) - w / 2);
  const dy = Math.max(0, c.y - spot.y, spot.y - c.y - NAME_HEIGHT);
  return dx * dx + dy * dy < spot.radius * spot.radius;
}

/**
 * Labels as a DOM overlay, repositioned every frame. At most MAX_NAMES are shown:
 * hovered, selected and centre nodes first, then whatever faces the camera, skipping
 * any that would overlap one already placed, or that a panel covers. Around the selected and
 * the hovered node, names of things behind it are left out: they would read as its own.
 */
export function Labels() {
  const gl = useThree((s) => s.gl);
  const pool = useRef<HTMLDivElement[]>([]);
  const leader = useRef<SVGPolylineElement | null>(null);
  const leaderPoints = useRef('');
  const shown = useRef(new Set<string>());

  useEffect(() => {
    const parent = gl.domElement.parentElement;
    if (!parent) return;
    const layer = document.createElement('div');
    layer.className = 'labels';
    layer.setAttribute('aria-hidden', 'true');
    pool.current = Array.from({ length: MAX_NAMES }, () => {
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
    leaderPoints.current = '';
    parent.append(layer, svg);
    return () => {
      layer.remove();
      svg.remove();
      leader.current = null;
      pool.current = [];
    };
  }, [gl]);

  useEffect(watchCovers, []);

  useFrame(() => {
    if (pool.current.length === 0) return;
    const { currentRoot, currentNodes, hoveredId, selectedId, detailNode } =
      useAtlasStore.getState();

    // Leader line: ties the detail panel to its node.
    const anchor = detailNode && spotOf(detailNode);
    const panel = anchor && detailBox();
    const points =
      anchor && panel
        ? `${anchor.x.toFixed(1)},${anchor.y.toFixed(1)} ${panel.left - 28},${panel.top + 28} ${panel.left},${panel.top + 28}`
        : '';
    // Writing it makes the browser paint the whole area around the line again.
    if (points !== leaderPoints.current) {
      leaderPoints.current = points;
      leader.current?.setAttribute('points', points);
    }

    const now = Date.now();
    const candidates: Candidate[] = [];
    /** The selected and the hovered node. */
    const pins: { id: string; spot: Spot }[] = [];
    const consider = (node: Node, below: number) => {
      const spot = spotOf(node);
      if (!spot) return;
      const z = spot.depth;
      const pinned = node.id === hoveredId || node.id === selectedId;
      if (pinned) pins.push({ id: node.id, spot });
      const edited = glowOf(node.id, now) > 0.15;
      // The file Follow turns to ends up in front of the centre, and its name matters more.
      const visited = edited && node.id === marker.nodeId;
      if (!pinned && !edited && node !== currentRoot && z < 0 && currentNodes.length > MAX_NAMES)
        return;
      candidates.push({
        node,
        x: spot.x,
        y: spot.y + below * spot.perUnit,
        z,
        // A label already on screen gets a small bonus, so neighbours do not flicker.
        rank:
          (node.id === selectedId
            ? 110
            : pinned
              ? 100
              : visited
                ? 60
                : node === currentRoot
                  ? 50
                  : edited
                    ? z + 20
                    : z) + (shown.current.has(node.id) ? 0.5 : 0),
      });
    };
    if (currentRoot) consider(currentRoot, CENTRE_NAME_BELOW);
    for (const n of currentNodes) consider(n, NAME_BELOW);
    candidates.sort((a, b) => b.rank - a.rank);

    placed = [];
    shown.current.clear();
    for (const c of candidates) {
      if (placed.length >= MAX_NAMES) break;
      const w = nameWidth(c.node.label);
      const clash = placed.some(
        (p) => Math.abs(p.x - c.x) < (p.w + w) / 2 && Math.abs(p.y - c.y) < NAME_HEIGHT
      );
      if (clash) continue;
      const always =
        c.node.id === selectedId || (c.node.id === hoveredId && c.node !== currentRoot);
      const inTheWay =
        !always &&
        pins.some(
          ({ id, spot }) =>
            id !== c.node.id && (c.z < spot.depth || c.node === currentRoot) && crosses(c, w, spot)
        );
      if (inTheWay || isCovered(c.x - w / 2, c.y, c.x + w / 2, c.y + NAME_HEIGHT)) continue;
      const el = pool.current[placed.length];
      const text = clipName(c.node.label);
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
