/**
 * Checks the real desktop app on Linux, in a virtual display, on real files: the acceptance
 * points 1 to 5 of the desktop design (docs/superpowers/specs/2026-12-30-...). Prints PASS and
 * FAIL lines and exits 1 if any line fails.
 *
 *   npx tauri build --debug --no-bundle
 *   node scripts/desktop-app-check.mjs [path to the atlas program]
 *
 * Needs Xvfb, WebKitWebDriver and tauri-driver (`cargo install tauri-driver`). The program
 * must have the frontend inside, so plain `cargo build` will not do.
 *
 * Everything it reads and writes is in a temporary folder with its own HOME and git
 * repository, which it deletes. Screenshots go to .playwright-mcp/desktop-*.png.
 *
 * Not covered:
 * - Choosing a folder in the system's folder picker. WebDriver cannot reach a system window,
 *   so folders are opened with "Type a path". Only the picker's button is checked.
 * - Windows, a real GPU and its frame rate, a camera, sound.
 * - Uprightness is judged from where names are on screen, as a release build has no
 *   window.__atlas. journey.js reads the rotation itself.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

/** Everything the script knows about the page. `button` and `row` match visible names. */
const UI = {
  openFolder: '.path h1',
  dialog: 'dialog[open], [role="dialog"]',
  chooseButton: /^Choose a project folder/,
  changeButton: /^Change folder/,
  typeButton: /^Type a path/,
  pathInput: 'input[aria-label="Path"]',
  recent: 'dialog[open] li button',
  labels: '.labels > div',
  resetButton: /^Reset( view)?$/,
  outlineRow: '[role="treeitem"]',
  outlinePanel: '.outline',
  showOutline: /^Show outline/,
  edits: '.activity li button',
  editsTotal: '.activity .total',
  /** "+12" and "−3", in a row and in the total. Either is left out when it is 0. */
  count: '.line-count',
  added: '.plus',
  removed: '.minus',
  reviewButton: /^Review \d+ files?$/,
  nextButton: /^Next/,
  previousButton: /^Previous/,
  panel: '.detail',
  panelTitle: '.detail h2',
  panelId: '.detail .id',
  /** Changed lines in the panel, and the part of a line that is the file's own text. */
  addedLine: '.detail tr.added',
  removedLine: '.detail tr.removed',
  lineText: 'td:last-child',
  /** Said below a diff. */
  includesEarlierWork: /uncommitted|not committed/i,
  /** Said below a diff in a repository that was made or cloned since. */
  noCommits: /had no commits when Atlas started watching/,
  leader: '.leader polyline',
  liveEdits: /^Pause live edits/,
  liveEditsOff: /^Resume live edits/,
  startOver: /^Start over/,
  keep: /^Keep/,
  clear: /^Clear$/,
};
const SIZES = [
  [1400, 900],
  [1000, 700],
];
const SHOTS = '.playwright-mcp';

const repo = path.dirname(import.meta.dirname);
const targetDir = process.env.CARGO_TARGET_DIR ?? path.join(repo, 'src-tauri/target');
const program = path.resolve(process.argv[2] ?? path.join(targetDir, 'debug/atlas'));

// --- Report ---------------------------------------------------------------------------------

let failures = 0;
function check(name, ok, got) {
  if (!ok) failures++;
  const detail = ok || got === undefined ? '' : ` got ${JSON.stringify(got)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail.slice(0, 600)}`);
  return ok;
}

/** One broken part must not hide the others. */
async function part(title, run) {
  const started = Date.now();
  console.log(`\n${title}`);
  try {
    await run();
  } catch (err) {
    check(`finishes "${title}"`, false, err.message);
    await shot('failed').catch(() => {});
  }
  console.log(`(${((Date.now() - started) / 1000).toFixed(1)} s)`);
}

