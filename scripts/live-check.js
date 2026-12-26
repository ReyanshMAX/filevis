/**
 * Live edits, checked against `npm run dev` with the replay of sample edits. Takes about 45 s.
 * Run with a Playwright page: `await (<this function>)(page)`. Returns a report.
 * Do not touch the mouse meanwhile: any real input turns Follow off, as it should.
 */
// prettier-ignore
async (page) => {
  const out = [];
  const errors = [];
  const check = (name, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` got ${JSON.stringify(got)}`}`);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
  const wait = (ms) => page.waitForTimeout(ms);
  const until = (fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout, polling: 50 }).then(() => true, () => false);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const ROOT = 'atlas-sample';
  const NEW_FILE = `${ROOT}/dashboard/src/components/battery-gauge.ts`;
  const st = () =>
    page.evaluate(() => {
      const { activity, store, marker, positionsMap, rig } = window.__atlas;
      const a = activity.useActivity.getState();
      const s = store.getState();
      const at = marker.nodeId && positionsMap.get(marker.nodeId);
      return {
        watching: a.watching, following: a.following, edits: a.edits.length, newest: a.edits[0]?.id, seq: a.edits[0]?.seq,
        root: s.currentRoot?.id, phase: s.phase, detail: s.detailNode?.label ?? null, nodes: s.currentNodes.map((n) => n.id),
        marker: marker.nodeId, away: at ? marker.position.distanceTo(at) : null, q: rig.cameraRig.orientation.toArray(),
        places: Object.fromEntries([...positionsMap].map(([id, p]) => [id, p.toArray()])),
        panel: document.querySelector('.activity')?.innerText ?? null,
      };
    });
  const open = (id) =>
    page.evaluate(async (id) => {
      const { focusNode, untilIdle } = await import('/src/state/navigation.ts');
      const { searchIndex, store } = window.__atlas;
      await untilIdle();
      await focusNode(searchIndex.levelOf(id).nodes[0]);
      store.getState().setDetail(null);
    }, id);
  /** Largest move of any node present in both states, and of the view. */
  const moved = (a, b) => ({
    nodes: Math.max(...Object.keys(a.places).filter((id) => b.places[id]).map((id) => Math.hypot(...a.places[id].map((v, i) => v - b.places[id][i])))),
    view: Math.hypot(...a.q.map((v, i) => v - b.q[i])),
  });
  const still = (m) => m.nodes < 1e-6 && m.view < 1e-6;
  const fps = (ms) => page.evaluate((ms) => new Promise((done) => {
    let n = 0; const t = performance.now();
    (function f() { n++; if (performance.now() - t < ms) requestAnimationFrame(f); else done(+((n * 1000) / ms).toFixed(1)); })();
  }), ms);

  await page.reload();
  await until(() => window.__atlas?.store.getState().phase === 'idle' && window.__atlas.store.getState().currentRoot);
  await wait(1700);
  let s = await st();
  check('off at load, nothing shown', !s.watching && s.panel === null && s.marker === null, s);

  await button('Replay sample edits').click();
  s = await st(); check('replay starts with Follow on', s.watching && s.following, s);
  check('marker reaches the first edited file', await until((id) => __atlas.marker.arrived && __atlas.marker.nodeId === id, `${ROOT}/helios.yaml`), await st());
  s = await st(); check('marker circles close to it', s.away > 0.3 && s.away < 1.6, s.away);
  check('panel says it is a replay', /^Replay of sample edits/.test(s.panel) && /helios\.yaml/.test(s.panel) && /Edited in atlas-sample/.test(s.panel), s.panel);
  check('edited file glows', (await page.evaluate((id) => __atlas.glowOf(id, Date.now()), `${ROOT}/helios.yaml`)) > 0.8);

  check('Follow opens the folder of the next edit', await until((r) => __atlas.store.getState().currentRoot.id === r, `${ROOT}/tools`), (await st()).root);
  const rate = await fps(5000); out.push(`fps over 5 s of Follow with transitions: ${rate}`); check('60 fps held', rate >= 57, rate);
  check('Follow goes on to a folder deeper elsewhere', await until((r) => __atlas.store.getState().currentRoot.id === r, `${ROOT}/firmware/src`), (await st()).root);
  check('Follow turns the edited file to the front', await until(() => {
    const { activity, positionsMap, rig } = window.__atlas;
    const p = positionsMap.get(activity.useActivity.getState().edits[0]?.id);
    return p && p.clone().applyQuaternion(rig.cameraRig.orientation).z > 4.7;
  }), await st());
  s = await st(); check('no details open while following', s.detail === null && s.following, s);

  await page.mouse.move(700, 250); await page.mouse.down(); await page.mouse.move(820, 270, { steps: 6 }); await page.mouse.up();
  s = await st(); check('a drag turns Follow off', !s.following && s.watching, s);
  check('edits outside the open folder send the marker to the centre', await until((r) => __atlas.marker.arrived && __atlas.marker.nodeId === r, `${ROOT}/firmware/src`), await st());
  s = await st(); check('the view stays where the user left it', s.root === `${ROOT}/firmware/src`, s.root);

  await open(`${ROOT}/dashboard/src/components`); await wait(1800);
  const before = await st();
  check('a created file appears', await until((id) => __atlas.store.getState().currentNodes.some((n) => n.id === id), NEW_FILE), before.nodes);
  await wait(600); s = await st();
  check('nothing else moved when it appeared', s.nodes.length === before.nodes.length + 1 && still(moved(before, s)), moved(before, s));
  check('it sits on the sphere, clear of the others', Math.abs(Math.hypot(...s.places[NEW_FILE]) - 5) < 0.01 && Object.entries(s.places).every(([id, p]) => id === NEW_FILE || Math.hypot(...p.map((v, i) => v - s.places[NEW_FILE][i])) > 1.5), s.places);
  check('it can be found in the index', await page.evaluate((id) => __atlas.searchIndex.nodeOf(id)?.label, NEW_FILE) === 'battery-gauge.ts');

  await open(`${ROOT}/firmware/src`); await wait(300);
  await until((id) => __atlas.glowOf(id, Date.now()) === 0, `${ROOT}/firmware/src/power.h`);
  const glow = await page.evaluate(() => ['power.h', 'main.cpp'].map((f) => __atlas.glowOf(`atlas-sample/firmware/src/${f}`, Date.now())));
  check('glow fades: gone after 20 s, partly left on a later edit', glow[0] === 0 && glow[1] > 0 && glow[1] < 0.6, glow);

  await page.locator('.activity button', { hasText: 'battery-gauge.ts' }).click(); await wait(1700);
  s = await st(); check('clicking an edit opens its folder and details', s.root === `${ROOT}/dashboard/src/components` && s.detail === 'battery-gauge.ts', s);
  check('the new file has a preview', /batteryGauge/.test(await page.locator('.preview').innerText()));
  await page.keyboard.press('Escape');

  await button('Stop the replay').click(); await wait(200);
  s = await st(); check('stopping clears panel, marker and glow', !s.watching && !s.following && s.panel === null && s.marker === null && s.edits === 0, s);
  await wait(3300); check('no edits arrive after stopping', (await st()).edits === 0);

  const full = await st();
  await button('Replay sample edits').click(); await button('Follow on').click();
  check('a deleted file disappears', await until((id) => !__atlas.store.getState().currentNodes.some((n) => n.id === id), NEW_FILE), (await st()).nodes);
  await wait(200); s = await st();
  check('nothing else moved when it went', s.nodes.length === full.nodes.length - 1 && !s.places[NEW_FILE] && still(moved(full, s)), moved(full, s));
  check('it left the index', await page.evaluate((id) => __atlas.searchIndex.nodeOf(id) === undefined, NEW_FILE));
  await button('Stop the replay').click();

  check('no console errors', errors.length === 0, errors);
  return out.join('\n');
}
