# RENDERING.md

The 3D scene, layout engine, visual design, and post-FX pipeline.

---

## Spatial model

### Camera

- **Position:** fixed at world origin `(0, 0, 0)`.
- **Does not translate during normal browsing.** Movement-feel comes from rotating the world around the camera, not moving the camera through the world. This eliminates motion-sickness risk on a fixed screen and keeps the "inside the structure" metaphor coherent.
- **Rotation:** driven by drag input (mouse or open-palm hand drag). Camera orientation is stored as a Quaternion in state.
- **Dolly:** the camera *does* translate on its forward (-Z) axis for zoom. Clamped `[-3, -12]` units from origin. Default `-5`.
- **FOV:** `95°`. Wider than default (50°) to sell the "inside" feel. Above 110° distortion at the edges becomes ugly.
- **Near/far:** `0.1` / `100`.

### Layout

- Nodes target the surface of a sphere of radius **5** units centered on the camera.
- Force-directed simulation with custom **spherical constraint force**:

  ```typescript
  function sphereConstraintForce(targetRadius: number, strength: number) {
    return (alpha: number) => {
      for (const node of nodes) {
        const r = Math.hypot(node.x, node.y, node.z);
        if (r === 0) continue;
        const correction = (targetRadius - r) * strength * alpha;
        node.vx += (node.x / r) * correction;
        node.vy += (node.y / r) * correction;
        node.vz += (node.z / r) * correction;
      }
    };
  }
  ```

- **Forces in play** (d3-force-3d):
  - `forceManyBody()` with strength `-30` (repulsion, 1/r² falloff)
  - `forceLink()` over `Contains` edges, distance `1.5`, strength `0.5`
  - `sphereConstraintForce(5, 0.3)` (custom, above)
  - `forceCollide(0.4)` (prevents geometry overlap)
- **Damping:** `velocityDecay = 0.4` (d3 default is too low for our sphere constraint).
- **Termination:** simulation runs until total kinetic energy < `0.0005`, then idles. Resumes on data change.
- **Initial positions:** new nodes spawn at the parent's last position with a small random offset (`±0.3`), then settle outward. See ANIMATION.md.

### Background

Radial gradient implemented as a fullscreen quad with a shader, behind the scene:

- Center color: `#050810`
- Edge color: `#000204`
- Gradient stops at radius `0.7` (in NDC).

---

## Node count caps

- Typical level: 5–50 nodes.
- Hard render cap: **200 nodes**. If a level has more children, the adapter (or a TS wrapper around it) sorts by metadata-driven priority (most-recently-modified for filesystem) and yields a `truncated: true` flag. UI shows "+N more" as a single placeholder node.

---

## Color palette

| Use | Hex | Notes |
|---|---|---|
| Background center | `#050810` | |
| Background edge | `#000204` | |
| Node primary (file) | `#4CDFE9` | cyan |
| Node secondary (folder) | `#2196F3` | bright blue |
| Node hover | `#FFF5E1` | warm white |
| Node selected | `#FFE066` | amber |
| Node truncation placeholder | `#7C8B95` | gray |
| Edge | `#1A5F6F` | dark teal |
| Edge particle | `#4CDFE9` | cyan |
| Text label | `#C5EBF0` | pale cyan |
| Parent ring (back affordance) | `#2196F3` @ 0.3 alpha | |

---

## Geometry per node type

| NodeType | Geometry | Param | Inst attr scale |
|---|---|---|---|
| Folder, Project | IcosahedronGeometry | detail 1 | 0.3 |
| File | BoxGeometry | size 1 | 0.4 |
| File (code, future) | TetrahedronGeometry | detail 0 | 0.5 |
| Task | OctahedronGeometry | detail 0 | 0.4 |
| Identifier (deep) | SphereGeometry | wseg 8, hseg 8 | 0.15 |
| Commit | DodecahedronGeometry | detail 0 | 0.3 |

One `InstancedMesh` per geometry type. Per-instance attributes: position (mat4), color, emissive intensity, alpha.

### Geometry registry