/** Polls until `probe` returns something true. The time is only a limit for a failing check. */
async function until(what, probe, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Waited ${ms / 1000} s for: ${what}`);
    await new Promise((r) => setTimeout(r, 60));
  }
}

/** The same, but a timeout is an answer: the last value. */
async function settles(probe, ms = 8000) {
  const end = Date.now() + ms;
  let value = await probe();
  while (!value && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 60));
    value = await probe();
  }
  return value;
}

// --- Processes and temporary files -----------------------------------------------------------

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-check-')));
const home = path.join(temp, 'home');
const project = path.join(temp, 'lamp');
const started = [];

function start(command, args, options) {
  // Its own group, so everything it starts ends with it.
  const child = spawn(command, args, { stdio: 'ignore', detached: true, ...options });
  child.on('error', (err) => {
    console.error(`Could not start ${command}: ${err.message}`);
    process.exit(1);
  });
  started.push(child);
  return child;
}

process.on('exit', () => {
  for (const child of started.reverse()) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer().on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Xvfb picks a free display and writes its number. */
async function startDisplay() {
  const args = ['-displayfd', '3', '-screen', '0', '1600x1000x24', '-nolisten', 'tcp'];
  const child = start('Xvfb', args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
  return new Promise((resolve) => child.stdio[3].once('data', (n) => resolve(`:${`${n}`.trim()}`)));
}

async function startDriver() {
  const env = { ...process.env, HOME: home, DISPLAY: await startDisplay() };
  // Nothing of the real user, and drawing without a GPU.
  for (const name of Object.keys(env)) {
    if (/^(XDG_|ATLAS_|WAYLAND_|GIT_|DBUS_)/.test(name)) delete env[name];
  }
  env.LIBGL_ALWAYS_SOFTWARE = '1';
  const cargoBin = path.join(process.env.CARGO_HOME ?? path.join(os.homedir(), '.cargo'), 'bin');
  env.PATH = `${env.PATH}:${cargoBin}`;
  const [port, nativePort] = [await freePort(), await freePort()];
  start('tauri-driver', ['--port', `${port}`, '--native-port', `${nativePort}`], { env });
  driver = `http://127.0.0.1:${port}`;
  await until('tauri-driver to answer', () =>
    fetch(`${driver}/status`).then(
      (r) => r.ok,
      () => false
    )
  );
}

// --- WebDriver -------------------------------------------------------------------------------

let driver = '';
let session = null;

async function send(method, route, body) {
  const response = await fetch(`${driver}${route}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${route.split('/').pop()}: ${value?.message || value?.error}`);
  return value;
}
const at = (method, route, body) => send(method, `/session/${session}${route}`, body);

async function launch() {
  const capabilities = { alwaysMatch: { 'tauri:options': { application: program } } };
  session = (await send('POST', '/session', { capabilities })).sessionId;
  await until('the page', () => inPage(() => document.querySelector('.stage canvas') !== null));
}

async function quit() {
  if (session) await at('DELETE', '');
  session = null;
}

/** Runs a function in the page. It sees only its arguments. */
const inPage = (fn, ...args) =>
  at('POST', '/execute/sync', { script: `return (${fn})(...arguments)`, args });

/** Calls a backend command the way the page does, and waits for the answer. */
async function backend(name, args) {
  const answer = await at('POST', '/execute/async', {
    script: `const done = arguments[2];
      window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
        .then((value) => done({ value }), (error) => done({ error: String(error) }));`,
    args: [name, args],
  });
  if (answer.error) throw new Error(`${name}: ${answer.error}`);
  return answer.value;
}

/** A visible element by selector, or a button by its accessible name. Null if there is none. */
async function find(what) {
  const byName = what instanceof RegExp;
  return inPage(
    (pattern, isName) => {
      const seen = (el) => el.getClientRects().length > 0;
      if (!isName) return [...document.querySelectorAll(pattern)].find(seen) ?? null;
      const name = new RegExp(pattern);
      const nameOf = (el) => (el.getAttribute('aria-label') ?? el.innerText).trim();
      const all = document.querySelectorAll('button, [role="button"], [role="tab"]');
      return [...all].find((el) => seen(el) && name.test(nameOf(el))) ?? null;
    },
    byName ? what.source : what,
    byName
  );
}

const elementId = (element) => Object.values(element)[0];

async function click(what) {
  const element = await until(`${what} on screen`, () => find(what), 6000);
  await at('POST', `/element/${elementId(element)}/click`, {});
}

async function clickRow(selector, text) {
  const row = await until(`a row "${text}"`, () =>
    inPage(
      (s, t) => {
        const named = (el) => el.title === t || el.innerText.trim().split('\n')[0] === t;
        const found = [...document.querySelectorAll(s)].find(named);
        // The lists scroll, and WebKit's own scrolling can leave a row half hidden.
        found?.scrollIntoView({ block: 'center' });
        return found ?? null;
      },
      selector,
      text
    )
  );
  await at('POST', `/element/${elementId(row)}/click`, {});
}

async function type(selector, text) {
  const id = elementId(await until(selector, () => find(selector)));
  await at('POST', `/element/${id}/clear`, {});
  await at('POST', `/element/${id}/value`, { text });
}

const pointer = (actions) =>
  at('POST', '/actions', {
    actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }],
  });
const move = (x, y) => ({
  type: 'pointerMove',
  duration: 0,
  x: Math.round(x),
  y: Math.round(y),
  origin: 'viewport',
});
const DOWN = { type: 'pointerDown', button: 0 };
const UP = { type: 'pointerUp', button: 0 };

async function key(value) {
  const actions = [
    { type: 'keyDown', value },
    { type: 'keyUp', value },
  ];
  await at('POST', '/actions', { actions: [{ type: 'key', id: 'keys', actions }] });
}

/** Drags along a line of points. It rests before letting go, which leaves no momentum. */
async function drag(points) {
  const steps = [move(...points[0]), DOWN];
  for (let i = 1; i < points.length; i++) {
    const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 40));
    for (let k = 1; k <= n; k++) {
      steps.push(move(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n));
    }
  }
  await pointer([...steps, { type: 'pause', duration: 200 }, UP]);
}

