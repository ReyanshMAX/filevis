import * as THREE from 'three';
import { commandBus } from './command-bus';
import { positionsMap } from '../scene/positions-map';
import { useAtlasStore } from '../state/store';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Landmark {
  x: number;
  y: number;
  z: number;
}

export type GestureName =
  | 'none'
  | 'open_palm'
  | 'pinching'
  | 'pointing'
  | 'push';

export interface HandState {
  gesture: GestureName;
  palmCenter: { x: number; y: number; z: number };
  prevPalmCenter: { x: number; y: number; z: number };
  pinchDist: number;
  indexTip: { x: number; y: number; z: number };
  cooldown: number; // ms remaining before gesture can fire again
  /** How many consecutive frames the current gesture has been detected. */
  frameCount: number;
}

// Internal state machine state per hand
type GesturePhase = 'idle' | 'open_palm' | 'pinching' | 'pointing' | 'push';

const MIN_FRAMES = 2; // gesture must persist this many frames before firing

// ---------------------------------------------------------------------------
// Camera ref (set from Scene.tsx so gesture classifier can raycast)
// ---------------------------------------------------------------------------

// SPEC-DEFER: camera ref injection required because gesture-classifier is pure (no React)
let _camera: THREE.Camera | null = null;

export function setCamera(cam: THREE.Camera): void {
  _camera = cam;
}

// ---------------------------------------------------------------------------
// Detection helpers
// ---------------------------------------------------------------------------

function palmCenter(lm: Landmark[]): Landmark {
  // Average of wrist(0), index-MCP(5), middle-MCP(9), ring-MCP(13), pinky-MCP(17)
  const indices = [0, 5, 9, 13, 17];
  let x = 0, y = 0, z = 0;
  for (const i of indices) {
    x += lm[i].x;
    y += lm[i].y;
    z += lm[i].z;
  }
  const n = indices.length;
  return { x: x / n, y: y / n, z: z / n };
}

function dist3(a: Landmark, b: Landmark): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function tipDist(lm: Landmark[], i: number, j: number): number {
  return dist3(lm[i], lm[j]);
}

function isOpenPalm(lm: Landmark[]): boolean {
  const pc = palmCenter(lm);
  const tips = [4, 8, 12, 16, 20];
  return tips.every((i) => dist3(lm[i], pc) > 0.10);
}

function isPinching(lm: Landmark[]): boolean {
  return tipDist(lm, 4, 8) < 0.06;
}

function isPointing(lm: Landmark[]): boolean {
  // Index extended, middle/ring/pinky curled near their MCPs
  const indexExtended = tipDist(lm, 8, 5) > 0.10;
  const middleCurled = dist3(lm[12], lm[9]) < 0.09;
  const ringCurled = dist3(lm[16], lm[13]) < 0.09;
  const pinkyCurled = dist3(lm[20], lm[17]) < 0.09;
  return indexExtended && middleCurled && ringCurled && pinkyCurled;
}

// ---------------------------------------------------------------------------
// Raycasting: find nearest node hit by a screen-space landmark coordinate
// ---------------------------------------------------------------------------

function findNodeAtScreenPoint(
  nx: number, // normalized [0,1] image x (left→right)
  ny: number, // normalized [0,1] image y (top→bottom)
): string | null {
  if (!_camera) return null;

  // Convert to NDC: x∈[-1,1], y∈[-1,1] (y flipped)
  const ndc = new THREE.Vector2(nx * 2 - 1, -(ny * 2 - 1));
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, _camera);

  // positionsMap holds pre-rotation local coords; apply world orientation
  const orientation = useAtlasStore.getState().cameraOrientation;
  // SPEC-DEFER: hit radius 0.8 world units — tuned visually
  const HIT_RADIUS = 0.8;

  let closest: string | null = null;
  let closestDist = Infinity;

  for (const [id, localPos] of positionsMap.entries()) {
    // Rotate local position to world space (same transform Camera.tsx applies)
    const worldPos = localPos.clone().applyQuaternion(orientation);
    const dist = ray.ray.distanceToPoint(worldPos);
    if (dist < HIT_RADIUS && dist < closestDist) {
      closestDist = dist;
      closest = id;
    }
  }

  return closest;
}

