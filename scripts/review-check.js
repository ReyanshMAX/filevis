/**
 * The recap, the diff in the file panel and the review, checked against `npm run dev` with the
 * pretend desktop backend. Takes about 70 s.
 *   DESKTOP=1 node scripts/run-check.mjs scripts/review-check.js
 * Backend calls can be held back with window.__hold, to test slow and overtaken answers.
 */
// prettier-ignore
async (page) => {
  const out = [];
  const errors = [];
  const check = (name, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` got ${JSON.stringify(got)}`}`);
  const listen = (p) => {
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 300)));
  };
  listen(page);
  const ROOT = '/home/dev/lamp';
  const wait = (ms) => page.waitForTimeout(ms);
  const until = (fn, arg, timeout = 8000) => page.waitForFunction(fn, arg, { timeout, polling: 50 }).then(() => true, () => false);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.getByRole('tab', { name, exact: true });
  const row = (name) => page.locator('.activity li button', { has: page.locator('span:first-child', { hasText: new RegExp(`^${name.replaceAll('.', '\\.')}$`) }) });
  const text = async (selector) => ((await page.locator(selector).count()) ? (await page.locator(selector).first().innerText()).replace(/\s+/g, ' ').trim() : null);
  const edit = (path, kind = 'modified', body) => page.evaluate(([p, k, b]) => window.__desk.edit(p, k, b), [path, kind, body]);

  /** Load the project at ROOT afresh, with a wrapped backend and helpers in the page. */
  const load = async (p = page) => {
    await p.evaluate((path) => localStorage.setItem('atlas:last-source', JSON.stringify({ type: 'filesystem', path })), ROOT);
    await p.reload();
    await p.waitForFunction((r) => window.__atlas?.store.getState().currentRoot?.id === r && window.__atlas.store.getState().phase === 'idle' && window.__atlas.activity.useActivity.getState().watching, ROOT);
    await p.evaluate(() => {
      const inner = window.__TAURI_INTERNALS__;
      const invoke = inner.invoke;
      window.__hold = {}; // command to milliseconds, or to a function of the arguments
      window.__fail = {}; // command to what it rejects with
      window.__open = {}; window.__most = {}; window.__times = {};
      inner.invoke = async (name, args) => {
        __open[name] = (__open[name] ?? 0) + 1; __most[name] = Math.max(__most[name] ?? 0, __open[name]);
        (__times[name] ??= []).push(performance.now());
        try {
          // The answer is taken first, so a slow one is also an old one.
          const answer = window.__fail[name] ? null : await invoke(name, args);
          const hold = window.__hold[name]; const ms = typeof hold === 'function' ? hold(args) : hold;
          if (ms) await new Promise((r) => setTimeout(r, ms));
          if (window.__fail[name]) throw window.__fail[name];
          return answer;
        } finally { __open[name]--; }
      };
      const line = (kind, before, after, text) => ({ kind, before, after, text });
      /** A diff that adds and removes this many lines. */
      window.__diff = (path, added, removed, more = {}) => {
        const lines = [
          line('same', 1, 1, 'first line'),
          ...Array.from({ length: Math.min(removed, 200) }, (_, i) => line('removed', i + 2, null, `old ${i + 1}`)),
          ...Array.from({ length: Math.min(added, 200) }, (_, i) => line('added', null, i + 2, `new ${i + 1}`)),
        ];
        window.__desk.diffs.set(`${__desk.ROOT}/${path}`, { kind: 'diff', hunks: [lines], added, removed, truncated: false, base: 'abc1234', ...more });
      };
      window.__line = line;
    });
  };
  const st = () => page.evaluate(() => {
    const s = __atlas.store.getState(); const r = __atlas.review.useReview.getState(); const a = __atlas.activity.useActivity.getState();
    return { root: s.currentRoot?.id, detail: s.detailNode?.id ?? null, selected: s.selectedId, phase: s.phase, following: a.following, edits: a.edits.length, files: r.files, open: r.open, index: r.index, panel: document.querySelector('.detail h2')?.innerText ?? null, position: document.querySelector('.review-bar span')?.innerText ?? null };
  });
  const landed = (path) => until((id) => __atlas.store.getState().detailNode?.id === id && __atlas.store.getState().phase === 'idle', `${ROOT}/${path}`);
  /** How far the node is turned to the viewer, from -1 to 1. The view tilts only so far, so not always 1. */
  const facing = (path) => page.evaluate((id) => { const p = __atlas.positionsMap.get(id); return p ? p.clone().normalize().applyQuaternion(__atlas.rig.cameraRig.orientation).z : null; }, `${ROOT}/${path}`);

  // The recap.
  await load();
  check('before the first edit it says that it is watching', (await text('.activity')) === 'Watching lamp Follow Files that change will appear here' && (await page.locator('.activity li, .activity .review, .activity .again').count()) === 0, await text('.activity'));
  await page.evaluate(() => { __diff('src/light/dim.ts', 12, 3); __diff('src/ui/panel.ts', 100, 30); __diff('src/ui/button.ts', 0, 1); __diff('src/light/glow.ts', 8, 0); __diff('src/settings.ts', 1, 1); });
  for (const [path, kind] of [['src/light/dim.ts'], ['src/ui/panel.ts'], ['src/ui/button.ts', 'removed'], ['src/light/glow.ts', 'created'], ['src/settings.ts'], ['assets/icon-1.svg'], ['scratch.txt', 'created']]) await edit(path, kind);
  check('the total counts files and lines', await until(() => /7 files changed \+121 −35/.test(document.querySelector('.activity .total')?.innerText.replace(/\s+/g, ' '))), await text('.activity .total'));
  check('a row has its own count, also for screen readers', /^dim\.ts \+12 −3 .*Edited in src\/light/.test((await row('dim.ts').innerText()).replace(/\s+/g, ' ')) && /12 lines added, 3 removed/.test(await row('dim.ts').textContent()), await row('dim.ts').innerText());
  check('created and deleted files say so', /Created in\s+src\/light/.test(await row('glow.ts').innerText()) && /Deleted in\s+src\/ui/.test(await row('button.ts').innerText()));
  check('a file without a diff shows as edited, without a count', /Edited in\s+assets/.test(await row('icon-1.svg').innerText()) && (await row('icon-1.svg').locator('.line-count').count()) === 0, await row('icon-1.svg').innerText());
  await page.evaluate(() => __diff('src/settings.ts', 0, 0));
  await edit('src/settings.ts'); await edit('scratch.txt', 'removed');
  check('files put back or created and deleted again no longer count', await until(() => /5 files changed \+120 −34/.test(document.querySelector('.activity .total').innerText.replace(/\s+/g, ' '))), await text('.activity .total'));
  check('and the list says what happened to them', /Back as it was in\s+src/.test(await row('settings.ts').innerText()) && /Created and deleted in\s+lamp/.test(await row('scratch.txt').innerText()), [await row('settings.ts').innerText(), await row('scratch.txt').innerText()]);
  check('the short announcement is there', /changed, last/.test(await page.locator('p.unseen[role=status]').first().innerText()));

  // Counting: rarely, one question at a time, old answers never last.
  await page.evaluate(() => { __hold.diff_counts = 700; __most = {}; __times = {}; });
  for (let i = 1; i <= 40; i++) { await page.evaluate((i) => __diff('src/light/dim.ts', i, 0), i); await edit('src/light/dim.ts'); await wait(50); }
  check('the last count wins', await until(() => /\+40\s/.test([...document.querySelectorAll('.activity li')].find((l) => /dim\.ts/.test(l.innerText)).innerText)), await row('dim.ts').innerText());
  let asked = await page.evaluate(() => ({ most: __most.diff_counts, calls: __times.diff_counts.length, gap: Math.min(...__times.diff_counts.slice(1).map((t, i) => t - __times.diff_counts[i])) }));
  check('one question at a time, at least a second apart', asked.most === 1 && asked.calls <= 5 && asked.gap > 1500, asked);
  await wait(2000); check('and none once all is counted', (await page.evaluate(() => __times.diff_counts.length)) === asked.calls);
  await page.evaluate(() => { __hold = {}; __fail.diff_counts = 'Unknown command: diff_counts'; });
  await edit('docs/wiring.md'); await wait(800);
  check('without counts, files still show as edited', /Edited in\s+docs/.test(await row('wiring.md').innerText()) && (await row('wiring.md').locator('.line-count').count()) === 0 && /6 files changed/.test(await text('.activity .total')), await text('.activity'));
  await page.evaluate(() => { __fail = {}; });

  // The panel.
  await page.evaluate(() => {
    const L = __line;
    __diff('src/light/dim.ts', 2, 1, { hunks: [
      [L('same', 1, 1, 'one'), L('removed', 2, null, '  two'), L('added', null, 2, '  TWO'), L('added', null, 3, `const long = '${'x'.repeat(300)}';`), L('same', 3, 4, 'three')],
      [L('same', 20, 21, 'twenty'), L('added', null, 22, 'more')],
    ], truncated: true, added: 900 });
  });
  await row('dim.ts').click(); await landed('src/light/dim.ts');
  check('an edited file opens at its changes', (await tab('Changes').getAttribute('aria-selected')) === 'true' && (await page.locator('.changes').isVisible()) && !(await page.locator('.preview').isVisible()));
  await until(() => document.querySelector('.changes table'));
  const rows = await page.evaluate(() => [...document.querySelectorAll('.changes tbody tr')].map((r) => [r.className, ...[...r.cells].map((c) => c.textContent)]));
  check('lines have both numbers, a sign and a spoken label', JSON.stringify(rows[1]) === '["removed","2","","−Removed","  two"]' && JSON.stringify(rows[2]) === '["added","","2","+Added","  TWO"]', rows.slice(0, 3));
  check('the gap between two places is marked', rows[5][0] === 'gap' && rows[5][1] === '16 lines not changed', rows[5]);
  check('it says how much changed, and that it was cut short', /\+900 −1/.test(await text('.views .line-count')) && /Too long to show in full/.test(await text('.changes')), await text('.changes'));
  check('it says what it is compared with', (await text('.base')) === 'Compared with commit abc1234, the last one when Atlas started watching. Includes work that was not committed then.', await text('.base'));
  check('long lines stay inside', await page.evaluate(() => { const c = document.querySelector('.changes'); return c.scrollWidth <= c.clientWidth; }));
  const contrast = await page.evaluate(() => {
    const rgb = (c) => { const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d'); g.fillStyle = '#040e18'; g.fillRect(0, 0, 1, 1); for (const one of [].concat(c)) { g.fillStyle = one; g.fillRect(0, 0, 1, 1); } return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const light = (c) => rgb(c).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    return ['added', 'removed'].flatMap((k) => { const r = document.querySelector(`.changes .${k}`); const back = getComputedStyle(r).backgroundColor; return [...r.cells].map((c) => (light(getComputedStyle(c).color) + 0.05) / (light(back) + 0.05)); }).map((v) => +v.toFixed(1));
  });
  check('text on every line has a contrast of 4.5 or more', Math.min(...contrast) >= 4.5, contrast);
  await page.evaluate(() => __diff('src/light/dim.ts', 2, 1, { base: '4b825dc' })); await edit('src/light/dim.ts');
  check('a repo without commits says so', await until(() => /had no commits when Atlas started watching/.test(document.querySelector('.base').innerText)) && !/cut short|too long/i.test(await text('.changes')), await text('.base'));
  await page.evaluate(() => __diff('src/light/dim.ts', 1, 1, { hunks: [[__line('same', 1, 1, 'one'), __line('removed', 2, null, 'end'), __line('added', null, 2, 'end')]] })); await edit('src/light/dim.ts');
  check('a change of only the line ending is explained', await until(() => /differ in how they end/.test(document.querySelector('.changes').innerText)), await text('.changes'));
  await page.evaluate(() => __diff('src/light/dim.ts', 900, 1)); await edit('src/light/dim.ts');
  await tab('Changes').focus(); await page.keyboard.press('ArrowRight');
  check('arrow keys switch the views', (await tab('File').getAttribute('aria-selected')) === 'true' && (await page.evaluate(() => document.activeElement.id)) === 'tab-file' && await until(() => document.querySelector('.preview pre')));
  const box = await page.evaluate(() => ({ reserved: __atlas.viewport.reserved('right'), left: document.querySelector('.detail').getBoundingClientRect().left, width: innerWidth }));
  check('the scene is told how much room the panel takes', Math.abs(box.reserved - (box.width - box.left)) < 1, box);
  await page.keyboard.press('Escape');
  check('and gets it back', (await page.evaluate(() => __atlas.viewport.reserved('right'))) === 0 && (await st()).detail === null, await st());

  await page.evaluate(async (id) => { const { focusNode } = await import('/src/state/navigation.ts'); await focusNode(__atlas.searchIndex.nodeOf(id)); }, `${ROOT}/src/light/curve.ts`); await landed('src/light/curve.ts');
  check('a file without edits opens as a file', (await tab('File').getAttribute('aria-selected')) === 'true' && /curve = /.test(await text('.preview')));
  await tab('Changes').click(); check('its changes give the reason', await until(() => /Nothing changed since watching started\./.test(document.querySelector('.changes').innerText)), await text('.changes'));
  await page.evaluate(() => { __fail.diff_file = 'Unknown command: diff_file'; });
  await row('panel.ts').click(); await landed('src/ui/panel.ts');
  check('a failing diff gives its reason and breaks nothing', await until(() => /Unknown command/.test(document.querySelector('.changes').innerText)) && (await tab('File').isVisible()), await text('.detail'));
  await page.evaluate(() => { __fail = {}; });

  // Refreshing a file that is being read.
  await page.evaluate(() => __diff('src/ui/panel.ts', 150, 30)); await edit('src/ui/panel.ts'); await until(() => document.querySelectorAll('.changes tr.added').length === 150);
  await page.evaluate(() => {
    document.querySelector('.changes').scrollTop = 900; __hold.diff_file = 600; window.__flashes = 0;
    new MutationObserver(() => { if (/Loading/.test(document.querySelector('.detail').innerText) || !document.querySelector('.changes table')) window.__flashes++; }).observe(document.querySelector('.detail'), { childList: true, subtree: true, characterData: true });
    __diff('src/ui/panel.ts', 160, 30);
  });
  const top = await page.evaluate(() => document.querySelector('.changes').scrollTop);
  await edit('src/ui/panel.ts'); await wait(200); await page.evaluate(() => __diff('src/ui/panel.ts', 170, 30)); await edit('src/ui/panel.ts');
  check('it shows the newest changes', await until(() => document.querySelectorAll('.changes tr.added').length === 170), await text('.views .line-count'));
  check('without flashing or losing the place', (await page.evaluate(() => __flashes)) === 0 && Math.abs((await page.evaluate(() => document.querySelector('.changes').scrollTop)) - top) < 1, [await page.evaluate(() => [__flashes, document.querySelector('.changes').scrollTop]), top]);
  await page.evaluate(() => { __hold.diff_file = ({ id }) => (id.endsWith('panel.ts') ? 1800 : 50); });
  await edit('src/ui/panel.ts'); await wait(100);
  await row('dim.ts').click(); await landed('src/light/dim.ts'); await wait(1900);
  check('an answer for another file is ignored', (await st()).panel === 'dim.ts' && /\+900 −1/.test(await text('.views .line-count')), await text('.detail'));
  await page.evaluate(() => { __hold = {}; });

  // Deleted files.
  await row('button.ts').click(); await landed('src/ui/button.ts'); await until(() => document.querySelector('.changes table'));
  let s = await st();
  check('a deleted file opens with what was in it', s.root === `${ROOT}/src/ui` && s.panel === 'button.ts' && (await page.locator('.changes tr.removed').count()) === 1 && /Deleted/.test(await text('.facts')), s);
  check('and can not be opened in an app', (await page.locator('.actions').count()) === 0);
  await tab('File').click(); check('File says that it was deleted', /This file was deleted/.test(await text('.preview')), await text('.preview'));
  await wait(700); check('it stays open when its folder is read again', (await st()).panel === 'button.ts');
  await row('panel.ts').click(); await landed('src/ui/panel.ts');
  await page.evaluate(() => __diff('src/ui/panel.ts', 0, 55)); await edit('src/ui/panel.ts', 'removed'); 
  await until((r) => __atlas.store.getState().currentRoot.id === r, `${ROOT}/src`); await landed('src/ui/panel.ts'); await until(() => document.querySelectorAll('.changes tr.removed').length === 55);
  s = await st(); check('a file deleted while shown, and its folder with it, turns into its last changes', s.panel === 'panel.ts' && /Deleted/.test(await text('.facts')) && (await page.locator('.changes tr.removed').count()) === 55, [s, await text('.detail')]);
  await row('dim.ts').click(); await landed('src/light/dim.ts'); await edit('src/light/dim.ts', 'removed'); await until(() => !document.querySelector('.actions')); await wait(700);
  check('one deleted from the open folder stays too', (await st()).panel === 'dim.ts' && /Deleted/.test(await text('.facts')), await st());
  await edit('src/light/dim.ts', 'created', 'export const dim = 2;\n'); check('and is a file again when it returns', await until(() => document.querySelector('.actions')) && (await st()).panel === 'dim.ts', await st());
  await page.keyboard.press('Escape');

  // The review.
  await load();
  await page.evaluate(() => { for (const [p, a, r] of [['src/ui/panel.ts', 5, 1], ['src/light/dim.ts', 12, 3], ['src/main.ts', 1, 1], ['README.md', 2, 0], ['src/ui/button.ts', 0, 1], ['tests/dim.test.ts', 4, 0], ['docs/parts.md', 0, 0]]) __diff(p, a, r); });
  for (const [path, kind] of [['src/ui/panel.ts'], ['tests/dim.test.ts'], ['src/light/dim.ts'], ['README.md'], ['src/ui/button.ts', 'removed'], ['src/main.ts'], ['docs/parts.md']]) await edit(path, kind);
  await until(() => /6 files changed/.test(document.querySelector('.activity .total')?.innerText));
  await button('Follow').click(); await wait(300);
  await button('Review 6 files').click();
  const ORDER = ['README.md', 'src/main.ts', 'src/light/dim.ts', 'src/ui/button.ts', 'src/ui/panel.ts', 'tests/dim.test.ts'].map((p) => `${ROOT}/${p}`);
  s = await st(); check('a review starts at the first file and turns Follow off', s.position === '1 of 6' && s.panel === 'README.md' && !s.following, s);
  check('it goes folder by folder, without files that ended up unchanged', JSON.stringify(s.files) === JSON.stringify(ORDER), s.files);
  await landed('README.md'); await wait(800); check('the scene turns to the file', (await facing('README.md')) > 0.9, await facing('README.md'));
  check('the keys are in the titles', (await button('Next').getAttribute('title')) === 'Next file. Key: N' && (await button('Previous').getAttribute('title')) === 'Previous file. Key: P');
  check('the focus is on Next, so Enter goes on', await page.evaluate(() => document.activeElement.innerText) === 'Next');
  await page.keyboard.press('p'); check('there is nothing before the first', (await st()).index === 0);
  await page.keyboard.press('Enter'); await landed('src/main.ts'); await wait(800);
  s = await st(); check('Next opens the folder on the way', s.root === `${ROOT}/src` && s.selected === `${ROOT}/src/main.ts` && (await facing('src/main.ts')) > 0.9, s);
  check('the file is marked in the list', (await page.locator('.activity [aria-current]').getAttribute('title')) === `${ROOT}/src/main.ts`);
  check('and announced', /^2 of 6: main\.ts in src\. 1 line added, 1 removed\.$/.test(await page.locator('p.unseen[role=status]').nth(1).innerText()), await page.locator('p.unseen[role=status]').nth(1).innerText());

  await page.evaluate(() => { __hold.adapter_list_children = 150; __hold.diff_file = () => Math.random() * 400; });
  for (const key of 'nnnpnnppn') await page.keyboard.press(key);
  s = await st(); check('fast presses move the panel at once', s.index === 4 && s.panel === 'panel.ts', s);
  await landed('src/ui/panel.ts'); await wait(1200); s = await st();
  check('and the scene ends on the same file', s.index === 4 && s.detail === ORDER[4] && s.root === `${ROOT}/src/ui` && s.panel === 'panel.ts' && (await facing('src/ui/panel.ts')) > 0.9 && /\+5 −1/.test(await text('.views .line-count')), [s, await text('.views .line-count')]);
  check('the focus is still on Next', await page.evaluate(() => document.activeElement.innerText) === 'Next');
  await page.evaluate(() => { __hold = {}; });

  await edit('assets/icon-3.svg'); await edit('src/light/dim.ts'); await edit('README.md', 'removed'); await wait(600);
  s = await st(); check('edits in the middle add to the end and move nothing', s.position === '5 of 7' && s.panel === 'panel.ts' && s.files[6] === `${ROOT}/assets/icon-3.svg`, s);
  await page.keyboard.press('n'); await page.keyboard.press('n'); await landed('assets/icon-3.svg');
  s = await st(); check('the last file offers Done', s.position === '7 of 7' && s.panel === 'icon-3.svg' && (await button('Done').isVisible()) && (await button('Next').count()) === 0, s);
  await wait(600); check('aloud as well', /This is the last file\.$/.test(await page.locator('p.unseen[role=status]').nth(1).innerText()));
  await edit('docs/wiring.md'); await wait(300); check('unless there is more by then', (await st()).position === '7 of 8' && (await button('Next').isVisible()), await st());
  for (let i = 0; i < 3; i++) await button('Previous').click();
  await landed('src/ui/button.ts'); s = await st(); check('Previous reaches a deleted file, in its folder', s.position === '4 of 8' && s.root === `${ROOT}/src/ui` && (await until(() => document.querySelectorAll('.changes tr.removed').length === 1)), s);

  await page.locator('.search input').focus(); await page.keyboard.type('n'); check('typing in the search does not step', (await st()).index === 3); await page.keyboard.press('Escape'); await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('n'); await landed('src/ui/panel.ts');
  await edit('src/ui/panel.ts', 'removed'); await page.evaluate(() => { for (const id of [...__desk.files.keys()]) if (id.includes('/src/ui/')) __desk.files.delete(id); });
  await until((r) => __atlas.store.getState().currentRoot.id === r && __atlas.store.getState().phase === 'idle', `${ROOT}/src`); await landed('src/ui/panel.ts');
  s = await st(); check('a folder deleted during the review does not end it', s.position === '5 of 8' && s.panel === 'panel.ts' && s.root === `${ROOT}/src`, s);

  for (const [width, height] of [[1000, 700], [1400, 900]]) {
    await page.setViewportSize({ width, height }); await page.keyboard.press('p'); await wait(900);
    const fit = await page.evaluate(() => { const d = document.querySelector('.detail').getBoundingClientRect(); const a = document.querySelector('.activity').getBoundingClientRect(); const c = document.querySelector('.changes').getBoundingClientRect(); const f = document.querySelector('footer div').getBoundingClientRect(); const ul = document.querySelector('.activity ul'); return { free: d.left - a.right, below: f.top - d.bottom, code: c.height, scrolls: ul.scrollHeight > ul.clientHeight, list: a.height / innerHeight, fits: document.querySelector('.detail').scrollHeight <= document.querySelector('.detail').clientHeight + 1 }; });
    check(`the panels leave room for the scene at ${width} x ${height}`, fit.free >= 290 && fit.below > 0 && fit.fits && fit.list <= 0.67, fit);
    await page.screenshot({ path: `.playwright-mcp/review-${width}.png` });
    await page.keyboard.press('n'); await wait(900);
  }

  const closes = (name, ok) => { check(name, !s.open && s.position === null && ok, s); };
  await page.evaluate(() => document.querySelector('.detail header button').click()); s = await st(); closes('closing the panel closes the review', s.panel === null);
  await page.locator('.review button').click(); await landed('src/ui/panel.ts'); await row('parts.md').click(); await landed('docs/parts.md');
  s = await st(); closes('so does opening a file that is not in it', s.panel === 'parts.md');
  await page.locator('.review button').click(); await page.keyboard.press('p'); await page.keyboard.press('p'); await page.keyboard.press('Escape'); await wait(1500);
  s = await st(); closes('closing in the middle of a move stays closed', s.panel === null && s.detail === null);
  await page.locator('.review button').click(); await landed('src/light/dim.ts'); await button('Follow').click(); await wait(200); s = await st(); closes('turning Follow on closes the review', s.following && s.panel === null); await button('Follow').click();

  // A long session.
  await page.evaluate(() => { for (let i = 0; i < 230; i++) __desk.edit(`many/file-${i}.txt`, 'created', 'x\n'); });
  await until(() => document.querySelectorAll('.activity li').length === 200); check('the list stops at 200 and says so', /Only the last 200 of 239 edited files are listed and counted\./.test(await text('.activity .cut')), await text('.activity .cut'));
  check('the list scrolls inside its panel', await page.evaluate(() => { const ul = document.querySelector('.activity ul'); return ul.scrollHeight > 3 * ul.clientHeight && ul.clientHeight > 60; }));

  // Another folder.
  await page.locator('.review button').click(); await wait(300);
  await page.evaluate(() => { __hold.diff_counts = 1500; __desk.edit('README.md', 'created'); }); await until(() => __open.diff_counts === 1);
  await page.evaluate(async () => { const { loadSource } = await import('/src/state/navigation.ts'); await loadSource({ type: 'filesystem', path: '/home/dev/notes' }); }); await wait(1800);
  s = await st(); const left = await page.evaluate(() => ({ counts: __atlas.activity.useActivity.getState().counts.size, seen: __atlas.activity.useActivity.getState().seen, spoken: [...document.querySelectorAll('p.unseen[role=status]')].map((p) => p.innerText).join('') }));
  check('another folder starts with nothing', s.edits === 0 && s.files.length === 0 && s.panel === null && (await page.locator('.activity li').count()) === 0 && /^Watching notes/.test(await text('.activity')) && left.counts === 0 && left.seen === 0 && left.spoken === '', [s, left]);

  // The demo has no changes to show.
  const elsewhere = await page.context().browser().newContext(); const demo = await elsewhere.newPage(); listen(demo);
  await demo.goto(page.url()); await demo.waitForFunction(() => window.__atlas?.store.getState().phase === 'idle' && window.__atlas.store.getState().currentRoot);
  await demo.waitForTimeout(1500); await demo.getByRole('button', { name: 'Replay sample edits' }).click(); await demo.locator('.activity li button').first().click(); await demo.locator('.preview pre').waitFor();
  check('the demo has no views, totals or review', (await demo.locator('[role=tab], .changes, .activity .total, .activity header, .activity .review, .activity .again, .line-count').count()) === 0 && /^Replay of sample edits/.test(await demo.locator('.activity').innerText()) && Math.round((await demo.locator('.detail').boundingBox()).width) === 352, await demo.locator('.detail').innerText());
  await elsewhere.close();

  check('no console errors', errors.length === 0, errors);
  return out.join('\n');
}
