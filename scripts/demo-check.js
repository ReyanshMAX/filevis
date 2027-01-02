/**
 * Checks a deployed or built demo through its visible UI only, in a fresh signed-out
 * browser context. Edit URL to point it at a deployment.
 */
// prettier-ignore
async (mcpPage) => {
  const URL = 'https://atlas-files-omega.vercel.app/';
  const context = await mcpPage.context().browser().newContext({ viewport: { width: 1400, height: 860 } });
  const page = await context.newPage();
  const out = [];
  const problems = [];
  const hosts = new Set();
  const check = (name, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` got ${JSON.stringify(got)}`}`);
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text().slice(0, 200)));
  page.on('requestfailed', (r) => problems.push(`failed ${r.url()}`));
  page.on('request', (r) => r.url().startsWith('http') && hosts.add(r.url().split('/')[2]));
  const wait = (ms) => page.waitForTimeout(ms);
  const title = () => page.locator('.path h1').innerText();
  const labels = () => page.locator('.labels > div:visible').allInnerTexts();
  const clickNode = async (text) => {
    const box = await page.locator('.labels > div:visible', { hasText: new RegExp(`^${text}$`) }).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  const t0 = Date.now();
  await page.goto(URL);
  await page.locator('.labels > div:visible', { hasText: 'README.md' }).waitFor({ timeout: 20000 });
  out.push(`first labels after ${Date.now() - t0} ms`);
  await wait(1800);
  check('sample project is shown', (await title()) === 'atlas-sample' && (await labels()).length >= 12, await labels());
  await clickNode('tools'); await wait(1800); check('click opens a folder', (await title()) === 'tools', await title());
  await page.keyboard.press('Backspace'); await wait(1500); check('Backspace goes up', (await title()) === 'atlas-sample', await title());
  await clickNode('helios.yaml'); await wait(600); check('file preview', (await page.locator('.preview pre').innerText()).length > 50);
  await page.keyboard.press('Escape');
  await page.keyboard.press('/'); await page.keyboard.type('tracker.cpp'); await page.keyboard.press('Enter'); await wait(1800);
  check('search reaches a nested file', (await page.locator('.detail h2').innerText()) === 'tracker.cpp' && (await title()) === 'src', await title());
  check('hands wait to be asked', (await page.getByRole('button', { name: 'Hands', pressed: false }).count()) === 1 && (await page.locator('.hands').count()) === 0);
  await page.getByRole('button', { name: /sound/i }).click(); await wait(300); check('sound turns on without errors', (await page.getByRole('button', { name: 'Sound', pressed: true }).count()) === 1);
  await page.getByRole('button', { name: 'Replay sample edits' }).click(); await wait(9000);
  check('replay moves through the project', (await page.locator('.activity').innerText()).startsWith('Replay of sample edits') && (await page.locator('.activity li').count()) >= 3, await title());
  await page.screenshot({ path: '.playwright-mcp/demo.png' });
  out.push(`hosts contacted: ${[...hosts].join(', ')}`);
  check('no console errors or failed requests', problems.length === 0, problems);
  await context.close();
  return out.join('\n');
}
