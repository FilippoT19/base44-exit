import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import path from 'node:path';

import { SAMPLE } from '../examples/mock-base44/seed.mjs';
import { toB44Time } from '../examples/mock-base44/store.mjs';
import { main } from '../src/cli/main.mjs';
import { fakeIo, tempDir } from './support/io.mjs';
import { startMockSupabase } from './support/mock-supabase.mjs';
import { applySql, newDb, SQL_ORDER } from './support/pg.mjs';
import { DOOR_KEY, makeSampleExport, makeSmallExport, SAMPLE_NOW as NOW } from './support/sample-export.mjs';

const KEY = 'test-secret-key-0123456789';
const DAY = 86_400_000;
const ENTITIES = ['AppSetting', 'Bike', 'Coupon', 'Customer', 'Location', 'MaintenanceLog', 'Rental', 'Review', 'User'];
const lines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const noNetwork = async (url) => assert.fail(`no request should be made, and one went to ${url}`);

async function run(command, dir, args, env = {}, io = {}) {
  const made = fakeIo({ cwd: path.dirname(dir), env, now: () => NOW, ...io });
  const code = await main([command, '--export', path.basename(dir), ...args], made);
  return { code, out: made.stdout.text(), err: made.stderr.text() };
}

// The sample export with its SQL generated, and a database that holds it, pushed like any other.
let sample;
let loaded;
let door;
before(async () => {
  sample = await makeSampleExport();
  assert.equal((await run('schema', sample.dir, [])).code, 0);
  loaded = await newDb();
  await applySql(loaded, Object.fromEntries(SQL_ORDER.map((name) => [name, readFileSync(path.join(sample.dir, 'sql', name), 'utf8')])));
  const mock = await startMockSupabase({ db: loaded, key: KEY });
  const pushed = await run('push', sample.dir, [], { SUPABASE_URL: mock.url, SUPABASE_SECRET_KEY: KEY });
  await mock.close();
  assert.equal(pushed.code, 0, pushed.err);
  door = { BASE44_EXIT_DOOR_URL: sample.mock.doorUrl, BASE44_EXIT_DOOR_KEY: DOOR_KEY };
});
after(async () => {
  await loaded?.close();
  await sample?.cleanup();
});

/** A copy of the export folder and of the loaded database, with the stand-in for Supabase in front of it. */
async function project(t) {
  const dir = path.join(await tempDir(t), 'export');
  await cp(sample.dir, dir, { recursive: true });
  const db = await loaded.clone();
  const mock = await startMockSupabase({ db, key: KEY });
  t.after(async () => {
    await mock.close();
    await db.close();
  });
  const supabase = { SUPABASE_URL: mock.url, SUPABASE_SECRET_KEY: KEY };
  return { dir, db, mock, supabase, all: { ...door, ...supabase }, verify: (args, env, io) => run('verify', dir, args, env, io) };
}
const row = (out, entity) => out.split('\n').find((line) => new RegExp(`^[✓✗] +${entity} `).test(line));

