// Usage: node scripts/build-sample-tree.mjs <source-folder>
// Writes src/adapters/sample-tree.json, the data behind the browser demo.
// The output is public, so ids are relative to the source folder.

import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_ID = 'atlas-sample';
const MAX_TEXT_BYTES = 4096;
const LOG_FOLDER = `${ROOT_ID}/telemetry/logs`;
const LOG_LINES = 2;
const IMAGE_TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png' };

const source = process.argv[2];
if (!source) {
  console.error('Usage: node scripts/build-sample-tree.mjs <source-folder>');
  process.exit(1);
}
const output = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/adapters/sample-tree.json',
);

const nodes = [];
const previews = {};

function textPreview(id, bytes) {
  let end = Math.min(bytes.length, MAX_TEXT_BYTES);
  // Do not cut a UTF-8 character in half.
  while (end < bytes.length && end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  let text = bytes.toString('utf8', 0, end);
  if (id.startsWith(`${LOG_FOLDER}/`)) {
    text = text.split('\n').slice(0, LOG_LINES).join('\n') + '\n';
    end = Buffer.byteLength(text);
  }
  return { kind: 'text', text, truncated: end < bytes.length };
}

async function buildPreview(id, file) {
  const bytes = await readFile(file);
  const mime = IMAGE_TYPES[path.extname(file).toLowerCase()];
  if (mime) return { kind: 'image', dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
  if (bytes.includes(0)) return { kind: 'none', reason: 'Binary file' };
  return textPreview(id, bytes);
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

async function visit(directory, id, parentId, label) {
  // Same rules as the Rust adapter: hidden entries are skipped.
  const entries = (await readdir(directory, { withFileTypes: true })).filter(
    (entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isFile()),
  );
  const folders = entries.filter((entry) => entry.isDirectory()).sort(byName);
  const files = entries.filter((entry) => entry.isFile()).sort(byName);

  const node = {
    id,
    parent_id: parentId,
    node_type: 'folder',
    label,
    metadata: {
      size: 0,
      modified: Math.floor((await stat(directory)).mtimeMs / 1000),
      child_count: entries.length,
    },
  };
  nodes.push(node);

  for (const { name } of folders) {
    node.metadata.size += await visit(path.join(directory, name), `${id}/${name}`, id, name);
  }
  for (const { name } of files) {
    const file = path.join(directory, name);
    const fileId = `${id}/${name}`;
    const info = await stat(file);
    nodes.push({
      id: fileId,
      parent_id: id,
      node_type: 'file',
      label: name,
      metadata: { size: info.size, modified: Math.floor(info.mtimeMs / 1000) },
    });
    previews[fileId] = await buildPreview(fileId, file);
    node.metadata.size += info.size;
  }
  return node.metadata.size;
}

await visit(path.resolve(source), ROOT_ID, null, ROOT_ID);
const json = JSON.stringify({ nodes, previews }) + '\n';
await writeFile(output, json);
console.log(`${nodes.length} nodes, ${(Buffer.byteLength(json) / 1000).toFixed(0)} kB`);
