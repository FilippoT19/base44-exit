import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { main } from '../src/cli/main.mjs';
import { fakeIo, tempDir } from './support/io.mjs';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const STEPS = ['scan', 'door', 'pull', 'files', 'schema', 'verify'];
const lines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean);

/** Run the demo into a folder of its own, noting every address it asks. */
async function demo(t, args = [], { env = {}, out = 'demo', refuse = () => false } = {}) {
  const cwd = await tempDir(t);
  const asked = [];
  const fetch = (input, init) => {
    const url = String(typeof input === 'string' ? input : input.url);
    asked.push(url);
    if (refuse(url)) return Promise.resolve(new Response('no', { status: 404 }));
    return globalThis.fetch(input, init);
  };
  const io = fakeIo({ cwd, env, now: () => NOW, fetch });
  const started = Date.now();
  const code = await main(['demo', ...(out === null ? [] : ['--out', out]), ...args], io);
  return { code, out: io.stdout.text(), err: io.stderr.text(), dir: path.join(cwd, out ?? ''), cwd, asked, seconds: (Date.now() - started) / 1000 };
}

test('demo runs the whole journey on the sample app and leaves its results behind', async (t) => {
  const { code, out, err, dir, asked, seconds } = await demo(t);
  assert.equal(code, 0, err);
  assert.ok(seconds < 30, `${seconds} seconds`);

  // every step is shown as the command a person would type, with that command's own output under it
  const shown = out.split('\n').filter((line) => line.startsWith('$ base44-exit ')).map((line) => line.split(' ')[2]);
  assert.deepEqual(shown, STEPS);
  assert.match(out, /\$ base44-exit scan sample-app\n/);
  assert.match(out, /\$ base44-exit pull --project sample-app\n/);
  assert.match(out, /✓ Copied 1,906 records of 9 entities into \.\/base44-export\n/);
  assert.match(out, /✓ Copied 68 of 70 files into \.\/base44-export\/files/);
  assert.match(out, /✓ Wrote 5 SQL files for 9 tables/);
  assert.match(out, /^✓ +Rental +1,350 +1,350 +not checked +not checked$/m);
  assert.match(err, /! Partly verified: 1,906 records in 9 entities are the same on Base44 and in the folder\. Supabase was not checked\./);
  assert.match(out, /✓ The demo ran all 6 steps\. What it made is in /);
  assert.match(out, /→ With your own app, start with: base44-exit scan <the folder of your exported code>\n$/);

  // what it leaves
  const data = path.join(dir, 'base44-export', 'data');
  const records = readdirSync(data).filter((name) => name.endsWith('.jsonl')).reduce((sum, name) => sum + lines(path.join(data, name)).length, 0);
  assert.equal(records, 1906);
  const files = lines(path.join(dir, 'base44-export', 'files.jsonl')).map((line) => JSON.parse(line));
  assert.equal(files.filter((file) => file.status === 'ok').length, 68);
  for (const file of files.filter((entry) => entry.status === 'ok')) assert.ok(existsSync(path.join(dir, 'base44-export', file.path)), file.path);
  assert.deepEqual(readdirSync(path.join(dir, 'base44-export', 'sql')).filter((name) => name.endsWith('.sql')).sort(),
    ['00_landing.sql', '10_tables.sql', '20_loaders.sql', '30_policies.sql', '40_suggestions.sql']);
  assert.ok(existsSync(path.join(dir, 'base44-exit-report', 'report.html')));
  assert.ok(existsSync(path.join(dir, 'base44-export', 'report', 'verify.md')));
  assert.ok(existsSync(path.join(dir, 'sample-app', 'package.json')), 'the sample app is copied in, to look at');

  // nothing leaves this computer, and the key of the door is not shown
  assert.ok(asked.length > 70);
  for (const url of asked) assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//, url);
  const key = /BASE44_EXIT_DOOR_KEY=(\S+)/.exec(readFileSync(path.join(dir, '.env'), 'utf8'))[1];
  assert.ok(key.length >= 32);
  assert.ok(!out.includes(key) && !err.includes(key));
});

test('demo --json gives the folder and one line per step', async (t) => {
  const { code, out, dir } = await demo(t, ['--json']);
  assert.equal(code, 0);
  const result = JSON.parse(out);
  assert.deepEqual(Object.keys(result), ['dir', 'steps']);
  assert.equal(result.dir, dir);
  assert.deepEqual(result.steps.map((step) => [step.name, step.ok]), STEPS.map((name) => [name, true]));
  const summary = Object.fromEntries(result.steps.map((step) => [step.name, step.summary]));
  assert.deepEqual(summary, {
    scan: '9 entities, 6 backend functions and 8 pages found',
    door: 'a read-only function for 9 entities, added to the stand-in',
    pull: '1,906 records in 9 entities',
    files: '68 of 70 files',
    schema: '5 SQL files for 9 tables',
    verify: 'partly verified',
  });
});

test('the sample data is made for the moment the demo runs', async (t) => {
  const { dir } = await demo(t, ['--quiet']);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'base44-export', 'manifest.json'), 'utf8'));
  const newest = Object.values(manifest.entities).map((entry) => entry.last_updated).filter(Boolean).sort().at(-1);
  assert.ok(newest <= NOW.toISOString() && newest > '2026-11-01', newest);
});

test('a step that fails stops the demo and is reported as the one that failed', async (t) => {
  const { code, out, err } = await demo(t, ['--json'], { refuse: (url) => url.includes('/functions/') });
  assert.equal(code, 1);
  const result = JSON.parse(out);
  assert.deepEqual(result.steps.map((step) => [step.name, step.ok]), [['scan', true], ['door', true], ['pull', false]]);
  assert.equal(result.steps[2].summary, result.error.message);
  assert.match(err, /✗ /);
});

test('demo uses nothing of the settings around it', async (t) => {
  // credentials that would send verify and pull elsewhere if the demo read them
  const env = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SECRET_KEY: 'not-a-real-key',
    BASE44_EXIT_DOOR_URL: 'https://example.base44.app/functions/exportEntities',
    BASE44_EXIT_DOOR_KEY: 'k'.repeat(40),
    BASE44_APP_ID: 'someone-elses-app',
    BASE44_ACCESS_TOKEN: 'not-a-real-token',
  };
  const { code, err, asked } = await demo(t, [], { env });
  assert.equal(code, 0, err);
  for (const url of asked) assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//, url);
  assert.match(err, /Supabase was not checked/);
});

test('demo without --out makes a folder of its own and says where', async (t) => {
  const { code, out, err } = await demo(t, ['--json'], { out: null });
  assert.equal(code, 0, err);
  const { dir } = JSON.parse(out);
  t.after(() => import('node:fs/promises').then(({ rm }) => rm(dir, { recursive: true, force: true })));
  assert.match(path.basename(dir), /^base44-exit-demo-/);
  assert.ok(existsSync(path.join(dir, 'base44-export', 'manifest.json')));
});

test('demo does not write into a folder that holds something', async (t) => {
  const cwd = await tempDir(t);
  writeFileSync(path.join(cwd, 'notes.txt'), 'mine');
  const io = fakeIo({ cwd, now: () => NOW });
  assert.equal(await main(['demo', '--out', '.'], io), 2);
  assert.match(io.stderr.text(), /✗ \. is not empty\.\n {2}Pass a new or an empty folder with --out, or leave --out away\./);
  assert.deepEqual(readdirSync(cwd), ['notes.txt']);
});
