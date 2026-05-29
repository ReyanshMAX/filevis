import { useEffect, useState, useRef } from 'react';
import type { GestureName } from '../input/gesture-classifier';

interface DebugHUDProps {
  isHandTrackingActive: boolean;
  leftGesture: GestureName;
  rightGesture: GestureName;
  fps: number;
  onToggle: () => void;
  videoEl: HTMLVideoElement | null;
  minCutoff: number;
  beta: number;
  onMinCutoffChange: (v: number) => void;
  onBetaChange: (v: number) => void;
}

export function DebugHUD({
  isHandTrackingActive,
  leftGesture,
  rightGesture,
  fps,
  onToggle,
  videoEl,
  minCutoff,
  beta,
  onMinCutoffChange,
  onBetaChange,
}: DebugHUDProps) {
  const [visible, setVisible] = useState(false);
  const videoContainerRef = useRef<HTMLDivElement>(null);

  // Toggle with ~ key
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === '`' || e.key === '~') {
        setVisible((v) => !v);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Attach / detach the live video element into the container div
  useEffect(() => {
    const container = videoContainerRef.current;
    if (!container) return;

    // Clear previous
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }

    if (!videoEl) return;

    // Clone display properties so the hidden body element streams into HUD
    const clone = videoEl.cloneNode(false) as HTMLVideoElement;
    clone.srcObject = videoEl.srcObject;
    clone.autoplay = true;
    clone.muted = true;
    clone.playsInline = true;
    clone.style.width = '160px';
    clone.style.height = '120px';
    clone.style.objectFit = 'cover';
    clone.style.transform = 'scaleX(-1)'; // mirror like a webcam
    clone.style.display = 'block';
    clone.style.position = 'static';
    clone.style.opacity = '1';
    clone.style.pointerEvents = 'auto';
    clone.style.zIndex = 'auto';
    clone.play().catch(() => { /* best-effort */ });
    container.appendChild(clone);

    return () => {
      if (container.contains(clone)) {
        container.removeChild(clone);
      }
    };
  }, [videoEl]);

  if (!visible) return null;

  const panel: React.CSSProperties = {
    position: 'fixed',
    top: 12,
    right: 12,
    zIndex: 9999,
    background: 'rgba(0, 10, 20, 0.88)',
    border: '1px solid #1a3a4a',
    color: '#7de8f5',
    fontFamily: 'JetBrains Mono, monospace',
    fontSize: 11,
    padding: 12,
    minWidth: 200,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    backdropFilter: 'blur(4px)',
    userSelect: 'none',
  };

  const row: React.CSSProperties = {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 8,
  };

  const label: React.CSSProperties = { color: '#3a8a9a' };

  const btn: React.CSSProperties = {
    background: '#0a1e28',
    border: '1px solid #1a3a4a',
    color: '#7de8f5',
    fontFamily: 'inherit',
    fontSize: 10,
    padding: '2px 6px',
    cursor: 'pointer',
  };

  const tuneRow: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
  };

  return (
    <div style={panel}>
      <div style={{ ...row, marginBottom: 4 }}>
        <span style={{ color: '#fff', fontWeight: 'bold' }}>ATLAS HUD</span>
        <span style={{ color: '#3a8a9a', fontSize: 10 }}>~ to hide</span>
      </div>

      {/* Webcam thumbnail */}
      <div
        ref={videoContainerRef}
        style={{
          width: 160,
          height: 120,
          background: '#000',
          overflow: 'hidden',
          border: '1px solid #1a3a4a',
          position: 'relative',
        }}
      >
        {!videoEl && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#3a8a9a',
              fontSize: 10,
            }}
          >
            no feed
          </div>
        )}
      </div>

      {/* Status */}
      <div style={row}>
        <span style={label}>tracking</span>
        <span style={{ color: isHandTrackingActive ? '#44ff88' : '#ff4444' }}>
          {isHandTrackingActive ? 'ON' : 'OFF'}
        </span>
      </div>

      <div style={row}>
        <span style={label}>det fps</span>
        <span>{isHandTrackingActive ? fps : '-'}</span>
      </div>

      <div style={row}>
        <span style={label}>left</span>
        <span>{leftGesture}</span>
      </div>

      <div style={row}>
        <span style={label}>right</span>
        <span>{rightGesture}</span>
      </div>

      {/* Tuning params */}
      <div style={{ marginTop: 4, borderTop: '1px solid #1a3a4a', paddingTop: 6 }}>
        <div style={{ color: '#3a8a9a', marginBottom: 4 }}>filter params</div>

        <div style={tuneRow}>
          <span style={{ ...label, flex: 1 }}>minCutoff</span>
          <button style={btn} onClick={() => onMinCutoffChange(+(minCutoff - 0.1).toFixed(2))}>
            -
          </button>
          <span style={{ minWidth: 36, textAlign: 'center' }}>{minCutoff.toFixed(1)}</span>
          <button style={btn} onClick={() => onMinCutoffChange(+(minCutoff + 0.1).toFixed(2))}>
            +
          </button>
        </div>

        <div style={{ ...tuneRow, marginTop: 4 }}>
          <span style={{ ...label, flex: 1 }}>beta</span>
          <button style={btn} onClick={() => onBetaChange(+(beta - 0.1).toFixed(3))}>
            -
          </button>
          <span style={{ minWidth: 36, textAlign: 'center' }}>{beta.toFixed(3)}</span>
          <button style={btn} onClick={() => onBetaChange(+(beta + 0.1).toFixed(3))}>
            +
          </button>
        </div>
      </div>

      {/* Toggle button */}
      <button
        style={{ ...btn, marginTop: 6, padding: '4px 8px', fontSize: 11 }}
        onClick={onToggle}
      >
        {isHandTrackingActive ? 'Stop hand tracking' : 'Start hand tracking'}
      </button>
    </div>
  );
}
