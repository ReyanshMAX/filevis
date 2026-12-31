/**
 * The scene keeps its shape: upright, the same front view, everything on the first level seen
 * and named, and clicks that hit what is drawn while panels take their room. Takes about two minutes.
 * Run with a Playwright page against `npm run dev`: `await (<this function>)(page)`. Returns a
 * report. The outline is the real one. The file panel is a pretend one, so that it is there with
 * no file open.
 */
// prettier-ignore
async (page) => {
  const out = [];
  const errors = [];
  const check = (name, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` got ${JSON.stringify(got)}`}`);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
  const wait = (ms) => page.waitForTimeout(ms);
  const shot = (n) => page.screenshot({ path: `.playwright-mcp/scene-${n}.png` });
  const SIZES = [[1400, 900], [1000, 700]];

  const idle = async (extra = 300) => {
    await page.waitForFunction(() => window.__atlas?.store.getState().phase === 'idle' && window.__atlas.store.getState().currentRoot);
    await wait(extra);
  };
  /** Wait until nothing moves: no layout, no turning, no gliding. */
  const still = () => page.evaluate(async () => {
    const { rig, positionsMap, viewport } = window.__atlas;
    const now = () => JSON.stringify([rig.cameraRig.orientation.toArray(), +rig.cameraRig.distance.toFixed(3), viewport.sceneShift.x, viewport.pullBack.now, [...positionsMap.values()].map((p) => p.toArray())]);
    for (let last = '', same = 0, i = 0; same < 3 && i < 80; i++) { await new Promise((r) => setTimeout(r, 100)); same = now() === last ? same + 1 : 0; last = now(); }
  });
  const prepare = () => page.evaluate(() => {
    const { commandBus, store, spotOf, rig } = window.__atlas;
    window.__selects = [];
    commandBus.subscribe((c) => c.type === 'select' && window.__selects.push(c.nodeId));
    window.__spots = () => {
      const s = store.getState();
      return [s.currentRoot, ...s.currentNodes].map((n) => ({ id: n.id, label: n.label, centre: n === s.currentRoot, ...spotOf(n) }));
    };
    window.__names = () => [...document.querySelectorAll('.labels > div')].filter((d) => d.style.display !== 'none').map((d) => { const b = d.getBoundingClientRect(); return { text: d.textContent, left: b.left, right: b.right, top: b.top, bottom: b.bottom }; });
    /** The worst lean of the world's own up seen so far, on every frame. */
    window.__lean = { side: 0, up: 1 };
    (function watch() {
      const { x, y, z, w } = rig.cameraRig.orientation;
      window.__lean.side = Math.max(window.__lean.side, Math.abs(2 * (x * y - w * z)));
      window.__lean.up = Math.min(window.__lean.up, 1 - 2 * (x * x + z * z));
      requestAnimationFrame(watch);
    })();
  });
  const view = () => page.evaluate(() => window.__atlas.rig.cameraRig.orientation.toArray());
  const apart = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  const load = async () => { await page.reload(); await idle(); await prepare(); await still(); };
  const drag = async (dx, dy) => { const { width, height } = page.viewportSize(); await page.mouse.move(width / 2, height * 0.3); await page.mouse.down(); await page.mouse.move(width / 2 + dx, height * 0.3 + dy, { steps: 6 }); await page.mouse.up(); };
  const open = (label) => page.evaluate((label) => { const { store, commandBus } = window.__atlas; commandBus.emit({ type: 'select', nodeId: store.getState().currentNodes.find((n) => n.label === label).id }); }, label);

  /** Point the real mouse at the middle of every item. What is hidden or covered does not answer. */
  const unseen = async () => {
    const missed = [];
    for (const s of await page.evaluate(() => __spots())) {
      await page.mouse.move(s.x, s.y); await wait(90);
      const hit = await page.evaluate(([x, y]) => [window.__atlas.store.getState().hoveredId, document.elementFromPoint(x, y)?.tagName], [s.x, s.y]);
      if (hit[0] !== s.id || hit[1] !== 'CANVAS') missed.push([s.label, ...hit]);
    }
    await page.mouse.move(5, page.viewportSize().height / 2); await wait(150);
    return missed;
  };
  const unnamed = () => page.evaluate(() => { const names = __names().map((n) => n.text); return __spots().filter((s) => !names.includes(s.label)).map((s) => s.label); });
  /** Names touching something they should not be drawn under. */
  const covered = () => page.evaluate(() => {
    const boxes = [...document.querySelectorAll('footer p, footer button, .detail, .outline, .activity, .tools > *, .path > *')].map((e) => e.getBoundingClientRect());
    return __names().filter((n) => boxes.some((b) => n.right > b.left + 1 && n.left < b.right - 1 && n.bottom > b.top && n.top < b.bottom)).map((n) => n.text);
  });

  await page.evaluate(() => localStorage.setItem('atlas:outline', 'shown'));
  const fronts = [];
  for (const [width, height] of SIZES) {
    const at = `${width}x${height}`;
    await page.setViewportSize({ width, height }); await load(); await shot(`rest-${width}`);
    let got = await unnamed(); check(`${at}: every item of the first level is named at rest`, got.length === 0, got);
    got = await unseen(); check(`${at}: and none is hidden`, got.length === 0, got);
    got = await covered(); check(`${at}: no name under the footer or the panels`, got.length === 0, got);
    fronts.push(await view());
    await page.keyboard.press('l'); await wait(200); await still(); got = await unnamed(); check(`${at}: all named without the outline too`, got.length === 0, got); await page.keyboard.press('l');
  }
  check('the front view does not depend on the window', apart(...fronts) < 1e-9, fronts);

  // Upright, whatever is done to it.
  await page.setViewportSize({ width: 1400, height: 900 }); await load();
  const front = await view(); let seed = 7; const random = (n) => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * n;
  for (let i = 0; i < 25; i++) { await drag(random(600), random(260)); if (i % 5 === 4) await wait(300); }
  for (let i = 0; i < 6; i++) await drag(random(60), 250);
  const top = await page.evaluate(() => window.__atlas.rig.cameraRig.pitch);
  check('dragging down stops short of straight above', Math.abs(top - (80 * Math.PI) / 180) < 1e-6, top); await shot('from-above');
  await page.evaluate(async () => {
    const gestures = await import('/src/input/hands/gestures.ts'); const frame = () => new Promise((r) => requestAnimationFrame(r)); let last = performance.now(); let x = 0.4; let y = 0.5;
    for (let i = 0; i < 200; i++) {
      const now = performance.now(); x += 0.05 * Math.sin(i / 7); y += 0.04 * Math.cos(i / 4);
      gestures.ingest([{ x: x + 0.27, y: y + 0.1, size: 0.2, curl: i % 50 < 8 ? 0 : 1 }], 4 / 3, now); gestures.step(now, now - last); last = now; await frame();
    }
    gestures.reset();
  });
  const turned = await view(); check('hands turned it too', apart(turned, front) > 0.05, turned);
  await page.keyboard.press('r'); await wait(900); await still(); const back = await view(); check('Reset gives the view it opened with', apart(back, front) < 1e-9, [front, back]);
  await drag(-420, 90); await wait(200); await page.mouse.wheel(0, 400); await page.keyboard.press('r'); await wait(1200); await still();
  const again = await view(); check('and the same one again, with the zoom back', apart(again, front) < 1e-9 && (await page.evaluate(() => Math.abs(window.__atlas.rig.cameraRig.distance - 11.5) < 0.01)), again);

  await drag(300, -60); await still(); const left = await view(); await open('docs'); await idle(900); await still(); const inside = await view();
  await drag(200, 40); await page.keyboard.press('r'); await wait(900); await still(); check('a folder has a front of its own, and Reset returns to it', apart(await view(), inside) < 1e-9 && apart(inside, left) > 0.01, [inside, await view()]);
  await page.keyboard.press('Backspace'); await idle(700); await still(); check('going up restores the view that was left', apart(await view(), left) < 1e-6, [left, await view()]);
  await page.keyboard.press('r'); await wait(900); await still(); check('and Reset there still gives its front', apart(await view(), front) < 1e-9, await view());
  await drag(260, 40); await still(); const mine = await view(); const places = () => page.evaluate(() => JSON.stringify([...window.__atlas.positionsMap].map(([id, p]) => [id, p.toArray()]).sort())); const spread = await places();
  await page.keyboard.press('/'); await page.keyboard.type('main.cpp'); await page.keyboard.press('Enter'); await wait(300); await idle(900); await page.locator('.path ol button').first().click(); await idle(700); await still();
  check('coming back from a search finds the folder as it was left', apart(await view(), mine) < 1e-6 && (await places()) === spread, [mine, await view()]);
  // The same by the buttons and the outline.
  const button = (name) => page.getByRole('button', { name, exact: true }).click(); const row = (name) => page.locator('.tree [role=treeitem]', { has: page.getByText(name, { exact: true }) }).click();
  await drag(200, 120); await row('docs'); await idle(600); await row('tools'); await wait(300); await idle(600); await still(); const beside = await view();
  await drag(-200, 60); await button('Reset view'); await wait(600); await still(); check('Reset view in a folder reached from the one beside it', apart(await view(), beside) < 1e-9 && (await page.evaluate(() => window.__atlas.store.getState().currentRoot.label)) === 'tools', await view());
  await button('Up to atlas-sample'); await idle(600); await button('Reset view'); await wait(600); await still(); check('Up and Reset view lead to the front of the first level', apart(await view(), front) < 1e-9, await view());
  const facing = await page.evaluate(async () => { const { rig, store, positionsMap } = window.__atlas; let least = 5; for (const n of store.getState().currentNodes) { rig.flyToNode(n.id, 60); await new Promise((r) => setTimeout(r, 200)); least = Math.min(least, positionsMap.get(n.id).clone().applyQuaternion(rig.cameraRig.orientation).z); } return least; });
  check('any item can be brought to the front', facing > 4.7, facing);
  const lean = await page.evaluate(() => window.__lean); check('never leaned over or tipped, on any frame', lean.side < 1e-9 && lean.up > 0.17, lean);

  // An item behind the centre, selected: right in the middle, and lower, where the centre's name would be.
  const behind = (lower) => page.evaluate(async (lower) => {
    const { rig, store, positionsMap } = window.__atlas; const n = store.getState().currentNodes.find((n) => n.label === 'README.md'); const p = positionsMap.get(n.id); store.getState().setSelected(n.id);
    rig.turnTo({ yaw: Math.PI - Math.atan2(p.x, p.z), pitch: -Math.atan2(p.y, Math.hypot(p.x, p.z)) - lower }, 1); await new Promise((r) => setTimeout(r, 400));
    const [centre, ...rest] = __spots(); const node = rest.find((s) => s.label === 'README.md'); const name = __names().find((n) => n.text === centre.label);
    return { centre: centre.radius, node: node.radius, away: Math.hypot(centre.x - node.x, centre.y - node.y), named: __names().some((n) => n.text === 'README.md'), across: !!name && Math.hypot(Math.max(0, name.left - node.x, node.x - name.right), Math.max(0, name.top - node.y, node.y - name.bottom)) < node.radius };
  }, lower);
  let b = await behind(0); await shot('behind-centre'); check('the centre makes way for a selected item behind it', b.away < 5 && b.centre < 0.6 * b.node && b.named, b);
  b = await behind(0.25); await shot('below-centre'); check('and does not print its name across it', b.away > 20 && b.named && !b.across, b);
  await page.evaluate(() => window.__atlas.store.getState().setSelected(null));

  // With both sides taken.
  const panels = () => page.evaluate(() => {
    const { viewport } = window.__atlas;
    viewport.reserve('check', 'right', 376);
    const el = document.createElement('div'); el.className = 'detail'; el.style = 'pointer-events:none;height:100vh'; document.getElementById('root').append(el);
    return viewport.reserved('left');
  });
  for (const [width, height] of SIZES) {
    const at = `${width}x${height}, both sides taken`;
    await page.setViewportSize({ width, height }); await load(); const edge = await panels(); const middle = (edge + width - 376) / 2; await still(); await shot(`panels-${width}`);
    const [centre] = await page.evaluate(() => __spots()); check(`${at}: the scene is in the middle of the free part`, Math.abs(centre.x - middle) < 0.5, [centre.x, middle]);
    const rows = await page.evaluate(() => __spots().map((s) => s.label)); const wrong = []; let clicked = 0;
    for (const label of rows.slice(1).concat(rows[0])) {
      const spots = await page.evaluate(() => __spots()); const s = spots.find((s) => s.label === label);
      const free = s.x - s.radius > edge && s.x + s.radius < width - 376; const seen = !spots.some((b) => b.depth > s.depth && Math.hypot(b.x - s.x, b.y - s.y) < b.radius);
      if (!free || !seen) continue;
      await page.evaluate(() => (window.__selects = [])); const by = await page.evaluate(([x, y]) => window.__atlas.pickNode(x, y, 0)?.id, [s.x, s.y]);
      await page.mouse.move(s.x, s.y); await wait(60); await page.mouse.click(s.x, s.y); await wait(60);
      const { selects, isOpen } = await page.evaluate(() => ({ selects: window.__selects, isOpen: window.__atlas.store.getState().phase !== 'idle' }));
      if (selects.join() !== s.id || by !== s.id) wrong.push([label, selects, by]); clicked++;
      if (isOpen) { await idle(); await page.keyboard.press('Backspace'); await idle(); } else { await page.keyboard.press('Escape'); }
      await page.keyboard.press('r'); await still();
    }
    check(`${at}: a mouse click and a hand on an item's pixel both take that item (${clicked} clicked)`, wrong.length === 0 && clicked >= rows.length - 2, [clicked, wrong]);
    const taken = await page.evaluate((edge) => __spots().filter((s) => s.x < edge || s.x > innerWidth - 376).map((s) => s.label), edge); check(`${at}: nothing on the first level is under them`, taken.length === 0, taken);

    // Every file from every side: once selected it is in the free part, with its name.
    const lost = [];
    for (const label of ['CHANGELOG.md', 'Makefile', 'README.md', 'ROADMAP.md', 'helios.yaml']) for (const yaw of [0, 1.5, 3, -1.5]) {
      await page.evaluate(([label, yaw]) => { const { rig, store } = window.__atlas; store.getState().setSelected(null); rig.turnTo({ yaw, pitch: 0.1 }, 1); return new Promise((r) => setTimeout(r, 80)).then(() => store.getState().setSelected(store.getState().currentNodes.find((n) => n.label === label).id)); }, [label, yaw]);
      await wait(600); const s = await page.evaluate((label) => ({ ...__spots().find((s) => s.label === label), named: __names().some((n) => n.text === label) }), label);
      if (s.x - s.radius < edge || s.x + s.radius > width - 376 || !s.named) lost.push([label, yaw, s]);
    }
    check(`${at}: a selected item is never left under a panel`, lost.length === 0, lost); await shot(`selected-${width}`);
    const under = await covered(); check(`${at}: no name under them`, under.length === 0, under);
    const names = await page.evaluate(() => __names().filter((n) => { const id = window.__atlas.labelAt((n.left + n.right) / 2, (n.top + n.bottom) / 2); return __spots().find((s) => s.id === id)?.label !== n.text; })); check(`${at}: names are clickable where they are drawn`, names.length === 0, names);
  }

  // Resizing with the panels there, then without them, and without motion.
  await page.evaluate(() => window.__atlas.store.getState().setSelected(null)); await page.setViewportSize({ width: 1200, height: 800 }); await page.keyboard.press('r'); await wait(800); await still();
  const s = await page.evaluate(() => __spots().find((s) => s.label === 'telemetry')); await page.mouse.move(s.x, s.y); await wait(200);
  check('a pixel still means the same item after a resize', (await page.evaluate(() => window.__atlas.store.getState().hoveredId)) === s.id, s);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const jump = await page.evaluate(async () => { const { viewport } = window.__atlas; viewport.reserve('check', 'right', 0); const frame = () => new Promise((r) => requestAnimationFrame(r)); await frame(); await frame(); return [viewport.sceneShift.x, viewport.reserved('left') / 2]; });
  check('with reduced motion the scene is there at once', jump[0] === jump[1], jump); await page.emulateMedia({ reducedMotion: null });

  // Arrow keys belong to a panel that has the focus.
  const keys = await page.evaluate(async () => {
    const { rig } = window.__atlas; const got = [];
    for (const name of ['detail', 'outline']) {
      const el = document.createElement('div'); el.className = name; el.innerHTML = '<button>x</button>'; document.getElementById('root').append(el); el.firstChild.focus();
      const before = rig.cameraRig.yaw; el.firstChild.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await new Promise((r) => setTimeout(r, 100)); got.push(rig.cameraRig.yaw === before); el.remove();
    }
    return got;
  });
  check('arrow keys in the file panel and the outline leave the scene alone', keys.every(Boolean), keys);
  check('no console errors', errors.length === 0, errors);
  return out.join('\n');
}