test('verify passes when Base44, the folder, the landing zone and the tables hold the same', async (t) => {
  const { dir, all, verify } = await project(t);
  const { code, out, err } = await verify([], all);
  assert.equal(code, 0, err);
  assert.equal(err, '');
  assert.match(out, /^ +Entity +Base44 +Folder +Landing zone +Table$/m);
  for (const entity of ENTITIES) {
    const n = SAMPLE.counts[entity].toLocaleString('en-US');
    assert.match(row(out, entity) ?? '', new RegExp(`^✓ +${entity} +${n} +${n} +${n} +${n}$`), entity);
  }
  assert.match(out, /\n✓ Verified: 1,906 records in 9 entities are the same on Base44, in the folder, in the landing zone and in the tables\n/);
  assert.match(out, /✓ Wrote export\/report\/verify\.md\n$/);

  const report = readFileSync(path.join(dir, 'report', 'verify.md'), 'utf8');
  assert.match(report, /^# Verification\n/);
  assert.match(report, /Result: \*\*verified\*\*/);
  assert.match(report, /2026-12-01 12:00 UTC/);
  assert.match(report, /\| Rental \| 1,350 \| 1,350 \| 1,350 \| 1,350 \| ✓ \|/);
  assert.doesNotMatch(report, new RegExp(`${KEY}|${DOOR_KEY}`));
  assert.ok(!report.includes(sample.mock.doorUrl), 'the report names the host of the door, not its whole address');
});

test('verify --json gives every count and prints nothing else', async (t) => {
  const { dir, all, verify } = await project(t);
  const { code, out, err } = await verify(['--json'], all);
  assert.equal(code, 0, err);
  const result = JSON.parse(out);
  assert.deepEqual(Object.keys(result), ['export', 'verdict', 'checked', 'rows', 'report']);
  assert.equal(result.export, dir);
  assert.equal(result.verdict, 'verified');
  assert.deepEqual(result.checked, { base44: true, landing: true, table: true });
  assert.equal(result.report, path.join(dir, 'report', 'verify.md'));
  assert.deepEqual(result.rows.map((r) => r.entity), ENTITIES);
  assert.deepEqual(result.rows.find((r) => r.entity === 'Bike'), { entity: 'Bike', base44: 24, folder: 24, recorded: 24, landing: 24, table: 24, ok: true, note: null });
});

test('one record missing from the landing zone fails that entity and no other', async (t) => {
  const { dir, db, all, verify } = await project(t);
  await db.exec("delete from public.base44_records where entity = 'Bike' and base44_id = (select min(base44_id) from public.base44_records where entity = 'Bike')");
  const { code, out, err } = await verify([], all);
  assert.equal(code, 1);
  assert.match(row(out, 'Bike'), /^✗ +Bike +24 +24 +23 +24 +against the folder: Landing zone −1$/);
  for (const entity of ENTITIES.filter((name) => name !== 'Bike')) assert.match(row(out, entity), /^✓/, entity);
  assert.doesNotMatch(out, /Verified/);
  assert.match(err, /^✗ 1 of 9 entities differs: Bike\.\n/);
  assert.match(err, /export\/report\/verify\.md/);
  const report = readFileSync(path.join(dir, 'report', 'verify.md'), 'utf8');
  assert.match(report, /Result: \*\*differences\*\*/);
  assert.match(report, /\| Bike \| 24 \| 24 \| 23 \| 24 \| ✗ against the folder: Landing zone −1 \|/);

  const json = await verify(['--json'], all);
  assert.equal(json.code, 1);
  const result = JSON.parse(json.out);
  assert.equal(result.verdict, 'differences');
  assert.equal(result.rows.find((r) => r.entity === 'Bike').ok, false);
  assert.match(result.error.message, /1 of 9 entities differs/);
});

test('a difference on every side is named side by side', async (t) => {
  const { db, all, verify } = await project(t);
  await db.exec("delete from public.coupon; insert into public.base44_records (entity, base44_id, data) values ('Location', 'extra-1', '{}'), ('Location', 'extra-2', '{}')");
  await db.exec("delete from public.review where base44_id in (select base44_id from public.review order by 1 limit 3)");
  const { code, out, err } = await verify([], all);
  assert.equal(code, 1);
  assert.match(row(out, 'Location'), /^✗ +Location +3 +3 +5 +3 +against the folder: Landing zone \+2$/);
  assert.match(row(out, 'Review'), /^✗ +Review +240 +240 +240 +237 +against the folder: Table −3$/);
  assert.match(err, /^✗ 2 of 9 entities differ: Location, Review\.\n/);
});

test('without Supabase credentials the result is "partly verified", and --strict makes that a failure', async (t) => {
  const { dir, verify } = await project(t);
  const { code, out, err } = await verify([], door);
  assert.equal(code, 0);
  assert.match(row(out, 'Bike'), /^✓ +Bike +24 +24 +not checked +not checked$/);
  assert.doesNotMatch(out, /Verified:/);
  assert.match(err, /^! Partly verified: 1,906 records in 9 entities are the same on Base44 and in the folder\. Supabase was not checked\.\n/);
  assert.match(err, /SUPABASE_URL.*SUPABASE_SECRET_KEY/);
  assert.match(readFileSync(path.join(dir, 'report', 'verify.md'), 'utf8'), /Result: \*\*partly verified\*\*[^\n]*\n\n[^\n]*Supabase was not checked/);

  const json = JSON.parse((await verify(['--json'], door)).out);
  assert.equal(json.verdict, 'partly verified');
  assert.deepEqual(json.checked, { base44: true, landing: false, table: false });
  assert.deepEqual(json.rows.find((r) => r.entity === 'Bike'), { entity: 'Bike', base44: 24, folder: 24, recorded: 24, landing: null, table: null, ok: true, note: null });

  const report = readFileSync(path.join(dir, 'report', 'verify.md'), 'utf8');
  assert.match(report, /\| Bike \| 24 \| 24 \| not checked \| not checked \| ✓ \|/);
  assert.match(report, /- Supabase: not checked\n/);
  assert.match(report, /- Base44: counted now through the door at 127\.0\.0\.1:\d+\n/);

  const strict = await verify(['--strict'], door);
  assert.equal(strict.code, 1);
  assert.match(strict.err, /✗ Not every side was checked \(--strict\)\./);
});

test('--strict changes nothing when every side was checked', async (t) => {
  const { all, verify } = await project(t);
  assert.equal((await verify(['--strict'], all)).code, 0);
});

test('half of a credential is no credential: that side is not asked', async (t) => {
  const { verify } = await project(t);
  for (const env of [
    { BASE44_EXIT_DOOR_URL: sample.mock.doorUrl },
    { BASE44_APP_ID: SAMPLE.appId, BASE44_API_URL: sample.mock.apiUrl },
    { SUPABASE_URL: 'http://127.0.0.1:9' },
  ]) {
    const { code, out, err } = await verify([], env, { fetch: noNetwork });
    assert.equal(code, 0, err);
    assert.match(row(out, 'Bike'), /^✓ +Bike +not checked +24 +not checked +not checked$/);
    assert.match(err, /Base44 and Supabase were not checked\.\n/);
  }
});

test('a folder that holds no entity cannot be verified', async (t) => {
  const dir = path.join(await tempDir(t), 'export');
  await makeSmallExport(dir, {});
  const { code, err } = await run('verify', dir, []);
  assert.equal(code, 1);
  assert.match(err, /^✗ export holds no entity yet\.\n {2}Run "base44-exit pull" first\./);
});

test('without a way into Base44 that side is "not checked"', async (t) => {
  const { supabase, verify } = await project(t);
  const { code, out, err } = await verify([], supabase);
  assert.equal(code, 0);
  assert.match(row(out, 'Rental'), /^✓ +Rental +not checked +1,350 +1,350 +1,350$/);
  assert.match(err, /^! Partly verified: 1,906 records in 9 entities are the same in the folder, in the landing zone and in the tables\. Base44 was not checked\.\n/);
  assert.match(err, /BASE44_EXIT_DOOR_URL/);
});

test('--offline compares the folder with what was recorded at the pull, and asks nobody', async (t) => {
  const { dir, all, verify } = await project(t);
  const fine = await verify(['--offline'], all, { fetch: noNetwork });
  assert.equal(fine.code, 0, fine.err);
  assert.match(row(fine.out, 'Bike'), /^✓ +Bike +not checked +24 +not checked +not checked$/);
  assert.match(fine.err, /^! Partly verified: the folder holds the 1,906 records in 9 entities that the pull recorded\. Base44 and Supabase were not checked \(--offline\)\.\n/);

  // a file that lost two lines since the pull
  const file = path.join(dir, 'data', 'Bike.jsonl');
  writeFileSync(file, readFileSync(file, 'utf8').split('\n').slice(2).join('\n'));
  const cut = await verify(['--offline'], all, { fetch: noNetwork });
  assert.equal(cut.code, 1);
  assert.match(row(cut.out, 'Bike'), /^✗ +Bike +not checked +22 +not checked +not checked +the pull recorded 24 records and the file holds 22$/);
  assert.match(cut.err, /^✗ 1 of 9 entities differs: Bike\./);
  assert.equal((await verify(['--offline', '--strict'], all, { fetch: noNetwork })).code, 1);
  assert.match(readFileSync(path.join(dir, 'report', 'verify.md'), 'utf8'), /- Base44: not checked\n- Export folder: export\n- Supabase: not checked\n/);
});

test('an entity whose copy did not finish is not passed', async (t) => {
  const { dir, all, verify } = await project(t);
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  manifest.entities.Review.complete = false;
  writeFileSync(file, JSON.stringify(manifest));
  const { code, out } = await verify([], all);
  assert.equal(code, 1);
  assert.match(row(out, 'Review'), /^✗ +Review .* the copy of this entity did not finish: run "base44-exit pull" again$/);
});

test('through the Apps API the Base44 column says whose view it is', async (t) => {
  const cwd = await tempDir(t);
  const env = { BASE44_ACCESS_TOKEN: sample.mock.token, BASE44_API_URL: sample.mock.apiUrl, BASE44_APP_ID: SAMPLE.appId };
  const io = () => fakeIo({ cwd, env, now: () => NOW });
  assert.equal(await main(['pull', '--export', 'export', '--entities', 'Bike,Coupon,Review'], io()), 0);
  const made = io();
  const code = await main(['verify', '--export', 'export'], made);
  const out = made.stdout.text();
  assert.equal(code, 0, made.stderr.text());
  assert.match(out, /^ +Entity +Base44 \(as visible to this token\) +Folder +Landing zone +Table$/m);
  assert.match(row(out, 'Bike'), /^✓ +Bike +24 +24 +not checked +not checked$/);
  assert.match(readFileSync(path.join(cwd, 'export', 'report', 'verify.md'), 'utf8'), /\| Entity \| Base44 \(as visible to this token\) \|/);
});

test('an entity pulled with --last-days is counted on Base44 with the same limit', async (t) => {
  const cwd = await tempDir(t);
  const later = new Date(NOW.getTime() + 3_600_000);
  const io = (now) => fakeIo({ cwd, env: door, now: () => now });
  assert.equal(await main(['pull', '--export', 'export', '--last-days', 'Rental=30', '--entities', 'Rental,Bike'], io(NOW)), 0);
  // a later pull fetches only what changed; the folder still holds everything from the first limit on
  assert.equal(await main(['pull', '--export', 'export', '--last-days', 'Rental=30', '--entities', 'Rental,Bike'], io(later)), 0);
  const held = lines(path.join(cwd, 'export', 'data', 'Rental.jsonl')).length;
  assert.ok(held > 0 && held < 1350, `${held} rentals`);

  const from = sample.mock.requests.length;
  const made = io(later);
  const code = await main(['verify', '--export', 'export'], made);
  assert.equal(code, 0, made.stderr.text());
  const n = held.toLocaleString('en-US');
  assert.match(row(made.stdout.text(), 'Rental'), new RegExp(`^✓ +Rental +${n} +${n} +not checked +not checked +only what changed in the 30 days before the pull$`));
  const asked = sample.mock.requests.slice(from).map((request) => JSON.parse(request.body)).filter((body) => body.count === true);
  assert.deepEqual(asked.map((body) => [body.entity, body.updated_since ?? null]).sort(),
    [['Bike', null], ['Rental', toB44Time(new Date(NOW.getTime() - 30 * DAY))]]);
});

test('credentials for a database without the generated SQL are a failure, not a pass', async (t) => {
  const { verify } = await project(t);
  const empty = await newDb(t);
  const mock = await startMockSupabase({ db: empty, key: KEY });
  t.after(() => mock.close());
  const { code, err } = await verify([], { ...door, SUPABASE_URL: mock.url, SUPABASE_SECRET_KEY: KEY });
  assert.equal(code, 1);
  assert.match(err, /^✗ The database has no function base44_counts\.\n/);
  assert.match(err, /export\/sql\/00_landing\.sql, 10_tables\.sql and 20_loaders\.sql/);
  assert.match(err, /base44-exit push/);
});

test('a key Supabase refuses, or a door that refuses, stops the check with the reason', async (t) => {
  const { all, verify } = await project(t);
  const wrongKey = await verify([], { ...all, SUPABASE_SECRET_KEY: 'not-the-key' });
  assert.equal(wrongKey.code, 1);
  assert.match(wrongKey.err, /Supabase did not accept the key/);
  assert.ok(!wrongKey.err.includes('not-the-key'));
  const wrongDoor = await verify([], { ...all, BASE44_EXIT_DOOR_KEY: 'x'.repeat(40) });
  assert.equal(wrongDoor.code, 1);
  assert.ok(!wrongDoor.err.includes('x'.repeat(40)));
});

test('verify needs an export folder that a pull has filled', async (t) => {
  const cwd = await tempDir(t);
  const io = fakeIo({ cwd, env: {}, now: () => NOW });
  assert.equal(await main(['verify'], io), 1);
  assert.match(io.stderr.text(), /base44-exit pull/);
});
