/**
 * Gestures, checked against `npm run dev` with simulated hands: 21 points each, at 30 per
 * second, with jitter. The camera is replaced by an empty picture, so none is needed.
 * Run with a Playwright page: `await (<this function>)(page)`. Returns a report.
 * This cannot show whether the model sees real hands well. Only a camera can.
 */
// prettier-ignore
async (page) => {
  const out = [];
  const errors = [];
  const check = (name, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` got ${JSON.stringify(got)}`}`);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/^(INFO|I\d|W\d)/.test(m.text()) && errors.push(m.text().slice(0, 200)));
  const wait = (ms) => page.waitForTimeout(ms);

  // The first request for the worker makes Vite bundle its library and reload the page. Let that pass.
  await page.evaluate(() => { localStorage.removeItem('atlas:hand-calibration'); return fetch('/src/input/hands/worker.ts?worker_file&type=module'); });
  await wait(4000); await page.reload();
  const prepare = async (page) => {
  await page.waitForFunction(() => window.__atlas?.store.getState().phase === 'idle' && window.__atlas.store.getState().currentRoot);
  await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
    const g = canvas.getContext('2d'); let n = 0;
    setInterval(() => { if (window.__cameraStill) return; g.fillStyle = `rgb(${n++ % 9},9,9)`; g.fillRect(0, 0, 640, 480); }, 33);
    /** Without a GPU the model takes most of the machine to look at an empty picture, and the page can't keep up with the simulated hands. A still camera sends nothing to look at. */
    window.__restCamera = async () => { await new Promise((r) => setTimeout(r, 2500)); window.__cameraStill = hands.useHands.getState().rate < 15; await new Promise((r) => setTimeout(r, 1000)); return window.__cameraStill; };
    navigator.mediaDevices.getUserMedia = async () => (window.__stream = canvas.captureStream(30));

    const { hands, store, spotOf, rig } = window.__atlas;
    const noise = (a) => a * (Math.random() + Math.random() + Math.random() - 1.5);
    /** A hand in metres, palm to the camera. `curl` closes the four fingers, `pinch` brings the thumb to the index finger. */
    const shape = (curl, pinch, point) => {
      const p = [[0, 0, 0], [0.03, -0.03, 0], [0.045, -0.055, 0], [0.05, -0.075, 0], pinch ? [0.045, -0.13, 0] : [0.07, -0.1, 0]];
      [0.028, 0.008, -0.012, -0.032].forEach((x, i) => {
        const up = 1 - (pinch && i === 0 ? 0.4 : point ? Math.sign(i) : curl);
        for (const s of [0, 0.35, 0.7, 1]) p.push([x, -0.09 - 0.078 * s * up + (1 - up) * 0.03 * s, (1 - up) * -0.03 * Math.sin(3 * s)]);
      });
      return p;
    };
    const sample = ({ x, y, curl = 0, pinch = false, point = false, size = 2.2 }) => {
      const world = shape(curl, pinch, point); const cy = JSON.parse(localStorage.getItem('atlas:hand-calibration') ?? '{"centreY":0.6}').centreY;
      const palm = [0, 5, 9, 13, 17].map((i) => world[i]); const mx = palm.reduce((a, p) => a + p[0], 0) / 5; const my = palm.reduce((a, p) => a + p[1], 0) / 5;
      const px = 2 / 3 + (x - innerWidth / 2) / (1.7 * innerHeight); const py = cy + (y / innerHeight - 0.5) / 1.7;
      const pt = ([a, b, c], j) => ({ x: a + noise(j), y: b + noise(j), z: c + noise(j) });
      return {
        confidence: 0.97, world: world.map((p) => pt(p, 0.0015)),
        landmarks: world.map(([a, b, c]) => pt([1 - (px + (a - mx) * size) / (4 / 3), py + (b - my) * size, c], 0.0015)),
      };
    };
    window.__play = async (ms, at) => {
      const start = performance.now();
      for (let t = 0; t < ms; t = performance.now() - start) {
        hands.onHands(at(Math.min(1, t / ms)).map(sample), performance.now());
        await new Promise((r) => setTimeout(r, 33));
      }
      hands.onHands(at(1).map(sample), performance.now());
    };
    window.__px = (label) => {
      const s = store.getState(); const n = [s.currentRoot, ...s.currentNodes].find((n) => n.label === label);
      const { x, y } = spotOf(n); return { x, y };
    };
    window.__front = async (label) => { rig.flyToNode(store.getState().currentNodes.find((n) => n.label === label).id, 200); await new Promise((r) => setTimeout(r, 400)); };
  });
  };
  await prepare(page);
  const st = () => page.evaluate(() => { const { store, rig, hands } = window.__atlas; const s = store.getState(); return { root: s.currentRoot.label, detail: s.detailNode?.label ?? null, hovered: s.hoveredId, phase: s.phase, label: hands.view.label, count: hands.view.hands.length, dist: rig.cameraRig.targetDistance, speed: Math.hypot(rig.cameraRig.velocity.x, rig.cameraRig.velocity.y), held: rig.cameraRig.held, status: hands.useHands.getState(), cursor: hands.view.hands.map((h) => [h.x, h.y]) }; });

  await page.getByRole('button', { name: 'Hands', exact: true }).click();
  const t0 = Date.now(); await page.waitForFunction(() => window.__atlas.hands.useHands.getState().status !== 'starting', null, { timeout: 25000 });
  let s = await st(); check('starts, and asks to calibrate the first time', s.status.status === 'on' && s.status.calibrating === 'open', s.status); out.push(`started in ${Date.now() - t0} ms`);
  if (await page.evaluate(() => __restCamera())) out.push('the model is slow here (no GPU), so the camera stands still after the start');
  await page.evaluate(() => __play(1900, () => [{ x: 700, y: 430 }])); s = await st(); check('open hand is accepted', s.status.calibrating === 'fist', s.status);
  await page.screenshot({ path: '.playwright-mcp/hands-calibrate.png' });
  await page.evaluate(() => __play(1900, () => [{ x: 700, y: 430, curl: 1 }])); s = await st(); check('fist is accepted and calibration ends', s.status.calibrating === null, s.status);
  out.push('calibration ' + (await page.evaluate(() => localStorage.getItem('atlas:hand-calibration')))); await wait(900);

  await page.evaluate(() => __play(700, () => [{ x: 700, y: 430, curl: 1 }])); s = await st(); check('a hand that arrives as a fist holds nothing', !s.held && s.count === 1, s); await wait(600);
  const steady = await page.evaluate(async () => { const xs = []; const ys = []; let on = true; (function f() { const h = __atlas.hands.view.hands[0]; if (h) { xs.push(h.x); ys.push(h.y); } if (on) requestAnimationFrame(f); })(); await __play(2000, () => [{ x: 420, y: 300 }]); on = false; const spread = (v) => { const w = v.slice(40); return Math.max(...w) - Math.min(...w); }; return { x: +spread(xs).toFixed(1), y: +spread(ys).toFixed(1), at: [xs.at(-1), ys.at(-1)] }; });
  check('a still hand gives a still cursor (within 8 px)', steady.x < 8 && steady.y < 8, steady); check('the cursor is where the hand is', Math.hypot(steady.at[0] - 420, steady.at[1] - 300) < 8, steady); out.push(`wobble ${steady.x} by ${steady.y} px`);
  s = await st(); check('an open hand selects nothing', s.root === 'atlas-sample' && !s.detail, s);
  await page.evaluate(() => __play(500, () => [{ x: 420, y: 300, pinch: true }])); s = await st(); check('thumb to index finger is not a grab', !s.held, s.label);
  await page.evaluate(() => __play(500, () => [{ x: 420, y: 300, point: true }])); s = await st(); check('pointing is not a grab', !s.held, s.label);

  const drag = await page.evaluate(async () => {
    await __front('helios.yaml'); await __play(300, () => [{ x: 500, y: 430 }]); const a = __px('helios.yaml');
    await __play(200, () => [{ x: 500, y: 430, curl: 1 }]); await __play(500, (t) => [{ x: 500 + 260 * t, y: 430, curl: 1 }]); const mid = __px('helios.yaml'); const label = __atlas.hands.view.label;
    await __play(150, (t) => [{ x: 760 + 80 * t, y: 430, curl: 1 - t }]); await __play(70, () => [{ x: 850, y: 430 }]); const v = Math.abs(__atlas.rig.cameraRig.velocity.y); const q = __atlas.rig.cameraRig.orientation.clone(); await __play(400, () => [{ x: 850, y: 430 }]);
    return { right: mid.x - a.x, label, v, coast: q.angleTo(__atlas.rig.cameraRig.orientation) };
  });
  check('closing and dragging right turns the front to the right', drag.right > 100 && drag.label === 'Turning', drag); check('letting go keeps momentum', drag.v > 0.3 && drag.coast > 0.05, drag);
  s = await st(); check('a drag selects nothing', s.root === 'atlas-sample' && !s.detail, s);
  const stop = () => page.evaluate(() => { __atlas.commandBus.emit({ type: 'grab' }); __atlas.commandBus.emit({ type: 'release' }); }); await stop();

  /** Aim `off` pixels beside a node, close while the hand slips by `slip` pixels, and open again. */
  const tap = (label, { off = 0, slip = 0, hold = 150 } = {}) => page.evaluate(async ({ label, off, slip, hold }) => {
    await __front(label); const p = __px(label); const x = p.x + off;
    await __play(400, () => [{ x, y: p.y }]); const over = __atlas.store.getState().hoveredId;
    await __play(150, (t) => [{ x: x + slip * t, y: p.y + slip * t, curl: t }]); await __play(hold, () => [{ x: x + slip, y: p.y + slip, curl: 1 }]); const label2 = __atlas.hands.view.label;
    await __play(120, (t) => [{ x: x + slip, y: p.y + slip, curl: 1 - t }]); await __play(150, () => [{ x: x + slip, y: p.y + slip }]); return { over, label: label2 };
  }, { label, off, slip, hold });
  await page.evaluate(async () => { await __front('tools'); const p = __px('tools'); await __play(400, () => [p]); let n = 0; const t = performance.now(); while (performance.now() - t < 500) { __atlas.hands.onHands([], performance.now()); await __play(1, () => [{ ...p, curl: n++ === 4 ? 1 : 0 }]); } });
  s = await st(); check('one wrong detection selects nothing', s.root === 'atlas-sample' && !s.held, s);
  const over = await tap('tools'); check('the hand hovers the node under it', over.over === 'atlas-sample/tools', over); check('the panel says what letting go does', over.label === 'Let go to open tools', over.label);
  await wait(1500); s = await st(); check('closing and opening the hand opens a folder', s.root === 'tools', s);
  await tap('flash.py', { slip: 28 }); s = await st(); check('a hand that slips while closing still takes its target', s.detail === 'flash.py', s);

  const pair = (from, to, cx = 700, cy = 430) => page.evaluate(async ({ from, to, cx, cy }) => {
    const both = (d, curl) => [{ x: cx - d / 2, y: cy, curl }, { x: cx + d / 2, y: cy, curl }];
    await __play(300, () => both(from, 0)); await __play(250, () => both(from, 1)); await __play(700, (t) => both(from + (to - from) * t, 1)); await __play(300, () => both(to, 0));
  }, { from, to, cx, cy });
  await pair(800, 260); await wait(600); s = await st(); check('both fists together closes the details', s.detail === null && s.root === 'tools', s);
  await pair(800, 260); await wait(1600); s = await st(); check('and then goes up a level', s.root === 'atlas-sample', s);

  // A lot of neighbours: every top-level file, aimed at from just off its edge.
  const names = ['helios.yaml', 'README.md']; for (const name of names) { await tap(name, { off: 14, slip: 12 }); s = await st(); check(`closing beside ${name} shows it`, s.detail === name, s); }
  await page.evaluate(() => { __atlas.store.getState().setDetail(null); __atlas.store.getState().setSelected(null); });
  const flips = await page.evaluate(async () => {
    const all = __atlas.store.getState().currentNodes.map((n) => ({ id: n.id, ...__px(n.label) })); let best = null;
    for (const a of all) for (const b of all) if (a !== b) { const d = Math.hypot(a.x - b.x, a.y - b.y); if (d > 60 && (!best || d < best.d)) best = { d, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
    let n = 0; let last; const off = setInterval(() => { const h = __atlas.store.getState().hoveredId; if (last !== undefined && h !== last) n++; last = h; }, 8); await __play(300, () => [best]); n = 0; await __play(1500, () => [best]); clearInterval(off); return n;
  }); check('between two nodes the choice does not flicker', flips <= 1, flips);

  await page.evaluate(async () => { __atlas.commandBus.emit({ type: 'grab' }); __atlas.rig.cameraRig.velocity.y = 3; __atlas.rig.cameraRig.held = false; await __play(150, () => [{ x: 700, y: 300 }]); await __play(200, () => [{ x: 700, y: 300, curl: 1 }]); });
  const stopped = await st(); await page.evaluate(() => __play(250, () => [{ x: 700, y: 300 }])); s = await st(); check('closing on a spinning scene only stops it', stopped.held && stopped.speed === 0 && s.root === 'atlas-sample' && !s.detail, [stopped.speed, s.root, s.detail]);

  await page.evaluate(async () => { await __play(200, () => [{ x: 700, y: 430 }]); await __play(200, () => [{ x: 700, y: 430, curl: 1 }]); await __play(200, (t) => [{ x: 700 + 150 * t, y: 430, curl: 1 }]); await new Promise((r) => setTimeout(r, 400)); });
  s = await st(); check('a drag survives 0.4 s without the hand', s.held && s.label === 'Turning', s); await wait(500);
  s = await st(); check('a hand that disappears lets go', !s.held && s.count === 0 && s.label === 'No hands', s); check('and clears its hover', s.hovered === null, s.hovered);

  const at = await page.evaluate(async () => { await __front('firmware'); return __px('firmware'); }); const before = (await st()).dist;
  const shot = pair(240, 900, at.x, at.y); await wait(1020); await page.screenshot({ path: '.playwright-mcp/hands-spread.png' }); await shot; await wait(1600);
  s = await st(); check('spreading both fists opens the folder between them', s.root === 'firmware', s); check('the zoom goes back afterwards', Math.abs(s.dist - before) < 0.01, [before, s.dist]);
  const up = () => page.evaluate(async () => { const { x, y } = __px(__atlas.store.getState().currentRoot.label); await __play(350, () => [{ x, y }]); await __play(300, () => [{ x, y, curl: 1 }]); await __play(250, () => [{ x, y }]); });
  await up(); await wait(1600); s = await st(); check('closing on the centre goes up', s.root === 'atlas-sample', s);

  const held = page.evaluate(async () => { await __front('helios.yaml'); const p = __px('helios.yaml'); await __play(400, () => [p]); await __play(900, () => [{ ...p, curl: 1 }]); await __play(400, (t) => [{ x: p.x + 200 * t, y: p.y, curl: 1 }]); await __play(200, () => [{ x: p.x + 200, y: p.y }]); });
  await wait(1500); await page.screenshot({ path: '.playwright-mcp/hands-hold.png' }); await held; s = await st(); check('moving away from a held node cancels', !s.detail && s.root === 'atlas-sample', s);

  // A window over the scene. It opens in the middle of a gesture.
  const help = () => page.evaluate(async () => (await import('/src/state/shell.ts')).showHelp(!document.querySelector('.help[open]')));
  const settle = () => page.evaluate(() => __play(300, () => [{ x: 700, y: 330 }])); const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
  const pose = () => page.evaluate(() => [...__atlas.rig.cameraRig.orientation.toArray(), __atlas.rig.cameraRig.targetDistance]);
  await stop(); const spot = await page.evaluate(async () => { await __front('tools'); return __px('tools'); });
  const fist = (p, ms) => page.evaluate(({ p, ms }) => __play(ms, () => [{ ...p, curl: 1 }]), { p, ms }); const flat = (p, ms) => page.evaluate(({ p, ms }) => __play(ms, () => [p]), { p, ms });
  await flat(spot, 400); await fist(spot, 250); s = await st(); const pressed = s.label; await help(); await fist(spot, 150); s = await st(); check('a window that opens over a held item lets go of it', pressed === 'Let go to open tools' && !s.held && s.hovered === null && /^Close the window/.test(s.label), [pressed, s]);
  await flat(spot, 250); await fist(spot, 250); await flat(spot, 250); await wait(400); s = await st(); check('and hands select nothing behind it', s.root === 'atlas-sample' && s.phase === 'idle' && s.hovered === null, s); await page.screenshot({ path: '.playwright-mcp/hands-help.png' });
  let p0 = await pose(); await page.evaluate(async () => { await __play(200, () => [{ x: 500, y: 330, curl: 1 }]); await __play(400, (t) => [{ x: 500 + 300 * t, y: 330, curl: 1 }]); await __play(200, () => [{ x: 800, y: 330 }]); await __play(200, () => [{ x: 420, y: 330 }, { x: 980, y: 330 }]); await __play(200, () => [{ x: 420, y: 330, curl: 1 }, { x: 980, y: 330, curl: 1 }]); await __play(500, (t) => [{ x: 420 + 200 * t, y: 330, curl: 1 }, { x: 980 - 200 * t, y: 330, curl: 1 }]); });
  s = await st(); check('nor turn, zoom or go up', same(p0, await pose()) && s.root === 'atlas-sample' && s.phase === 'idle', [p0, await pose(), s]);
  await wait(900); await flat(spot, 200); await fist(spot, 250); await help(); await fist(spot, 250); await flat(spot, 60); s = await st(); check('a fist from before it closed does nothing after', s.root === 'atlas-sample' && s.phase === 'idle', s);
  await settle(); const turning = page.evaluate(() => __play(900, (t) => [{ x: 500 + 500 * t, y: 330, curl: t < 0.2 ? 0 : 1 }])); await wait(600); const during = await st(); await help(); await wait(100); p0 = await pose(); await turning; s = await st();
  check('a turn stops at once when a window opens', during.label === 'Turning' && !s.held && s.speed === 0 && same(p0, await pose()), [during.label, s.speed, p0, await pose()]); await settle(); await help();
  await settle(); await page.evaluate(() => __play(250, () => [{ x: 300, y: 330 }, { x: 1100, y: 330 }])); const zoom0 = (await st()).dist; await page.evaluate(() => __play(250, () => [{ x: 300, y: 330, curl: 1 }, { x: 1100, y: 330, curl: 1 }])); await page.evaluate(() => __play(250, (t) => [{ x: 300 + 160 * t, y: 330, curl: 1 }, { x: 1100 - 160 * t, y: 330, curl: 1 }])); const zoomed = (await st()).dist; await help(); await wait(100); s = await st();
  check('two hands on the way to going up give the zoom back', Math.abs(zoomed - zoom0) > 0.05 && Math.abs(s.dist - zoom0) < 0.01 && s.root === 'atlas-sample', [zoom0, zoomed, s]); await wait(800); await help();
  await tap('tools'); await wait(1500); s = await st(); check('hands work again once it is closed', s.root === 'tools', s); await up(); await wait(1600); s = await st(); check('and the centre still goes up', s.root === 'atlas-sample', s);

  const fps = await page.evaluate(async () => { let n = 0; let on = true; const t = performance.now(); (function f() { n++; if (on) requestAnimationFrame(f); })(); await __play(300, () => [{ x: 700, y: 430 }]); await __play(3000, (k) => [{ x: 700 + 200 * Math.sin(k * 12), y: 430, curl: 1 }]); on = false; return +((n * 1000) / (performance.now() - t)).toFixed(1); });
  out.push(`fps while turning by hand: ${fps}, detections per second: ${(await st()).status.rate}`); check('the scene stays above 50 fps', fps > 50, fps);
  await page.keyboard.press('h'); await wait(300); s = await st(); check('H turns hands and the camera off', s.status.status === 'off' && (await page.evaluate(() => window.__stream.getTracks().every((t) => t.readyState === 'ended'))) && (await page.locator('.hands').count()) === 0, s.status);
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotAllowedError'); }; }); await page.keyboard.press('h'); await wait(300);
  check('a refused camera is explained', /may not use the camera/.test(await page.locator('.hands-message').innerText()));
  // The desktop app, with a pretend backend: a browser has no apps to open files in.
  const desk = await page.context().newPage(); desk.on('pageerror', (e) => errors.push(e.message)); desk.on('console', (m) => m.type() === 'error' && !/^(INFO|I\d|W\d)/.test(m.text()) && errors.push(m.text().slice(0, 200)));
  await desk.setViewportSize(page.viewportSize()); await desk.addInitScript(() => {
    window.isTauri = true; window.__opened = []; let n = 1;
    // Without a folder from an earlier run, the app would ask for one.
    localStorage.setItem('atlas:last-source', JSON.stringify({ type: 'filesystem', path: 'C:\\p' }));
    const node = (id, node_type, metadata) => ({ id, parent_id: id === 'C:\\p' ? null : 'C:\\p', node_type, label: id.split('\\').pop(), metadata });
    const nodes = ['a.ts', 'b.ts', 'c.md', 'd.md', 'e.json', 'f.css', 'g.txt', 'h.ts'].map((f) => node(`C:\\p\\${f}`, 'file', { size: 900, modified: 1790000000 })).concat(node('C:\\p\\lib', 'folder', { child_count: 2, modified: 1790000000 }));
    const invoke = async (cmd, a) => { if (cmd === 'open_source') return { source: 1, root: node('C:\\p', 'folder', {}), children: { nodes, total: nodes.length } }; if (cmd === 'adapter_list_children') return a.parentId === 'C:\\p' ? { nodes, total: nodes.length } : { nodes: [], total: 0 }; if (cmd === 'adapter_preview') return { kind: 'text', text: 'line\n'.repeat(60), truncated: false }; if (cmd === 'open_in_app') { window.__opened.push(a.id); window.__openedAt = performance.now(); } return cmd === 'watch_start' ? 1 : undefined; };
    window.__TAURI_INTERNALS__ = { invoke, transformCallback: () => n++, unregisterCallback: () => {} };
  });
  await desk.goto(page.url()); await prepare(desk); await desk.keyboard.press('h'); await desk.waitForFunction(() => window.__atlas.hands.useHands.getState().status === 'on', null, { timeout: 25000 }); await desk.evaluate(() => __restCamera());
  const grab = (spot, { hold = 200, gap = 0, times = 1 } = {}) => desk.evaluate(async ({ spot, hold, gap, times }) => {
    if (typeof spot === 'string') await __front(spot); const box = document.querySelector('.detail')?.getBoundingClientRect();
    const p = typeof spot === 'string' ? __px(spot) : { x: box.left + box.width * spot[0], y: box.top + box.height * spot[1] };
    await __play(350, () => [p]); const aim = __atlas.hands.view.label; let label;
    for (let i = 0; i < times; i++) { await __play(120, (t) => [{ ...p, curl: t }]); await __play(hold, () => [{ ...p, curl: 1 }]); label = __atlas.hands.view.label; await __play(120, (t) => [{ ...p, curl: 1 - t }]); await __play(gap, () => [p]); }
    await __play(120, () => [p]); return { aim, label, lit: !!document.querySelector('.actions .aimed') };
  }, { spot, hold, gap, times });
  const opened = () => desk.evaluate(() => window.__opened.splice(0).map((id) => id.split('\\').pop()).join()); const shown = () => desk.evaluate(() => __atlas.store.getState().detailNode?.label ?? null);
  let g = await grab('a.ts'); check('desktop: closing on a file shows it and opens no app', (await shown()) === 'a.ts' && (await opened()) === '' && g.label === 'Let go to show a.ts', g);
  g = await grab('a.ts'); check('closing on it again opens it in its app', (await opened()) === 'a.ts' && g.label === 'Let go to open a.ts in its app', g); check('and Atlas says so', /Opening a\.ts in its app/.test(await desk.locator('.status').innerText()), await desk.locator('.status').innerText());
// Atlas holds this back for 2.5 s after opening. A slow machine may close the pretend hand later than that, when opening again is right, so only a hand that closed in time counts.
  let third = null; for (let i = 0; i < 4 && !third?.inTime; i++) {
    if (i > 0) { await desk.waitForTimeout(2700); await grab('a.ts'); }
    await opened(); third = await desk.evaluate(async () => { const p = __px('a.ts'); await __play(250, () => [p]); await __play(120, (t) => [{ ...p, curl: t }]); await __play(200, () => [{ ...p, curl: 1 }]); const label = __atlas.hands.view.label; const after = Math.round(performance.now() - window.__openedAt); await __play(240, (t) => [{ ...p, curl: 1 - t }]); return { label, after, inTime: after < 2500 && label === 'Let go to open a.ts in its app', opened: window.__opened.splice(0) }; });
  }
  check('a third time right after does not open it twice', third.inTime && third.opened.length === 0, third); await desk.waitForTimeout(2600);
  g = await grab([0.5, 0.6]); await desk.screenshot({ path: '.playwright-mcp/hands-open.png' }); check('closing on the panel opens the file too', (await opened()) === 'a.ts' && g.lit && g.aim === 'Close your hand to open a.ts in its app', g);
  await grab('b.ts'); check('closing on another file shows that one', (await shown()) === 'b.ts' && (await opened()) === '');
  await desk.evaluate(async () => { const b = document.querySelector('.detail').getBoundingClientRect(); const p = { x: b.left + 200, y: b.top + 100 }; await __play(300, () => [p]); await __play(200, () => [{ ...p, curl: 1 }]); await __play(300, (t) => [{ x: p.x - 250 * t, y: p.y, curl: 1 }]); await __play(200, () => [{ x: p.x - 250, y: p.y }]); }); check('dragging off the panel opens nothing', (await opened()) === '');
  let twice; await desk.keyboard.press('Escape'); await grab('c.md', { times: 2, gap: 130 }); check('closing twice in a row shows a file, then opens it', (await shown()) === 'c.md' && (twice = await opened()) === 'c.md', [await shown(), twice]);
  await desk.close();
  check('no console errors', errors.length === 0, errors);
  return out.join('\n');
}
