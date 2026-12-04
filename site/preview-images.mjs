#!/usr/bin/env node
// For the one-page preview only. The place the preview is shown lets a page load pictures from its own files and
// nowhere else, so this copies the token pictures the page points at into the preview folder and points the page
// at the copies. The real site does not use this: it links to the provider's image host.
//   node site/preview-images.mjs [site/dist-preview]
// It makes network calls (the build does not): one GET per picture, to the two image hosts below and no other.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? 'site/dist-preview');
const HOSTS = /^https:\/\/(assets\.geckoterminal\.com|coin-images\.coingecko\.com)\/[\w\-./~]+$/;
const MAX_ONE = 400_000, MAX_ALL = 12_000_000;
const kind = (b) => (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'png' : b[0] === 0xff && b[1] === 0xd8 ? 'jpg'
  : b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'webp' : b.subarray(0, 3).toString('latin1') === 'GIF' ? 'gif' : null);

let html = readFileSync(join(dir, 'index.html'), 'utf8');
let data = readFileSync(join(dir, 'launches.json'), 'utf8');
const urls = new Set();
for (const m of html.matchAll(/<img class="ti" src="(https:[^"]+)"/g)) if (HOSTS.test(m[1])) urls.add(m[1]);
for (const m of data.matchAll(/"image":"(https:[^"]+)"/g)) if (HOSTS.test(m[1])) urls.add(m[1]);
mkdirSync(join(dir, 'assets', 'tok'), { recursive: true });

const local = new Map();
let total = 0, failed = 0;
const list = [...urls];
async function one(u) {
  const name = createHash('sha1').update(u).digest('hex').slice(0, 16);
  for (const ext of ['png', 'jpg', 'webp', 'gif']) if (existsSync(join(dir, 'assets', 'tok', `${name}.${ext}`))) { local.set(u, `assets/tok/${name}.${ext}`); return; }
  try {
    const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'preview-build' } });
    if (!r.ok) throw new Error('http ' + r.status);
    const b = Buffer.from(await r.arrayBuffer());
    const ext = kind(b);
    if (!ext || b.length > MAX_ONE || total + b.length > MAX_ALL) throw new Error(ext ? 'too big' : 'not a picture');
    total += b.length;
    writeFileSync(join(dir, 'assets', 'tok', `${name}.${ext}`), b);
    local.set(u, `assets/tok/${name}.${ext}`);
  } catch { failed++; }
}
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => { while (next < list.length) await one(list[next++]); }));

// A picture that could not be copied is taken off the page, so the letter shows.
html = html.replace(/<img class="ti" src="(https:[^"]+)"[^>]*>/g, (tag, u) => (local.has(u) ? tag.replace(u, local.get(u)) : ''));
data = data.replace(/"image":"(https:[^"]+)"/g, (s, u) => (local.has(u) ? `"image":"${local.get(u)}"` : '"image":null'));
writeFileSync(join(dir, 'index.html'), html);
writeFileSync(join(dir, 'launches.json'), data);
writeFileSync(join(dir, 'assets', 'tok', 'files.json'), JSON.stringify([...new Set(local.values())]));
console.log(`pictures: ${list.length} wanted, ${local.size} copied, ${failed} failed, ${(total / 1e6).toFixed(2)} MB fetched this run`);