async function resize(width, height) {
  await at('POST', '/window/rect', { x: 0, y: 0, width, height });
  return settles(() => inPage((w, h) => innerWidth === w && innerHeight === h, width, height));
}

// --- Screenshots -----------------------------------------------------------------------------

async function shot(name) {
  const png = Buffer.from(await at('GET', '/screenshot'), 'base64');
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, `desktop-${name}.png`), png);
  return png;
}

/** Pixels of an 8-bit RGB or RGBA PNG, which is what WebKit makes. */
function decode(png) {
  const data = [];
  let [width, height, channels] = [0, 0, 0];
  for (let p = 8; p < png.length; ) {
    const size = png.readUInt32BE(p);
    const kind = png.toString('latin1', p + 4, p + 8);
    const body = png.subarray(p + 8, p + 8 + size);
    if (kind === 'IHDR') {
      [width, height] = [body.readUInt32BE(0), body.readUInt32BE(4)];
      channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels) throw new Error('Unexpected kind of PNG');
    } else if (kind === 'IDAT') data.push(body);
    p += size + 12;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const o = y * stride + i;
      const a = i >= channels ? pixels[o - channels] : 0;
      const b = y > 0 ? pixels[o - stride] : 0;
      const c = i >= channels && y > 0 ? pixels[o - stride - channels] : 0;
      const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      const guess = [0, a, b, (a + b) >> 1, paeth][filter];
      pixels[o] = raw[y * (stride + 1) + 1 + i] + guess;
    }
  }
  return { width, height, channels, pixels };
}

/** How many pixels in the middle of the picture have the blue or cyan of a node or button. */
function nodePixels(png) {
  const { width, height, channels, pixels } = decode(png);
  let count = 0;
  for (let y = Math.floor(height * 0.2); y < height * 0.8; y++) {
    for (let x = Math.floor(width * 0.3); x < width * 0.7; x++) {
      const o = (y * width + x) * channels;
      if (pixels[o + 2] > 130 && pixels[o] < 130) count++;
    }
  }
  return count;
}

// --- Reading the app -------------------------------------------------------------------------

const openFolder = () =>
  inPage((s) => document.querySelector(s)?.textContent ?? null, UI.openFolder);

/** Names in the scene: { name: [x, y, opacity] }. */
const names = () =>
  inPage((s) => {
    const found = {};
    for (const el of document.querySelectorAll(s)) {
      if (el.style.display === 'none') continue;
      const [x, y] = el.style.transform.match(/-?[\d.]+/g).map(Number);
      found[el.textContent] = [x, y, Number(el.style.opacity)];
    }
    return found;
  }, UI.labels);

/** Farthest that a name shown in both views is apart. Infinity if they share too few. */
function apart(a, b) {
  const shared = Object.keys(a).filter((name) => name in b);
  if (shared.length < 0.6 * Math.max(Object.keys(a).length, Object.keys(b).length)) return Infinity;
  return Math.max(...shared.map((n) => Math.hypot(a[n][0] - b[n][0], a[n][1] - b[n][1])));
}

/** The names once the scene has stopped: the same in reads over at least 400 ms. */
async function still() {
  let [last, since] = [await names(), Date.now()];
  return until(
    'the scene to stop moving',
    async () => {
      const now = await names();
      if (apart(last, now) > 0.5) [last, since] = [now, Date.now()];
      return Date.now() - since > 400 && Object.keys(now).length > 0 && now;
    },
    20_000
  );
}

const arrive = (label) => until(`${label} to open`, async () => (await openFolder()) === label);

const boxOf = (selector) =>
  inPage((s) => {
    const el = [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0);
    const box = el?.getBoundingClientRect();
    return box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom } : null;
  }, selector);

async function openByPath(folder) {
  if (!(await find(UI.pathInput))) {
    if (!(await find(UI.typeButton))) await click(UI.changeButton);
    await click(UI.typeButton);
  }
  await type(UI.pathInput, folder);
  await key('\uE007');
  await arrive(path.basename(folder));
}

/** What the recap lists: { id: { added, removed } }. A count that is not shown is null. */
const recap = () =>
  inPage(
    (rows, count, added, removed) => {
      // A count of 0 is left out.
      const number = (el) => (el ? Number(el.textContent.replace(/\D/g, '')) : 0);
      const listed = {};
      for (const row of document.querySelectorAll(rows)) {
        const [plus, minus] = [row.querySelector(added), row.querySelector(removed)];
        listed[row.title] = row.querySelector(count) && { added: number(plus), removed: number(minus) };
      }
      return listed;
    },
    UI.edits,
    UI.count,
    UI.added,
    UI.removed
  );

