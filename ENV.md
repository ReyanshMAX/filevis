# ENV.md

Local dev environment, configuration, OS-level notes.

---

## Prerequisites

- **Node.js** ≥ 20 (LTS). Verify: `node -v`.
- **Rust** stable (≥ 1.76). Verify: `rustc --version`. Install via `rustup` if missing.
- **Tauri prerequisites** per OS (see https://tauri.app/start/prerequisites/):
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`).
  - **Windows**: MSVC build tools (Visual Studio Build Tools), WebView2 runtime (Win11 has it built-in).
  - **Linux** (development and checks only, no installer is built): `webkit2gtk-4.1`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`, `libssl-dev`.

---

## First-time setup

```bash
# Clone or initialize the repo, then:
npm install
cd src-tauri && cargo fetch && cd ..
npm run tauri dev    # first run takes 3-5 minutes to compile Rust deps
```

After the first run, incremental dev rebuilds are fast (<5s for Rust, instant for Vite HMR).

---

## Project init (Phase 0 only)

```bash
npm create tauri-app@latest atlas
# Choose: TypeScript, React, npm, Vite
cd atlas
npm install three @react-three/fiber @react-three/drei @react-three/postprocessing \
            d3-force-3d zustand @mediapipe/tasks-vision @tweenjs/tween.js \
            @fontsource/jetbrains-mono
npm install -D @types/three eslint prettier
```

Rust deps in `src-tauri/Cargo.toml`:

```toml
[dependencies]
tauri = { version = "2", features = [] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
walkdir = "2"
anyhow = "1"
thiserror = "1"
tokio = { version = "1", features = ["full"] }
async-trait = "0.1"
```

---

## Tauri configuration

`tauri.conf.json` key settings:

```jsonc
{
  "app": {
    "windows": [
      {
        "title": "Atlas",
        "width": 1400,
        "height": 900,
        "minWidth": 1000,
        "minHeight": 700,
        "fullscreen": false,
        "resizable": true,
        "transparent": false
      }
    ],
    "security": {
      "csp": "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost"
    }
  },
  "bundle": {
    "active": true,
    "targets": "nsis",
    "icon": ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.icns", "icons/icon.ico"]
  }
}
```

**CSP notes:**

- `'wasm-unsafe-eval'` required for MediaPipe WASM execution.
- No outside hosts. The MediaPipe model and WASM are bundled.

---

## Webcam permission

On macOS and Windows, Tauri's webview requests webcam permission through the OS. Tauri 2 with the WKWebView (macOS) / WebView2 (Windows) generally handles `getUserMedia` requests with a system prompt the first time the call is made.

**macOS extra step**: add to `tauri.conf.json` under `bundle.macOS.entitlements`:

```jsonc
{
  "com.apple.security.device.camera": true,
  "com.apple.security.device.microphone": false
}
```

And add usage description in `Info.plist` (Tauri generates this; check `src-tauri/Info.plist` or pass via config):

```xml
<key>NSCameraUsageDescription</key>
<string>Atlas uses your webcam to detect hand gestures for spatial navigation.</string>
```

If permission is denied, the app falls back to mouse-only mode. No webcam frames are ever stored or transmitted.

---

## Dev scripts

`package.json` scripts (set up in Phase 0):

```json
{
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "preview": "vite preview",
    "tauri": "tauri",
    "tauri:dev": "tauri dev",
    "tauri:build": "tauri build",
    "lint": "eslint src --ext .ts,.tsx",
    "typecheck": "tsc --noEmit",
    "fmt": "prettier --write 'src/**/*.{ts,tsx,css}'"
  }
}
```

Rust:

```bash
cd src-tauri
cargo check          # fast syntax + type check
cargo clippy -- -D warnings
cargo fmt
```

---

## Environment variables

None required (no external APIs). `ATLAS_ROOT` sets the folder that opens in place of the home folder.

Adapters that need creds in the future (e.g. Supabase, GitHub API for git adapter on remote repos) should load via `dotenv` on the Rust side, never embedded in the JS bundle.

When that day comes:

```toml
# src-tauri/Cargo.toml
dotenvy = "0.15"
```

```rust
// src-tauri/src/main.rs
fn main() {
    dotenvy::dotenv().ok();
    // ...
}
```

`.env` file at repo root, gitignored. Sample `.env.example` committed.

---

## Build outputs

```bash
npm run tauri build
```

Produces:

- **Windows**: an NSIS installer in `src-tauri/target/release/bundle/nsis`

Other systems need their bundle type added to `targets` in `tauri.conf.json`. Neither macOS nor Linux bundles have been tried.

---

## Gotchas

1. **MediaPipe model loading**: the model and WASM are bundled, so the CSP names no outside hosts. Keep it that way.
2. **Tauri command return types** must be `Result<T, String>` because non-string error types serialize awkwardly. Use `.map_err(|e| e.to_string())` at the boundary.
3. **Webcam in dev**: `npm run tauri dev` opens the Tauri window with webcam permission flow. `npm run dev` (Vite-only browser preview) won't have native permission handling and may behave differently; prefer `tauri dev` once Phase 7 starts.
4. **InstancedMesh size**: pre-allocate a generous buffer (e.g. 512) at Phase 3. Resizing requires teardown/recreate which causes a frame skip.
5. **Hot reload + r3f**: Vite HMR can leak GL contexts. If the scene starts behaving weirdly after many saves, hard-reload the window (Cmd+R / Ctrl+R).
