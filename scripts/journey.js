/**
 * Core journey, driven with real mouse and keyboard input against `npm run dev`.
 * Run with a Playwright page: `await (<this function>)(page)`. Returns a report.
 */
// prettier-ignore
async (page) => {
  const out = [];
  const errors = [];
  const check = (name, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` got ${JSON.stringify(got)}`}`);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
  const wait = (ms) => page.waitForTimeout(ms);
  const shot = (n) => page.screenshot({ path: `.playwright-mcp/${n}.png` });
  const st = () =>
    page.evaluate(() => {
      const { store, positionsMap, rig } = window.__atlas;
      const s = store.getState();
      const radii = s.currentNodes.map((n) => positionsMap.get(n.id)?.length() ?? NaN);
      return {
        root: s.currentRoot?.label, phase: s.phase, nodes: s.currentNodes.length, total: s.levelNodes.length,
        depth: s.breadcrumbs.length, detail: s.detailNode?.label ?? null, selected: s.selectedId,
        onSphere: radii.every((r) => r > 4.5 && r < 5.6), q: rig.cameraRig.orientation.toArray().join(),
        dist: rig.cameraRig.distance, status: document.querySelector('.status').innerText,
        labels: [...document.querySelectorAll('.labels > div')].filter((d) => d.style.display !== 'none').length,
      };
    });
  const idle = async (extra = 900) => {
    await page.waitForFunction(() => window.__atlas?.store.getState().phase === 'idle' && window.__atlas.store.getState().currentRoot);
    await wait(extra);
  };
  /** Turn a node to the front, then really click its pixel. */
  const click = async (label, opts) => {
    const p = await page.evaluate(async (label) => {
      const { store, positionsMap, rig } = window.__atlas;
      const n = store.getState().currentNodes.find((x) => x.label === label);
      if (!n) return null;
      rig.flyToNode(n.id, 150);
      await new Promise((r) => setTimeout(r, 350));
      const v = positionsMap.get(n.id).clone().applyQuaternion(rig.cameraRig.orientation);
      const h = innerHeight / 2;
      const k = h / Math.tan((31 * Math.PI) / 180) / (rig.cameraRig.distance - v.z);
      return { x: innerWidth / 2 + v.x * k, y: h - v.y * k };
    }, label);
    if (!p) return check(`find ${label}`, false, null);
    await page.mouse.move(p.x, p.y);
    await wait(60);
    await page.mouse.click(p.x, p.y, opts);
  };
  const fps = () => page.evaluate(() => new Promise((done) => {
    let n = 0; const t = performance.now();
    (function f() { n++; if (performance.now() - t < 2000) requestAnimationFrame(f); else done(+(n / 2).toFixed(1)); })();
  }));

  await page.reload(); await idle(1700);
  let s = await st();
  check('load: 13 nodes on the sphere, all labelled', s.nodes === 13 && s.onSphere && s.labels >= 12, s);
  out.push(`fps, 13 nodes: ${await fps()}`);

  const q0 = s.q;
  await page.mouse.move(500, 300); await page.mouse.down(); await page.mouse.move(700, 330, { steps: 8 }); await page.mouse.up();
  const q1 = (await st()).q; await wait(300); const q2 = (await st()).q;
  check('drag rotates and keeps momentum', q0 !== q1 && q1 !== q2, [q0, q1, q2]);
  await page.mouse.wheel(0, 300); await wait(500); check('scroll zooms', (await st()).dist > 12, (await st()).dist);
  await page.keyboard.press('r'); await wait(600);

  await click('telemetry'); await idle(); s = await st(); check('open level 1', s.root === 'telemetry' && s.depth === 1 && s.onSphere, s);
  await click('logs'); await idle(); s = await st(); check('open level 2, capped at 200', s.root === 'logs' && s.nodes === 201 && s.total === 230 && s.onSphere && s.labels <= 30, s);
  out.push(`fps, 201 nodes: ${await fps()}`);
  await click('+30 more'); await wait(100); s = await st(); check('truncation node explains itself', s.root === 'logs' && /30 more/.test(s.status), s);
  await page.keyboard.press('Backspace'); await idle(); s = await st(); check('Backspace goes up, notice clears', s.root === 'telemetry' && s.status === '', s);
  await page.mouse.click(100, 500, { button: 'right' }); await idle(); s = await st(); check('right-click goes up', s.root === 'atlas-sample' && s.depth === 0 && s.onSphere, s);
  await page.keyboard.press('Backspace'); await wait(200); check('back at top does nothing', (await st()).phase === 'idle');

  await click('archive'); await idle(); s = await st(); check('empty folder opens and says so', s.root === 'archive' && s.nodes === 0 && /empty/.test(s.status), s); await shot('empty');
  await page.mouse.click(...(await page.evaluate(() => [innerWidth / 2, innerHeight / 2]))); await idle(); check('centre click leaves empty folder', (await st()).root === 'atlas-sample', await st());

  await click('README.md'); await wait(500); s = await st(); check('file click opens panel', s.detail === 'README.md' && (await page.locator('.preview pre').count()) === 1, s);
  await page.keyboard.press('Escape'); check('Escape closes panel', (await st()).detail === null);

  await page.keyboard.press('/'); await page.keyboard.type('main.cppx'); await page.keyboard.press('Backspace');
  s = await st(); check('typing does not navigate', s.depth === 0 && (await page.inputValue('.search input')) === 'main.cpp', s); await shot('search');
  await page.keyboard.press('Enter'); await wait(1600); s = await st(); check('search opens a nested file', s.detail === 'main.cpp' && s.depth >= 1, s); await shot('search-result');
  await page.locator('.path ol button').first().click(); await idle(); check('path link returns to top', (await st()).root === 'atlas-sample' && (await st()).onSphere, await st());

  await click('firmware'); for (let i = 0; i < 6; i++) { await page.keyboard.press('Backspace'); await wait(70); } await idle(1200); s = await st();
  check('mashing back during a transition recovers', s.phase === 'idle' && s.onSphere, s);

  await page.keyboard.press('/'); await page.keyboard.type('png'); await wait(150); await page.keyboard.press('Enter'); await wait(1800);
  check('image preview', (await page.locator('.preview img').count()) === 1 && (await page.locator('.preview img').evaluate((i) => i.naturalWidth)) > 0, await st()); await shot('image');
  // Regressions found in review.
  await page.keyboard.press('Escape'); await page.locator('.path ol button').first().click(); await idle(1200);
  const turn = () => page.evaluate(() => window.__atlas.rig.cameraRig.orientation.clone().toArray());
  await page.keyboard.press('r'); await wait(700); const a0 = await turn(); await page.keyboard.press('ArrowRight'); await wait(900); const a1 = await turn();
  const degrees = (2 * Math.acos(Math.min(1, Math.abs(a0.reduce((sum, v, i) => sum + v * a1[i], 0)))) * 180) / Math.PI;
  check('arrow key turns about 17 degrees', degrees > 10 && degrees < 25, degrees);
  const box = await page.locator('.labels > div:visible', { hasText: /^docs$/ }).boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await idle(); check('clicking a label opens it', (await st()).root === 'docs', await st());
  await page.keyboard.press('Backspace'); await idle();
  await click('README.md'); await wait(200);
  await page.evaluate(() => { const { adapter } = window.__atlas; adapter.real = adapter.listChildren; adapter.listChildren = () => new Promise(() => {}); });
  await click('tools'); await wait(1000); s = await st(); check('a folder that never loads says it is opening', s.phase === 'charging' && /Opening tools/.test(s.status), s);
  await page.keyboard.press('Escape'); await page.keyboard.press('Backspace'); await wait(1700); s = await st();
  check('Back still works after Escape', s.phase === 'idle' && s.root === 'atlas-sample' && s.onSphere, s);
  await page.evaluate(() => { const { adapter } = window.__atlas; adapter.listChildren = adapter.real; delete adapter.real; });
  await page.keyboard.press('/'); await page.keyboard.type('main.cpp'); await page.keyboard.press('Enter'); await wait(1500);
  const before = await turn(); await page.locator('.preview pre').focus(); await page.keyboard.press('ArrowDown'); await wait(300);
  check('arrow keys scroll a focused preview', String(before) === String(await turn()) && (await page.locator('.preview').evaluate((e) => e.scrollTop)) > 0);
  check('no console errors', errors.length === 0, errors);
  return out.join('\n');
}
