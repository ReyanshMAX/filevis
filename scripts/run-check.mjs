/**
 * Runs one of the browser checks in this folder in headless Chromium and exits 1 if any
 * line fails. Start `npm run dev` first.
 *
 *   node scripts/run-check.mjs scripts/journey.js [url]
 *
 * Bloom is left out, so frame rates are not those of the app. FULL_FX=1 puts it back.
 * DESKTOP=1 loads pretend-desktop.js, so the page behaves as the desktop app.
 * Playwright is not a dependency of Atlas. It is looked up globally.
 */
import { execSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const [file, url = 'http://localhost:1420'] = process.argv.slice(2);
if (!file) {
  console.error('Usage: node scripts/run-check.mjs <check.js> [url]');
  process.exit(1);
}

function loadPlaywright() {
  const roots = [process.cwd(), execSync('npm root -g').toString().trim()];
  for (const root of roots) {
    try {
      return createRequire(path.join(root, 'x.js'))('playwright');
    } catch {
      // Try the next place.
    }
  }
  throw new Error('Playwright was not found. Install it with: npm install -g playwright');
}

const { chromium } = loadPlaywright();
await mkdir('.playwright-mcp', { recursive: true });
const browser = await chromium.launch({
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
  ],
});
try {
  // A context of its own, because hands-check opens a second page in it.
  const context = await browser.newContext({ viewport: { width: 1400, height: 860 } });
  const page = await context.newPage();
  if (process.env.DESKTOP) {
    await page.addInitScript({ path: path.join(import.meta.dirname, 'pretend-desktop.js') });
  }
  // Without a GPU, bloom takes most of the frame and the checks time out. Dev server only.
  if (!process.env.FULL_FX) {
    await context.route('**/src/scene/PostFX.tsx*', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: 'export const PostFX = () => null;' })
    );
  }
  await page.goto(url);
  // The first visit makes Vite bundle dependencies and reload the page. Let that pass.
  // The desktop app shows no scene before a folder was chosen.
  await page.locator('.labels > div:visible, .start[open]').first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(3000);
  // The checks are bare function expressions, after a comment.
  const check = (0, eval)(`(${(await readFile(file, 'utf8')).replace(/;\s*$/, '')})`);
  const report = await check(page);
  console.log(report);
  process.exitCode = /^FAIL/m.test(report) ? 1 : 0;
} finally {
  await browser.close();
}
