import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import path from 'node:path';

import { SAMPLE } from '../examples/mock-base44/seed.mjs';
import { main } from '../src/cli/main.mjs';
import { Failure } from '../src/core/errors.mjs';
import { openExport } from '../src/core/exportdir.mjs';
import { createSupabase } from '../src/targets/supabase.mjs';
import { fakeIo, tempDir } from './support/io.mjs';
import { startMockSupabase } from './support/mock-supabase.mjs';
import { applySql, newDb, one, SQL_ORDER } from './support/pg.mjs';
import { makeSampleExport, makeSmallExport, SAMPLE_NOW as NOW } from './support/sample-export.mjs';

const KEY = 'test-secret-key-0123456789';
const MB = 1024 * 1024;
const lines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const count = (db, table, where = '') => one(db, `select count(*)::int from public."${table}" ${where}`);

async function run(command, dir, args, env = {}) {
  const io = fakeIo({ cwd: path.dirname(dir), env, now: () => NOW });
  const code = await main([command, '--export', path.basename(dir), ...args], io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
}
const sqlOf = (dir) => Object.fromEntries(SQL_ORDER.map((name) => [name, readFileSync(path.join(dir, 'sql', name), 'utf8')]));

// The sample export with its SQL generated, and a database with that SQL applied: each test works
// on a copy of both.
let sample;
let template;
before(async () => {
  sample = await makeSampleExport({ withFiles: true });
  const made = await run('schema', sample.dir, []);
  assert.equal(made.code, 0, made.err);
  template = await newDb();
  await applySql(template, sqlOf(sample.dir));
});
after(async () => {
  await template?.close();
  await sample?.cleanup();
});

/** A project to push to: an export folder, a database, and the stand-in for Supabase in front of it. */
async function project(t, { from = sample.dir, db, key = KEY } = {}) {
  const dir = path.join(await tempDir(t), 'export');
  await cp(from, dir, { recursive: true });
  const base = db ?? await template.clone();
  const mock = await startMockSupabase({ db: base, key });
  t.after(async () => {
    await mock.close();
    await base.close();
  });
  const env = { SUPABASE_URL: mock.url, SUPABASE_SECRET_KEY: key };
  return { dir, db: base, mock, env, push: (args = [], over = {}) => run('push', dir, args, { ...env, ...over }) };
}
/** The same for a handful of records written for one test. */
async function smallProject(t, tables, options = {}) {
  const made = path.join(await tempDir(t), 'export');
  await makeSmallExport(made, tables, options);
  const schema = await run('schema', made, []);
  assert.equal(schema.code, 0, schema.err);
  const db = await newDb();
  await applySql(db, sqlOf(made));
  return project(t, { from: made, db });
}
const sent = (mock, method, prefix) => mock.requests.filter((request) => request.method === method && request.path.startsWith(prefix));
async function tablesSnapshot(db) {
  const parts = [];
  for (const table of ['app_setting', 'bike', 'coupon', 'customer', 'location', 'maintenance_log', 'rental', 'review', 'profiles']) {
    parts.push(await one(db, `select coalesce(string_agg(to_jsonb(t)::text, E'\\n' order by t.base44_id), '') from public."${table}" t`));
  }
  parts.push(await one(db, "select string_agg((to_jsonb(r) - 'copied_at')::text, E'\\n' order by entity, base44_id) from public.base44_records r"));
  return parts.join('\n--\n');
}

// ---------------------------------------------------------------- records

test('push loads every record and fills the typed tables', async (t) => {
  const { db, mock, push } = await project(t);
  const { code, out, err } = await push();
  assert.equal(code, 0, err);
  assert.deepEqual(await one(db, 'select public.base44_counts()'), { landing: { ...SAMPLE.counts }, tables: { ...SAMPLE.counts } });
  assert.match(out, /✓ Sent 1,906 records in 9 entities to the landing zone\n/);
  assert.match(out, /✓ Filled 9 tables with 1,906 rows\n/);
  assert.match(out, /→ Next: base44-exit verify\n/);
  assert.doesNotMatch(out + err, new RegExp(KEY));
  assert.equal(err, '');

  // records travel in batches of at most 500, matched by entity and Base44 id
  const upserts = sent(mock, 'POST', '/rest/v1/base44_records');
  for (const request of upserts) {
    assert.equal(request.query, '?on_conflict=entity,base44_id');
    assert.equal(request.headers.prefer, 'resolution=merge-duplicates,return=minimal');
    assert.ok(request.body.length <= 500);
    assert.deepEqual(Object.keys(request.body[0]).sort(), ['base44_created_at', 'base44_id', 'base44_updated_at', 'data', 'deleted_at', 'entity']);
  }
  assert.deepEqual(upserts.filter((request) => request.body[0].entity === 'Rental').map((request) => request.body.length), [500, 500, 350]);
  // an older service-role key goes in both headers
  for (const request of mock.requests) {
    assert.equal(request.headers.apikey, KEY);
    assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  }
  // what landed is what Base44 sent, with its times read as UTC
  const [log] = lines(path.join(sample.dir, 'data', 'MaintenanceLog.jsonl'));
  const { rows: [landed] } = await db.query("select data, base44_created_at, deleted_at from public.base44_records where entity = 'MaintenanceLog' and base44_id = $1", [log.id]);
  assert.deepEqual(landed.data, log);
  assert.equal(landed.base44_created_at.toISOString(), `${log.created_date.slice(0, 23)}Z`);
  assert.equal(landed.deleted_at, null);
  // loaders are called a batch at a time until they say they are done
  const rental = sent(mock, 'POST', '/rest/v1/rpc/base44_load_rental');
  const rentalIds = lines(path.join(sample.dir, 'data', 'Rental.jsonl')).map((record) => record.id).sort();
  assert.deepEqual(rental.map((request) => request.body), [{ p_after: null, p_limit: 1000 }, { p_after: rentalIds[999], p_limit: 1000 }]);
  assert.deepEqual(sent(mock, 'POST', '/rest/v1/rpc/base44_load_coupon').map((request) => request.body), [{ p_after: null, p_limit: 1000 }]);
});

test('--json prints what was done', async (t) => {
  const { push, dir } = await project(t);
  const { code, out } = await push(['--json']);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out), { export: dir, dry_run: false, records: 1906, deleted_marked: 0, loaders: { ...SAMPLE.counts } });
});

