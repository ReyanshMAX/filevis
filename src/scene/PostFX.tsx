import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing';

/** multisampling defaults to 8, which integrated GPUs cannot afford at full resolution. */
export function PostFX() {
  return (
    <EffectComposer multisampling={0}>
      <Bloom
        luminanceThreshold={0.35}
        luminanceSmoothing={0.2}
        intensity={0.9}
        mipmapBlur
        radius={0.6}
      />
      <Vignette eskil={false} offset={0.4} darkness={0.6} />
    </EffectComposer>
  );
}