/** The total, such as "8 files changed, +120 −34". A count of 0 is not on screen, but is here. */
const recapTotal = () =>
  inPage(
    (total, added, removed) => {
      const el = document.querySelector(total);
      const files = el?.innerText.match(/^[\d,]+ files? changed/)?.[0];
      const [plus, minus] = [added, removed].map((s) => el?.querySelector(s)?.textContent);
      return `${files}, ${plus ?? '+0'} ${minus ?? '−0'}`;
    },
    UI.editsTotal,
    UI.added,
    UI.removed
  );

/** Changed lines on screen, as git writes them: "+text" and "-text". */
const linesOnScreen = () =>
  inPage(
    (panel, added, removed, text) =>
      [...(document.querySelector(panel)?.querySelectorAll('*') ?? [])]
        .filter((el) => el.matches(added) || el.matches(removed))
        .map((el) => (el.matches(added) ? '+' : '-') + (el.querySelector(text) ?? el).textContent),
    UI.panel,
    UI.addedLine,
    UI.removedLine,
    UI.lineText
  );

const panelText = () => inPage((s) => document.querySelector(s)?.innerText ?? '', UI.panel);
const panelId = () => inPage((s) => document.querySelector(s)?.title ?? null, UI.panelId);

// --- The project and the scripted agent --------------------------------------------------------

const file = (name) => path.join(project, name);
function write(name, text) {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), text);
}
const read = (name) => fs.readFileSync(file(name), 'utf8');

function git(folder, args, env = {}) {
  const own = {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Agent',
    GIT_AUTHOR_EMAIL: 'agent@example.invalid',
    GIT_COMMITTER_NAME: 'Agent',
    GIT_COMMITTER_EMAIL: 'agent@example.invalid',
  };
  const options = { cwd: folder, env: { ...own, ...env }, encoding: 'utf8' };
  return execFileSync('git', args, options).trimEnd();
}
function commit(folder, message) {
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-qm', message]);
}

const curve = (name, power) =>
  `export function ${name}(level: number): number {\n  const safe = Math.max(0, level);\n  return safe ** ${power};\n}\n`;
const NESTED = 'firmware';

function makeProject() {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'notes.md'), 'Buy solder.\n');
  write('.gitignore', `${NESTED}/\n`);
  write('README.md', '# Lamp\n\nA desk lamp that follows the sun.\n');
  write('src/main.ts', "import { soft } from './light/curves';\n\nsoft(0.4);\n");
  write('src/settings.ts', 'export const STEP = 0.05;\nexport const START = 0.4;\n');
  write('src/light/curves.ts', [curve('soft', 2), curve('hard', 0.5), curve('even', 1)].join('\n'));
  write('src/light/old.ts', 'export const old = true;\n');
  for (let i = 1; i <= 12; i++) write(`src/ui/part-${i}.ts`, `export const part = ${i};\n`);
  write('docs/parts.md', '# Parts\n\n- LED\n- Sensor\n');
  // No line break at the end, which git reports in its own way.
  write('docs/notes.txt', 'first\nsecond');
  write('docs/photo.bin', Buffer.from([0, 1, 2, 3, 0, 255]));
  git(project, ['init', '-q', '-b', 'main']);
  commit(project, 'Start');
  write(`${NESTED}/main.c`, 'int main(void) {\n  return 0;\n}\n');
  git(file(NESTED), ['init', '-q', '-b', 'main']);
  commit(file(NESTED), 'Start');
  // Uncommitted before Atlas starts, so it is part of what the agent's diff shows.
  write('src/settings.ts', read('src/settings.ts').replace('0.4', '0.5'));
  return {
    [project]: git(project, ['rev-parse', 'HEAD']),
    [file(NESTED)]: git(file(NESTED), ['rev-parse', 'HEAD']),
  };
}

/** Saves as many editors do: a temporary file, renamed over the real one. */
function saveAtomically(name, text) {
  write(`${name}.tmp.4242.17`, text);
  fs.renameSync(file(`${name}.tmp.4242.17`), file(name));
}