test('it says what to do when the SQL has not been run', async (t) => {
  const { mock, push, dir } = await project(t, { db: await newDb() });
  const { code, out, err } = await push();
  assert.equal(code, 1);
  assert.equal(out, '');
  assert.match(err, /✗ The landing zone is not in this database yet: there is no table public\.base44_records\.\n/);
  assert.match(err, /export\/sql\/00_landing\.sql/);
  assert.match(err, /SQL editor/);
  assert.match(err, /supabase db push/);
  assert.match(err, /psql/);
  assert.equal(mock.requests.filter((request) => request.method === 'POST').length, 0);

  // and before that, when the SQL has not even been generated
  rmSync(path.join(dir, 'sql'), { recursive: true });
  const none = await push();
  assert.equal(none.code, 1);
  assert.match(none.err, /base44-exit schema/);
});

test('it says so when a loader is missing from the database', async (t) => {
  const { db, push } = await project(t);
  await db.exec('drop function public.base44_load_bike(text, integer)');
  const { code, err } = await push();
  assert.equal(code, 1);
  assert.match(err, /✗ The database has no function base44_load_bike\.\n/);
  assert.match(err, /export\/sql\/20_loaders\.sql/);
});

test('a second push changes nothing', async (t) => {
  const { db, push } = await project(t);
  assert.equal((await push()).code, 0);
  const before_ = await tablesSnapshot(db);
  const again = await push(['--json']);
  assert.equal(again.code, 0);
  assert.equal(JSON.parse(again.out).records, 1906);
  assert.equal(await tablesSnapshot(db), before_);
});

