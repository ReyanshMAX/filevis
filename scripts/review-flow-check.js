/**
 * How the list of edits and a review go on over time: pausing, starting over, leaving and
 * coming back, and finishing. On the pretend backend, takes about 45 s:
 *   DESKTOP=1 node scripts/run-check.mjs scripts/review-flow-check.js
 */
// prettier-ignore
async (page) => {
  const out = [];
  const errors = [];
  const check = (name, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` got ${JSON.stringify(got)}`}`);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 300)));
  page.setDefaultTimeout(3000);
  const ROOT = '/home/dev/lamp';
  const wait = (ms) => page.waitForTimeout(ms);
  const until = (fn, arg, timeout = 5000) => page.waitForFunction(fn, arg, { timeout, polling: 50 }).then(() => true, () => false);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const text = async (selector) => ((await page.locator(selector).count()) ? (await page.locator(selector).first().innerText()).replace(/\s+/g, ' ').trim() : null);
  const row = (name) => page.locator('.activity li button', { has: page.locator('span:first-child', { hasText: new RegExp(`^${name.replaceAll('.', '\\.')}$`) }) });
  const edit = (path, kind = 'modified') => page.evaluate(([p, k]) => { const id = `${__desk.ROOT}/${p}`; __desk.diffs.set(id, { kind: 'diff', added: 3, removed: 1, truncated: false, base: 'abc1234', hunks: [[{ kind: 'removed', before: 1, after: null, text: 'a' }, { kind: 'added', before: null, after: 1, text: 'b' }]] }); __desk.edit(p, k); }, [path, kind]);
  const landed = (path) => until((id) => __atlas.store.getState().detailNode?.id === id && __atlas.store.getState().phase === 'idle', `${ROOT}/${path}`);
  const names = () => page.locator('.activity li button > span:first-child').allInnerTexts();
  const position = () => text('.review-bar span');
  const watches = () => page.evaluate(() => __desk.calls.filter(([n]) => n === 'watch_start').map(([, a]) => a.keepBaseline));
  const load = async (files) => {
    await page.evaluate((path) => { localStorage.setItem('atlas:last-source', JSON.stringify({ type: 'filesystem', path })); localStorage.removeItem('atlas:live-edits'); }, ROOT);
    await page.reload();
    await until((r) => window.__atlas?.store.getState().currentRoot?.id === r && __atlas.store.getState().phase === 'idle' && __atlas.activity.useActivity.getState().watching, ROOT, 15000);
    await wait(300);
    for (const f of files) await edit(f);
    if (files.length > 0) await until((n) => __atlas.activity.useActivity.getState().counts.size === n, files.length);
  };
  /** One part of the check. A part that can't go on is one failure and does not stop the rest. */
  const part = async (name, run) => { try { await run(); } catch (e) { check(`${name}: could go on`, false, e.message.split('\n')[0]); } };
  const FIVE = ['src/ui/panel.ts', 'README.md', 'src/light/dim.ts', 'tests/dim.test.ts', 'src/main.ts'];
  const IN_ORDER = 'README.md,main.ts,dim.ts,panel.ts,dim.test.ts';

  await part('watching', async () => {
    await load([]);
    check('it says that it is watching, before the first edit', (await text('.activity')) === 'Watching lamp Follow Files that change will appear here', await text('.activity'));
    await button('Pause live edits').click(); await wait(100); check('paused, it says so and offers to go on', (await text('.activity')) === 'Paused Edits are not listed' && (await button('Resume live edits').count()) === 1, await text('.activity'));
  });

  await part('pausing', async () => {
    await load(FIVE); check('a new list has a baseline of its own', (await watches()).join() === 'false', await watches());
    await button(/^Review \d files$/).click(); await landed('README.md'); await page.keyboard.press('n'); await landed('src/main.ts');
    await edit('docs/wiring.md'); await button('Pause live edits').click(); await wait(1500);
    check('off keeps the list, the counts and the review', (await names()).length === 6 && (await position()) === '2 of 6' && /6 files changed \+18 −6/.test(await text('.activity .total')), [await names(), await position(), await text('.activity .total')]);
    check('and says that it is paused', /Paused/.test(await text('.activity')), await text('.activity')); await page.screenshot({ path: '.playwright-mcp/flow-paused.png' });
    check('the review goes on while paused', await page.keyboard.press('n').then(() => landed('src/light/dim.ts')) && /\+3 −1/.test(await text('.views .line-count')));
    await edit('src/settings.ts'); await wait(200); check('new edits are not listed then', (await names()).length === 6);
    await button('Resume live edits').click(); await wait(300); check('on again goes on with the same list and baseline', (await names()).length === 6 && (await watches()).join() === 'false,true' && (await position()) === '3 of 6' && !/Paused/.test(await text('.activity')), [await names(), await watches(), await position()]);
    await edit('src/settings.ts'); check('and lists new edits', await until(() => document.querySelectorAll('.activity li').length === 7));
  });

  await part('starting over', async () => {
    await load(FIVE);
    await button('Start over').click(); check('one click on Start over clears nothing', (await names()).length === 5 && /Clear these 5 files/.test(await text('.activity .question')), await text('.activity'));
    check('the safe answer has the focus', (await page.evaluate(() => document.activeElement.innerText)) === 'Keep'); await page.screenshot({ path: '.playwright-mcp/flow-question.png' });
    await page.keyboard.press('Enter'); check('Keep keeps it, and gives the focus back', (await names()).length === 5 && (await page.locator('.question').count()) === 0 && (await page.evaluate(() => document.activeElement.innerText)) === 'Start over');
    await button('Start over').dblclick(); check('a double click clears nothing either', (await names()).length === 5 && !(await page.evaluate(() => /Clear/.test(document.activeElement.innerText.slice(0, 5)))));
    if ((await page.locator('.question').count()) === 0) await button('Start over').click();
    await page.keyboard.press('Escape'); check('Escape keeps it as well', (await names()).length === 5 && (await page.locator('.question').count()) === 0);
    await row('dim.ts').click(); await landed('src/light/dim.ts'); await button('Start over').click(); await button('Clear').click(); await wait(300);
    check('Clear empties the list and watches on', (await names()).length === 0 && /^Watching lamp/.test(await text('.activity')) && (await page.locator('.detail').count()) === 0, await text('.activity'));
    check('with a new baseline', (await watches()).join() === 'false,false', await watches());
    await edit('docs/parts.md'); check('and lists what comes next', await until(() => /1 file changed \+3 −1/.test(document.querySelector('.activity .total')?.innerText.replace(/\s+/g, ' '))) && (await names()).join() === 'parts.md', await names());
  });

  await part('leaving and coming back', async () => {
    await load(FIVE); check('the list starts with the latest', (await names()).join() === 'main.ts,dim.test.ts,dim.ts,README.md,panel.ts', await names());
    await button(/^Review \d files$/).click(); await landed('README.md'); check('in a review it is in review order', (await names()).join() === IN_ORDER, await names());
    await page.keyboard.press('n'); await landed('src/main.ts'); await row('panel.ts').click(); await landed('src/ui/panel.ts');
    check('a click in the list goes to that place in the review', (await position()) === '4 of 5', await position());
    await page.screenshot({ path: '.playwright-mcp/flow-review.png' });
    const ticks = async () => (await page.locator('.activity li', { has: page.locator('.age .icon') }).locator('button > span:first-child').allInnerTexts()).sort().join();
    check('files seen are ticked', (await ticks()) === 'README.md,main.ts,panel.ts' && /Reviewed\./.test(await row('main.ts').textContent()) && !/Reviewed/.test(await row('dim.ts').textContent()), await ticks());
    await page.keyboard.press('Escape'); check('the button offers to go on', await button('Continue review, 4 of 5').isVisible()); await page.screenshot({ path: '.playwright-mcp/flow-continue.png' });
    await edit('src/main.ts'); await wait(200); check('a file edited after it was seen loses its tick', (await ticks()) === 'README.md,panel.ts', await ticks());
    await button('Continue review, 4 of 5').click(); check('and goes on there', (await landed('src/ui/panel.ts')) && (await position()) === '4 of 5', await position());
  });

  await part('finishing', async () => {
    await load(FIVE); await button(/^Review \d files$/).click(); for (let i = 0; i < 9; i++) await page.keyboard.press('n');
    await landed('tests/dim.test.ts'); await wait(300); check('fast presses stop at the last file', (await position()) === '5 of 5', await position());
    check('which offers Done', await button('Done').isVisible());
    await edit('src/main.ts'); await wait(700); await button('Done').click(); await wait(200);
    check('Done closes the review', (await page.locator('.detail').count()) === 0 && (await position()) === null);
    await button('Review 1 more').click(); check('then the button reviews what changed since', (await landed('src/main.ts')) && (await position()) === '1 of 1', await position());
    await wait(700); await button('Done').click(); await wait(200); check('and in the end all is reviewed', /Everything is reviewed/.test(await text('.activity')) && (await page.locator('.activity .review').count()) === 0, await text('.activity')); await page.screenshot({ path: '.playwright-mcp/flow-done.png' });
    check('aloud as well', /Everything is reviewed/.test(await page.locator('p.unseen[role=status]').nth(1).innerText()));
    await edit('docs/parts.md'); check('until something changes', await until(() => /Review 1 more/.test(document.querySelector('.activity').innerText)), await text('.activity'));
  });

  await part('a folder that never loads', async () => {
    const never = (path) => page.evaluate((p) => { const { adapter } = __atlas; const real = Object.getPrototypeOf(adapter).listChildren.bind(adapter); adapter.listChildren = (id) => (id === p ? new Promise(() => {}) : real(id)); }, `${ROOT}/${path}`);
    await load(FIVE); await never('assets'); await page.evaluate(async (id) => { const { store, commandBus } = __atlas; void store; commandBus.emit({ type: 'select', nodeId: id }); }, `${ROOT}/assets`);
    await until(() => __atlas.store.getState().phase === 'charging'); await button(/^Review \d files$/).click();
    check('one that is opening does not hold up the review', await landed('README.md'), await page.evaluate(() => __atlas.store.getState().phase));
    await load(FIVE); await never('src/deep'); await edit('src/deep/lost.ts', 'created'); await until((id) => __atlas.searchIndex.nodeOf(id), `${ROOT}/src/deep`);
    await button(/^Review \d files$/).click(); for (let i = 0; i < 2; i++) await page.keyboard.press('n'); await wait(1800);
    check('the panel shows a file in one that can not be read', (await text('.detail h2')) === 'lost.ts', await text('.detail h2'));
    await page.keyboard.press('n'); check('and the next file is reached', await landed('src/light/dim.ts'), await page.evaluate(() => __atlas.store.getState().detailNode?.id));
  });

  await part('room', async () => {
    for (const [width, height] of [[1000, 700], [1400, 900]]) {
      await page.setViewportSize({ width, height }); await page.evaluate(() => localStorage.setItem('atlas:outline', 'hidden')); await load(FIVE); await wait(1200);
      const at = await page.evaluate(() => { const r = document.querySelector('.activity').getBoundingClientRect(); const s = __atlas.store.getState(); return { right: r.right, reserved: __atlas.viewport.reserved('left'), shift: __atlas.viewport.sceneShift.x, root: s.currentRoot.label }; });
      check(`the scene makes room for the list at ${width} px without the outline`, at.reserved >= at.right && at.reserved <= at.right + 40 && Math.abs(at.shift - at.reserved / 2) < 2, at);
      await page.screenshot({ path: `.playwright-mcp/flow-${width}.png` });
    }
    await page.evaluate(() => localStorage.removeItem('atlas:outline'));
    await page.setViewportSize({ width: 1283, height: 780 }); await load(FIVE); await wait(300);
    const cut = await page.evaluate(() => { const ul = document.querySelector('.activity ul'); return { list: ul.scrollHeight - ul.clientHeight, tree: document.querySelector('.tree').clientHeight }; });
    check('five files fit beside the outline at 1283 x 780', cut.list <= 0 && cut.tree >= 84, cut);
    const places = () => page.evaluate(() => [...document.querySelectorAll('.scene-bar button, footer > :last-child button')].map((b) => Math.round(b.getBoundingClientRect().left)).join());
    const panel = () => page.evaluate(() => { const r = document.querySelector('.detail').getBoundingClientRect(); const n = [...document.querySelectorAll('.review-bar button')].map((b) => Math.round(b.getBoundingClientRect().left)); return [r.top, r.height, ...n].join(); });
    const closed = await places(); await button('Review 5 files').click(); await landed('README.md'); const sizes = [await panel()];
    check('the buttons of the bar stay where they are', (await places()) === closed, [closed, await places()]);
    for (const f of ['src/main.ts', 'src/light/dim.ts', 'src/ui/panel.ts', 'tests/dim.test.ts']) { await page.keyboard.press('n'); await landed(f); sizes.push(await panel()); }
    check('so do the panel, Previous and Next through a whole review', new Set(sizes).size === 1, sizes);
  });

  check('no console errors', errors.length === 0, errors);
  return out.join('\n');
}
