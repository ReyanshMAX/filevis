import { useEffect, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { tauriAdapter } from './adapters';
import { audioEngine } from './audio/synth';
import { wireAudio } from './audio/wire-audio';
import { isTyping } from './input/is-typing';
import { commandBus } from './input/command-bus';
import { dragState } from './input/drag-state';
import { useHands } from './input/hands/tracker';
import { useMouseInput } from './input/mouse';
import { labelAt } from './scene/Labels';
import Scene from './scene/Scene';
import { reserve } from './scene/viewport';
import { startActivity } from './state/activity';
import { startFollow } from './state/follow';
import { loadInitial } from './state/navigation';
import { useOpenKeys } from './state/open-externally';
import { showHelp, showStart } from './state/shell';
import { Activity, ReplayButtons } from './ui/Activity';
import { Detail } from './ui/Detail';
import { Hands, HandsToggle } from './ui/Hands';
import { Help } from './ui/Help';
import { Icon } from './ui/Icon';
import { Outline } from './ui/Outline';
import { Path } from './ui/Path';
import { SceneBar } from './ui/SceneBar';
import { Search } from './ui/Search';
import { Start } from './ui/Start';
import { Status } from './ui/Status';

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
    <button
      className="plain square"
      title={`Sound is ${on ? 'on' : 'off'} (key: M)`}
      aria-label="Sound"
      aria-pressed={on}
      onClick={() => setOn((v) => !v)}
    >
      <Icon name={on ? 'sound' : 'soundOff'} />
    </button>
  );
}

/** Room between a panel at the side and the scene. */
const MARGIN_PX = 16;

/** The scene keeps clear of whatever the hands show, and the other panels end above it. */
function useRoomForHands() {
  useEffect(() => {
    const observer = new ResizeObserver(measure);
    let watched: Element | null = null;
    let free: (() => void) | null = null;
    function measure() {
      const view = document.querySelector('.hands, .hands-message');
      if (view !== watched) {
        observer.disconnect();
        if (view) observer.observe(view);
        watched = view;
      }
      const box = view?.getBoundingClientRect();
      const taken = box ? window.innerHeight - box.top : 0;
      document.documentElement.style.setProperty('--hands', `${Math.ceil(taken)}px`);
      if (box) free = reserve('hands', 'left', Math.ceil(box.right) + MARGIN_PX);
      else {
        free?.();
        free = null;
      }
    }
    measure();
    // Starting, running and failed are different elements, drawn after this runs.
    const changes = useHands.subscribe(() => requestAnimationFrame(measure));
    return () => {
      changes();
      observer.disconnect();
      free?.();
    };
  }, []);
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
  useRoomForHands();
  const handsOff = useHands((s) => s.status === 'off');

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
          // Finding hands needs the GPU too.
          dpr={handsOff ? [1, 1.5] : 1}
          gl={{ antialias: false, powerPreference: 'high-performance' }}
          onPointerMissed={selectLabel}
        >
          <Scene />
        </Canvas>
      </div>

      <div className="top">
        <div className="here">
          <Path />
          <Outline />
          <Activity />
        </div>
        <div className="tools">
          <Search />
          {tauriAdapter && (
            <button onClick={() => showStart()}>
              <Icon name="folder" />
              Change folder
            </button>
          )}
        </div>
      </div>

      <Detail />
      <Status />
      <Hands />

      <footer>
        <SceneBar />
        {!tauriAdapter && <p>This is a sample project; the desktop app opens your own folders.</p>}
        <div className="bar">
          <ReplayButtons />
          <HandsToggle />
          <SoundToggle />
          <button
            className="plain square"
            title="Help (key: ?)"
            aria-label="Help"
            aria-haspopup="dialog"
            onClick={() => showHelp(true)}
          >
            <Icon name="help" />
          </button>
        </div>
      </footer>

      <Help />
      <Start />
    </>
  );
}