test('deletions found by a full pull are marked', async (t) => {
  const { db, dir, push } = await project(t);
  assert.equal((await push()).code, 0);
  // what a full pull leaves behind when two bikes are gone from Base44
  const file = path.join(dir, 'data', 'Bike.jsonl');
  const bikes = lines(file);
  const gone = bikes.slice(0, 2);
  writeFileSync(file, bikes.slice(2).map((bike) => `${JSON.stringify(bike)}\n`).join(''));
  for (const record of gone) appendFileSync(path.join(dir, 'data', 'Bike.deleted.jsonl'), `${JSON.stringify({ id: record.id, detected_at: NOW.toISOString(), record })}\n`);
  // a record that was deleted and is back is not deleted
  appendFileSync(path.join(dir, 'data', 'Bike.deleted.jsonl'), `${JSON.stringify({ id: bikes[5].id, detected_at: NOW.toISOString(), record: bikes[5] })}\n`);

  assert.equal((await push(['--dry-run'])).code, 0);
  assert.equal(await count(db, 'base44_records', 'where deleted_at is not null'), 0, 'a dry run marks nothing');
  const second = await push(['--json']);
  assert.equal(second.code, 0, second.err);
  assert.equal(JSON.parse(second.out).deleted_marked, 2);
  assert.equal(await count(db, 'bike'), 22);
  assert.equal(await count(db, 'base44_records', "where entity = 'Bike'"), 24, 'the landing zone keeps them');
  assert.equal(await count(db, 'base44_records', "where entity = 'Bike' and deleted_at is not null"), 2);
  const counts = await one(db, 'select public.base44_counts()');
  assert.deepEqual([counts.landing.Bike, counts.tables.Bike], [22, 22]);
  const third = await push();
  assert.match(third.out, /✓ Sent 1,904 records/);
  assert.doesNotMatch(third.out, /Marked/);
  const marked = await run('push', dir, [], {});
  assert.equal(marked.code, 2, 'and without the settings it says which are missing');
});

test('a 3 MB record travels alone, and nothing is lost on the way', async (t) => {
  const big = (letter) => letter.repeat(3 * MB);
  const { db, mock, push } = await smallProject(t, {
    Big: [{ id: '0', blob: 'w'.repeat(5 * MB) }, { id: 'a', blob: big('x') }, { id: 'b', blob: big('y') }, { id: 'c', blob: 'small' }, { id: 'd', blob: 'nul\u0000inside' }],
  });
  const { code, err } = await push();
  assert.equal(code, 0, err);
  const upserts = sent(mock, 'POST', '/rest/v1/base44_records');
  // a request stays under 4 MB, unless one record alone is larger: that one goes by itself
  for (const request of upserts) assert.ok(request.bytes <= 4 * MB || request.body.length === 1, `${request.bytes} bytes`);
  assert.deepEqual(upserts.map((request) => request.body.map((row) => row.base44_id)), [['0'], ['a'], ['b', 'c', 'd']]);
  assert.deepEqual((await db.query('select base44_id, length(blob)::int as n from public.big order by 1')).rows,
    [{ base44_id: '0', n: 5 * MB }, { base44_id: 'a', n: 3 * MB }, { base44_id: 'b', n: 3 * MB }, { base44_id: 'c', n: 5 }, { base44_id: 'd', n: 9 }]);
});

test('--entities loads only the entities named, and --skip-loaders only the landing zone', async (t) => {
  const { db, mock, push } = await project(t);
  const some = await push(['--entities', 'Bike, Location', '--json']);
  assert.equal(some.code, 0, some.err);
  assert.deepEqual(JSON.parse(some.out).loaders, { Bike: 24, Location: 3 });
  assert.equal(await count(db, 'base44_records'), 27);
  assert.equal(await count(db, 'rental'), 0);

  const unknown = await push(['--entities', 'Bike,Nope,Zilch']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /The export has no entity called Nope, Zilch\./);

  const landingOnly = await push(['--skip-loaders', '--json']);
  assert.deepEqual(JSON.parse(landingOnly.out).loaders, {});
  assert.equal(await count(db, 'base44_records'), 1906);
  assert.equal(await count(db, 'rental'), 0);
  assert.match((await push(['--skip-loaders'])).out, /→ The typed tables were left as they were \(--skip-loaders\)\n/);
  assert.ok(sent(mock, 'POST', '/rest/v1/rpc/base44_load_rental').length === 0);
});

