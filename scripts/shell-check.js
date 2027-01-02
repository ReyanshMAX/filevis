/**
 * The start screen, outline, buttons and help of the desktop app, on the pretend backend:
 *   DESKTOP=1 node scripts/run-check.mjs scripts/shell-check.js [url]
 * Begins as a first run. Takes about a minute. Returns a report.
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
  const row = (name) => page.locator('.tree [role=treeitem]', { has: page.getByText(name, { exact: true }) });
  const shot = (n) => page.screenshot({ path: `.playwright-mcp/shell-${n}.png` });
  const start = page.locator('.start[open]');
  const help = page.locator('.help[open]');
  const LAMP = '/home/dev/lamp';
  const st = () => page.evaluate(() => {
    const { store, rig } = window.__atlas; const s = store.getState();
    return { root: s.currentRoot?.id, phase: s.phase, hovered: s.hoveredId, selected: s.selectedId, detail: s.detailNode?.label ?? null, up: s.breadcrumbs.map((c) => c.root.label), following: __atlas.activity.useActivity.getState().following,
      dist: rig.cameraRig.targetDistance, status: document.querySelector('.status').innerText, rows: [...document.querySelectorAll('.tree [role=treeitem]')].map((r) => r.innerText.trim()), saved: localStorage.getItem('atlas:last-source') };
  });
  /** Opened, landed, and settled. */
  const at = async (root) => { const ok = await until((r) => window.__atlas?.store.getState().phase === 'idle' && __atlas.store.getState().currentRoot?.id === r, root); await wait(250); return ok; };
  const asked = () => page.evaluate(() => __desk.calls.map(([name, args]) => [name, args.config?.path ?? args.parentId ?? args.root ?? null]));
  const fresh = async (prepare, arg) => { await page.evaluate(() => localStorage.clear()); if (prepare) await page.evaluate(prepare, arg); await page.reload(); await until(() => window.__atlas); await wait(400); };
  const goTo = async (id) => { await page.evaluate(async (p) => { const { goToNode, untilIdle } = await import('/src/state/navigation.ts'); await untilIdle(); await goToNode(__atlas.searchIndex.nodeOf(p)); }, id); return at(id); };
  const mark = (path, kind = 'modified') => page.evaluate(([p, k]) => __desk.edit(p, k), [path, kind]);
  const away = () => page.mouse.move(400, 15);
  const dist = () => page.evaluate(() => __atlas.rig.cameraRig.targetDistance);

  // First run
  await page.setViewportSize({ width: 1400, height: 900 }); await fresh();
  check('first run asks for a folder and says what Atlas is for', (await start.count()) === 1 && /coding agent/.test(await start.innerText()), await st());
  await wait(800); const calls = await asked();
  check('nothing was read or watched behind it', calls.length === 0 && (await st()).root === undefined && (await st()).status === '', [calls, await st()]);
  check('the choose button has the focus', (await page.evaluate(() => document.activeElement.textContent)) === 'Choose a project folder');
  check('there is nothing to go back to', (await button('Back to the open folder').count()) === 0);
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await wait(200); check('Escape stays while nothing is open', (await start.count()) === 1);
  await shot('first');

  // Choose and cancel
  await page.evaluate(() => { __desk.picks = null; }); await button('Choose a project folder').click(); await wait(300);
  check('cancelling the picker stays on the start screen', (await start.count()) === 1 && (await st()).root === undefined && (await page.locator('.failure').count()) === 0, await st());
  await page.evaluate((p) => { __desk.picks = p; }, LAMP); await button('Choose a project folder').click();
  check('choosing a folder opens it', (await at(LAMP)) && (await start.count()) === 0, await st());
  check('and it is the only folder read at the top', (await asked()).filter(([n]) => n === 'open_source').length === 1, await asked());

  // The next run, recents, missing folders
  await page.reload(); check('the next run opens it straight away', (await at(LAMP)) && (await start.count()) === 0 && !(await asked()).some(([, p]) => p === '' || p === '/home/dev'), await asked());
  await button('Change folder').click(); await wait(200);
  check('Change folder lists it with its path', (await start.locator('section li').allTextContents()).join('|') === `lampOpen now${LAMP}/home/dev/lamp`, await start.locator('section li').allTextContents());
  await page.keyboard.press('Escape'); check('Escape returns to the open folder', (await start.count()) === 0 && (await st()).root === LAMP);
  check('and the focus to the button', (await page.evaluate(() => document.activeElement.textContent)) === 'Change folder');
  await button('Change folder').click(); await button('Look around my home folder').click(); check('the home folder opens', await at('/home/dev'), await st());
  await button('Change folder').click(); await button('Type a path').click(); await page.keyboard.type(`"${LAMP}/src"`); await page.keyboard.press('Enter'); check('a typed path opens', await at(`${LAMP}/src`), await st());
  for (const dir of ['docs', 'tests', 'assets', 'src/ui', 'src/light']) await page.evaluate(async (p) => { const { loadSource } = await import('/src/state/navigation.ts'); await loadSource({ type: 'filesystem', path: p }); }, `${LAMP}/${dir}`);
  await button('Change folder').click(); const names = (await start.locator('section li button .name').allInnerTexts()).join();
  check('five recent folders, latest first', names === 'light,ui,assets,tests,docs', names);
  await page.evaluate((p) => { for (const f of [...__desk.files.keys()]) if (f.startsWith(p)) __desk.files.delete(f); }, `${LAMP}/docs/`);
  await start.locator('section li button', { hasText: 'docs' }).click(); await wait(300);
  check('a missing recent folder is explained', /Couldn.t open docs\. Not found: \/home\/dev\/lamp\/docs/.test(await start.locator('section li', { hasText: 'docs' }).innerText()) && (await start.count()) === 1, await start.innerText()); await shot('missing');
  await button('Remove from this list').click(); check('and can be removed', !(await start.innerText()).includes('docs') && (await start.locator('section li').count()) === 4, await start.innerText());
  check('the open folder stayed', (await st()).root === `${LAMP}/src/light`); await button('Back to the open folder').click(); check('the close button returns to it', (await start.count()) === 0);

  await fresh(() => localStorage.setItem('atlas:last-source', '{"type":"filesystem","path":"/home/dev/gone"}'));
  check('a saved folder that is gone brings the start screen and the reason', (await start.count()) === 1 && /Couldn.t open gone\. Not found: \/home\/dev\/gone/.test(await start.locator('section li').innerText()) && (await st()).root === undefined, await start.innerText());
  await button('Remove from this list').click(); await page.reload(); await start.waitFor(); await wait(300); check('once removed, the next run asks without a complaint', (await page.locator('.failure').count()) === 0 && (await start.locator('section li').count()) === 0);
  await fresh((p) => localStorage.setItem('atlas:last-source', JSON.stringify({ type: 'filesystem', path: p })), LAMP); check('a folder saved by an older version opens', await at(LAMP), await st());
  await button('Change folder').click(); check('and starts the list, once', (await start.locator('section li').count()) === 1); await page.keyboard.press('Escape');

  // An older version saved the home folder by itself, without a list
  await fresh(() => localStorage.setItem('atlas:last-source', '{"type":"filesystem","path":""}')); check('a home folder nobody chose is not opened', (await start.count()) === 1 && (await st()).root === undefined && (await page.locator('.failure').count()) === 0, await st());
  await button('Look around my home folder').click(); await at('/home/dev'); await page.reload(); check('once chosen, it is', (await at('/home/dev')) && (await start.count()) === 0, await st());

  // Switching folders quickly. What is on screen must be what the backend serves, with the baseline it had.
  await fresh((p) => localStorage.setItem('atlas:last-source', JSON.stringify({ type: 'filesystem', path: p })), `${LAMP}/src`); await at(`${LAMP}/src`); await wait(300);
  const load = (path, ms = 0) => page.evaluate(([p, slow]) => { __desk.slow.set(p, slow); window.__load = import('/src/state/navigation.ts').then((n) => n.loadSource({ type: 'filesystem', path: p })); }, [path, ms]);
  const loaded = () => page.evaluate(() => window.__load);
  const served = () => page.evaluate(async (root) => {
    const { adapter, store } = __atlas; const file = `${root}/light/dim.ts`; const said = [store.getState().currentRoot?.id, __desk.calls.filter(([n]) => n === 'watch_start').length];
    for (const ask of [() => adapter.preview(file), () => adapter.changeCounts([file]), () => adapter.listChildren(root), () => adapter.diff(file)]) await ask().catch((e) => said.push(String(e)));
    return [...said, __desk.compared];
  }, `${LAMP}/src`);
  const before = await served();
  const stays = async (name) => { const now = await served(); check(name, now.join() === before.join() && now[0] === `${LAMP}/src`, { before, now }); };
  await load(`${LAMP}/docs`, 600); await wait(150); await stays('while another folder opens, the open one is still served');
  await load(`${LAMP}/src`); await loaded(); await wait(700); await stays('going back before it opened keeps the baseline');
  await load(`${LAMP}/docs`, 600); await wait(150); await load('/home/dev/gone'); await loaded(); await wait(700); await stays('and so does a third folder that fails to open');
  await page.evaluate((p) => { __desk.broken = p; }, `${LAMP}/docs`); await load(`${LAMP}/docs`); await loaded(); await wait(200); await stays('and one that fails while it is listed'); await page.evaluate(() => { __desk.broken = null; });
  await load(`${LAMP}/src`); await loaded(); await wait(200); await stays('and opening the same folder again'); check('and nothing is left loading', (await st()).status === '', await st());
  await load(`${LAMP}/docs`); await loaded(); await at(`${LAMP}/docs`); check('the other folder is served once it is open', (await page.evaluate((p) => __atlas.adapter.preview(p).then((v) => v.kind), `${LAMP}/docs/parts.md`)) === 'text');
  await load(LAMP); await loaded(); await at(LAMP);

  const parents = await page.evaluate(async () => { const { parentPath, isInside } = await import('/src/state/paths.ts'); const share = '\\\\nas\\work\\'; return [...['a.txt', 'sub\\a.txt', ''].map((p) => parentPath(share + p)), parentPath('C:\\a.txt'), parentPath('C:\\'), parentPath('/a'), parentPath('/a/b'), isInside(`${share}a.txt`, share)]; });
  check('the top of a drive or a share keeps its separator', parents.join() === '\\\\nas\\work\\,\\\\nas\\work\\sub,\\\\nas\\work\\,C:\\,C:\\,/,/a,true', parents);

  // Outline
  await row('src').click(); await at(`${LAMP}/src`); await row('light').click(); await at(`${LAMP}/src/light`);
  check('outline: way down, folders beside it, and what is inside', (await st()).rows.join() === 'lamp,assets,docs,src,light,colour.ts,curve.ts,dim.ts,ui,tests', (await st()).rows);
  check('the open folder is marked', (await page.locator('.tree [aria-current]').innerText()) === 'light');
  const seen = await page.evaluate(() => { window.__phases = []; const { store } = __atlas; store.subscribe((s) => { const last = __phases.at(-1); const now = `${s.phase} ${s.currentRoot.label}`; if (last !== now) __phases.push(now); }); });
  await row('ui').click(); check('one click reaches the folder beside this one', await at(`${LAMP}/src/ui`), await st());
  const phases = await page.evaluate(() => __phases.join()); check('it travels there through the parent', /collapsing light,collapsing src,idle src,charging src,bursting src/.test(phases), [seen, phases]);
  await row('tests').click(); check('and a folder beside an ancestor', (await at(`${LAMP}/tests`)) && (await st()).up.join() === 'lamp', await st());
  await row('src').click(); await wait(150); await row('docs').click(); check('a second click during the move wins', await at(`${LAMP}/docs`), await st()); await wait(1500); check('and it stays there', (await st()).root === `${LAMP}/docs`, await st());
  await page.evaluate((p) => { const { adapter } = __atlas; const real = adapter.listChildren.bind(adapter); adapter.listChildren = (id) => (id === p ? new Promise(() => {}) : real(id)); }, `${LAMP}/assets`);
  await row('assets').click(); await wait(1500); await row('tests').click(); check('a folder that never opens does not block the next pick', await at(`${LAMP}/tests`), await st()); await page.evaluate(() => { delete __atlas.adapter.listChildren; });
  await page.emulateMedia({ reducedMotion: 'reduce' }); await row('src').click(); check('it also works with reduced motion', (await at(`${LAMP}/src`)) && (await st()).up.join() === 'lamp', await st()); await page.emulateMedia({ reducedMotion: null });
  await row('lamp').click(); check('clicking the top goes up', await at(LAMP), await st());
  await row('README.md').click(); await wait(300); check('clicking a file shows it', (await st()).detail === 'README.md' && (await row('README.md').getAttribute('aria-selected')) === 'true', await st());
  await button('Close README.md').click(); check('the first button says it closes the file, and does', (await st()).detail === null && (await st()).root === LAMP);

  await away(); await wait(900); await row('assets').hover(); check('hovering a row lights its node', (await st()).hovered === `${LAMP}/assets`, await st());
  await away(); await wait(100); check('and leaving it stops that', (await st()).hovered === null, await st());
  const name = await page.locator('.labels > div:visible', { hasText: /^tests$/ }).boundingBox(); await page.mouse.move(name.x + name.width / 2, name.y + name.height / 2); await wait(150);
  check('hovering a node lights its row', /\blit\b/.test(await row('tests').getAttribute('class')), await st()); await away();

  await mark('src/light/dim.ts'); await wait(300); const edited = await page.locator('.tree .folder', { has: page.locator('.edited') }).locator('.name').allInnerTexts(); check('folders holding edited files are marked', edited.join() === 'lamp,src', edited);
  await button('Follow').click(); await wait(200); await row('assets').click(); check('a click in the outline stops Follow', !(await st()).following && (await at(`${LAMP}/assets`)), await st());
  await page.locator('.tree').evaluate((e) => { e.scrollTop = e.scrollHeight; }); await wait(100); // Below the 24 files of assets, so not drawn yet.
  await row('src').click(); await at(`${LAMP}/src`); await row('light').click(); await at(`${LAMP}/src/light`); check('and so are the files', (await page.getByRole('treeitem', { name: /^dim.ts ?, edited$/ }).count()) === 1, (await st()).rows);

  // Keyboard
  const angle = () => page.evaluate(() => __atlas.rig.cameraRig.orientation.toArray().join()); await wait(1200);
  await page.locator('.tree').focus(); const q = await angle(); await page.keyboard.press('ArrowDown'); await wait(150); let s = await st();
  check('arrow down moves in the outline and lights the node', s.hovered === `${LAMP}/src/light/colour.ts` && (await page.locator('.tree .active').innerText()) === 'colour.ts', s);
  check('it does not turn the scene', q === (await angle()));
  check('the list points at the row', (await page.evaluate(() => document.getElementById(document.querySelector('.tree').getAttribute('aria-activedescendant')).innerText)) === 'colour.ts'); await shot('keys');
  await page.keyboard.press('Enter'); await wait(300); check('Enter shows a file', (await st()).detail === 'colour.ts', await st()); await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('Enter'); check('left goes to the parent row, Enter opens it', await at(`${LAMP}/src`), await st());
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); check('right goes into the open folder, then into the next', await at(`${LAMP}/src/light`), await st());
  await page.keyboard.press('Backspace'); check('Backspace still goes up', await at(`${LAMP}/src`), await st());
  await page.keyboard.press('Home'); await page.keyboard.press('Enter'); check('Home and Enter go to the top', await at(LAMP), await st());

  // Buttons
  check('at the top, Up is off', (await button('Up').getAttribute('aria-disabled')) === 'true'); await row('docs').click(); await at(`${LAMP}/docs`);
  let d = await dist(); await button('Zoom in').click(); check('zoom in', (await dist()) < d); await button('Zoom out').click(); await button('Zoom out').click(); check('zoom out', (await dist()) > d);
  await button('Reset view').click(); await wait(100); check('reset view', Math.abs((await dist()) - d) < 0.01, [d, await dist()]);
  await button('Up to lamp').click(); check('Up to the parent', await at(LAMP), await st());

  await page.locator('.search input').fill('curve'); await wait(100); const found = await page.locator('.search li .path-text').first().textContent(); check('a search result says where it is, from the open folder', found === 'src/light', found); await page.keyboard.press('Escape');

  // Moves asked for while another is running
  const deep = () => goTo(`${LAMP}/src/light`);
  const find = async (text) => { await page.locator('.search input').fill(text); await wait(50); await page.keyboard.press('Enter'); };
  await row('assets').click(); await wait(120); await find('curve.ts'); check('search during a move opens the file after it', (await until(() => __atlas.store.getState().detailNode?.label === 'curve.ts')) && (await at(`${LAMP}/src/light`)), await st());
  await deep(); await row('ui').click(); await wait(500); await find('tests'); check('and a folder', await at(`${LAMP}/tests`), await st()); await wait(900); check('which stays open', (await st()).root === `${LAMP}/tests`, await st());
  const up = page.locator('.scene-bar .back');
  await deep(); const said = [await up.innerText()]; await up.click(); await wait(100); said.push(await up.innerText()); await wait(250); await up.click(); await wait(50); said.push(await up.innerText());
  check('two quick clicks on Up go up two levels', (await at(LAMP)) && (await st()).up.length === 0, await st()); await wait(1200); check('and no further', (await st()).root === LAMP, await st());
  check('the label says where the next click leads', said.join() === 'Up to src,Up to lamp,Up', said);
  await row('src').click(); await wait(100); said.length = 0; said.push(await up.innerText()); await up.click(); check('during an open, Up leads back out of it', said[0] === 'Up to lamp' && (await at(LAMP)), [said, await st()]);
  await deep(); await page.keyboard.press('Backspace'); await wait(350); await page.keyboard.press('Backspace'); check('so does Backspace', (await at(LAMP)), await st());
  await deep(); await page.mouse.click(700, 100, { button: 'right' }); await wait(350); await page.mouse.click(700, 100, { button: 'right' }); check('and right-click', (await at(LAMP)), await st());
  await deep(); await page.keyboard.press('Backspace'); await wait(1200); check('one press goes up one level', (await st()).root === `${LAMP}/src` && (await st()).phase === 'idle', await st());
  await row('light').click(); await wait(450); await page.keyboard.press('Backspace'); await wait(2200); check('a press while a folder unfolds closes that one only', (await st()).root === `${LAMP}/src` && (await st()).phase === 'idle', await st());
  await deep(); for (let i = 0; i < 6; i++) { await page.keyboard.press('Backspace'); await wait(60); } await at(LAMP); await wait(1200); check('many presses stop at the top', (await st()).root === LAMP && (await st()).phase === 'idle', await st());
  await row('src').click(); check('and are forgotten there', (await at(`${LAMP}/src`)) && (await wait(1000), (await st()).root) === `${LAMP}/src`, await st()); await page.locator('.path ol button').first().click(); await at(LAMP);

  // Hiding
  await page.keyboard.press('l'); await wait(100); check('L hides the outline', (await page.locator('.outline').count()) === 0 && (await button('Show outline').count()) === 1);
  await page.reload(); await at(LAMP); check('remembered after a reload', (await page.locator('.outline').count()) === 0);
  await button('Show outline').click(); check('the button shows it', (await page.locator('.outline').count()) === 1);
  await page.setViewportSize({ width: 1000, height: 700 }); await page.reload(); await at(LAMP); check('a choice holds in a narrow window', (await page.locator('.outline').count()) === 1);
  await page.evaluate(() => localStorage.removeItem('atlas:outline')); await page.reload(); await at(LAMP); check('without one, a narrow window starts with it hidden', (await page.locator('.outline').count()) === 0); await page.keyboard.press('l');

  // Room at 1000 x 700
  await row('src').click(); await at(`${LAMP}/src`); for (const f of ['src/main.ts', 'src/ui/panel.ts', 'docs/parts.md', 'tests/dim.test.ts', 'assets/icon-3.svg', 'src/light/dim.ts', 'package.json']) await mark(f);
  await wait(500); await row('main.ts').click(); await wait(500);
  const boxes = () => page.evaluate(() => {
    const parts = ['.path', '.outline', '.activity', '.tools', '.detail', '.hands, .hands-message', '.status p', '.scene-bar', 'footer > div:last-child'].map((q) => [q, document.querySelector(q)?.getBoundingClientRect()]).filter(([, r]) => r);
    const clash = parts.flatMap(([a, p], i) => parts.slice(i + 1).filter(([, r]) => p.left < r.right && r.left < p.right && p.top < r.bottom && r.top < p.bottom).map(([b]) => `${a} on ${b}`));
    const share = document.querySelector('.activity').offsetHeight / document.querySelector('.here').offsetHeight;
    return { found: parts.length, clash, share, outside: parts.filter(([, r]) => r.left < 0 || r.right > innerWidth || r.bottom > innerHeight).map(([q]) => q) };
  });
  await page.evaluate(() => __atlas.store.getState().notify('A notice long enough to need more than one line between the two panels')); await wait(100);
  let b = await boxes(); check('nothing overlaps at 1000 x 700 with a file open', b.found === 8 && b.clash.length === 0 && b.outside.length === 0 && b.share < 0.67, b); await shot('small');
  await page.evaluate(() => __atlas.hands.useHands.setState({ status: 'starting' })); await wait(200); b = await boxes(); check('nor with the hands view', b.found === 9 && b.clash.length === 0, b); await page.evaluate(() => __atlas.hands.useHands.setState({ status: 'off' }));
  for (const [width, height] of [[1400, 900], [1000, 700]]) {
    await page.setViewportSize({ width, height }); await page.keyboard.press('Escape'); await goTo(LAMP); await away();
    await page.evaluate(() => __atlas.hands.useHands.setState({ status: 'on' })); await button('Reset view').click(); await wait(2500);
    const covered = () => page.evaluate(async () => {
      const { spotOf } = await import('/src/scene/pick.ts'); const r = document.querySelector('.hands').getBoundingClientRect();
      return __atlas.store.getState().currentNodes.filter((n) => { const p = spotOf(n); return p.x + p.radius > r.left && p.x - p.radius < r.right && p.y + p.radius > r.top && p.y - p.radius < r.bottom; }).map((n) => n.label);
    });
    const names = await page.locator('.labels > div:visible').count(); check(`with hands on, every name is there at ${width}`, names === 7, names); await shot(`hands-${width}`);
    const under = await covered(); await row('assets').click(); await at(`${LAMP}/assets`); await wait(1500); under.push(...(await covered())); check(`and nothing is behind their view at ${width}`, under.length === 0, under); await shot(`hands-full-${width}`);
    await goTo(`${LAMP}/src`); await row('main.ts').click(); await wait(400); b = await boxes(); check(`and no panel at ${width}`, b.found === 8 && b.clash.length === 0 && b.outside.length === 0, b); await shot(`hands-file-${width}`);
    await page.evaluate(() => __atlas.hands.useHands.setState({ status: 'off' })); await wait(100);
    await page.keyboard.press('?'); await wait(150); const fit = await help.evaluate((d) => ({ content: d.scrollHeight, room: d.clientHeight })); check(`help fits at ${width}`, fit.content <= fit.room, fit); await shot(`help-${width}`); await page.keyboard.press('Escape');
  }
  await page.keyboard.press('Escape'); await page.setViewportSize({ width: 1400, height: 900 });

  // A folder of 5000
  await page.evaluate((root) => { for (let i = 1; i <= 5000; i++) __desk.files.set(`${root}/huge/part-${String(i).padStart(4, '0')}.txt`, { text: 'x', size: 1, modified: 1.79e9 }); }, LAMP);
  await page.reload(); await page.evaluate((root) => { for (let i = 1; i <= 5000; i++) __desk.files.set(`${root}/huge/part-${String(i).padStart(4, '0')}.txt`, { text: 'x', size: 1, modified: 1.79e9 }); }, LAMP);
  await page.evaluate(async (p) => { const { loadSource } = await import('/src/state/navigation.ts'); await loadSource({ type: 'filesystem', path: p }); }, LAMP); await at(LAMP);
  await row('huge').click(); await at(`${LAMP}/huge`); s = await st(); check('5000 items: only the rows in sight exist', s.rows.length < 60 && s.rows.length > 10, s.rows.length);
  const cost = await page.evaluate(async () => { const el = document.querySelector('.tree'); const long = []; const o = new PerformanceObserver((l) => long.push(...l.getEntries().map((e) => e.duration))); o.observe({ type: 'longtask' }); const t = performance.now(); let n = 0; while (performance.now() - t < 1500) { el.scrollTop += 900; n++; await new Promise(requestAnimationFrame); } o.disconnect(); return { frames: n, worst: Math.max(0, ...long), at: el.scrollTop, rows: el.querySelectorAll('[role=treeitem]').length }; });
  check('it scrolls without long stops', cost.worst < 200 && cost.rows > 10 && cost.rows < 60, cost);
  await page.locator('.tree').focus(); await page.keyboard.press('End'); await wait(200); check('End reaches the last row', /tests/.test((await st()).rows.at(-1)) && (await page.locator('.tree .active').innerText()) === 'tests', (await st()).rows);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); await wait(100); const last = await page.locator('.tree .active').innerText(); await page.keyboard.press('Enter'); await wait(500); check('a file past the first 200 opens from here', (await st()).detail === last && /part-/.test(last), [last, await st()]); await page.keyboard.press('Escape');

  await page.evaluate(() => { const c = { id: 'abc', parent_id: null, node_type: 'commit', label: 'Fix the lamp', metadata: {} }; __atlas.store.getState().setLevel({ root: c, nodes: [{ ...c, id: 'abd' }], total: 1 }, []); }); await wait(200);
  check('git history has no outline', (await page.locator('.outline').count()) === 0 && (await button('Show outline').count()) === 0); await page.reload(); await at(LAMP);

  // Help
  await page.keyboard.press('?'); await wait(150); const text = await help.innerText(); check('? opens help', ['Mouse', 'Keyboard', 'Hands', 'What you see', 'Bigger', 'Brighter'].every((w) => text.includes(w)), text);
  s = await st(); await page.keyboard.press('Backspace'); await page.keyboard.press('l'); await wait(200); check('keys do nothing to the scene behind it', (await st()).root === s.root && (await page.locator('.outline').count()) === 1);
  await page.keyboard.press('Escape'); check('Escape closes it', (await help.count()) === 0);
  await button('Help').click(); check('the button opens it', (await help.count()) === 1 && (await page.evaluate(() => document.activeElement.getAttribute('aria-label'))) === 'Close help'); await button('Close help').click(); check('closing gives the focus back', (await page.evaluate(() => document.activeElement.getAttribute('aria-label'))) === 'Help');
  await page.keyboard.press('/'); await page.keyboard.type('?'); check('? can be typed in search', (await help.count()) === 0 && (await page.inputValue('.search input')) === '?');

  check('no console errors', errors.length === 0, errors);
  return out.join('\n');
}
