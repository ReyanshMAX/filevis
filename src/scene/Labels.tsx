import { Html } from '@react-three/drei';
import { useAtlasStore } from '../state/store';
import { positionsMap } from './positions-map';

export function Labels() {
  const currentNodes = useAtlasStore((s) => s.currentNodes);
  const hoveredId = useAtlasStore((s) => s.hoveredId);
  const selectedId = useAtlasStore((s) => s.selectedId);

  return (
    <>
      {currentNodes.map((node) => {
        const pos = positionsMap.get(node.id);
        if (!pos) return null;

        const isSelected = node.id === selectedId;
        const isHovered = node.id === hoveredId;

        // Visibility: always show selected/hovered; show others only if count < 20
        const visible = isSelected || isHovered || currentNodes.length < 20;
        if (!visible) return null;

        const dist = pos.length();
        // Alpha fades with distance: full within 4 units, fades to 0.2 by 10
        const alpha = Math.max(0.2, Math.min(1.0, 1.0 - (dist - 4) / 6));

        return (
          <Html key={node.id} position={[pos.x, pos.y, pos.z]} center>
            <div
              style={{
                fontFamily: "'JetBrains Mono', 'IBM Plex Mono', monospace",
                fontSize: '11px',
                fontWeight: 400,
                letterSpacing: '0.05em',
                color: '#C5EBF0',
                textShadow: '0 0 4px rgba(76, 223, 233, 0.4)',
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
                opacity: alpha,
                userSelect: 'none',
              }}
            >
              {node.label}
            </div>
          </Html>
        );
      })}
    </>
  );
}
