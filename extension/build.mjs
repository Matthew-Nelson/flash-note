// Writes extension/dist, ready to load unpacked in Chrome:
//   node extension/build.mjs                         the pilot
//   node extension/build.mjs http://localhost:3000   a local server
// --out writes to another folder, and leaves other files there alone.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const PILOT = 'https://pilot.flashnote.co';
const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } });
const { origin, hostname, protocol } = new URL(positionals[0] ?? PILOT);
if (protocol !== 'https:' && !(protocol === 'http:' && hostname === 'localhost')) {
  throw new Error('Use https, or http on localhost');
}

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, 'src');
const dist = path.join(here, 'dist');
const out = values.out ?? dist;
// So that a file deleted from src doesn't stay in the package
if (out === dist) rmSync(dist, { recursive: true, force: true });
cpSync(src, out, { recursive: true });
const manifest = readFileSync(path.join(src, 'manifest.json'), 'utf8').replaceAll(PILOT, origin);
writeFileSync(path.join(out, 'manifest.json'), manifest);
console.log(`Built ${out} for ${origin}`);