/** What one agent session changes. Returns every file that must be listed. */
async function agentWorks(isListed) {
  write('src/light/curves.ts', read('src/light/curves.ts').replace('** 2', '** 2.2'));
  check(
    'the first edit is listed while the agent works',
    await settles(() => isListed('src/light/curves.ts'))
  );

  write('src/ui/button.ts', 'export const button = 1;\nexport const label = "On";\n');
  saveAtomically('src/main.ts', `${read('src/main.ts')}soft(0.8);\n`);
  fs.rmSync(file('docs/parts.md'));
  write('docs/notes.txt', 'first\nsecond\nthird\n');
  commit(project, 'Halfway');

  // The same file again after the commit: a function between others that look like it.
  const [soft, ...rest] = read('src/light/curves.ts').split('\n\n');
  write('src/light/curves.ts', [soft, curve('warm', 3).trimEnd(), ...rest].join('\n\n'));
  write('src/settings.ts', `${read('src/settings.ts')}export const END = 1;\n`);
  write('src/ui/slider.ts', 'export const slider = 1;\n');
  fs.rmSync(file('src/light/old.ts'));
  write('docs/photo.bin', Buffer.from([0, 9, 9, 9, 0, 255]));

  // Its baseline is taken when its first edit arrives, so the commit comes after that.
  write(`${NESTED}/main.c`, read(`${NESTED}/main.c`).replace('return 0', 'return 1'));
  await settles(() => isListed(`${NESTED}/main.c`));
  commit(file(NESTED), 'Return 1');

  const files = [
    'src/light/curves.ts',
    'src/ui/button.ts',
    'src/main.ts',
    'docs/parts.md',
    'docs/notes.txt',
    'src/settings.ts',
    'src/ui/slider.ts',
    'src/light/old.ts',
    'docs/photo.bin',
    `${NESTED}/main.c`,
  ];
  // Kept apart from the rest: Linux watches folders one by one, so a file written straight
  // into a new folder can be there before the watch is. Several, as one can be lucky.
  const inNewFolders = [1, 2, 3, 4].map((n) => `src/agent-${n}/notes/today/plan.md`);
  const writePlan = (name) => write(name, '# Plan\n\n1. Warm light\n');
  inNewFolders.forEach(writePlan);
  const unlisted = async () => {
    const listed = await Promise.all(inNewFolders.map(isListed));
    return inNewFolders.filter((_, i) => !listed[i]);
  };
  await settles(async () => (await unlisted()).length === 0);
  const lost = await unlisted();
  if (!check('files written straight into new folders are listed', lost.length === 0, lost)) {
    // Written again, so that the rest of the check can go on with them.
    lost.forEach(writePlan);
  }
  return [...files, ...inNewFolders];
}

/** `git diff <baseline>` of one file, also when it is new and git does not know it yet. */
function gitDiff(name, baselines) {
  const folder = name.startsWith(`${NESTED}/`) ? file(NESTED) : project;
  const inside = path.relative(folder, file(name));
  // An index of its own, so the repository is left as it is.
  const index = { GIT_INDEX_FILE: path.join(temp, `index-${path.basename(folder)}`) };
  git(folder, ['read-tree', 'HEAD'], index);
  git(folder, ['add', '-A'], index);
  const args = ['diff', '--cached', '--no-renames', '-U0', baselines[folder], '--', inside];
  const lines = [];
  let [before, after] = [0, 0];
  let started = false;
  for (const line of git(folder, args, index).split('\n')) {
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (hunk) {
      [before, after] = [Number(hunk[1]), Number(hunk[2])];
      started = true;
    } else if (started && line[0] === '-') lines.push([before++, line]);
    else if (started && line[0] === '+') lines.push([after++, line]);
  }
  return {
    lines,
    text: lines.map(([, line]) => line),
    added: lines.filter(([, line]) => line[0] === '+').length,
    removed: lines.filter(([, line]) => line[0] === '-').length,
  };
}