`src/scene/geometry-registry.ts` exports a `Map<NodeType, BufferGeometry>`. The `Nodes.tsx` component groups nodes by type and assigns each group to its instanced mesh.

---

## Materials

Single material per geometry type:

```typescript
new THREE.MeshStandardMaterial({
  color: nodeColor,             // overridden by instance attribute
  emissive: nodeColor,
  emissiveIntensity: 0.6,       // baseline, modulated per-instance
  metalness: 0.1,
  roughness: 0.4,
  transparent: true,
  opacity: 0.85,
});
```

### Emissive intensity by state

| State | Multiplier |
|---|---|
| Idle | 1.0 |
| Hovered | 2.0 |
| Selected | 3.0 |
| Animating (charge phase) | tween 1.0 → 1.5 |
| Animating (burst spawn) | tween 0.0 → 1.0 over 200ms |

### Lighting

Minimal:
- `ambientLight` intensity `0.15`
- `pointLight` at `(0, 0, 0)` intensity `0.5`, color `#4CDFE9` — emits from the camera position outward to give nodes a frontlit cyan rim
- No shadows (cost and dark scene doesn't need them)

The look is carried mostly by emissive + bloom, not by lighting.

---

## Edges

Initial v1: simple `THREE.LineSegments` with `LineBasicMaterial`, color `#1A5F6F`, opacity `0.6`, transparent, additive blending disabled (looks muddier with it on).

**Edge-particle pass (Phase 6 polish):**

Each edge gets 1–3 particles flowing source → target. Implemented as a `Points` mesh sharing edge endpoints; each particle's position along its edge advances on `useFrame`, wraps at 1.0, with small random phase offsets per edge to avoid synchronization.

```glsl
// vertex shader: position = mix(sourcePos, targetPos, fract(time * speed + phase));
```

Color `#4CDFE9`, alpha tied to camera distance.

---

## Post-FX pipeline

Order matters. Configured via `@react-three/postprocessing`:

1. **UnrealBloomPass**
   - threshold `0.4`
   - strength `0.8`
   - radius `0.6`
2. **Depth fog** (built-in `THREE.Fog`, not a pass)
   - color `#050810`
   - near `4`, far `14`
3. **ChromaticAberration**
   - offset `(0.0008, 0.0008)`
4. **Vignette**
   - eskil `false`, offset `0.5`, darkness `0.6`

Phase 1 (empty scene): skip post-FX entirely.
Phase 6 (polish): wire all four passes.

---

## Typography

Labels via `drei`'s `<Html>` overlay component, attached to node positions:

- Font: **JetBrains Mono** (primary) or **IBM Plex Mono** (fallback). Loaded via `@fontsource/jetbrains-mono`.
- Weight: 400
- Size: `11px`
- Letter spacing: `0.05em`
- Color: `#C5EBF0`
- Background: none (transparent text on glow)
- Subtle text-shadow: `0 0 4px rgba(76, 223, 233, 0.4)` to keep them readable over bloomed nodes.

### Label visibility rules

| Node state | Label visible? |
|---|---|
| Selected | Always |
| Hovered | Always |
| Within central 30° cone of camera + nodeCount<20 | Yes |
| Otherwise | No (unless "show all labels" toggle is on) |

Labels fade with distance: alpha = `clamp(1.0 - (dist - 4) / 6, 0.2, 1.0)`.

---

## Truncation placeholder

When a level has >200 children, after sorting and slicing:

- Render one extra "truncation" node at a random angular position.
- Geometry: same as Folder but color `#7C8B95`.
- Label: `+N more` where N = total - 200.
- Selecting it triggers a future "show more" flow (deferred); v1 just logs.

---

## Performance notes

- **One InstancedMesh per geometry type** is mandatory. Do not create per-node meshes.
- **Instance buffer updates** batched per frame, single `needsUpdate = true` flush.
- **Force sim work-budget**: cap at 16ms per frame. If not converged, skip the rest until next frame.
- **Frustum culling**: leave default-enabled. With camera at origin and nodes on a sphere around it, culling is minimal benefit but doesn't hurt.
- **Texture atlas for labels**: deferred. `<Html>` overlays scale fine for <50 visible labels at once.