// ---------------------------------------------------------------------------
// Per-hand gesture state
// ---------------------------------------------------------------------------

function makeHandState(): HandState {
  return {
    gesture: 'none',
    palmCenter: { x: 0, y: 0, z: 0 },
    prevPalmCenter: { x: 0, y: 0, z: 0 },
    pinchDist: 0,
    indexTip: { x: 0, y: 0, z: 0 },
    cooldown: 0,
    frameCount: 0,
  };
}

// Exported so DebugHUD can read them
export const handStates: [HandState, HandState] = [
  makeHandState(),
  makeHandState(),
];

// Internal phase per hand (separate from exported state to avoid confusion)
const handPhases: [GesturePhase, GesturePhase] = ['idle', 'idle'];

// Track which node was hovered by each hand for proper hover-exit
const hoveredByHand: [string | null, string | null] = [null, null];

// Track whether a pinch selection is in progress (waiting for release to fire)
const pinchActive: [boolean, boolean] = [false, false];

// z-velocities for push detection (per hand)
const zVelocity: [number, number] = [0, 0];
const prevPalmZ: [number, number] = [0, 0];

// ---------------------------------------------------------------------------
// Main processing function called from hands.ts each frame
// ---------------------------------------------------------------------------

export interface GestureFrame {
  landmarks: Landmark[][];      // filtered, one array per detected hand
  handedness: string[];         // 'Left' | 'Right', parallel to landmarks
  timestamp: number;            // performance.now() ms
  dt: number;                   // ms since last frame
}

