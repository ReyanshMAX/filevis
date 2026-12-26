import { useEffect, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { tauriAdapter } from './adapters';
import { audioEngine } from './audio/synth';
import { wireAudio } from './audio/wire-audio';
import { handStates } from './input/gesture-classifier';
import { useHandTracking } from './input/hands';
import { isTyping } from './input/is-typing';
import { commandBus } from './input/command-bus';
import { dragState } from './input/drag-state';
import { useMouseInput } from './input/mouse';
import { DebugHUD } from './scene/DebugHUD';
import { labelAt } from './scene/Labels';
import Scene from './scene/Scene';
import { startActivity } from './state/activity';
import { startFollow } from './state/follow';
import { loadInitial } from './state/navigation';
import { useOpenKeys } from './state/open-externally';
import { Activity, LiveToggles } from './ui/Activity';
import { Detail } from './ui/Detail';
import { Path } from './ui/Path';
import { Search } from './ui/Search';
import { SourcePicker } from './ui/SourcePicker';
import { Status } from './ui/Status';

// SPEC-DEFER: hand controls stay out of production builds until the gestures are verified.
const HANDS_ENABLED = import.meta.env.DEV;

/** Sound is off until asked for: nobody expects a web page to hum. */
function SoundToggle() {
  const [on, setOn] = useState(false);

  useEffect(() => {
    audioEngine.setMuted(!on);
    if (on) audioEngine.init();
  }, [on]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key.toLowerCase() === 'm' && !isTyping(e) && !e.ctrlKey && !e.metaKey) setOn((v) => !v);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <button aria-pressed={on} onClick={() => setOn((v) => !v)}>
      Sound {on ? 'on' : 'off'}
    </button>
  );
}

function Hands() {
  const hands = useHandTracking();
  const toggle = () => void (hands.isActive ? hands.stopTracking() : hands.startTracking());
  return (
    <>
      {hands.error && <span>{hands.error}</span>}
      <button aria-pressed={hands.isActive} onClick={toggle}>
        Hands {hands.isActive ? 'on' : 'off'}
      </button>
      <DebugHUD
        isHandTrackingActive={hands.isActive}
        leftGesture={handStates[0].gesture}
        rightGesture={handStates[1].gesture}
        fps={hands.detectionFps}
        onToggle={toggle}
        videoEl={hands.videoEl}
        minCutoff={hands.minCutoff}
        beta={hands.beta}
        onMinCutoffChange={hands.setMinCutoff}
        onBetaChange={hands.setBeta}
      />
    </>
  );
}

/** Clicks that hit no shape may still be on a label. */
function selectLabel(e: MouseEvent) {
  const nodeId = e.type === 'click' && !dragState.isDragging ? labelAt(e.clientX, e.clientY) : null;
  if (nodeId) commandBus.emit({ type: 'select', nodeId });
}

export default function App() {
  const stage = useRef<HTMLDivElement>(null);
  useMouseInput(stage);
  useOpenKeys();

  useEffect(() => {
    wireAudio();
    startFollow();
    startActivity();
    void loadInitial();
  }, []);

  return (
    <>
      <div ref={stage} className="stage">
        <Canvas
          dpr={[1, 1.5]}
          gl={{ antialias: false, powerPreference: 'high-performance' }}
          onPointerMissed={selectLabel}
        >
          <Scene />
        </Canvas>
      </div>

      <div className="top">
        <div className="here">
          <Path />
          <Activity />
        </div>
        <div className="tools">
          <Search />
          {tauriAdapter && <SourcePicker />}
        </div>
      </div>

      <Detail />
      <Status />

      <footer>
        <p>
          Drag to turn, scroll to zoom, click to open, right-click to go back.
          {!tauriAdapter && ' This is a sample project; the desktop app opens your own folders.'}
        </p>
        <div>
          {HANDS_ENABLED && <Hands />}
          <LiveToggles />
          <SoundToggle />
        </div>
      </footer>
    </>
  );
}
