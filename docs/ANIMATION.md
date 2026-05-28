# ANIMATION.md

All animation choreography. Tween manager design. Phase locking.

---

## Tween manager

`src/animation/tween-manager.ts`. Wraps `@tweenjs/tween.js` with a small registry so we can cancel groups of tweens by tag (e.g. "cancel everything from the in-progress explode if the user fires back mid-transition").

```typescript
type TweenTag = 'explode' | 'collapse' | 'rotate' | 'zoom' | 'hover';

class TweenManager {
  private tweens = new Map<TweenTag, Set<TWEEN.Tween<any>>>();

  add(tag: TweenTag, tween: TWEEN.Tween<any>) {
    this.byTag(tag).add(tween);
    tween.onComplete(() => this.byTag(tag).delete(tween));
    tween.onStop(() => this.byTag(tag).delete(tween));
    tween.start();
  }

  cancel(tag: TweenTag) {
    for (const t of this.byTag(tag)) t.stop();
    this.byTag(tag).clear();
  }

  cancelAll() { for (const tag of this.tweens.keys()) this.cancel(tag); }

  update(time: number) { TWEEN.update(time); }
}
```

`useFrame` in a top-level scene component calls `tweenManager.update(performance.now())` once per frame.

---

## Phase lock

State has a `phase` flag: `'idle' | 'charging' | 'bursting' | 'settling' | 'collapsing'`.

While `phase !== 'idle'`, the command bus drops `select` and `back` commands. `rotate` and `zoom` are still accepted (we want the camera to be steerable during transitions if the user is mid-drag).

The animation system is the only writer to `phase`.

---

## Explode (drill into a node)

Triggered by `{type: 'select', nodeId}`. Total duration ~1.2s.

### Sequence

#### 1. Charge — 200ms — ease-out

- Set `phase = 'charging'`.
- Tween selected node's `instance.scale` from `1.0` → `1.15` (linear interp on `EasingCubic.Out`).
- Tween `instance.emissiveIntensity` from current → `3.0`.
- Spawn an inward-collapsing particle ring centered on the node (12 particles, lifespan 200ms, color `#4CDFE9`).
- Audio: charge sweep (see AUDIO.md).

#### 2. Burst — 400ms — ease-out with overshoot

- Set `phase = 'bursting'`.
- Invoke `list_children(selectedId)` in parallel (if not cached).
- For each child, spawn at the selected node's position. Assign initial velocity radially outward, magnitude `8 units/sec` with `±15%` jitter. Direction = unit vector from origin to a spherical Fibonacci point (so children spread evenly, not in random clusters).
- Stagger spawns by `10ms × index`. First child appears at t=200ms (start of burst), last child appears at t=200+10N ms.
- Each child tweens `instance.alpha` from `0` → `1` over 200ms upon spawn.
- Each child tweens `instance.emissiveIntensity` from `0` → `1.0` (default) over 200ms upon spawn.
- Camera orientation tweens to face the burst centroid (the average position of spawned children, computed at burst start). Slerp, 400ms, `EasingCubic.InOut`.
- Audio: burst transient.

#### 3. Settle — 600ms+ — natural sim decay

- Set `phase = 'settling'`.
- Stop assigning manual velocities. Hand over to d3-force-3d.
- Spherical-constraint force pulls children to radius 5.
- Inter-node repulsion + edge springs do the rest.
- Tween the **previous level**'s container (the parent's siblings) to fade-out: alpha `1` → `0` over 300ms, then unmount from InstancedMesh.
- Tween the **selected (now-previous) node** to "parent ring" pose:
  - Move to camera-forward `-2` units.
  - Scale to `0.6`.
  - Switch material to translucent ring shader (or just scale alpha down to `0.3`).
  - Selected node persists as a back-affordance visual.
- When kinetic energy < `0.01`, `phase = 'idle'`. End of explode.

### Mid-explode interrupt

If a `back` command arrives during `charging` or early `bursting`, cancel via `tweenManager.cancel('explode')`, snap state back to pre-select, set `phase = 'idle'`. If we're past `bursting` start, ignore the `back` until settle completes (children are already half-rendered, too messy to unwind).

---

## Collapse (go back one level)

Triggered by `{type: 'back'}`. Total duration ~1.0s.

### Sequence

#### 1. Pull-in — 400ms — ease-in