export function processGestureFrame(frame: GestureFrame): void {
  const { landmarks, handedness, timestamp, dt } = frame;
  const dtSec = Math.max(dt / 1000, 1e-6);

  // Update cooldowns
  for (let h = 0; h < 2; h++) {
    handStates[h].cooldown = Math.max(0, handStates[h].cooldown - dt);
  }

  // Map detected hands to Left/Right slots (0=Left, 1=Right)
  // If only one hand: use whichever slot matches, leave other at last state
  const slotLandmarks: (Landmark[] | null)[] = [null, null];
  for (let i = 0; i < Math.min(landmarks.length, 2); i++) {
    const slot = handedness[i] === 'Right' ? 1 : 0;
    slotLandmarks[slot] = landmarks[i];
  }

  // Process each slot
  for (let h = 0; h < 2; h++) {
    const lm = slotLandmarks[h];
    if (!lm) {
      // Hand lost: reset state
      if (hoveredByHand[h] !== null) {
        commandBus.emit({ type: 'hover', nodeId: null });
        hoveredByHand[h] = null;
      }
      handStates[h].gesture = 'none';
      handStates[h].frameCount = 0;
      handPhases[h] = 'idle';
      pinchActive[h] = false;
      continue;
    }

    const pc = palmCenter(lm);
    const prev = handStates[h].palmCenter;

    // Save previous before updating
    handStates[h].prevPalmCenter = { ...prev };
    handStates[h].palmCenter = pc;
    handStates[h].indexTip = { ...lm[8] };
    handStates[h].pinchDist = tipDist(lm, 4, 8);

    // Z-velocity for push detection (palm moving toward camera = z decreasing in image space)
    const dz = (pc.z - prevPalmZ[h]) / dtSec;
    zVelocity[h] = zVelocity[h] * 0.7 + dz * 0.3; // EMA smoothing
    prevPalmZ[h] = pc.z;

    // Classify raw gesture this frame
    let raw: GestureName = 'none';
    if (isPinching(lm)) raw = 'pinching';
    else if (isPointing(lm)) raw = 'pointing';
    else if (isOpenPalm(lm)) {
      // Check if z-velocity toward camera (push): z-velocity > 0.5 in NCD/s
      // In MediaPipe, z is relative depth; more negative = closer to camera.
      // Push: palm moving toward camera → z decreasing → zVelocity < -0.5
      // SPEC-DEFER: z-axis direction vs camera in MediaPipe image coords
      if (zVelocity[h] < -0.5) {
        raw = 'push';
      } else {
        raw = 'open_palm';
      }
    }

    // Minimum frame duration before gesture activates
    if (raw === handStates[h].gesture) {
      handStates[h].frameCount++;
    } else {
      handStates[h].gesture = raw;
      handStates[h].frameCount = 1;
    }

    const active = handStates[h].frameCount >= MIN_FRAMES;
    if (!active) continue;

    // --- Emit commands ---

    if (raw === 'open_palm') {
      handPhases[h] = 'open_palm';
      const dx = pc.x - prev.x;
      const dy = pc.y - prev.y;
      if (Math.abs(dx) > 0.005 || Math.abs(dy) > 0.005) {
        commandBus.emit({ type: 'rotate', dx: dx * 200, dy: dy * 200 });
      }
    }

    if (raw === 'pointing') {
      handPhases[h] = 'pointing';
      const tip = lm[8];
      const hitId = findNodeAtScreenPoint(tip.x, tip.y);
      if (hitId !== hoveredByHand[h]) {
        commandBus.emit({ type: 'hover', nodeId: hitId });
        hoveredByHand[h] = hitId;
      }
    } else {
      // Clear hover when not pointing
      if (hoveredByHand[h] !== null && raw !== 'pinching') {
        commandBus.emit({ type: 'hover', nodeId: null });
        hoveredByHand[h] = null;
      }
    }

    if (raw === 'pinching') {
      handPhases[h] = 'pinching';
      const tip = lm[8];
      const hitId = findNodeAtScreenPoint(tip.x, tip.y);

      // Hover on pinch entry
      if (hitId !== hoveredByHand[h]) {
        commandBus.emit({ type: 'hover', nodeId: hitId });
        hoveredByHand[h] = hitId;
      }

      pinchActive[h] = true;
    } else if (pinchActive[h]) {
      // Pinch released — fire select if cooldown clear
      pinchActive[h] = false;
      const pinnedHover = hoveredByHand[h];
      if (handStates[h].cooldown <= 0 && pinnedHover !== null) {
        commandBus.emit({ type: 'select', nodeId: pinnedHover });
        handStates[h].cooldown = 300;
      }
      commandBus.emit({ type: 'hover', nodeId: null });
      hoveredByHand[h] = null;
    }

    if (raw === 'push' && handStates[h].cooldown <= 0) {
      handPhases[h] = 'push';
      commandBus.emit({ type: 'back' });
      handStates[h].cooldown = 300;
    }
  }

  // --- Two-hand pinch scale ---
  const bothPinching =
    slotLandmarks[0] !== null &&
    slotLandmarks[1] !== null &&
    isPinching(slotLandmarks[0]) &&
    isPinching(slotLandmarks[1]) &&
    handStates[0].frameCount >= MIN_FRAMES &&
    handStates[1].frameCount >= MIN_FRAMES;

  if (bothPinching) {
    const lm0 = slotLandmarks[0]!;
    const lm1 = slotLandmarks[1]!;
    const pc0 = palmCenter(lm0);
    const pc1 = palmCenter(lm1);
    const interHandDist = dist3(pc0, pc1);
    const prevInterHandDist = dist3(
      handStates[0].prevPalmCenter,
      handStates[1].prevPalmCenter,
    );
    const delta = interHandDist - prevInterHandDist;
    if (Math.abs(delta) > 0.002) {
      commandBus.emit({ type: 'zoom', delta: delta * 10 });
    }
  }

  void timestamp; // used by caller, acknowledged here
}
