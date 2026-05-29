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

        // Visibility: always show selected/hovered; show others only if count < 60
        const visible = isSelected || isHovered || currentNodes.length < 60;
        if (!visible) return null;

        const dist = pos.length();
        // Alpha fades with distance: full within 5 units, fades to 0.6 by 12
        const alpha = Math.max(0.6, Math.min(1.0, 1.0 - (dist - 5) / 7));

        return (
          <Html key={node.id} position={[pos.x, pos.y, pos.z]} center>
            <div
              style={{
                fontFamily: "'JetBrains Mono', 'IBM Plex Mono', monospace",
                fontSize: '13px',
                fontWeight: 600,
                letterSpacing: '0.04em',
                color: '#E8F9FC',
                textShadow: '0 0 8px rgba(76, 223, 233, 0.9), 0 0 2px rgba(0,0,0,1)',
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
                opacity: alpha,
                userSelect: 'none',
                background: 'rgba(0,0,0,0.45)',
                padding: '1px 5px',
                borderRadius: '3px',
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