- Set `phase = 'collapsing'`.
- For each current-level node, tween position toward parent-ring position (camera-forward `-2`). `EasingCubic.In`.
- Tween `instance.alpha` from `1` → `0`, with the alpha tween starting at t=300ms (last 100ms of pull-in) so they're still visible while shrinking.
- Tween `instance.scale` from current → `0.0` over the full 400ms.

#### 2. Re-expand siblings — 600ms

- Pop the breadcrumb stack. Retrieve cached `nodes`, `edges`, `positions` from before the explode.
- Restore those nodes into the scene with `alpha = 0`, positions = cached positions.
- Tween `alpha` from `0` → `1` over 400ms.
- Restart the force simulation for 200ms (most positions are already settled from cache, just need a small re-relax).
- Restore camera orientation from cached value (slerp 400ms).
- The "parent ring" node from the previous level fades out as siblings fade in.
- Audio: descending sweep (mirror of charge).

When complete, `phase = 'idle'`.

---

## Rotate (continuous)

Driven by `{type: 'rotate', dx, dy}` commands streaming from input. Not a discrete tween — direct mapping with inertia.

### Model

- World rotation stored as a Quaternion `worldRotation` in state.
- Each `rotate` command adds an angular impulse:

  ```typescript
  const sensitivity = 0.005;          // tune
  const yaw = dx * sensitivity;
  const pitch = dy * sensitivity;
  angularVelocity.x += pitch;
  angularVelocity.y += yaw;
  ```

- Each frame:

  ```typescript
  worldRotation.multiply(quatFromEuler(angularVelocity));
  angularVelocity.multiplyScalar(0.88);     // damping
  if (angularVelocity.length() < 0.0001) angularVelocity.set(0,0,0);
  ```

- The scene's root group is bound to `worldRotation`; everything rotates with it. Camera stays at origin facing -Z.

### Clamping

- No pitch clamp (you can roll fully). If users get disoriented, add a `±60°` pitch clamp later.

---

## Zoom (continuous)

Driven by `{type: 'zoom', delta}`.

- Direct mapping to camera Z-position:

  ```typescript
  cameraZ = clamp(cameraZ + delta * 0.5, -12, -3);
  ```

- No inertia, no tween. Snappy is correct here. If it feels jerky in testing, low-pass it with a 100ms IIR filter.

---

## Hover

Driven by `{type: 'hover', nodeId | null}`.

- Tween emissive intensity of the hovered node from `1.0` → `2.0` over 80ms.
- Tween scale from `1.0` → `1.08` over 80ms.
- On hover-out, reverse both tweens over 120ms.
- Tag: `'hover'`. Multiple hover tweens can coexist (different nodes mid-transition). Don't `cancel('hover')` between hovers — let them play out.

---

## Spawn / despawn handling

The renderer holds a fixed-size InstancedMesh buffer (e.g. 512 instances). Nodes occupy slots. Spawn = assign a free slot, set initial matrix/color/alpha. Despawn = mark slot free, zero its matrix.

The animation system holds references to slot indices, not node objects, so a node tween writes directly to instance attribute arrays:

```typescript
new TWEEN.Tween({ alpha: 0 })
  .to({ alpha: 1 }, 200)
  .onUpdate(({ alpha }) => {
    instanceColorBuffer[slot * 4 + 3] = alpha;
    instanceColorBuffer.needsUpdate = true;
  });
```

---

## Animation event hooks

Each major phase emits events that other systems subscribe to:

```typescript
animation.on('explode:charge:start', (nodeId) => audio.play('charge'));
animation.on('explode:burst:start', (nodeId) => audio.play('burst'));
animation.on('explode:settle:complete', (nodeId) => /* nothing yet */);
animation.on('collapse:start', () => audio.play('collapse'));
```

Decouples audio from animation internals.

---

## Easing reference

| Phase | Easing | tween.js name |
|---|---|---|
| Charge scale | EaseOut Cubic | `TWEEN.Easing.Cubic.Out` |
| Burst spawn | EaseOut Cubic | `TWEEN.Easing.Cubic.Out` |
| Burst camera | EaseInOut Cubic | `TWEEN.Easing.Cubic.InOut` |
| Settle | n/a (sim) | — |
| Collapse pull-in | EaseIn Cubic | `TWEEN.Easing.Cubic.In` |
| Re-expand alpha | EaseOut Quart | `TWEEN.Easing.Quartic.Out` |
| Hover | EaseOut Quad | `TWEEN.Easing.Quadratic.Out` |
