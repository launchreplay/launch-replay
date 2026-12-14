// The checks the scheduled refresh makes before it publishes a build (deploy/refresh.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFaults, countFiles, newestBackup } from '../deploy/refresh.mjs';

const site = (over = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'lr-refresh-'));
  mkdirSync(join(dir, 'data', 'launch'), { recursive: true });
  const files = { 'index.html': `<title>Launch Replay</title>${'<p>10,136 of 11,314 launches</p>'.repeat(300)}`, '404.html': 'x', 'launch.html': 'x', 'report-card.html': 'x', 'feed.json': '{}',
    '_headers': '/*\n  X-Frame-Options: DENY\n', '_routes.json': '{}', 'data/index.json': '{}', 'data/launch/a.json': '{}', 'data/launch/b.json': '{}', ...over };
  for (const [name, body] of Object.entries(files)) if (body !== null) writeFileSync(join(dir, name), body);
  return dir;
};

test('a whole build has no faults, and its files are counted through its folders', () => {
  const dir = site();
  assert.deepEqual(buildFaults(dir), []);
  assert.equal(countFiles(dir), 10);
  assert.deepEqual(buildFaults(dir, 10), []);
  rmSync(dir, { recursive: true, force: true });
});

test('a build with a page missing is not published', () => {
  const dir = site({ 'report-card.html': null });
  assert.deepEqual(buildFaults(dir), ['no report-card.html']);
  rmSync(dir, { recursive: true, force: true });
});

test('a home page with a missing number is not published, but script text is not read as one', () => {
  const bad = site({ 'index.html': `<title>Launch Replay</title>${'<p>NaN of 11,314 launches</p>'.repeat(300)}` });
  assert.deepEqual(buildFaults(bad), ['the home page shows a missing number']);
  const fine = site({ 'index.html': `<title>Launch Replay</title><script>if (x === undefined) y = NaN;</script>${'<p>9 of 10</p>'.repeat(600)}` });
  assert.deepEqual(buildFaults(fine), []);
  // a token can be named NaN: its name is not a number gone missing
  const named = site({ 'index.html': `<title>Launch Replay</title><p>For example, <bdi>NaN Cat</bdi>: flagged.</p>${'<p>9 of 10</p>'.repeat(600)}` });
  assert.deepEqual(buildFaults(named), []);
  for (const d of [bad, fine, named]) rmSync(d, { recursive: true, force: true });
});

test('a test build that asks search engines to skip it is not published', () => {
  const dir = site({ '_headers': '/*\n  X-Robots-Tag: noindex, nofollow\n' });
  assert.deepEqual(buildFaults(dir), ['the build asks search engines to skip it']);
  rmSync(dir, { recursive: true, force: true });
});

test('a build with under half the files of the last one is not published; a quieter day is', () => {
  const dir = site();
  assert.deepEqual(buildFaults(dir, 14), []);
  assert.deepEqual(buildFaults(dir, 20), []);
  assert.deepEqual(buildFaults(dir, 21), ['10 files, down from 21']);
  rmSync(dir, { recursive: true, force: true });
});

test('the newest backup is picked by when it was written, and other files are passed over', () => {
  const list = [
    { Key: 'backups/longtail-2026-12-13-12.db', Size: 5, LastModified: '2026-12-13T12:21:12+00:00' },
    { Key: 'backups/longtail-2026-12-14-00.db', Size: 6, LastModified: '2026-12-14T00:20:40+00:00' },
    { Key: 'backups/longtail-2026-12-12-00.db', Size: 4, LastModified: '2026-12-12T00:20:43+00:00' },
    { Key: 'backups/judge.db', Size: 9, LastModified: '2026-12-15T00:00:00+00:00' },
    { Key: 'backups/longtail-2026-12-14-12.db', Size: 0, LastModified: '2026-12-14T12:20:00+00:00' },
  ];
  assert.equal(newestBackup(list).Key, 'backups/longtail-2026-12-14-00.db');
  assert.equal(newestBackup([]), null);
  assert.equal(newestBackup(undefined), null);
});