test('--dry-run changes nothing and says what it would do', async (t) => {
  const { db, dir, mock, push } = await project(t);
  const { code, out, err } = await push(['--dry-run', '--users', '--files']);
  assert.equal(code, 0, err);
  assert.deepEqual(mock.requests.filter((request) => !['GET', 'HEAD'].includes(request.method)), []);
  assert.equal(await count(db, 'base44_records'), 0);
  assert.equal(mock.objects.size, 0);
  assert.match(out, /→ Dry run: nothing was changed\n/);
  assert.match(out, /→ Would send 1,906 records in 9 entities\n/);
  assert.match(out, /→ Would upload 68 files to the bucket base44-files\n/);
  assert.match(out, /→ Would create 60 accounts \(0 are there already\)\n/);
  assert.doesNotMatch(out, /Next:/);

  // a dry run only reads, so it does not wait for another command that is at work in the folder
  const release = await (await openExport(dir)).lock('pull');
  t.after(release);
  assert.equal((await push(['--dry-run'])).code, 0);
  const busy = await push();
  assert.equal(busy.code, 1);
  assert.match(busy.err, /Another base44-exit/);
});

// ---------------------------------------------------------------- users

test('--users --dry-run creates nothing and reports 60', async (t) => {
  const { db, mock, push } = await project(t);
  const { code, out } = await push(['--users', '--dry-run', '--json']);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out).users, { created: 0, existing: 0, invalid: 0, would_create: 60, linked: 0 });
  assert.equal(await one(db, 'select count(*)::int from auth.users'), 0);
  assert.equal(sent(mock, 'POST', '/auth/').length, 0);
});

test('--users creates accounts with a confirmed email, no password and no invitation', async (t) => {
  const { db, mock, push } = await project(t);
  const first = await push(['--users', '--json']);
  assert.equal(first.code, 0, first.err);
  assert.deepEqual(JSON.parse(first.out).users, { created: 60, existing: 0, invalid: 0, would_create: 0, linked: 60 });

  const users = lines(path.join(sample.dir, 'data', 'User.jsonl'));
  const created = sent(mock, 'POST', '/auth/');
  assert.equal(created.length, 60);
  for (const request of created) {
    assert.equal(request.path, '/auth/v1/admin/users');
    const user = users.find((one_) => one_.email === request.body.email);
    assert.deepEqual(request.body, { email: user.email, email_confirm: true, user_metadata: { base44_id: user.id, full_name: user.full_name } });
  }
  assert.deepEqual(mock.requests.filter((request) => /invite|magiclink|otp|recover|generate_link|signup/.test(request.path)), []);
  assert.equal(await one(db, 'select count(*)::int from auth.users where email_confirmed_at is not null'), 60);
  assert.equal(await count(db, 'profiles', 'where user_id is not null'), 60);
  assert.equal(await one(db, "select count(*)::int from public.profiles p join auth.users u on u.id = p.user_id where u.email = p.email and u.raw_user_meta_data ->> 'base44_id' = p.base44_id"), 60);

  // again: nobody is created twice
  const second = await push(['--users']);
  assert.equal(second.code, 0);
  assert.match(second.out, /✓ Created 0 accounts \(60 were there already\) and linked 0 profiles\n/);
  assert.equal(sent(mock, 'POST', '/auth/').length, 60);
  assert.equal(await one(db, 'select count(*)::int from auth.users'), 60);
});

test('--users skips what is not an email address, and finds accounts beyond the first page', async (t) => {
  const many = Array.from({ length: 130 }, (_, i) => ({ id: `u${String(i).padStart(3, '0')}`, email: `Person${i}@x.example`, full_name: `Person ${i}` }));
  const { db, mock, push } = await smallProject(t, { User: [...many, { id: 'bad1', email: 'not an address' }, { id: 'bad2' }, { id: 'bad3', email: 'two@@x.example' },
    { id: 'twin', email: 'person5@X.example' }, { id: 'twin2', email: 'PERSON125@x.example' }] });
  // 120 of them have an account already
  await db.exec("insert into auth.users (email) select 'person' || i || '@x.example' from generate_series(0, 119) i");
  const { code, out, err } = await push(['--users', '--json']);
  assert.equal(code, 0, err);
  assert.deepEqual(JSON.parse(out).users, { created: 10, existing: 122, invalid: 3, would_create: 0, linked: 130 });
  assert.equal(sent(mock, 'POST', '/auth/').length, 10, 'nobody is asked for twice, whatever the capitals in the address');
  assert.match(err, /! 3 users have no usable email address and got no account\n/);
  assert.equal(await one(db, 'select count(*)::int from auth.users'), 130);

  const none = await smallProject(t, { Thing: [{ id: '1' }] });
  const without = await none.push(['--users']);
  assert.equal(without.code, 1);
  assert.match(without.err, /This export has no User entity/);
});

