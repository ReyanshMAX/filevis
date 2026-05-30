import { useRef, useState, useEffect, useCallback } from "react";
import { Canvas } from "@react-three/fiber";
import Scene from "./scene/Scene";
import { DebugHUD } from "./scene/DebugHUD";
import { adapterListChildren, setAdapter } from "./adapters/ipc";
import { useMouseInput } from "./input/mouse";
import { useHandTracking } from "./input/hands";
import { handStates } from "./input/gesture-classifier";
import { audioEngine } from "./audio/synth";
import { wireAudio } from "./audio/wire-audio";
import { useAtlasStore } from "./state/store";
import { clearInstanceOverrides } from "./scene/instance-overrides";
import { resetExplodeState } from "./animation/explode";
import { resetCollapseState } from "./animation/collapse";
import { tweenManager } from "./animation/tween-manager";
import { useVoiceNav } from "./input/voice-nav";
import VoiceNavIndicator from "./scene/VoiceNavIndicator";

const buttonStyle: React.CSSProperties = {
  background: "#111",
  color: "#7de8f5",
  border: "1px solid #1a3a4a",
  padding: "4px 10px",
  cursor: "pointer",
  fontFamily: "JetBrains Mono, monospace",
  fontSize: 11,
};

export default function App() {
  const canvasWrapperRef = useRef<HTMLDivElement>(null);
  useMouseInput(canvasWrapperRef);

  const [sceneKey, setSceneKey] = useState(0);
  const [adapterType, setAdapterType] = useState<'filesystem' | 'git'>('filesystem');
  const [pathInput, setPathInput] = useState('C:\\Users\\reyan\\Desktop');
  const [muted, setMuted] = useState(false);
  const nodeCount = useAtlasStore((s) => s.currentNodes.length);
  const currentRootId = useAtlasStore((s) => s.currentRootId);
  const [volume, setVolume] = useState(0.7);
  const [ambientOn, setAmbientOn] = useState(true);

  const { listening, supported } = useVoiceNav();

  const {
    isActive,
    error,
    startTracking,
    stopTracking,
    videoEl,
    detectionFps,
    minCutoff,
    beta,
    setMinCutoff,
    setBeta,
  } = useHandTracking();

  // Wire audio subscriptions once on mount
  useEffect(() => {
    wireAudio();
  }, []);

  // M key toggles mute
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "m" || e.key === "M") {
        setMuted((prev) => {
          const next = !prev;
          audioEngine.setMuted(next);
          return next;
        });
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      audioEngine.setMuted(next);
      return next;
    });
  }, []);

  async function loadAdapter(type: 'filesystem' | 'git', path: string) {
    try {
      await setAdapter(type, { path });
    } catch {
      // Not running inside Tauri — IPC unavailable, nothing to load.
      return;
    }
    tweenManager.cancelAll();
    clearInstanceOverrides();
    resetExplodeState();
    resetCollapseState();
    useAtlasStore.getState().resetStore();
    setSceneKey((k) => k + 1);
  }

  // Auto-load the default path on mount so the user sees their directory
  // immediately without having to press Load.
  useEffect(() => {
    void loadAdapter(adapterType, pathInput);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentionally empty — run once on mount only

  async function handleDebug() {
    const path =
      import.meta.env.VITE_DEBUG_PATH ?? "C:\\Users\\reyan\\Desktop\\Projects";
    try {
      const result = await adapterListChildren(path);
      console.log("[atlas] adapterListChildren result:", result);
    } catch (err) {
      console.error("[atlas] adapterListChildren error:", err);
    }
  }

  return (
    <>
      {/* Adapter picker — top-center */}
      <div style={{ position: 'absolute', top: 10, left: '50%', transform: 'translateX(-50%)', zIndex: 100, display: 'flex', gap: 6, alignItems: 'center' }}>
        <select
          value={adapterType}
          onChange={(e) => setAdapterType(e.target.value as 'filesystem' | 'git')}
          style={{ background: '#0a1628', color: '#4CDFE9', border: '1px solid #1A5F6F', padding: '4px 8px', fontFamily: 'monospace' }}
        >
          <option value="filesystem">Filesystem</option>
          <option value="git">Git</option>
        </select>
        <input
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
          onKeyDown={async (e) => {
            if (e.key === 'Enter') {
              await loadAdapter(adapterType, pathInput);
            }
          }}
          style={{ background: '#0a1628', color: '#4CDFE9', border: '1px solid #1A5F6F', padding: '4px 8px', fontFamily: 'monospace', width: 340 }}
          placeholder="path (Enter to load)"
        />
        <button
          onClick={async () => {
            await loadAdapter(adapterType, pathInput);
          }}
          style={{ background: '#0a1628', color: '#4CDFE9', border: '1px solid #1A5F6F', padding: '4px 10px', fontFamily: 'monospace', cursor: 'pointer' }}
        >
          Load
        </button>
      </div>

      {/* Status readout — top-left, below debug button */}
      <div style={{ position: 'absolute', top: 44, left: 10, zIndex: 100, fontFamily: 'monospace', fontSize: 11, color: nodeCount > 0 ? '#44ff88' : '#ff6644', background: 'rgba(0,0,0,0.6)', padding: '3px 8px', pointerEvents: 'none' }}>
        nodes: {nodeCount} {currentRootId ? `| root: ...${currentRootId.slice(-30)}` : '| no root loaded'}
      </div>

      <button
        onClick={() => { audioEngine.init(); void handleDebug(); }}
        style={{
          position: "absolute",
          top: 10,
          left: 10,
          zIndex: 100,
          background: "#111",
          color: "#fff",
          border: "1px solid #333",
          padding: "6px 12px",
          cursor: "pointer",
          fontFamily: "monospace",
          fontSize: 12,
        }}
      >
        debug: list children
      </button>

      {/* Hand tracking toggle — bottom-left */}
      <button
        onClick={() => {
          if (!isActive) audioEngine.init();
          void (isActive ? stopTracking() : startTracking());
        }}
        style={{
          position: "fixed",
          bottom: 16,
          left: 16,
          zIndex: 100,
          background: isActive ? "#0a2a1a" : "#111",
          color: isActive ? "#44ff88" : "#7de8f5",
          border: `1px solid ${isActive ? "#44ff88" : "#1a3a4a"}`,
          padding: "6px 14px",
          cursor: "pointer",
          fontFamily: "JetBrains Mono, monospace",
          fontSize: 12,
        }}
      >
        {isActive ? "hand tracking: ON" : "Start hand tracking"}
      </button>

      {/* Permission / model load error */}
      {error && (
        <div
          style={{
            position: "fixed",
            bottom: 52,
            left: 16,
            zIndex: 100,
            background: "rgba(40,0,0,0.9)",
            color: "#ff6666",
            border: "1px solid #660000",
            padding: "6px 12px",
            fontFamily: "JetBrains Mono, monospace",
            fontSize: 11,
            maxWidth: 320,
          }}
        >
          {error}
        </div>
      )}

      <div
        ref={canvasWrapperRef}
        onClick={() => audioEngine.init()}
        style={{ width: "100%", height: "100%", position: "relative" }}
      >
        <Canvas
          style={{ width: "100%", height: "100%" }}
          gl={{ antialias: true }}
        >
          <Scene key={sceneKey} />
        </Canvas>
      </div>

      <VoiceNavIndicator listening={listening} supported={supported} />

      {/* Audio controls — bottom-right */}
      <div
        style={{
          position: "absolute",
          bottom: 10,
          right: 10,
          zIndex: 100,
          display: "flex",
          flexDirection: "column",
          gap: 4,
          alignItems: "flex-end",
        }}
      >
        <button onClick={toggleMute} style={buttonStyle}>
          {muted ? "🔇 Unmute" : "🔊 Mute (M)"}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={volume}
          onChange={(e) => {
            const v = Number(e.target.value);
            setVolume(v);
            audioEngine.setVolume(v);
          }}
          style={{ width: 80 }}
        />
        <button
          onClick={() => {
            audioEngine.setAmbientEnabled(!ambientOn);
            setAmbientOn(!ambientOn);
          }}
          style={buttonStyle}
        >
          Ambient: {ambientOn ? "ON" : "OFF"}
        </button>
      </div>

      {/* Debug HUD — outside Canvas, toggled with ~ key */}
      <DebugHUD
        isHandTrackingActive={isActive}
        leftGesture={handStates[0].gesture}
        rightGesture={handStates[1].gesture}
        fps={detectionFps}
        onToggle={() => void (isActive ? stopTracking() : startTracking())}
        videoEl={videoEl}
        minCutoff={minCutoff}
        beta={beta}
        onMinCutoffChange={setMinCutoff}
        onBetaChange={setBeta}
      />
    </>
  );
}
