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

  await page.evaluate(() => localStorage.removeItem('atlas:hand-calibration'));
  await page.reload();
  await page.waitForFunction(() => window.__atlas?.store.getState().phase === 'idle' && window.__atlas.store.getState().currentRoot);
  await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
    const g = canvas.getContext('2d'); let n = 0;
    setInterval(() => { g.fillStyle = `rgb(${n++ % 9},9,9)`; g.fillRect(0, 0, 640, 480); }, 33);
    navigator.mediaDevices.getUserMedia = async () => (window.__stream = canvas.captureStream(30));

    const { hands, store, positionsMap, rig } = window.__atlas;
    const noise = (a) => a * (Math.random() + Math.random() + Math.random() - 1.5);
    /** A hand in metres, palm to the camera, with the middle of the thumb-index gap at 0,0. */
    const shape = (pose, gap) => {
      const straight = { open: [1, 1, 1, 1], pinch: [1, 0.9, 0.9, 0.9], point: [1, 0, 0, 0], fist: [0, 0, 0, 0] }[pose];
      const p = [[0, 0, 0], [0.03, -0.03, 0], [0.045, -0.055, 0], [0.05, -0.075, 0], null];
      [0.028, 0.008, -0.012, -0.032].forEach((x, i) => {
        const up = straight[i];
        for (const s of [0, 0.35, 0.7, 1]) p.push([x, -0.09 - 0.078 * s * up + (1 - up) * 0.03 * s, (1 - up) * -0.03 * Math.sin(3 * s)]);
      });
      const palm = 0.06;
      if (pose === 'pinch' || pose === 'open') p[8] = [0.045, -0.13 - (pose === 'open' ? 0.035 : 0), 0];
      if (pose === 'fist') p[4] = [0.02, -0.07, -0.02];
      else if (pose === 'point') p[4] = [0.0, -0.075, -0.02];
      else p[4] = [p[8][0] + gap * palm * 0.8, p[8][1] + gap * palm * 0.6, 0];
      return p;
    };
    const sample = ({ x, y, pose, gap = pose === 'pinch' ? 0.18 : 1.1, size = 2.2 }) => {
      const world = shape(pose, gap); const cy = JSON.parse(localStorage.getItem('atlas:hand-calibration') ?? '{"centreY":0.55}').centreY;
      const mx = (world[4][0] + world[8][0]) / 2; const my = (world[4][1] + world[8][1]) / 2;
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
      const v = positionsMap.get(n.id).clone().applyQuaternion(rig.cameraRig.orientation);
      const k = innerHeight / 2 / Math.tan((31 * Math.PI) / 180) / (rig.cameraRig.distance - v.z);
      return { x: innerWidth / 2 + v.x * k, y: innerHeight / 2 - v.y * k };
    };
    window.__front = async (label) => { rig.flyToNode(store.getState().currentNodes.find((n) => n.label === label).id, 200); await new Promise((r) => setTimeout(r, 400)); };
  });
  const st = () => page.evaluate(() => { const { store, rig, hands } = window.__atlas; const s = store.getState(); return { root: s.currentRoot.label, detail: s.detailNode?.label ?? null, hovered: s.hoveredId, phase: s.phase, label: hands.view.label, count: hands.view.hands.length, dist: rig.cameraRig.targetDistance, speed: Math.hypot(rig.cameraRig.velocity.x, rig.cameraRig.velocity.y), held: rig.cameraRig.held, status: hands.useHands.getState(), cursor: hands.view.hands.map((h) => [h.x, h.y]) }; });

  await page.getByRole('button', { name: 'Hands off' }).click();
  const t0 = Date.now(); await page.waitForFunction(() => window.__atlas.hands.useHands.getState().status !== 'starting', null, { timeout: 25000 });
  let s = await st(); check('starts, and asks to calibrate the first time', s.status.status === 'on' && s.status.calibrating === 'open', s.status); out.push(`started in ${Date.now() - t0} ms`);
  await page.evaluate(() => __play(1900, () => [{ x: 700, y: 430, pose: 'open' }])); s = await st(); check('open hand is accepted', s.status.calibrating === 'pinch', s.status);
  await page.screenshot({ path: '.playwright-mcp/hands-calibrate.png' });
  await page.evaluate(() => __play(1900, () => [{ x: 700, y: 430, pose: 'pinch' }])); s = await st(); check('pinch is accepted and calibration ends', s.status.calibrating === null, s.status);
  out.push('calibration ' + (await page.evaluate(() => localStorage.getItem('atlas:hand-calibration')))); await wait(400);

  const steady = await page.evaluate(async () => { const xs = []; const ys = []; let on = true; (function f() { const h = __atlas.hands.view.hands[0]; if (h) { xs.push(h.x); ys.push(h.y); } if (on) requestAnimationFrame(f); })(); await __play(2500, () => [{ x: 420, y: 300, pose: 'open' }]); on = false; const spread = (v) => { const w = v.slice(40); return Math.max(...w) - Math.min(...w); }; return { x: +spread(xs).toFixed(1), y: +spread(ys).toFixed(1), at: [xs.at(-1), ys.at(-1)] }; });
  check('a still hand gives a still cursor (within 8 px)', steady.x < 8 && steady.y < 8, steady); check('the cursor is where the hand is', Math.hypot(steady.at[0] - 420, steady.at[1] - 300) < 8, steady); out.push(`wobble ${steady.x} by ${steady.y} px`);
  s = await st(); check('an open hand selects nothing', s.root === 'atlas-sample' && !s.detail, s);

  await page.evaluate(() => __play(900, () => [{ x: 700, y: 430, pose: 'fist' }])); s = await st(); check('a fist is not a pinch', !s.held && s.label !== 'Pinch', s.label);

  const drag = await page.evaluate(async () => {
    await __play(300, () => [{ x: 500, y: 430, pose: 'open' }]); await __front('helios.yaml'); const a = __px('helios.yaml');
    await __play(200, () => [{ x: 500, y: 430, pose: 'pinch' }]); await __play(500, (t) => [{ x: 500 + 260 * t, y: 430, pose: 'pinch' }]); const mid = __px('helios.yaml'); const label = __atlas.hands.view.label;
    await __play(120, (t) => [{ x: 760 + 60 * t, y: 430, pose: 'pinch', gap: 0.18 + 1 * t }]); await new Promise((r) => setTimeout(r, 60)); const v = Math.abs(__atlas.rig.cameraRig.velocity.y); const q = __atlas.rig.cameraRig.orientation.clone(); await __play(400, () => [{ x: 820, y: 430, pose: 'open' }]);
    return { right: mid.x - a.x, label, v, coast: q.angleTo(__atlas.rig.cameraRig.orientation) };
  });
  check('pinch and drag right turns the front to the right', drag.right > 100 && drag.label === 'Turning', drag); check('letting go keeps momentum', drag.v > 0.3 && drag.coast > 0.05, drag);
  s = await st(); check('a drag selects nothing', s.root === 'atlas-sample' && !s.detail, s);
  await page.evaluate(() => { __atlas.commandBus.emit({ type: 'grab' }); __atlas.commandBus.emit({ type: 'release' }); });

  const tap = (label) => page.evaluate(async (label) => { await __front(label); const p = __px(label); await __play(500, () => [{ ...p, pose: 'open' }]); const over = __atlas.store.getState().hoveredId; await __play(200, () => [{ ...p, pose: 'pinch' }]); await __play(250, () => [{ ...p, pose: 'open' }]); return over; }, label);
  const over = await tap('tools'); check('the hand hovers the node under it', over === 'atlas-sample/tools', over); await wait(1500); s = await st(); check('a quick pinch opens a folder', s.root === 'tools', s);

  const point = page.evaluate(async () => { await __front('flash.py'); const p = __px('flash.py'); await __play(1700, () => [{ ...p, y: p.y, pose: 'point' }]); });
  await wait(1250); await page.screenshot({ path: '.playwright-mcp/hands-point.png' }); await point; await wait(300);
  s = await st(); check('pointing and holding shows a file', s.detail === 'flash.py', s);

  const pair = (from, to, cx = 700, cy = 430) => page.evaluate(async ({ from, to, cx, cy }) => {
    const both = (d, pose) => [{ x: cx - d / 2, y: cy, pose }, { x: cx + d / 2, y: cy, pose }];
    await __play(300, () => both(from, 'open')); await __play(250, () => both(from, 'pinch')); await __play(700, (t) => both(from + (to - from) * t, 'pinch')); const label = __atlas.hands.view.label; await __play(300, () => both(to, 'open')); return label;
  }, { from, to, cx, cy });
  await pair(800, 260); await wait(600); s = await st(); check('both hands together closes the details', s.detail === null && s.root === 'tools', s);
  await pair(800, 260); await wait(1600); s = await st(); check('and then goes up a level', s.root === 'atlas-sample', s);
  const at = await page.evaluate(async () => { await __front('firmware'); return __px('firmware'); }); const before = (await st()).dist;
  const shot = pair(240, 900, at.x, at.y); await wait(1020); await page.screenshot({ path: '.playwright-mcp/hands-spread.png' }); await shot; await wait(1600);
  s = await st(); check('spreading both hands opens the folder between them', s.root === 'firmware', s); check('the zoom goes back afterwards', Math.abs(s.dist - before) < 0.01, [before, s.dist]);

  await page.evaluate(async () => { await __play(200, () => [{ x: 700, y: 430, pose: 'pinch' }]); await __play(300, (t) => [{ x: 700 + 150 * t, y: 430, pose: 'pinch' }]); }); await wait(600);
  s = await st(); check('a hand that disappears lets go', !s.held && s.count === 0 && s.label === 'No hands', s); check('and clears its hover', s.hovered === null, s.hovered);

  const fps = await page.evaluate(async () => { let n = 0; let on = true; const t = performance.now(); (function f() { n++; if (on) requestAnimationFrame(f); })(); await __play(4000, (k) => [{ x: 700 + 200 * Math.sin(k * 12), y: 430, pose: 'pinch' }]); on = false; return +((n * 1000) / (performance.now() - t)).toFixed(1); });
  out.push(`fps while turning by hand: ${fps}, detections per second: ${(await st()).status.rate}`); check('the scene stays above 50 fps', fps > 50, fps);
  await page.keyboard.press('h'); await wait(300); s = await st(); check('H turns hands and the camera off', s.status.status === 'off' && (await page.evaluate(() => window.__stream.getTracks().every((t) => t.readyState === 'ended'))) && (await page.locator('.hands').count()) === 0, s.status);
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotAllowedError'); }; }); await page.keyboard.press('h'); await wait(300);
  check('a refused camera is explained', /may not use the camera/.test(await page.locator('.hands-message').innerText()));
  check('no console errors', errors.length === 0, errors);
  return out.join('\n');
}
