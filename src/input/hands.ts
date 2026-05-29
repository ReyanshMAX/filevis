import { useState, useEffect, useRef, useCallback } from 'react';
// SPEC-DEFER: mediapipe types — @mediapipe/tasks-vision typings are incomplete
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { OneEuroFilter, createFilterBank } from './one-euro-filter';
import {
  processGestureFrame,
  type Landmark,
} from './gesture-classifier';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface HandTrackingControls {
  isActive: boolean;
  error: string | null;
  startTracking: () => Promise<void>;
  stopTracking: () => void;
  videoEl: HTMLVideoElement | null;
  /** Detection FPS counter (frames/sec) */
  detectionFps: number;
  minCutoff: number;
  beta: number;
  setMinCutoff: (v: number) => void;
  setBeta: (v: number) => void;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useHandTracking(): HandTrackingControls {
  const [isActive, setIsActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [detectionFps, setDetectionFps] = useState(0);

  // Tuning params: held in state so changing them rebuilds the filter bank
  const [minCutoff, setMinCutoff] = useState(1.0);
  const [beta, setBeta] = useState(0.007);

  // Internal refs (not state — mutations don't need re-renders)
  const streamRef = useRef<MediaStream | null>(null);
  // SPEC-DEFER: mediapipe types
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const landmarkerRef = useRef<any>(null);
  const rafRef = useRef<number | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stoppedRef = useRef(false);

  // Filter bank — rebuilt when minCutoff/beta changes
  const filtersRef = useRef<OneEuroFilter[][][]>(
    createFilterBank(minCutoff, beta),
  );

  // FPS tracking
  const fpsFramesRef = useRef(0);
  const fpsTimestampRef = useRef(performance.now());

  // Track last frame timestamp to compute dt
  const lastFrameTimeRef = useRef(0);

  // Rebuild filter bank when tuning params change
  useEffect(() => {
    filtersRef.current = createFilterBank(minCutoff, beta);
  }, [minCutoff, beta]);

  // Pause detection loop when tab is hidden
  useEffect(() => {
    function onVisibility() {
      if (document.hidden) {
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
      } else if (isActive && videoRef.current && landmarkerRef.current) {
        // Resume loop
        rafRef.current = requestAnimationFrame(detectionLoop);
      }
    }

    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]);

  // Detection loop — defined outside startTracking so it can be referenced by visibilitychange
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const detectionLoop = useCallback(
    function loop() {
      if (stoppedRef.current) return;
      const video = videoRef.current;
      const landmarker = landmarkerRef.current;

      if (!video || !landmarker || video.readyState < 2) {
        rafRef.current = requestAnimationFrame(loop);
        return;
      }

      const now = performance.now();
      const dt = lastFrameTimeRef.current > 0
        ? now - lastFrameTimeRef.current
        : 16;
      lastFrameTimeRef.current = now;

      // Run detection
      // SPEC-DEFER: mediapipe types — detectForVideo returns NormalizedLandmarkList
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const results = landmarker.detectForVideo(video, now) as any;

      // Apply OneEuro filters to landmarks
      const filteredLandmarks: Landmark[][] = [];
      const handedness: string[] = [];

      if (results.landmarks && results.handedness) {
        const numHands = Math.min(results.landmarks.length, 2);
        for (let h = 0; h < numHands; h++) {
          const rawLm = results.landmarks[h] as Landmark[];
          // SPEC-DEFER: handedness array structure may vary by mediapipe version
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const side: string = (results.handedness[h] as any)?.[0]?.categoryName ?? 'Left';
          handedness.push(side);

          const filtered: Landmark[] = [];
          const filters = filtersRef.current[h];
          for (let lm = 0; lm < Math.min(rawLm.length, 21); lm++) {
            filtered.push({
              x: filters[lm][0].filter(rawLm[lm].x, now),
              y: filters[lm][1].filter(rawLm[lm].y, now),
              z: filters[lm][2].filter(rawLm[lm].z, now),
            });
          }
          filteredLandmarks.push(filtered);
        }
      }

      processGestureFrame({
        landmarks: filteredLandmarks,
        handedness,
        timestamp: now,
        dt,
      });

      // FPS counter
      fpsFramesRef.current++;
      if (now - fpsTimestampRef.current >= 1000) {
        setDetectionFps(fpsFramesRef.current);
        fpsFramesRef.current = 0;
        fpsTimestampRef.current = now;
      }

      rafRef.current = requestAnimationFrame(loop);
    },
    // No deps — reads from refs; stable across renders
    [],
  );

  const startTracking = useCallback(async () => {
    if (isActive) return;
    setError(null);
    stoppedRef.current = false;

    // Request camera
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480 },
      });
    } catch {
      setError('Camera permission denied — mouse-only mode');
      return;
    }

    streamRef.current = stream;

    // Create hidden video element
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.srcObject = stream;
    video.style.position = 'fixed';
    video.style.bottom = '0';
    video.style.left = '0';
    video.style.opacity = '0';
    video.style.pointerEvents = 'none';
    video.style.zIndex = '-1';
    document.body.appendChild(video);
    await video.play().catch(() => {
      /* autoplay may throw; stream continues */
    });
    videoRef.current = video;
    setVideoEl(video);

    // Init MediaPipe HandLandmarker
    try {
      const vision = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm',
      );
      const landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
          delegate: 'GPU',
        },
        numHands: 2,
        runningMode: 'VIDEO',
      });
      landmarkerRef.current = landmarker;
    } catch (err) {
      setError(`Failed to load hand tracking model: ${String(err)}`);
      stream.getTracks().forEach((t) => t.stop());
      document.body.removeChild(video);
      videoRef.current = null;
      setVideoEl(null);
      return;
    }

    fpsFramesRef.current = 0;
    fpsTimestampRef.current = performance.now();
    lastFrameTimeRef.current = 0;

    setIsActive(true);
    rafRef.current = requestAnimationFrame(detectionLoop);
  }, [isActive, detectionLoop]);

  const stopTracking = useCallback(() => {
    stoppedRef.current = true;

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    if (videoRef.current) {
      if (videoRef.current.parentNode) {
        document.body.removeChild(videoRef.current);
      }
      videoRef.current = null;
    }

    // SPEC-DEFER: mediapipe types — close() may not be typed
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (landmarkerRef.current && typeof (landmarkerRef.current as any).close === 'function') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (landmarkerRef.current as any).close();
    }
    landmarkerRef.current = null;

    setIsActive(false);
    setVideoEl(null);
    setDetectionFps(0);
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (isActive) stopTracking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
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
  };
}
