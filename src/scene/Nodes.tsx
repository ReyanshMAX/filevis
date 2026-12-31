import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { Node, NodeType } from '../state/types';
import { MAX_NODES, useAtlasStore } from '../state/store';
import { getGeometry } from './geometry-registry';
import { positionsMap } from './positions-map';
import { EDITED, glowOf } from './edit-glow';
import { nodeScales, nodeEmissive } from './instance-overrides';
import { HOVER, SELECTED, crowdScale, nodeColor, nodeSize } from './node-visuals';
import { centreScale } from './spot';
import { commandBus } from '../input/command-bus';
import { dragState } from '../input/drag-state';

const MAX_INSTANCES = MAX_NODES + 2; // children, the "+N more" node, the centre

/**
 * Instance colours only tint diffuse, so with a shared emissive every node glowed the
 * same and hover was invisible. This patch tints the glow and gathers it at the rim,
 * which is what makes a solid read as a projection.
 */
function makeMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    emissive: '#ffffff',
    emissiveIntensity: 0.9,
    metalness: 0.1,
    roughness: 0.45,
    flatShading: true,
  });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      #ifdef USE_COLOR
        float rim = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 1.6);
        totalEmissiveRadiance *= vColor.rgb * (0.35 + 1.8 * rim);
      #endif`
    );
  };
  return material;
}

// The default sphere is computed once, on the first raycast, while nodes are still
// bunched at the centre. Clicks would then miss everything outside it.
const EVERYWHERE = new THREE.Sphere(new THREE.Vector3(), 1000);

interface Item {
  node: Node;
  size: number;
  color: THREE.Color;
}

const matrix = new THREE.Matrix4();
const tint = new THREE.Color();

function TypedInstancedMesh({ type, items }: { type: NodeType; items: Item[] }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const material = useMemo(makeMaterial, []);

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const { currentRoot, hoveredId, selectedId } = useAtlasStore.getState();
    const now = Date.now();
    mesh.count = items.length;
    mesh.boundingSphere = EVERYWHERE;

    items.forEach(({ node, size, color }, i) => {
      const pos = positionsMap.get(node.id);
      const own = node.id === currentRoot?.id ? centreScale() : 1;
      const s = pos ? size * own * (nodeScales.get(node.id) ?? 1) : 0;
      matrix.makeScale(s, s, s);
      if (pos) matrix.setPosition(pos);
      mesh.setMatrixAt(i, matrix);

      tint.copy(node.id === selectedId ? SELECTED : node.id === hoveredId ? HOVER : color);
      const glow = glowOf(node.id, now);
      // Stay fully in the live colour while the brightness falls, then fade back.
      if (glow > 0 && node.id !== selectedId && node.id !== hoveredId)
        tint.lerp(EDITED, Math.min(1, glow * 2.5));
      mesh.setColorAt(i, tint.multiplyScalar((nodeEmissive.get(node.id) ?? 1) * (1 + 0.7 * glow)));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });

  const idAt = (e: ThreeEvent<PointerEvent | MouseEvent>) =>
    e.instanceId === undefined ? undefined : items[e.instanceId]?.node.id;

  return (
    <instancedMesh
      ref={meshRef}
      args={[getGeometry(type), material, MAX_INSTANCES]}
      frustumCulled={false}
      onPointerOver={(e) => {
        e.stopPropagation();
        const nodeId = idAt(e);
        if (nodeId) commandBus.emit({ type: 'hover', nodeId });
      }}
      onPointerOut={() => commandBus.emit({ type: 'hover', nodeId: null })}
      onClick={(e) => {
        e.stopPropagation();
        const nodeId = idAt(e);
        if (nodeId && !dragState.isDragging) commandBus.emit({ type: 'select', nodeId });
      }}
    />
  );
}

/** One instanced mesh per node type present in the level. */
export default function Nodes() {
  const root = useAtlasStore((s) => s.currentRoot);
  const nodes = useAtlasStore((s) => s.currentNodes);

  const byType = useMemo(() => {
    const now = Date.now() / 1000;
    const crowd = crowdScale(nodes.length);
    const groups = new Map<NodeType, Item[]>();
    const add = (node: Node, scale: number) => {
      const list = groups.get(node.node_type) ?? [];
      list.push({
        node,
        size: nodeSize(node) * scale,
        color: nodeColor(node, now, new THREE.Color()),
      });
      groups.set(node.node_type, list);
    };
    if (root) add(root, 1);
    for (const n of nodes) add(n, crowd);
    return [...groups];
  }, [root, nodes]);

  return byType.map(([type, items]) => <TypedInstancedMesh key={type} type={type} items={items} />);
}