// ---------------------------------------------------------------- files

test('--files uploads 68 objects with their types, and the tables then hold the new addresses', async (t) => {
  const { db, dir, mock, push } = await project(t);
  const first = await push(['--files', '--json']);
  assert.equal(first.code, 0, first.err);
  assert.deepEqual(JSON.parse(first.out).files, { uploaded: 68, skipped: 0 });
  assert.deepEqual([...mock.buckets], [['base44-files', { public: true }]]);
  assert.equal(mock.objects.size, 68);

  const files = lines(path.join(dir, 'files.jsonl'));
  const copied = files.filter((file) => file.status === 'ok');
  for (const file of copied) {
    const name = file.path.slice('files/'.length);
    const held = mock.objects.get(`base44-files/${name}`);
    assert.ok(held, file.path);
    assert.equal(held.contentType, file.content_type);
    assert.deepEqual(held.bytes, readFileSync(path.join(dir, file.path)));
    assert.deepEqual(file.uploaded, { bucket: 'base44-files', path: name, public_url: `${mock.url}/storage/v1/object/public/base44-files/${name}` });
  }
  for (const request of sent(mock, 'POST', '/storage/v1/object/')) assert.equal(request.headers['x-upsert'], 'true');
  for (const file of files.filter((one_) => one_.status !== 'ok')) assert.equal(file.uploaded, undefined);

  assert.equal(await count(db, 'base44_files'), files.length);
  assert.equal(await count(db, 'base44_files', 'where public_url is not null'), 68);
  assert.equal(await count(db, 'base44_file_refs'), lines(path.join(dir, 'file-refs.jsonl')).length);
  // the typed tables hold the new addresses, the landing zone the old ones
  const newUrl = new Map(copied.map((file) => [file.source_url, file.uploaded.public_url]));
  for (const bike of lines(path.join(dir, 'data', 'Bike.jsonl'))) {
    assert.equal(await one(db, 'select photo_url from public.bike where base44_id = $1', [bike.id]), newUrl.get(bike.photo_url) ?? bike.photo_url);
    assert.equal(await one(db, "select data ->> 'photo_url' from public.base44_records where entity = 'Bike' and base44_id = $1", [bike.id]), bike.photo_url);
  }
  assert.ok(await count(db, 'bike', `where photo_url like '${mock.url}/storage/%'`) > 0);

  // again: what is there is not sent again
  const second = await push(['--files']);
  assert.match(second.out, /✓ Uploaded 0 files to the bucket base44-files \(68 were there already\)\n/);
  assert.equal(sent(mock, 'POST', '/storage/v1/object/').length, 68);
  // into another bucket: everything goes there
  const third = await push(['--files', '--bucket', 'second', '--json']);
  assert.deepEqual(JSON.parse(third.out).files, { uploaded: 68, skipped: 0 });
  assert.equal(mock.objects.size, 136);
});