/** The backend's diff in the same form. */
function linesOf(diff) {
  if (diff.kind !== 'diff') return [];
  return diff.hunks
    .flat()
    .filter((l) => l.kind !== 'same')
    .map((l) => (l.kind === 'added' ? [l.after, `+${l.text}`] : [l.before, `-${l.text}`]));
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// --- The checks --------------------------------------------------------------------------------

async function firstRun() {
  await launch();
  await settles(async () => (await find(UI.dialog)) || (await openFolder()));
  check('the first run shows a start screen', !!(await find(UI.dialog)));
  check('it has a button for the folder picker', !!(await find(UI.chooseButton)));
  check('no folder is open yet', (await openFolder()) === null, await openFolder());
  // The page can be ready before it is drawn. The button alone is a few thousand pixels.
  const drawn = await settles(async () => nodePixels(await shot('start')) > 500);
  check('the start screen is drawn', !!drawn);
  await openByPath(project);
  check('a chosen folder opens', (await openFolder()) === 'lamp', await openFolder());
  const png = await settles(async () => {
    await still();
    const picture = await shot('project');
    return nodePixels(picture) > 500 && picture;
  });
  check('the scene is drawn', !!png);
  await quit();
}

async function secondRun() {
  await launch();
  const opened = await settles(openFolder);
  check('the next run opens that folder', opened === 'lamp', opened);
  check('without the start screen', !(await find(UI.dialog)));
  const change = await find(UI.changeButton);
  check('"Change folder" is there', !!change);
  if (change) {
    await click(UI.changeButton);
    const listed = await settles(() =>
      inPage(
        (s, p) => [...document.querySelectorAll(s)].some((el) => el.title === p),
        UI.recent,
        project
      )
    );
    check('the start screen lists it as recent', !!listed);
    await key('\uE00C');
    check('Esc goes back to the open folder', await settles(async () => !(await find(UI.dialog))));
  }
}

async function review(baselines) {
  await until('live edits to be on', () => find(UI.liveEdits));
  // The button turns on before the backend watches. Its answer is not visible, so ask for a
  // file that git ignores until one is reported.
  await until('the watcher to report', async () => {
    write(`${NESTED}/main.c`, read(`${NESTED}/main.c`));
    return Object.keys(await recap()).length > 0;
  });

  const isListed = async (name) => file(name) in (await recap());
  const changed = await agentWorks(isListed);
  const expected = Object.fromEntries(changed.map((name) => [name, gitDiff(name, baselines)]));

  const missing = async () => {
    const listed = await recap();
    return changed.filter((name) => !(file(name) in listed));
  };
  await settles(async () => (await missing()).length === 0);
  check(
    `the recap lists all ${changed.length} files`,
    (await missing()).length === 0,
    await missing()
  );
  await shot('recap');

  const wrongCounts = async () => {
    const listed = await recap();
    return changed.filter((name) => {
      const { added, removed } = expected[name];
      const count = listed[file(name)];
      return name.endsWith('.bin') ? count : !same(count, { added, removed });
    });
  };
  await settles(async () => (await wrongCounts()).length === 0, 4000);
  const wrong = await wrongCounts();
  check('each count is that of git diff', wrong.length === 0, wrong);

  const sum = (key) => changed.reduce((total, name) => total + expected[name][key], 0);
  const total = `${changed.length} files changed, +${sum('added')} −${sum('removed')}`;
  check(`the total is "${total}"`, (await recapTotal()) === total, await recapTotal());

  // What the backend answers, line by line with line numbers.
  const differs = [];
  for (const name of changed.filter((n) => !n.endsWith('.bin'))) {
    // The project is the first folder that this run of the app opened.
    const diff = await backend('diff_file', { source: 1, id: file(name) });
    if (!same(linesOf(diff), expected[name].lines)) {
      differs.push({ name, app: linesOf(diff), git: expected[name].lines });
    }
  }
  check('every line and line number is that of git diff', differs.length === 0, differs);

  // The same on screen, one file after the other.
  await click(UI.reviewButton);
  const seen = new Set();
  const bad = [];
  for (let i = 1; i <= changed.length; i++) {
    const place = `${i} of ${changed.length}`;
    await until(`"${place}"`, async () => (await panelText()).includes(place));
    const id = await until('the file', async () => {
      const now = await panelId();
      return now && !seen.has(now) && now;
    });
    seen.add(id);
    const name = path.relative(project, id);
    const want = expected[name]?.text ?? [];
    if (!(await settles(async () => same(await linesOnScreen(), want), 5000))) {
      bad.push({ name, screen: await linesOnScreen(), git: want });
    }
    if (name.endsWith('.bin') && !/binary/i.test(await panelText()))
      bad.push({ name, reason: false });
    // Deleted folders aside, the scene goes along.
    const folder = path.basename(path.dirname(id));
    if (!(await settles(async () => (await openFolder()) === folder))) bad.push({ name, folder });
    if (i === 1) await shot('review');
    if (i < changed.length) await click(UI.nextButton);
  }
  check('the review goes through every file', seen.size === changed.length, [...seen]);
  check('each shows the lines of git diff, in its folder', bad.length === 0, bad);
  await click(UI.previousButton);
  const back = `${changed.length - 1} of ${changed.length}`;
  check('Previous goes back', await settles(async () => (await panelText()).includes(back)));

  await clickRow(UI.edits, file('docs/parts.md'));
  const removed = expected['docs/parts.md'].text;
  check(
    'a deleted file opens from the list',
    await settles(async () => same(await linesOnScreen(), removed)),
    await linesOnScreen()
  );
  await clickRow(UI.edits, file('src/settings.ts'));
  check(
    'the panel says that earlier uncommitted work is included',
    await settles(async () => UI.includesEarlierWork.test(await panelText())),
    await panelText()
  );
}

/** A folder without git. The agent makes the repository and commits all its work. */
/** Off is a pause. Start over compares with the latest commit from then on. */
async function pauseAndStartOver() {
  const file = path.join(project, 'src/settings.ts');
  if (await find(UI.panel)) await key('\uE00C');
  const before = await recap();
  await click(UI.liveEdits);
  await until('live edits to be off', () => find(UI.liveEditsOff));
  check('turning Live edits off keeps the list', same(await recap(), before), await recap());
  await click(UI.liveEditsOff);
  await until('live edits to be on', () => find(UI.liveEdits));
  fs.appendFileSync(file, '// After the pause\n');
  const added = before[file]?.added + 1;
  check(
    'turning it on again goes on with the same baseline',
    await settles(async () => (await recap())[file]?.added === added),
    [before[file], (await recap())[file]]
  );

  commit(project, 'Before the next task');
  await click(UI.startOver);
  await until('it to ask', () => find(UI.keep));
  check('Start over asks first', same(Object.keys(await recap()), Object.keys(before)));
  await click(UI.clear);
  check('and then empties the list', await settles(async () => !Object.keys(await recap()).length));
  fs.appendFileSync(file, '// The next task\n');
  check(
    'after that only new changes count',
    await settles(async () => same(await recap(), { [file]: { added: 1, removed: 0 } })),
    await recap()
  );
}

async function ownRepository() {
  const bench = path.join(temp, 'bench');
  const at = (name) => path.join(bench, name);
  fs.mkdirSync(bench);
  fs.writeFileSync(at('ideas.md'), 'Warm light\n');
  await openByPath(bench);
  await until('the watcher to report', async () => {
    fs.writeFileSync(at('probe.txt'), `${Date.now()}\n`);
    return Object.keys(await recap()).length > 0;
  });

  fs.writeFileSync(at('main.py'), 'print("on")\n');
  await settles(async () => at('main.py') in (await recap()));
  git(bench, ['init', '-q', '-b', 'main']);
  commit(bench, 'Start');
  fs.writeFileSync(at('main.py'), 'print("on")\nprint("off")\n');
  fs.writeFileSync(at('dim.py'), 'level = 1\n');
  commit(bench, 'Dim');

  const want = {
    // Written before there was a repository, and not since.
    [at('probe.txt')]: { added: 1, removed: 0 },
    [at('main.py')]: { added: 2, removed: 0 },
    [at('dim.py')]: { added: 1, removed: 0 },
  };
  const counted = async () => {
    const listed = await recap();
    return Object.keys(want).every((id) => same(listed[id], want[id]));
  };
  check('work committed to a repository it made is counted', await settles(counted), await recap());
  await clickRow(UI.edits, at('main.py'));
  const lines = ['+print("on")', '+print("off")'];
  check(
    'and shown',
    await settles(async () => same(await linesOnScreen(), lines)),
    await panelText()
  );
  const says = await panelText();
  check('the panel says that there were no commits', UI.noCommits.test(says), says);
  await shot('own-repository');

  // Another folder and at once back again, faster than the first can open.
  await click(UI.changeButton);
  await until('the recent folders', () => find(UI.recent));
  await inPage(
    (rows, ...folders) => {
      const all = [...document.querySelectorAll(rows)];
      for (const folder of folders) all.find((row) => row.title === folder).click();
    },
    UI.recent,
    project,
    bench
  );
  await until('the start screen to close', async () => !(await find(UI.dialog)));
  fs.writeFileSync(at('main.py'), 'print("on")\nprint("off")\nprint("dim")\n');
  commit(bench, 'Dim more');
  want[at('main.py')].added = 3;
  check(
    'changing folders and back at once keeps what it is compared with',
    (await openFolder()) === 'bench' && (await settles(counted)),
    [await openFolder(), await recap()]
  );
  await openByPath(project);
}

async function showOutline() {
  if (!(await find(UI.outlinePanel))) await click(UI.showOutline);
  await until('the outline', () => find(UI.outlineRow));
}

/** Go to a folder by its path from the top, one click in the outline at a time. */
async function goTo(...folders) {
  await showOutline();
  for (const folder of folders) {
    if ((await openFolder()) === folder) continue;
    await clickRow(UI.outlineRow, folder);
    await arrive(folder);
  }
}

async function outline() {
  await goTo('lamp', 'src', 'light');
  await clickRow(UI.outlineRow, 'ui');
  check(
    'one click opens the folder beside it',
    !!(await settles(async () => (await openFolder()) === 'ui'))
  );
  await clickRow(UI.outlineRow, 'docs');
  check(
    'and one beside the folder above',
    !!(await settles(async () => (await openFolder()) === 'docs')),
    await openFolder()
  );
}

async function upright() {
  // Without the outline, as far as the scene is concerned any folder will do.
  if ((await openFolder()) !== 'ui' && (await find(UI.outlineRow))) await goTo('lamp', 'src', 'ui');
  await key('\uE00C');
  await still();
  const hasButton = !!(await find(UI.resetButton));
  check('there is a Reset button', hasButton);
  const reset = async () => {
    if (hasButton) await click(UI.resetButton);
    else await key('r');
    // Off the button and the nodes: what is hovered gets a name of its own.
    await pointer([move(innerX, 40)]);
    return still();
  };
  const [w, h] = await inPage(() => [innerWidth, innerHeight]);
  const innerX = w / 2;
  const [cx, cy] = [w / 2, h / 2];

  const first = await reset();
  const drags = [
    [
      [cx, cy],
      [cx + 330, cy + 210],
      [cx - 200, cy - 160],
    ],
    [
      [cx, cy],
      [cx - 60, cy + 300],
      [cx + 250, cy + 290],
      [cx + 260, cy - 200],
    ],
    [
      [cx, cy - 200],
      [cx, cy + 250],
    ],
  ];
  const off = [];
  let moved = Infinity;
  for (const points of drags) {
    await drag(points);
    moved = Math.min(moved, apart(first, await still()));
    off.push(apart(first, await reset()));
  }
  check('dragging turns the scene', moved > 20, moved);
  check('Reset gives the same view each time', Math.max(...off) < 2, off);

  // Turning, tilting and undoing both ends where it began only if nothing rolls.
  const [dx, dy] = [320, 50];
  await drag([
    [cx, cy],
    [cx + dx, cy],
    [cx + dx, cy + dy],
    [cx, cy + dy],
    [cx, cy],
  ]);
  const loop = apart(first, await still());
  check('dragging in a rectangle ends in the same view, so nothing rolled', loop < 3, loop);

  // Far more than a full turn. An upright scene stops at its limit.
  const up = () =>
    drag([
      [cx, h - 120],
      [cx, 120],
    ]);
  for (let i = 0; i < 3; i++) await up();
  const limit = await still();
  await up();
  const past = apart(limit, await still());
  check('it cannot be tipped over', past < 3, past);
  await shot('tilted');
  await reset();
}

/** The pixel of the node a name belongs to: straight above the name, where the pointer is a hand. */
async function nodePixel(x, y) {
  const run = [];
  for (let up = 6; up < 110; up += 4) {
    await pointer([move(x, y - up)]);
    const onNode = await inPage(
      (s, px, py) =>
        document.querySelector('.stage').style.cursor === 'pointer' &&
        document.elementFromPoint(px, py)?.closest(s) === null,
      UI.panel,
      x,
      y - up
    );
    if (onNode) run.push(y - up);
    else if (run.length > 0) break;
  }
  return run.length > 0 ? { x, y: run[Math.floor(run.length / 2)] } : null;
}

async function room() {
  if ((await openFolder()) !== 'ui' && (await find(UI.outlineRow))) await goTo('lamp', 'src', 'ui');
  for (const [w, h] of SIZES) {
    const size = `${w}×${h}`;
    if (!check(`${size}: the window takes this size`, await resize(w, h))) continue;
    await showOutline();
    const isFile = (name) => name.startsWith('part-');
    await clickRow(UI.outlineRow, 'part-7.ts');
    await until('the panel', async () => (await panelText()).includes('part-7.ts'));
    await still();

    const [left, right] = [await boxOf(UI.outlinePanel), await boxOf(UI.panel)];
    const selected = await inPage((s) => {
      const point = document.querySelector(s)?.getAttribute('points')?.split(/[ ,]/).map(Number);
      if (!point) return null;
      const under = document.elementFromPoint(point[0], point[1]);
      return { x: point[0], y: point[1], clear: under?.closest('.stage') !== null };
    }, UI.leader);
    check(
      `${size}: the selected node is between the panels`,
      selected?.clear && selected.x > left.right && selected.x < right.left,
      { selected, left, right }
    );
    await shot(`room-${w}`);

    // The nearest nodes, and only names that stand alone, so another node is not on the way.
    const wrong = [];
    let clicked = 0;
    for (let i = 0; i < 3; i++) {
      const all = Object.entries(await still());
      const open = await inPage((s) => document.querySelector(s)?.innerText, UI.panelTitle);
      const lone = ([name, [x, y]]) =>
        all.every(([other, [ox, oy]]) => other === name || Math.hypot(ox - x, oy - y) > 60);
      const nearest = all
        .filter((entry) => isFile(entry[0]) && entry[0] !== open && lone(entry))
        .sort((a, b) => b[1][2] - a[1][2]);
      const [name, [x, y]] = nearest[i % Math.max(1, nearest.length)] ?? [null, [0, 0]];
      const pixel = name && (await nodePixel(x, y));
      if (!pixel) {
        wrong.push({ name, x, y, pixel });
        continue;
      }
      await pointer([move(pixel.x, pixel.y), DOWN, UP]);
      clicked++;
      const title = () => inPage((s) => document.querySelector(s)?.innerText, UI.panelTitle);
      if (!(await settles(async () => (await title()) === name, 3000))) {
        wrong.push({ name, pixel, got: await title() });
      }
    }
    check(
      `${size}: clicking a node's pixel selects that node`,
      clicked > 0 && !wrong.length,
      wrong
    );
  }
}

if (!fs.existsSync(program)) {
  console.error(`No program at ${program}. Build it first: npx tauri build --debug --no-bundle`);
  process.exit(1);
}
const begin = Date.now();
const baselines = makeProject();
await startDriver();
await part('1. The first run asks for a folder', firstRun);
await quit().catch(() => {});
await part('1. The next run opens it', secondRun);
await part('2. Every change is listed and matches git diff', () => review(baselines));
await part('2. Pause and start over', pauseAndStartOver);
await part('2. A repository the agent makes itself', ownRepository);
await part('3. The folder beside this one', outline);
await part('4. The scene stays upright', upright);
await part('5. Room for the panels', room);
await quit().catch(() => {});
console.log(
  `\n${failures === 0 ? 'All passed' : `${failures} failed`}, ${Math.round((Date.now() - begin) / 1000)} s`
);
process.exit(failures === 0 ? 0 : 1);
