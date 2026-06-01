import { useRef, useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { NodeType } from '../state/types';
import { useAtlasStore } from '../state/store';
import { getGeometry, NODE_SCALE } from './geometry-registry';
import { positionsMap } from './positions-map';
import { nodeScales, nodeEmissive, nodeAlphas } from './instance-overrides';
import { commandBus } from '../input/command-bus';
import { dragState } from '../input/drag-state';

const MAX_INSTANCES = 512;

// All node types we create instanced meshes for
const ALL_NODE_TYPES: NodeType[] = [
  'folder',
  'project',
  'file',
  'task',
  'function',
  'class',
  'identifier',
  'commit',
  'branch',
];

// Color palette per RENDERING.md
const COLOR_FOLDER_PROJECT = new THREE.Color('#2196F3');
const COLOR_FILE = new THREE.Color('#4CDFE9');
const COLOR_OTHER = new THREE.Color('#4CDFE9');
const COLOR_HOVER = new THREE.Color('#FFF5E1');
const COLOR_SELECTED = new THREE.Color('#FFE066');
const COLOR_TRUNCATED = new THREE.Color('#7C8B95');

function idleColor(type: NodeType): THREE.Color {
  if (type === 'folder' || type === 'project') return COLOR_FOLDER_PROJECT;
  if (type === 'file') return COLOR_FILE;
  return COLOR_OTHER;
}

interface TypedMeshProps {
  nodeType: NodeType;
}

function TypedInstancedMesh({ nodeType }: TypedMeshProps) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(() => getGeometry(nodeType), [nodeType]);

  // Material per RENDERING.md — emissive color for glow; instance colors override diffuse only.
  // SPEC-DEFER: setColorAt drives diffuse only, not emissive. Bloom carries the glow look until Phase 6.
  const material = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: idleColor(nodeType),
        emissive: idleColor(nodeType),
        emissiveIntensity: 1.4,
        metalness: 0.1,
        roughness: 0.4,
        transparent: true,
        opacity: 0.85,
      }),
    [nodeType],
  );

  const currentNodes = useAtlasStore((s) => s.currentNodes);
  const hoveredId = useAtlasStore((s) => s.hoveredId);
  const selectedId = useAtlasStore((s) => s.selectedId);

  // Nodes for this type
  const typeNodes = useMemo(
    () => currentNodes.filter((n) => n.node_type === nodeType),
    [currentNodes, nodeType],
  );

  const scale = NODE_SCALE[nodeType];
  const tempMatrix = useMemo(() => new THREE.Matrix4(), []);
  const tempColor = useMemo(() => new THREE.Color(), []);

  // Reset instance count when nodes change
  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    mesh.count = typeNodes.length;
  }, [typeNodes]);

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;

    const count = typeNodes.length;
    mesh.count = count;

    for (let i = 0; i < count; i++) {
      const node = typeNodes[i];
      const pos = positionsMap.get(node.id);

      // Per-instance scale multiplier from animation overrides (default 1.0)
      const scaleMult = nodeScales.get(node.id) ?? 1.0;
      // Per-instance alpha from animation overrides (default 1.0 = fully visible)
      const alpha = nodeAlphas.get(node.id) ?? 1.0;

      if (pos && isFinite(pos.x) && isFinite(pos.y) && isFinite(pos.z) && alpha >= 0.01 && scaleMult > 0) {
        const effectiveScale = scale * scaleMult;
        tempMatrix.makeScale(effectiveScale, effectiveScale, effectiveScale);
        tempMatrix.setPosition(pos.x, pos.y, pos.z);
      } else {
        // Hide: not yet positioned, faded out, zeroed by animation, or NaN from sim divergence
        tempMatrix.makeScale(0, 0, 0);
      }
      mesh.setMatrixAt(i, tempMatrix);

      // Per-instance color.
      // nodeEmissive drives brightness by scaling the idle color (approximation —
      // true per-instance emissive is deferred to Phase 6 shader work).
      // SPEC-DEFER: MeshStandardMaterial emissive is shared; brightness via diffuse only.
      const emissiveMult = nodeEmissive.get(node.id);

      let color: THREE.Color;
      if (node.id === '__truncated__' || node.metadata.truncated) {
        color = COLOR_TRUNCATED;
      } else if (node.id === selectedId) {
        color = COLOR_SELECTED;
      } else if (node.id === hoveredId) {
        color = COLOR_HOVER;
      } else {
        color = tempColor.copy(idleColor(node.node_type));
        // Brighten diffuse to approximate emissive pulse (clamped to white)
        if (emissiveMult !== undefined && emissiveMult > 1.0) {
          color.multiplyScalar(emissiveMult);
        }
      }
      mesh.setColorAt(i, color);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
  });

  if (typeNodes.length === 0) return null;

  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, material, MAX_INSTANCES]}
      frustumCulled={false}
      onPointerOver={(e) => {
        e.stopPropagation();
        const idx = e.instanceId;
        if (idx !== undefined && typeNodes[idx]) {
          commandBus.emit({ type: 'hover', nodeId: typeNodes[idx].id });
        }
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        commandBus.emit({ type: 'hover', nodeId: null });
      }}
      onClick={(e) => {
        e.stopPropagation();
        // Suppress select if pointer drag occurred (drag-vs-click threshold in mouse.ts)
        if (dragState.isDragging) return;
        const idx = e.instanceId;
        if (idx !== undefined && typeNodes[idx]) {
          commandBus.emit({ type: 'select', nodeId: typeNodes[idx].id });
        }
      }}
    />
  );
}

export default function Nodes() {
  return (
    <>
      {ALL_NODE_TYPES.map((type) => (
        <TypedInstancedMesh key={type} nodeType={type} />
      ))}
    </>
  );
}
