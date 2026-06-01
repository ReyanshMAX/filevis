import { useRef, useEffect } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useAtlasStore } from '../state/store';
import { positionsMap } from './positions-map';

interface LabelsProps {
  worldRef: React.RefObject<THREE.Group | null>;
}

// Scratch vector — allocated once, reused each frame
const _v = new THREE.Vector3();

const DIV_CSS =
  'position:absolute;top:0;left:0;pointer-events:none;' +
  "font-family:'JetBrains Mono','IBM Plex Mono',monospace;" +
  'font-size:13px;font-weight:600;letter-spacing:0.04em;' +
  'color:#E8F9FC;' +
  'text-shadow:0 0 8px rgba(76,223,233,0.9),0 0 2px rgba(0,0,0,1);' +
  'white-space:nowrap;user-select:none;' +
  'background:rgba(0,0,0,0.45);padding:1px 5px;border-radius:3px;' +
  'display:none;';

export function Labels({ worldRef }: LabelsProps) {
  const { gl, camera } = useThree();
  const currentNodes = useAtlasStore((s) => s.currentNodes);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const divsRef = useRef(new Map<string, HTMLDivElement>());

  // Attach an absolutely-positioned overlay div to the canvas parent
  useEffect(() => {
    const parent = gl.domElement.parentElement;
    if (!parent) return;
    const el = document.createElement('div');
    el.style.cssText =
      'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;overflow:hidden;';
    parent.appendChild(el);
    containerRef.current = el;
    return () => {
      parent.removeChild(el);
      containerRef.current = null;
    };
  }, [gl]);

  // Keep label divs in sync with currentNodes
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const divs = divsRef.current;
    const activeIds = new Set(currentNodes.map((n) => n.id));

    for (const [id, div] of divs) {
      if (!activeIds.has(id)) {
        container.removeChild(div);
        divs.delete(id);
      }
    }
    for (const node of currentNodes) {
      if (!divs.has(node.id)) {
        const div = document.createElement('div');
        div.style.cssText = DIV_CSS;
        div.textContent = node.label;
        container.appendChild(div);
        divs.set(node.id, div);
      } else {
        divs.get(node.id)!.textContent = node.label;
      }
    }
  }, [currentNodes]);

  useFrame(() => {
    if (!containerRef.current || !worldRef.current || divsRef.current.size === 0) return;
    const divs = divsRef.current;

    // Force matrices current — Camera.tsx updates position/quaternion in its
    // useFrame (runs first), but the actual matrixWorld rebuild happens in the
    // renderer; we force it here so project() sees the right transform.
    camera.updateMatrixWorld();
    worldRef.current.updateWorldMatrix(true, false);

    // Use actual DOM dimensions, not R3F's size (which may be stale on init)
    const rect = gl.domElement.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (w === 0 || h === 0) return;

    const { hoveredId, selectedId } = useAtlasStore.getState();
    const count = currentNodes.length;

    for (const node of currentNodes) {
      const div = divs.get(node.id);
      if (!div) continue;

      const isSelected = node.id === selectedId;
      const isHovered = node.id === hoveredId;
      if (!isSelected && !isHovered && count >= 60) {
        div.style.display = 'none';
        continue;
      }

      const pos = positionsMap.get(node.id);
      if (!pos) {
        div.style.display = 'none';
        continue;
      }

      // Transform: positionsMap is in worldRef local space → world → NDC
      _v.set(pos.x, pos.y, pos.z).applyMatrix4(worldRef.current.matrixWorld);
      _v.project(camera);

      if (_v.z > 1) { // behind near plane
        div.style.display = 'none';
        continue;
      }

      const x = ((_v.x + 1) / 2) * w;
      const y = ((-_v.y + 1) / 2) * h;

      const dist = pos.length();
      const alpha = Math.max(0.6, Math.min(1.0, 1.0 - (dist - 5) / 7));

      div.style.display = 'block';
      div.style.opacity = String(alpha);
      // translate to projected pixel, then center the label on that point
      div.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%)`;
    }
  });

  return null;
}