test('a bucket that is there already must be as open or as closed as this run needs', async (t) => {
  const { mock, push } = await project(t);
  assert.equal((await push(['--files', '--bucket', 'shared'])).code, 0);
  assert.equal(mock.objects.size, 68);

  // the bucket is public: a run that promises a private one must not upload into it
  const closed = await push(['--files', '--private-bucket', '--bucket', 'shared']);
  assert.equal(closed.code, 1);
  assert.match(closed.err, /The bucket shared is there already and is public, and this run asked for a private one\./);
  assert.match(closed.err, /--bucket/);
  assert.doesNotMatch(closed.out, /The bucket is private/);
  assert.deepEqual([...mock.buckets], [['shared', { public: true }]]);

  // and the other way round: public addresses into a private bucket would not open
  assert.equal((await push(['--files', '--private-bucket', '--bucket', 'vault'])).code, 0);
  const opened = await push(['--files', '--bucket', 'vault']);
  assert.equal(opened.code, 1);
  assert.match(opened.err, /The bucket vault is there already and is private, and this run asked for a public one\./);
  assert.match(opened.err, /--private-bucket/);

  // the same kind again is fine
  assert.equal((await push(['--files', '--private-bucket', '--bucket', 'vault'])).code, 0);
});

test('--private-bucket creates a private bucket and rewrites nothing', async (t) => {
  const { db, dir, mock, push } = await project(t);
  const { code, out, err } = await push(['--files', '--private-bucket', '--bucket', 'vault']);
  assert.equal(code, 0, err);
  assert.deepEqual([...mock.buckets], [['vault', { public: false }]]);
  assert.equal(mock.objects.size, 68);
  assert.equal(await count(db, 'base44_files', 'where public_url is not null'), 0);
  assert.equal(await count(db, 'base44_files', 'where path is not null'), 68);
  for (const bike of lines(path.join(dir, 'data', 'Bike.jsonl'))) {
    assert.equal(await one(db, 'select photo_url from public.bike where base44_id = $1', [bike.id]), bike.photo_url);
  }
  assert.equal(lines(path.join(dir, 'files.jsonl')).find((file) => file.status === 'ok').uploaded.public_url, null);
  assert.match(out, /→ The bucket is private, so the addresses in the data were left as they were\n/);

  // without the files step having run there is nothing to upload
  rmSync(path.join(dir, 'files.jsonl'));
  const none = await push(['--files']);
  assert.equal(none.code, 1);
  assert.match(none.err, /base44-exit files/);
});

// ---------------------------------------------------------------- keys and failures

test('a wrong key gives a plain message and the key never appears', async (t) => {
  const { mock, push } = await project(t);
  const wrong = 'wrong-key-value-9876543210';
  const { code, out, err } = await push([], { SUPABASE_SECRET_KEY: wrong });
  assert.equal(code, 1);
  assert.match(err, /✗ Supabase did not accept the key\.\n/);
  assert.match(err, /SUPABASE_SECRET_KEY/);
  assert.doesNotMatch(out + err, new RegExp(wrong));
  assert.equal(mock.requests.filter((request) => request.method === 'POST').length, 0);

  // the older name of the variable is read too
  const older = await push(['--dry-run'], { SUPABASE_SECRET_KEY: '', SUPABASE_SERVICE_ROLE_KEY: KEY });
  assert.equal(older.code, 0, older.err);
  for (const [env, word] of [[{ SUPABASE_SECRET_KEY: '' }, /secret key/], [{ SUPABASE_URL: '' }, /address of your Supabase project/]]) {
    const missing = await push([], env);
    assert.equal(missing.code, 2);
    assert.match(missing.err, word);
  }
});

test('a new secret key goes in the apikey header alone', async (t) => {
  const key = 'sb_secret_for_tests_0123456789';
  const { db, mock, push } = await project(t, { key });
  const { code, out, err } = await push(['--users', '--files']);
  assert.equal(code, 0, err);
  assert.ok(mock.requests.length > 100);
  for (const request of mock.requests) {
    assert.equal(request.headers.apikey, key);
    assert.equal(request.headers.authorization, undefined);
  }
  assert.equal(await count(db, 'rental'), 1350);
  assert.doesNotMatch(out + err, new RegExp(key));
});

test('an answer that is an error stops the push and is shown without the key', async (t) => {
  const { mock, push } = await project(t);
  mock.failNext(200);
  mock.failNext(400, { code: '22P02', message: `invalid input near ${KEY}\nsecond line` });
  const { code, out, err } = await push();
  assert.equal(code, 1);
  assert.match(err, /✗ Supabase answered 400 while sending the records of AppSetting: invalid input near \[key\]\n/);
  assert.doesNotMatch(out + err, new RegExp(KEY));
});

