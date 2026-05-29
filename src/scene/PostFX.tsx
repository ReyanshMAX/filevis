import { EffectComposer, Bloom, ChromaticAberration, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';

const CHROMATIC_OFFSET = new THREE.Vector2(0.0008, 0.0008);

export function PostFX() {
  return (
    <EffectComposer>
      <Bloom
        luminanceThreshold={0.4}
        luminanceSmoothing={0.025}
        intensity={0.8}
        mipmapBlur
        radius={0.6}
      />
      <ChromaticAberration offset={CHROMATIC_OFFSET} />
      <Vignette eskil={false} offset={0.5} darkness={0.6} />
    </EffectComposer>
  );
}