test('the loaders and the count carry their own time limit', async () => {
  const { rows } = await template.query("select proname, proconfig from pg_proc where proname in ('base44_load_rental', 'base44_counts', 'base44_link_profiles') order by 1");
  for (const row of rows) assert.ok(row.proconfig.includes('statement_timeout=120s'), `${row.proname}: ${row.proconfig}`);
  assert.equal(rows.length, 3);
});

// ---------------------------------------------------------------- the client

test('the client says where things are and reads what comes back', async (t) => {
  const db = await template.clone();
  const mock = await startMockSupabase({ db, key: KEY });
  t.after(async () => {
    await mock.close();
    await db.close();
  });
  const supabase = createSupabase({ url: `${mock.url}//`, key: KEY });
  assert.equal(supabase.publicUrl('my bucket', 'a b/ç#1.png'), `${mock.url}/storage/v1/object/public/my%20bucket/a%20b/%C3%A7%231.png`);
  assert.equal(await supabase.tableExists('base44_records'), true);
  assert.equal(await supabase.tableExists('nothing_here'), false);
  assert.equal(await supabase.count('base44_records'), 0);
  await supabase.upsert('base44_records', [{ entity: 'A', base44_id: '1', data: {} }, { entity: 'B', base44_id: '1', data: {} }], 'entity,base44_id');
  await supabase.upsert('base44_records', [{ entity: 'A', base44_id: '1', data: { changed: true } }], 'entity,base44_id');
  assert.equal(await supabase.count('base44_records'), 2);
  assert.equal(await supabase.count('base44_records', { entity: 'eq.A' }), 1);
  assert.equal(await one(db, "select data ->> 'changed' from public.base44_records where entity = 'A'"), 'true');
  assert.deepEqual(await supabase.rpc('base44_mark_deleted', { p_entity: 'A', p_ids: ['1', '2'] }), 1);
  await assert.rejects(supabase.rpc('no_such_function', {}), (err) => err instanceof Failure && err.code === 'no_function');
  await assert.rejects(supabase.count('nothing_here'), /Supabase answered 404/);

  assert.deepEqual(await supabase.listAuthUsers(), []);
  const made = await supabase.createAuthUser({ email: 'New@x.example', metadata: { base44_id: 'n1' } });
  assert.equal(made.created, true);
  assert.deepEqual(await supabase.createAuthUser({ email: 'new@x.example', metadata: {} }), { created: false });
  assert.deepEqual((await supabase.listAuthUsers()).map((user) => [user.email, user.user_metadata]), [['new@x.example', { base44_id: 'n1' }]]);

  await assert.rejects(supabase.createAuthUser({ email: 'no-at-sign', metadata: {} }), /Supabase answered 422 while creating an account: Unable to validate email address/);
  await db.exec("insert into auth.users (email) select 'bulk' || i || '@x.example' from generate_series(1, 1004) i");
  assert.equal((await supabase.listAuthUsers()).length, 1005, 'more than one page');

  await supabase.ensureBucket('pictures', { public: true });
  await supabase.ensureBucket('pictures', { public: true });
  mock.failNext(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
  await supabase.ensureBucket('pictures', { public: true }); // the older form of "already there"
  await assert.rejects(supabase.ensureBucket('pictures', { public: false }), /is there already and is public, and this run asked for a private one/);
  mock.failNext(400, { statusCode: '400', error: 'InvalidBucketName', message: 'Invalid bucket name' });
  await assert.rejects(supabase.ensureBucket('Bad Name', { public: true }), /Supabase answered 400 while creating the bucket Bad Name: Invalid bucket name/);
  await supabase.uploadObject('pictures', 'a b/one.bin', Buffer.from([0, 1, 2, 255]), 'application/x-thing');
  await supabase.uploadObject('pictures', 'a b/one.bin', Buffer.from([9]), 'application/x-thing');
  assert.deepEqual(mock.objects.get('pictures/a b/one.bin'), { bytes: Buffer.from([9]), contentType: 'application/x-thing' });
  await assert.rejects(supabase.uploadObject('no-bucket', 'x', Buffer.from([1]), 'text/plain'), /Supabase answered 400 while uploading a file: Bucket not found/);
});
