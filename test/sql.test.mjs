import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { SAMPLE } from '../examples/mock-base44/seed.mjs';
import { main } from '../src/cli/main.mjs';
import { openExport } from '../src/core/exportdir.mjs';
import { readJsonl } from '../src/core/fsx.mjs';
import { toIsoUtc } from '../src/core/time.mjs';
import { profileExport } from '../src/schema/profile.mjs';
import { generateSql, readSchemas } from '../src/schema/sqlgen.mjs';
import { decideColumns } from '../src/schema/types.mjs';
import { fakeIo, tempDir } from './support/io.mjs';
import { applySql, asRole, loadLanding, newDb, one, runLoader, runLoaders, SQL_ORDER, uncomment } from './support/pg.mjs';
import { makeSampleExport, makeSmallExport, SAMPLE_NOW as NOW } from './support/sample-export.mjs';

const { facts } = SAMPLE;
const BUILT_IN = new Set(['id', 'created_date', 'updated_date', 'created_by', 'created_by_id']);

/** The SQL for an export folder, as the `schema` command makes it. */
async function generate(dir, { usersTable = 'profiles' } = {}) {
  const exp = await openExport(dir);
  const profile = await profileExport(exp, { now: NOW, dormantDays: 60 });
  return generateSql({ profile, schemas: await readSchemas(exp), manifest: exp.manifest, usersTable });
}
async function records(dir, entity) {
  const exp = await openExport(dir);
  const list = [];
  for await (const { value } of readJsonl(exp.dataPath(entity))) list.push(value);
  return list;
}
const tableOf = (made, entity) => made.tables.entities[entity].table;
const count = (db, table) => one(db, `select count(*)::int from public."${table}"`);
/** Everything a set of tables holds, as one string. */
async function snapshot(db, tables) {
  const parts = [];
  for (const { table } of Object.values(tables.entities)) {
    parts.push(await one(db, `select coalesce(string_agg(to_jsonb(t)::text, E'\\n' order by t.base44_id), '') from public."${table}" t`));
  }
  return parts.join('\n--\n');
}

// One database with the whole sample in it, shared by the tests that only read. A test that
// changes something works on a copy.
let sample;
let made;
let db;
let loaded;
before(async () => {
  sample = await makeSampleExport({ withFiles: true });
  made = await generate(sample.dir);
  db = await newDb();
  await applySql(db, made.files);
  await loadLanding(db, sample.dir);
  loaded = await runLoaders(db, made.tables, 500);
});
after(async () => {
  await db?.close();
  await sample?.cleanup();
});
async function copyOfDb(t) {
  const copy = await db.clone();
  t.after(() => copy.close());
  return copy;
}

// ---------------------------------------------------------------- what is generated

test('six files and a map of the tables are generated', () => {
  assert.deepEqual(Object.keys(made.files), [...SQL_ORDER, 'README.md']);
  for (const [name, text] of Object.entries(made.files)) assert.ok(text.endsWith('\n') && !text.endsWith('\n\n'), name);
  assert.equal(made.tables.format, 'base44-exit/tables@1');
  assert.equal(made.tables.usersTable, 'profiles');
  assert.deepEqual(Object.keys(made.tables.entities), Object.keys(SAMPLE.counts).sort());
  assert.deepEqual(Object.fromEntries(Object.entries(made.tables.entities).map(([entity, one]) => [entity, one.table])), {
    AppSetting: 'app_setting', Bike: 'bike', Coupon: 'coupon', Customer: 'customer', Location: 'location',
    MaintenanceLog: 'maintenance_log', Rental: 'rental', Review: 'review', User: 'profiles',
  });
  assert.deepEqual(made.tables.entities.Rental, {
    table: 'rental',
    loader: 'base44_load_rental',
    columns: [
      { field: 'bike_id', column: 'bike_id', type: 'text' },
      { field: 'customer_email', column: 'customer_email', type: 'text' },
      { field: 'start_date', column: 'start_date', type: 'date' },
      { field: 'end_date', column: 'end_date', type: 'date' },
      { field: 'total', column: 'total', type: 'numeric' },
      { field: 'status', column: 'status', type: 'text' },
      { field: 'contract_file', column: 'contract_file', type: 'text' },
      { field: 'extras', column: 'extras', type: 'jsonb' },
      { field: 'paid', column: 'paid', type: 'boolean' },
    ],
  });
  // the fields Base44 keeps on every user come first
  assert.deepEqual(made.tables.entities.User.columns.map((one) => one.column), ['email', 'full_name', 'role', 'phone', 'preferred_location_id']);
  // every identifier is quoted; nothing is dropped, truncated or altered away
  const all = SQL_ORDER.map((name) => made.files[name]).join('\n');
  assert.doesNotMatch(all, /^\s*(drop (table|schema|function|index)|truncate|delete from public\.base44_records)/im);
  assert.doesNotMatch(all.replace(/^--.*$/gm, ''), /drop /i);
  assert.match(made.files['README.md'], /00_landing\.sql/);
  assert.match(made.files['README.md'], /SQL editor/i);
  assert.match(made.files['README.md'], /supabase db push/);
  assert.match(made.files['README.md'], /psql/);
});

test('the SQL applies cleanly, twice', async (t) => {
  const fresh = await newDb(t);
  await applySql(fresh, made.files);
  await applySql(fresh, made.files);
  assert.equal(await count(fresh, 'rental'), 0);
  // and again over a database that holds the data: nothing is lost
  const copy = await copyOfDb(t);
  const before = await snapshot(copy, made.tables);
  await applySql(copy, made.files);
  assert.equal(await snapshot(copy, made.tables), before);
  assert.equal(await count(copy, 'base44_records'), SAMPLE.total);
});

test('every table has row-level security on and no policy', async () => {
  const { rows } = await db.query(`
    select c.relname as name, c.relrowsecurity as secured
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' order by 1`);
  const expected = ['base44_file_refs', 'base44_files', 'base44_records', ...Object.values(made.tables.entities).map((one) => one.table)].sort();
  assert.deepEqual(rows.map((row) => row.name), expected);
  for (const row of rows) assert.equal(row.secured, true, row.name);
  assert.equal(await one(db, 'select count(*)::int from pg_policies'), 0);

  // so a visitor reads nothing, signed in or not, although the data is there
  for (const role of ['anon', 'authenticated']) {
    for (const table of expected) {
      assert.equal(await asRole(db, role, { email: SAMPLE.ownerEmail }, (tx) => count(tx, table)), 0, `${role} ${table}`);
    }
  }
  assert.equal(await count(db, 'rental'), 1350);
  // and cannot run what moves the data
  for (const call of ['public.base44_load_rental(null, 10)', 'public.base44_counts()', "public.base44_mark_deleted('Bike', array['x'])",
    'public.base44_link_profiles()', "public.base44_rewrite_files('Bike', 'x', '{}'::jsonb)"]) {
    for (const role of ['anon', 'authenticated']) {
      await assert.rejects(asRole(db, role, {}, (tx) => tx.query(`select ${call}`)), /permission denied for function/, `${role} ${call}`);
    }
    await asRole(db, 'service_role', {}, (tx) => tx.query(`select ${call}`));
  }
});

// ---------------------------------------------------------------- loading

test('loaders fill the typed tables and can be re-run', async (t) => {
  for (const [entity, expected] of Object.entries(SAMPLE.counts)) {
    assert.equal(await count(db, tableOf(made, entity)), expected, entity);
    assert.equal(loaded[entity].rows, expected, entity);
  }
  // in batches: each call says how many rows it handled, where it stopped, and whether it is done
  const rental = loaded.Rental.calls;
  assert.deepEqual(rental.map((call) => [call.rows, call.done]), [[500, false], [500, false], [350, true]]);
  const ids = (await records(sample.dir, 'Rental')).map((record) => record.id).sort();
  assert.deepEqual(rental.map((call) => call.last), [ids[499], ids[999], ids[1349]]);
  assert.deepEqual(Object.keys(rental[0]).sort(), ['done', 'last', 'rows']);
  assert.deepEqual(loaded.Coupon.calls, [{ rows: 0, last: null, done: true }]);
  // a batch that ends exactly on the last row is followed by an empty one
  const copy = await copyOfDb(t);
  assert.deepEqual((await runLoader(copy, 'base44_load_bike', 24)).calls.map((call) => [call.rows, call.done]), [[24, false], [0, true]]);
  assert.deepEqual((await runLoader(copy, 'base44_load_bike', 5000)).calls.map((call) => [call.rows, call.done]), [[24, true]]);

  // a second run leaves every row as it was
  const before = await snapshot(copy, made.tables);
  const again = await runLoaders(copy, made.tables, 500);
  assert.equal(again.Rental.rows, 1350);
  assert.equal(await snapshot(copy, made.tables), before);

  // and a changed record changes its row, without making a second one
  const [first] = ids;
  await copy.query("update public.base44_records set data = jsonb_set(data, '{status}', '\"changed\"') where entity = 'Rental' and base44_id = $1", [first]);
  await runLoader(copy, 'base44_load_rental', 500);
  assert.equal(await one(copy, 'select status from public.rental where base44_id = $1', [first]), 'changed');
  assert.equal(await count(copy, 'rental'), 1350);

  assert.deepEqual(await one(db, 'select public.base44_counts()'), {
    landing: { ...SAMPLE.counts },
    tables: { ...SAMPLE.counts },
  });
});

test('columns hold the values in their own types', async () => {
  const [record] = (await records(sample.dir, 'Rental')).filter((one) => typeof one.total === 'number' && one.legacy_code === undefined && /^\d{4}-(0\d|1[0-2])-/.test(one.start_date));
  const { rows: [row] } = await db.query(`
    select base44_id, bike_id, customer_email, start_date::text, end_date::text, total::float8 as total, status, contract_file, extras, paid,
           created_by, created_by_id, base44_extra, pg_typeof(id)::text as id_type, pg_typeof(created_at)::text as created_type
    from public.rental where base44_id = $1`, [record.id]);
  assert.deepEqual(row, {
    base44_id: record.id,
    bike_id: record.bike_id,
    customer_email: record.customer_email,
    start_date: record.start_date,
    end_date: record.end_date,
    total: record.total,
    status: record.status,
    contract_file: record.contract_file ?? null,
    extras: record.extras,
    paid: record.paid,
    created_by: record.created_by,
    created_by_id: record.created_by_id,
    base44_extra: { is_sample: false },
    id_type: 'uuid',
    created_type: 'timestamp with time zone',
  });
  const { rows: columns } = await db.query(`
    select column_name as name, data_type as type, is_nullable as nullable from information_schema.columns
    where table_schema = 'public' and table_name = 'review' order by ordinal_position`);
  assert.deepEqual(columns.map((column) => `${column.name} ${column.type} ${column.nullable}`), [
    'id uuid NO', 'base44_id text NO', 'created_at timestamp with time zone YES', 'updated_at timestamp with time zone YES',
    'created_by text YES', 'created_by_id text YES', 'rental_id text YES', 'rating bigint YES', 'comment text YES', 'photos jsonb YES',
    'base44_extra jsonb NO',
  ]);
  assert.equal(await one(db, "select count(*)::int from pg_indexes where schemaname = 'public' and tablename = 'review' and indexdef like '%UNIQUE%base44_id%'"), 1);
});

test('no value is dropped', async () => {
  // a total typed with a comma is not a number: the column stays empty and the value is kept
  const { rows: texts } = await db.query("select total, base44_extra ->> 'total' as kept from public.rental where base44_extra ? 'total'");
  assert.equal(texts.length, facts.rentalsWithTextTotal);
  for (const row of texts) assert.deepEqual(row, { total: null, kept: '12,50' });
  // a field the schema does not know
  assert.equal(await one(db, "select count(*)::int from public.rental where base44_extra ->> 'legacy_code' like 'R-%'"), facts.rentalsWithLegacyCode);
  // a day that does not exist
  const { rows: dates } = await db.query("select start_date, base44_extra ->> 'start_date' as kept from public.rental where base44_extra ? 'start_date'");
  assert.deepEqual(dates, [{ start_date: null, kept: '2026-13-45' }]);

  // and in general: every value of every record is in its column or in base44_extra
  for (const [entity, { table, columns }] of Object.entries(made.tables.entities)) {
    const { rows } = await db.query(`select to_jsonb(t) as row from public."${table}" t`);
    const byId = new Map(rows.map(({ row }) => [row.base44_id, row]));
    for (const record of await records(sample.dir, entity)) {
      const row = byId.get(record.id);
      assert.ok(row, `${entity} ${record.id}`);
      for (const [field, raw] of Object.entries(record)) {
        if (BUILT_IN.has(field)) continue;
        const value = typeof raw === 'string' ? raw.replaceAll('\u0000', '') : raw;
        const column = columns.find((candidate) => candidate.field === field);
        const held = column === undefined ? null : row[column.column];
        if (held !== null) continue;
        if (value === null || (typeof value === 'string' && value.trim() === '' && column !== undefined)) continue;
        assert.deepEqual(row.base44_extra[field], value, `${entity}.${field} of ${record.id}`);
      }
    }
  }
});

test('times without a zone are read as UTC', async () => {
  const [log] = await records(sample.dir, 'MaintenanceLog');
  assert.doesNotMatch(log.created_date, /Z|[+-]\d\d:?\d\d$/);
  const { rows: [row] } = await db.query('select created_at, updated_at, performed_at from public.maintenance_log where base44_id = $1', [log.id]);
  assert.equal(row.created_at.toISOString(), toIsoUtc(log.created_date));
  assert.equal(row.updated_at.toISOString(), toIsoUtc(log.updated_date));
  assert.equal(row.performed_at.toISOString(), toIsoUtc(log.performed_at));
  // whatever time zone the session is in
  const copy = await db.clone();
  try {
    await copy.exec("set time zone 'Pacific/Auckland'");
    assert.equal((await one(copy, `select private.b44_ts('"2026-01-02T03:04:05"'::jsonb)`)).toISOString(), '2026-01-02T03:04:05.000Z');
    assert.equal((await one(copy, `select private.b44_ts('"2026-01-02"'::jsonb)`)).toISOString(), '2026-01-02T00:00:00.000Z');
    await runLoader(copy, 'base44_load_maintenance_log', 500);
    assert.equal((await one(copy, 'select performed_at from public.maintenance_log where base44_id = $1', [log.id])).toISOString(), toIsoUtc(log.performed_at));
  } finally {
    await copy.close();
  }
});

test('the conversion helpers return nothing instead of failing', async () => {
  const cases = [
    ['b44_text', '"a"', 'a'], ['b44_text', '5', '5'], ['b44_text', 'true', 'true'], ['b44_text', '""', ''], ['b44_text', 'null', null],
    ['b44_text', '[1]', null], ['b44_text', '{"a":1}', null],
    ['b44_num', '12.5', '12.5'], ['b44_num', '"12.5"', '12.5'], ['b44_num', '" -3 "', '-3'], ['b44_num', '"12,50"', null], ['b44_num', '"1e5"', null],
    ['b44_num', '""', null], ['b44_num', 'true', null], ['b44_num', '"."', null], ['b44_num', '".5"', '0.5'], ['b44_num', '"abc"', null], ['b44_num', '[1]', null],
    ['b44_int', '7', '7'], ['b44_int', '7.0', '7'], ['b44_int', '7.5', null], ['b44_int', '"42"', '42'], ['b44_int', '"4.2"', null],
    ['b44_int', '99999999999999999999', null], ['b44_int', '"99999999999999999999"', null], ['b44_int', '"-5"', '-5'], ['b44_int', 'null', null],
    ['b44_bool', 'true', 'true'], ['b44_bool', 'false', 'false'], ['b44_bool', '"true"', 'true'], ['b44_bool', '"FALSE"', 'false'],
    ['b44_bool', '"yes"', null], ['b44_bool', '1', null], ['b44_bool', 'null', null],
    ['b44_date', '"2026-01-02"', '2026-01-02'], ['b44_date', '"2026-13-45"', null], ['b44_date', '"2026-02-30"', null],
    ['b44_date', '"2026-01-02T10:00:00"', null], ['b44_date', '"tomorrow"', null], ['b44_date', '20260102', null],
  ];
  for (const [helper, input, expected] of cases) {
    assert.equal(await one(db, `select private.${helper}($1::jsonb)::text`, [input]), expected, `${helper}(${input})`);
  }
  const times = [
    ['"2026-01-02T03:04:05"', '2026-01-02T03:04:05.000Z'], ['"2026-01-02T03:04:05.123456"', '2026-01-02T03:04:05.123Z'],
    ['"2026-01-02 03:04:05"', '2026-01-02T03:04:05.000Z'], ['"2026-01-02T03:04:05Z"', '2026-01-02T03:04:05.000Z'],
    ['"2026-01-02T03:04:05+02:00"', '2026-01-02T01:04:05.000Z'], ['"2026-01-02T03:04:05-0330"', '2026-01-02T06:34:05.000Z'],
    ['"2026-01-02"', '2026-01-02T00:00:00.000Z'], ['"2026-02-30T00:00:00"', null], ['"2026-01-02T25:00:00"', null],
    ['"yesterday"', null], ['"now"', null], ['"infinity"', null], ['1767323045', null], ['null', null], ['""', null],
  ];
  for (const [input, expected] of times) {
    const got = await one(db, 'select private.b44_ts($1::jsonb)', [input]);
    assert.equal(got === null ? null : got.toISOString(), expected, `b44_ts(${input})`);
  }
  const kept = [['"12,50"', true, true], ['"12,50"', false, false], ['null', true, false], ['""', true, false], ['"  "', true, false], ['0', true, true], ['[]', true, true]];
  for (const [input, failed, expected] of kept) {
    assert.equal(await one(db, 'select private.b44_kept($1::jsonb, $2)', [input, failed]), expected, `b44_kept(${input}, ${failed})`);
  }
  assert.equal(await one(db, 'select private.b44_kept(null, true)'), false);
});

test('rows deleted on Base44 leave the typed table and stay in the landing zone', async (t) => {
  const copy = await copyOfDb(t);
  const [gone, alsoGone, stays] = (await records(sample.dir, 'Bike')).map((record) => record.id);
  assert.equal(await one(copy, "select public.base44_mark_deleted('Bike', $1)", [[gone, alsoGone, 'no-such-id']]), 2);
  assert.equal(await one(copy, "select public.base44_mark_deleted('Bike', $1)", [[gone]]), 0, 'marked once');
  assert.equal(await one(copy, "select public.base44_mark_deleted('Rental', $1)", [[stays]]), 0, 'an id belongs to its entity');
  assert.equal(await count(copy, 'bike'), 24, 'until the loader runs');
  // a deleted record of another entity that happens to have the same id takes nothing with it
  await copy.query("insert into public.base44_records (entity, base44_id, data, deleted_at) values ('Other', $1, '{}', now())", [stays]);
  // and a limit of nothing still moves a row, or the caller would never get to the end
  const first = await one(copy, 'select public.base44_load_bike(null, 0)');
  assert.deepEqual([first.rows, first.done], [1, false]);
  assert.deepEqual(first, await one(copy, 'select public.base44_load_bike(null, 1)'));

  // a batch that is not the last does not look for deleted rows; the last one does
  const { calls } = await runLoader(copy, 'base44_load_bike', 10);
  assert.deepEqual(calls.map((call) => [call.rows, call.done]), [[10, false], [10, false], [2, true]]);
  assert.equal(await count(copy, 'bike'), 22);
  assert.equal(await one(copy, 'select count(*)::int from public.bike where base44_id = any($1)', [[gone, alsoGone]]), 0);
  assert.equal(await one(copy, "select count(*)::int from public.base44_records where entity = 'Bike'"), 24);
  assert.equal(await one(copy, "select count(*)::int from public.base44_records where entity = 'Bike' and deleted_at is not null"), 2);
  assert.equal(await one(copy, 'select data is not null from public.base44_records where base44_id = $1', [gone]), true);
  const counts = await one(copy, 'select public.base44_counts()');
  assert.deepEqual([counts.landing.Bike, counts.tables.Bike, counts.landing.Rental], [22, 22, 1350]);
  assert.equal(await count(copy, 'rental'), 1350, 'other tables are left alone');
});

test('file addresses are rewritten wherever they sit', async (t) => {
  const copy = await copyOfDb(t);
  const exp = await openExport(sample.dir);
  const files = [];
  for await (const { value } of readJsonl(path.join(exp.dir, 'files.jsonl'))) files.push(value);
  const refs = [];
  for await (const { value } of readJsonl(path.join(exp.dir, 'file-refs.jsonl'))) refs.push(value);
  const copied = files.filter((file) => file.status === 'ok');
  assert.equal(copied.length, SAMPLE.files.ok);
  const fresh = (file) => `https://new.example/storage/v1/object/public/base44-files/${file.path.slice('files/'.length)}`;
  await copy.query(`
    insert into public.base44_files (source_url, path, public_url, content_type, bytes, status)
    select x ->> 'source_url', x ->> 'path', x ->> 'public_url', x ->> 'content_type', (x ->> 'bytes')::bigint, 'ok'
    from jsonb_array_elements($1::jsonb) x`, [JSON.stringify(copied.map((file) => ({ ...file, public_url: fresh(file) })))]);
  await copy.query(`
    insert into public.base44_file_refs (entity, base44_id, source_url)
    select x ->> 'entity', x ->> 'id', x ->> 'source_url' from jsonb_array_elements($1::jsonb) x`, [JSON.stringify(refs)]);
  const landingBefore = await one(copy, "select md5(string_agg(data::text, '' order by entity, base44_id)) from public.base44_records");
  await runLoaders(copy, made.tables, 500);

  const newUrl = new Map(copied.map((file) => [file.source_url, fresh(file)]));
  // a field that is one address
  const bikes = await records(sample.dir, 'Bike');
  for (const bike of bikes) {
    const held = await one(copy, 'select photo_url from public.bike where base44_id = $1', [bike.id]);
    assert.equal(held, newUrl.get(bike.photo_url) ?? bike.photo_url, bike.id);
  }
  assert.ok(bikes.some((bike) => newUrl.has(bike.photo_url)));
  // the elements of a list
  const reviews = (await records(sample.dir, 'Review')).filter((review) => (review.photos ?? []).length > 0);
  assert.equal(reviews.length, 20);
  for (const review of reviews) {
    const held = await one(copy, 'select photos from public.review where base44_id = $1', [review.id]);
    assert.deepEqual(held, review.photos.map((url) => newUrl.get(url) ?? url));
  }
  // an address inside a piece of HTML
  for (const location of await records(sample.dir, 'Location')) {
    const held = await one(copy, 'select description from public.location where base44_id = $1', [location.id]);
    let expected = location.description;
    for (const [from, to] of newUrl) expected = expected.replaceAll(from, to);
    assert.equal(held, expected);
    assert.match(held, /https:\/\/new\.example\//);
    assert.doesNotMatch(held, /base44\.com/);
  }
  // addresses on other hosts are left alone, and so is every file that was not copied
  const left = await one(copy, "select count(*)::int from public.bike where gallery::text like '%images.example.org%'");
  assert.ok(left > 0);
  const stillOld = await one(copy, `select count(*)::int from (select to_jsonb(t)::text as row from public.bike t union all select to_jsonb(t)::text from public.rental t
    union all select to_jsonb(t)::text from public.review t union all select to_jsonb(t)::text from public.maintenance_log t union all select to_jsonb(t)::text from public.location t) s
    where s.row ~ 'https://(media|storage)\\.base44\\.com|https://base44\\.app/'`);
  assert.equal(stillOld, SAMPLE.files.base44 - SAMPLE.files.ok, 'only the two files that could not be copied keep their old address');
  // the landing zone is as Base44 sent it
  assert.equal(await one(copy, "select md5(string_agg(data::text, '' order by entity, base44_id)) from public.base44_records"), landingBefore);

  // the helper itself: longer addresses first, text that needs escaping, and nothing to do
  await copy.query(`insert into public.base44_files (source_url, public_url, status) values
    ('https://old.example/a', 'https://new.example/A', 'ok'), ('https://old.example/a/b"c', 'https://new.example/B"C', 'ok'), ('https://old.example/none', null, 'error')`);
  await copy.query(`insert into public.base44_file_refs values ('T', '1', 'https://old.example/a'), ('T', '1', 'https://old.example/a/b"c'), ('T', '1', 'https://old.example/none'), ('T', '2', 'https://old.example/a')`);
  const data = { one: 'https://old.example/a', two: ['https://old.example/a/b"c'], text: 'see https://old.example/a and https://old.example/none', n: 5 };
  assert.deepEqual(await one(copy, "select public.base44_rewrite_files('T', '1', $1::jsonb)", [JSON.stringify(data)]),
    { one: 'https://new.example/A', two: ['https://new.example/B"C'], text: 'see https://new.example/A and https://old.example/none', n: 5 });
  assert.deepEqual(await one(copy, "select public.base44_rewrite_files('T', '3', $1::jsonb)", [JSON.stringify(data)]), data, 'only the addresses this record refers to');
  // an address is swapped only where it ends: one that merely starts the same way is another file
  const near = { other: 'https://old.example/ab', deeper: 'https://old.example/a/b', sentence: 'It is at https://old.example/a.', html: '<img src="https://old.example/a">' };
  assert.deepEqual(await one(copy, "select public.base44_rewrite_files('T', '2', $1::jsonb)", [JSON.stringify(near)]),
    { ...near, sentence: 'It is at https://new.example/A.', html: '<img src="https://new.example/A">' });
});

// ---------------------------------------------------------------- access rules

test('commented policies are valid SQL and mean what Base44 meant', async (t) => {
  const copy = await copyOfDb(t);
  const policies = made.files['30_policies.sql'];
  for (const line of policies.split('\n').filter((one) => /\b(create policy|grant (select|insert|update|delete))\b/.test(one))) assert.match(line, /^-- /, line);
  await copy.exec(uncomment(policies));
  await copy.exec(uncomment(policies));
  assert.equal(await one(copy, 'select count(*)::int from pg_policies'),
    policies.split('\n').filter((line) => line.startsWith('-- create policy')).length);

  // one account per user, linked to its profile
  await copy.exec("insert into auth.users (email, raw_user_meta_data) select email, jsonb_build_object('base44_id', base44_id) from public.profiles");
  assert.equal(await asRole(copy, 'service_role', {}, async (tx) => {
    const linked = await one(tx, 'select public.base44_link_profiles()');
    return [linked, await one(tx, 'select public.base44_link_profiles()'), await one(tx, 'select count(*)::int from public.profiles where user_id is not null')];
  }).then(String), '60,0,60');
  await copy.exec('select public.base44_link_profiles()');
  const claimsOf = async (email) => ({ sub: await one(copy, 'select id from auth.users where email = $1', [email]), email, role: 'authenticated' });
  const admin = await claimsOf(SAMPLE.ownerEmail);
  const desk = await claimsOf('desk@pedal.example');
  const seen = (claims, table, role = 'authenticated') => asRole(copy, role, claims, (tx) => count(tx, table));

  // Customer: read is "created_by is the user's email"
  const customers = await records(sample.dir, 'Customer');
  const byDesk = customers.filter((customer) => customer.created_by === desk.email).length;
  assert.equal(customers.filter((customer) => customer.created_by === admin.email).length, facts.customersCreatedByOwner);
  assert.ok(byDesk > 0 && byDesk < 180);
  assert.equal(await seen(desk, 'customer'), byDesk);
  assert.equal(await seen(admin, 'customer'), facts.customersCreatedByOwner);
  // Rental: read is "the customer's email is the user's, or the user is an admin"
  const rentals = await records(sample.dir, 'Rental');
  const renter = rentals[0].customer_email;
  const own = rentals.filter((rental) => rental.customer_email === renter).length;
  assert.ok(own > 0 && own < 1350);
  assert.equal(await seen(admin, 'rental'), 1350);
  assert.equal(await seen({ sub: '00000000-0000-4000-8000-000000000001', email: renter, role: 'authenticated' }, 'rental'), own);
  assert.equal(await seen(desk, 'rental'), rentals.filter((rental) => rental.customer_email === desk.email).length);
  // User has no rules of its own in the app: Base44's own apply, a user sees their record and an admin everyone's
  assert.deepEqual([await seen(desk, 'profiles'), await seen(admin, 'profiles')], [1, 60]);
  assert.match(policies, /^-- As written, a user could also change their own role\./m);
  // an account is linked once, and never to a second profile
  await copy.exec("insert into public.profiles (base44_id, email) values ('twin', 'DESK@pedal.example')");
  await copy.exec("insert into auth.users (email, raw_user_meta_data) values ('other-address@pedal.example', '{\"base44_id\": \"by-id\"}'), ('By-Mail@Pedal.Example', '{}')");
  await copy.exec("insert into public.profiles (base44_id, email) values ('by-id', 'old-address@pedal.example'), ('by-mail', 'by-mail@pedal.example')");
  assert.equal(await one(copy, 'select public.base44_link_profiles()'), 2);
  assert.deepEqual((await copy.query("select p.base44_id, u.email from public.profiles p left join auth.users u on u.id = p.user_id where p.base44_id in ('twin', 'by-id', 'by-mail') order by 1")).rows,
    [{ base44_id: 'by-id', email: 'other-address@pedal.example' }, { base44_id: 'by-mail', email: 'By-Mail@Pedal.Example' }, { base44_id: 'twin', email: null }]);
  // an account already tied to a profile by email is not moved when a profile with its Base44 id turns up later
  await copy.exec("insert into auth.users (email, raw_user_meta_data) values ('late@pedal.example', '{\"base44_id\": \"late-id\"}')");
  await copy.exec("insert into public.profiles (base44_id, email) values ('late-mail', 'late@pedal.example')");
  assert.equal(await one(copy, 'select public.base44_link_profiles()'), 1);
  await copy.exec("insert into public.profiles (base44_id, email) values ('late-id', 'elsewhere@pedal.example')");
  assert.equal(await one(copy, 'select public.base44_link_profiles()'), 0);
  // Location: read is open, MaintenanceLog is for admins, Bike has no rules at all
  assert.deepEqual([await seen(desk, 'location'), await seen(desk, 'maintenance_log'), await seen(admin, 'maintenance_log'), await seen(desk, 'bike')], [3, 0, 45, 24]);
  // nobody who is not signed in, and nothing that has no policy
  for (const table of ['customer', 'rental', 'location', 'bike', 'profiles']) assert.equal(await seen({}, table, 'anon'), 0, table);
  assert.equal(await seen(admin, 'base44_records'), 0);

  // writing follows the same rules
  const insertLocation = (claims) => asRole(copy, 'authenticated', claims, (tx) => tx.query("insert into public.location (base44_id, name) values ('new-1', 'Pier')"));
  await assert.rejects(insertLocation(desk), /row-level security/);
  await insertLocation(admin);
  const rename = (claims) => asRole(copy, 'authenticated', claims, async (tx) => (await tx.query("update public.customer set full_name = 'x'")).affectedRows);
  assert.equal(await rename(desk), byDesk);
  const remove = (claims) => asRole(copy, 'authenticated', claims, async (tx) => (await tx.query('delete from public.customer')).affectedRows);
  assert.deepEqual([await remove(desk), await remove(admin)], [0, 180], 'deleting is for admins');
  // a delete that names rows must also be allowed to read them
  const removeNamed = (claims) => asRole(copy, 'authenticated', claims, async (tx) => (await tx.query('delete from public.customer where full_name is not null')).affectedRows);
  assert.equal(await removeNamed(admin), facts.customersCreatedByOwner);

  // the helpers answer for the caller only
  assert.equal(await asRole(copy, 'authenticated', admin, (tx) => one(tx, 'select private.base44_user_role()')), 'admin');
  assert.equal(await asRole(copy, 'authenticated', desk, (tx) => one(tx, 'select private.base44_user_role()')), 'user');
  const deskRecord = (await records(sample.dir, 'User')).find((user) => user.email === desk.email);
  assert.equal(await asRole(copy, 'authenticated', desk, (tx) => one(tx, 'select private.base44_user_id()')), deskRecord.id);
  assert.equal(await asRole(copy, 'authenticated', desk, (tx) => one(tx, "select private.base44_user_field('full_name')")), 'Front Desk');
  assert.equal(await asRole(copy, 'authenticated', admin, (tx) => one(tx, "select private.base44_user_field('phone')")), '+44 20 7946 0001');
  assert.equal(await asRole(copy, 'authenticated', desk, (tx) => one(tx, "select private.base44_user_field('is_sample')")), 'false', 'a field without a column is read from base44_extra');
  assert.equal(await asRole(copy, 'authenticated', desk, (tx) => one(tx, "select private.base44_user_field('no_such')")), null);
  assert.equal(await asRole(copy, 'authenticated', {}, (tx) => one(tx, 'select private.base44_user_role()')), null);

  // the file says in plain words what each policy does, and what it could not turn into one
  assert.match(policies, /^-- Read: rows where either customer_email is the user's email, or the user's role is admin\.$/m);
  assert.match(policies, /^-- The field api_token has its own rule on Base44: /m);
  assert.match(policies, /^-- Bike → public\."bike"$/m);
  assert.match(policies, /^-- Read: Base44 allowed every user, because the entity has no rule for it\.$/m);
});

test('suggestions are valid SQL when uncommented', async (t) => {
  const copy = await copyOfDb(t);
  const suggestions = made.files['40_suggestions.sql'];
  for (const line of suggestions.split('\n')) assert.match(line, /^(--( |$)|$)/, line);
  assert.match(suggestions, /^-- "rental"\."bike_id" holds ids of "bike": 1,345 of 1,350 values match\.$/m);
  assert.match(suggestions, /^-- alter table public\."rental" add constraint "rental_bike_id_fkey" foreign key \("bike_id"\) references public\."bike" \("base44_id"\) not valid;$/m);
  assert.match(suggestions, /^-- create index if not exists "rental_bike_id_idx" on public\."rental" \("bike_id"\);$/m);
  assert.match(suggestions, /^-- 5 lead nowhere\. /m);
  assert.doesNotMatch(suggestions, /^-- 0 lead nowhere/m);
  assert.match(suggestions, /^-- "rental"\."customer_email" holds emails of "customer"\."email": 1,346 of 1,350 values match\.$/m);
  assert.match(suggestions, /^-- alter table public\."bike" alter column "name" set not null;$/m);
  assert.doesNotMatch(suggestions, /"rental" alter column "start_date" set not null/, 'one start date did not convert');
  assert.doesNotMatch(suggestions, /"coupon" alter column/, 'an empty table proves nothing');
  assert.match(suggestions, /^-- "customer"\."email": 2 values repeat one that is already there\.$/m);

  await copy.exec(uncomment(suggestions));
  assert.equal(await one(copy, "select convalidated from pg_constraint where conname = 'rental_bike_id_fkey'"), false);
  assert.equal(await one(copy, "select is_nullable from information_schema.columns where table_name = 'bike' and column_name = 'name'"), 'NO');
  assert.equal(await one(copy, 'select count(*)::int from public.rental where customer_id is not null'), 1350 - facts.rentalsWithUnknownEmail);
  assert.equal(await one(copy, `select count(*)::int from public.rental r join public.customer c on c.id = r.customer_id where lower(c.email) <> lower(r.customer_email)`), 0);
  // the loaders still run afterwards, rows whose link leads nowhere included
  const before = await snapshot(copy, made.tables);
  assert.equal((await runLoader(copy, 'base44_load_rental', 500)).rows, 1350);
  assert.equal(await snapshot(copy, made.tables), before);
});

test('suggestions are made only where the SQL would hold', async (t) => {
  const dir = await tempDir(t);
  const owners = Array.from({ length: 6 }, (_, i) => ({ id: `own-00000${i}`, email: `owner${i}@x.example` }));
  const schemas = {
    Owner: { name: 'Owner', type: 'object', properties: { email: { type: 'string' } } },
    Thing: { name: 'Thing', type: 'object', required: ['always', 'amount', 'sometimes', 'never_seen'], properties: {
      always: { type: 'string' }, amount: { type: 'number' }, sometimes: { type: 'string' }, optional: { type: 'string' }, never_seen: { type: 'string' },
      owner_id: { type: 'string' }, owner_number: { type: 'number' }, contact: { type: 'object' },
    } },
  };
  const things = owners.map((owner, i) => ({
    id: `thing-${i}`, always: `v${i}`, amount: i === 1 ? '12,50' : i, sometimes: i === 2 ? '' : 'x', optional: 'here',
    owner_id: owner.id, owner_number: owner.id, contact: owner.email,
  }));
  await makeSmallExport(dir, { Owner: owners, Thing: things }, { schemas });
  const first = await generate(dir);
  const text = first.files['40_suggestions.sql'];
  assert.deepEqual(text.split('\n').filter((line) => line.startsWith('-- alter table') || line.startsWith('-- update')), [
    '-- alter table public."thing" add constraint "thing_owner_id_fkey" foreign key ("owner_id") references public."owner" ("base44_id") not valid;',
    '-- alter table public."thing" alter column "always" set not null;',
  ]);
  const fresh = await newDb(t);
  await applySql(fresh, first.files);
  await loadLanding(fresh, dir);
  await runLoaders(fresh, first.tables, 500);
  await fresh.exec(uncomment(text));

  // a field added to the entity later gets its column when the SQL is run again, and the rows keep their data
  schemas.Thing.properties.added_later = { type: 'integer' };
  const later = await tempDir(t);
  await makeSmallExport(later, { Owner: owners, Thing: things.map((thing, i) => ({ ...thing, added_later: i })) }, { schemas });
  const second = await generate(later);
  await applySql(fresh, second.files);
  await loadLanding(fresh, later);
  await runLoaders(fresh, second.tables, 500);
  assert.deepEqual((await fresh.query('select always, added_later::int as added_later from public.thing order by base44_id')).rows,
    things.map((thing, i) => ({ always: thing.always, added_later: i })));
});

test('more entities than one function call can name are still counted', async (t) => {
  const dir = await tempDir(t);
  const names = Array.from({ length: 60 }, (_, i) => `Kind${String(i).padStart(2, '0')}`);
  await makeSmallExport(dir, { ...Object.fromEntries(names.map((name) => [name, []])), User: [{ id: 'u1', email: 'a@x.example' }], Profiles: [{ id: 'p1' }] });
  const got = await generate(dir);
  assert.deepEqual([got.tables.entities.User.table, got.tables.entities.Profiles.table], ['profiles', 'profiles_2']);
  const fresh = await newDb(t);
  await applySql(fresh, got.files);
  const counts = await one(fresh, 'select public.base44_counts()');
  assert.equal(Object.keys(counts.tables).length, 62);
  assert.equal(Object.keys(counts.landing).length, 62);
});

// ---------------------------------------------------------------- column types

test('declared types decide the columns', () => {
  const schema = { properties: {
    a: { type: 'string' }, b: { type: 'string', format: 'date-time' }, c: { type: 'string', format: 'date' }, d: { type: 'number' },
    e: { type: 'integer' }, f: { type: 'boolean' }, g: { type: 'array', items: { type: 'string' } }, h: { type: 'object' },
    i: { type: 'string', format: 'email' }, j: { type: 'string', enum: ['x'] }, k: {}, l: { type: ['string', 'null'] }, m: 'broken',
    id: { type: 'string' }, created_date: { type: 'string' }, created_by: { type: 'string' },
  } };
  assert.deepEqual(decideColumns('Thing', schema, { fields: { undeclared: {} } }).map((one) => [one.field, one.column, one.pgType, one.cast]), [
    ['a', 'a', 'text', 'text'], ['b', 'b', 'timestamptz', 'ts'], ['c', 'c', 'date', 'date'], ['d', 'd', 'numeric', 'num'],
    ['e', 'e', 'bigint', 'int'], ['f', 'f', 'boolean', 'bool'], ['g', 'g', 'jsonb', 'json'], ['h', 'h', 'jsonb', 'json'],
    ['i', 'i', 'text', 'text'], ['j', 'j', 'text', 'text'], ['k', 'k', 'jsonb', 'json'], ['l', 'l', 'jsonb', 'json'], ['m', 'm', 'jsonb', 'json'],
  ]);
  assert.match(decideColumns('Thing', schema, { fields: {} }).find((one) => one.field === 'k').note, /no type/);
});

test('with no schema, the data decides the columns', () => {
  const types = (over) => ({ string: 0, number: 0, integer: 0, boolean: 0, array: 0, object: 0, null: 0, ...over });
  const field = (over, looks = {}, nonEmpty = 100) => ({ declared: false, present: 100, non_empty: nonEmpty, types: types(over), looks: { datetime: 0, date: 0, ...looks } });
  const entityProfile = { fields: {
    flags: field({ boolean: 100 }),
    flags_and_gaps: field({ boolean: 90, null: 10 }, {}, 90),
    amounts: field({ number: 100, integer: 40 }),
    mixed: field({ number: 99, string: 1 }),
    stamps: field({ string: 100 }, { datetime: 99 }),
    nearly_stamps: field({ string: 100 }, { datetime: 98 }),
    days: field({ string: 100 }, { date: 100 }),
    lists: field({ array: 100 }),
    things: field({ object: 60, string: 40 }),
    words: field({ string: 100 }),
    nothing: field({ null: 100 }, {}, 0),
    blanks: field({ string: 100 }, {}, 0),
  } };
  for (const none of [null, undefined, {}, { properties: {} }]) {
    assert.deepEqual(Object.fromEntries(decideColumns('Thing', none, entityProfile).map((one) => [one.field, one.pgType])), {
      flags: 'boolean', flags_and_gaps: 'boolean', amounts: 'numeric', mixed: 'text', stamps: 'timestamptz', nearly_stamps: 'text',
      days: 'text', lists: 'jsonb', things: 'jsonb', words: 'text', nothing: 'text', blanks: 'text',
    });
  }
  // a schema with fields leaves the undeclared ones to base44_extra
  assert.deepEqual(decideColumns('Thing', { properties: { words: { type: 'string' } } }, entityProfile).map((one) => one.field), ['words']);
});

test('column names are safe and never collide', () => {
  const schema = { properties: Object.fromEntries(['select', 'created_at', 'updated_at', 'base44_id', 'base44_extra', 'a.b', 'a_b', 'A B', 'Bad"Name', 'ÅngStröm', '!!!', 'x'.repeat(80), `${'x'.repeat(80)}y`]
    .map((name) => [name, { type: 'string' }])) };
  const columns = decideColumns('Thing', schema, { fields: {} });
  assert.deepEqual(columns.map((one) => one.column), [
    'select', 'created_at_2', 'updated_at_2', 'base44_id_2', 'base44_extra_2', 'a_b', 'a_b_2', 'a_b_3', 'bad_name', 'ång_ström', 'unnamed',
    'x'.repeat(63), `${'x'.repeat(61)}_2`,
  ]);
  assert.equal(new Set(columns.map((one) => one.column)).size, columns.length);
  // the users table also keeps `user_id` for the link to the account, and brings the fields every user has
  const user = decideColumns('User', { properties: { user_id: { type: 'string' }, role: { type: 'string', enum: ['a'] }, full_name: { type: 'object' }, phone: { type: 'string' } } }, { fields: {} });
  assert.deepEqual(user.map((one) => [one.field, one.column]), [['email', 'email'], ['full_name', 'full_name'], ['role', 'role'], ['user_id', 'user_id_2'], ['phone', 'phone']]);
  assert.deepEqual(user.map((one) => one.pgType), ['text', 'jsonb', 'text', 'text', 'text'], 'a declared type is kept');
  assert.deepEqual(decideColumns('User', null, { fields: { email: { types: {}, looks: {} }, nickname: { types: { string: 1 }, looks: {}, non_empty: 1 } } }).map((one) => one.field),
    ['email', 'full_name', 'role', 'nickname']);
});

// ---------------------------------------------------------------- awkward shapes

test('awkward names still produce valid SQL', async (t) => {
  const long = `Very${'Long'.repeat(16)}Name`;
  const wide = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`f${i + 1}`, i % 3 === 0 ? i : `v${i}`]));
  const odd = { select: 'kw', created_at: 'mine', 'a.b': 1, a_b: 2, 'Bad"Name': 'q', "it's": true, 'semi;colon': '--', $dollar$: 'd', '': 'empty name' };
  const tables = {
    Order: [{ id: 'o1', note: 'first' }, { id: "o'2", note: null }],
    Group: [{ id: 'g1', ...odd }],
    OrderItem: [{ id: 'i1' }],
    Order_Item: [{ id: 'i2' }],
    order: [{ id: 'o1', note: 'lower-case twin' }],
    [long]: [{ id: 'l1', a: 1 }],
    [`${long}Too`]: [{ id: 'l2', a: 2 }],
    Ghost: [],
    Wide: [{ id: 'w1', ...wide }, { id: 'w2', f1: 'not a number', f999: 'new field' }],
    Base44Records: [{ id: 'b1' }],
    Nulls: [{ id: 'n1', list: null, word: null }, { id: 'n2', list: [], word: '' }],
    'Weird "Entity"; drop table x; --': [{ id: 'x1', v: 1 }],
    profiles: [{ id: 'p1', v: 1 }],
  };
  const schemas = {
    Group: { name: 'Group', type: 'object', properties: Object.fromEntries(Object.keys(odd).map((name) => [name, {}])), required: ['select'], rls: { read: { 'data.select': 'kw', "data.it's": true, 'data.missing"x': "o'k" } } },
    Nulls: { name: 'Nulls', type: 'object', properties: { list: { type: 'array' }, word: { type: 'string' } } },
    Wide: { name: 'Wide', type: 'object', properties: Object.fromEntries(Object.keys(wide).map((name, i) => [name, { type: i % 3 === 0 ? 'number' : 'string' }])) },
  };
  const dir = await tempDir(t);
  await makeSmallExport(dir, tables, { schemas });
  const got = await generate(dir);

  const names = Object.values(got.tables.entities).map((one) => one.table);
  assert.equal(new Set(names).size, Object.keys(tables).length, 'every entity has a table of its own');
  assert.deepEqual(Object.fromEntries(Object.entries(got.tables.entities).map(([entity, one]) => [entity, one.table])), {
    Base44Records: 'base44_records_2', Ghost: 'ghost', Nulls: 'nulls', Group: 'group', Order: 'order', OrderItem: 'order_item', Order_Item: 'order_item_2',
    [long]: got.tables.entities[long].table, [`${long}Too`]: got.tables.entities[`${long}Too`].table,
    'Weird "Entity"; drop table x; --': 'weird_entity_drop_table_x', Wide: 'wide', order: 'order_2', profiles: 'profiles',
  });
  for (const { table, loader } of Object.values(got.tables.entities)) {
    assert.ok(Buffer.byteLength(loader) <= 63 && loader === `base44_load_${table}`, loader);
  }
  assert.equal(new Set(Object.values(got.tables.entities).map((one) => one.loader)).size, names.length);
  assert.notEqual(got.tables.entities[long].table, got.tables.entities[`${long}Too`].table);

  const fresh = await newDb(t);
  await applySql(fresh, got.files);
  await applySql(fresh, got.files);
  await loadLanding(fresh, dir);
  const ran = await runLoaders(fresh, got.tables, 500);
  for (const [entity, list] of Object.entries(tables)) {
    assert.equal(ran[entity].rows, list.length, entity);
    assert.equal(await count(fresh, got.tables.entities[entity].table), list.length, entity);
  }
  // with no User entity there is no users table to link, and the entity called profiles is an ordinary one
  assert.equal(got.tables.entities.profiles.columns.some((one) => one.column === 'user_id'), false);
  assert.doesNotMatch(got.files['20_loaders.sql'], /base44_link_profiles/);

  // the odd fields went into columns with safe names
  const group = got.tables.entities.Group.columns;
  assert.deepEqual(group.map((one) => one.column), ['select', 'created_at_2', 'a_b', 'a_b_2', 'bad_name', 'it_s', 'semi_colon', 'dollar', 'unnamed']);
  const { rows: [row] } = await fresh.query('select * from public."group"');
  assert.deepEqual([row.select, row.created_at_2, row.a_b, row.a_b_2, row.bad_name, row.it_s, row.semi_colon, row.dollar, row.unnamed], ['kw', 'mine', 1, 2, 'q', true, '--', 'd', 'empty name']);
  assert.notEqual(row.created_at, 'mine', 'the fixed column is not the field of the same name');
  // 130 fields, each in its column; what does not fit its type, and what is new, is kept
  assert.equal(got.tables.entities.Wide.columns.length, 130);
  const { rows: [w1] } = await fresh.query("select to_jsonb(t) as row from public.wide t where base44_id = 'w1'");
  for (const [name, value] of Object.entries(wide)) assert.equal(w1.row[name], value, name);
  assert.deepEqual(w1.row.base44_extra, {});
  assert.deepEqual(await one(fresh, "select base44_extra from public.wide where base44_id = 'w2'"), { f1: 'not a number', f999: 'new field' });
  // an empty value is an empty column, not the word null
  assert.deepEqual((await fresh.query('select base44_id, list, word, list is null as no_list, base44_extra from public.nulls order by 1')).rows,
    [{ base44_id: 'n1', list: null, word: null, no_list: true, base44_extra: {} }, { base44_id: 'n2', list: [], word: '', no_list: false, base44_extra: {} }]);
  // an entity with no records and no schema is a table with the fixed columns
  assert.deepEqual(got.tables.entities.Ghost.columns, []);
  assert.equal(await one(fresh, "select count(*)::int from information_schema.columns where table_name = 'ghost'"), 7);
  // ids are text, whatever is in them
  assert.equal(await one(fresh, 'select note from public."order" where base44_id = $1', ["o'2"]), null);
  assert.equal(await one(fresh, "select note from public.order_2 where base44_id = 'o1'"), 'lower-case twin');
  assert.deepEqual((await one(fresh, 'select public.base44_counts()')).tables, Object.fromEntries(Object.entries(tables).map(([entity, list]) => [entity, list.length])));

  // policies and suggestions for such names are valid too
  await fresh.exec(uncomment(got.files['30_policies.sql']));
  await fresh.exec(uncomment(got.files['40_suggestions.sql']));
  assert.equal(await asRole(fresh, 'authenticated', {}, (tx) => count(tx, 'group')), 0, 'the rule asks for a field the row does not have');
  assert.equal(await asRole(fresh, 'authenticated', {}, (tx) => count(tx, 'order')), 2);
});

test('a table that is already there and is not ours stops the SQL with a plain message', async (t) => {
  const fresh = await newDb(t);
  await fresh.exec('create table public.profiles (id uuid primary key, username text)');
  await assert.rejects(applySql(fresh, made.files),
    /10_tables\.sql does not apply: .*public\.profiles is already there and was not made by base44-exit.*--users-table/s);
  assert.equal(await one(fresh, "select count(*)::int from information_schema.columns where table_name = 'profiles'"), 2, 'it is left as it was');

  const elsewhere = await generate(sample.dir, { usersTable: 'b44_people' });
  assert.equal(elsewhere.tables.entities.User.table, 'b44_people');
  assert.equal(elsewhere.tables.usersTable, 'b44_people');
  const other = await newDb(t);
  await other.exec('create table public.profiles (id uuid primary key, username text)');
  await applySql(other, elsewhere.files);
  await loadLanding(other, sample.dir);
  assert.equal((await runLoader(other, 'base44_load_b44_people', 500)).rows, 60);
  assert.equal(await count(other, 'profiles'), 0);
  await other.exec(uncomment(elsewhere.files['30_policies.sql']));
});

// ---------------------------------------------------------------- the command

async function cli(dir, args = []) {
  const io = fakeIo({ cwd: path.dirname(dir), env: {}, now: () => NOW });
  const code = await main(['schema', '--export', path.basename(dir), ...args], io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
}

test('schema writes its files, and --migrations writes one file without policies or suggestions', async (t) => {
  const mine = await makeSampleExport();
  t.after(() => mine.cleanup());
  const { code, out, err } = await cli(mine.dir);
  assert.equal(code, 0, err);
  assert.deepEqual(readdirSync(path.join(mine.dir, 'sql')).sort(), [...SQL_ORDER, 'README.md', 'tables.json'].sort());
  for (const name of [...SQL_ORDER, 'README.md']) assert.equal(readFileSync(path.join(mine.dir, 'sql', name), 'utf8'), made.files[name], name);
  assert.deepEqual(JSON.parse(readFileSync(path.join(mine.dir, 'sql', 'tables.json'), 'utf8')), made.tables);
  const usage = readFileSync(path.join(mine.dir, 'report', 'usage.md'), 'utf8');
  assert.match(usage, /^# What is in use\n/);
  assert.match(usage, /## Dormant \(1\)/);
  const base = path.basename(mine.dir);
  assert.match(out, /✓ Read 1,906 records in 9 entities: 7 active, 1 dormant, 1 empty\n/);
  assert.ok(out.includes(`✓ Wrote ${base}/report/usage.md\n`), out);
  assert.ok(out.includes(`✓ Wrote 5 SQL files for 9 tables into ${base}/sql\n`), out);
  assert.match(out, /→ Next: run the SQL as .*sql\/README\.md explains, then base44-exit push\n/);
  assert.match(err, /! 1 field has a rule of its own on Base44, which a row policy cannot express: AppSetting\.api_token\n/);
  assert.doesNotMatch(out + err, /@pedal\.example/);
  assert.equal(existsSync(path.join(mine.dir, '.lock')), false);

  // again, with a migration file: the same files, plus one
  const migrations = path.join(await tempDir(t), 'supabase', 'migrations');
  const second = await cli(mine.dir, ['--migrations', migrations, '--json']);
  assert.equal(second.code, 0, second.err);
  const written = readdirSync(migrations);
  assert.deepEqual(written, ['20261201120000_base44_exit.sql']);
  const migration = readFileSync(path.join(migrations, written[0]), 'utf8');
  assert.equal(migration, [made.files['00_landing.sql'], made.files['10_tables.sql'], made.files['20_loaders.sql']].join('\n'));
  assert.doesNotMatch(migration, /create policy|set not null/);
  const result = JSON.parse(second.out);
  assert.deepEqual(result, {
    export: mine.dir,
    records: 1906,
    entities: { active: 7, dormant: 1, empty: 1 },
    tables: 9,
    untranslated: [],
    field_rules: ['AppSetting.api_token'],
    files: ['report/usage.md', ...SQL_ORDER.map((name) => `sql/${name}`), 'sql/README.md', 'sql/tables.json'],
    migration: path.join(migrations, written[0]),
  });
  const db2 = await newDb(t);
  await db2.exec(migration);
  assert.equal(await one(db2, 'select count(*)::int from pg_policies'), 0);
});

test('schema says so when a rule could not be translated, when there is no copy yet, and when an option is wrong', async (t) => {
  const dir = await tempDir(t);
  await makeSmallExport(dir, { Thing: [{ id: '1', v: 1 }], Other: [{ id: '2' }] }, { schemas: {
    Thing: { name: 'Thing', type: 'object', properties: { v: { type: 'number' } }, rls: { read: { 'data.v': { $gt: 1 } }, delete: { $where: 'x' } } },
  } });
  assert.match((await cli(dir)).out, /0 active, 2 dormant, 0 empty/, 'the records are six months old');
  const { code, out, err } = await cli(dir, ['--users-table', 'people', '--dormant-days', '100000']);
  assert.equal(code, 0, err);
  const single = await tempDir(t);
  await makeSmallExport(single, { Thing: [{ id: '1' }] }, { schemas: { Thing: { name: 'Thing', type: 'object', properties: {}, rls: { create: { $where: 'x' }, read: true } } } });
  const one = await cli(single);
  assert.match(one.err, /! 1 rule could not be translated into a policy, and is closed until you write it: Thing \(create\)\n {2}It is printed as it was in /);
  assert.match(err, /! 3 rules could not be translated into a policy, and are closed until you write them: Thing \(read, update, delete\)\n/);
  assert.match(err, /\n {2}They are printed as they were in .*sql\/30_policies\.sql\n/);
  assert.match(out, /2 active, 0 dormant, 0 empty/, 'with a limit that long, nothing is dormant');
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'sql', 'tables.json'), 'utf8')).usersTable, 'people');

  for (const [args, message] of [
    [['--users-table', 'Bad Name'], /--users-table must be a table name in lower case/],
    [['--users-table', 'x'.repeat(52)], /The name of the users table can be at most 51 characters long\./],
    [['--users-table', 'base44_records'], /The users table cannot be called base44_records: the landing zone uses that name\./],
    [['--users-table', 'base44_file_refs'], /cannot be called base44_file_refs/],
    [['--dormant-days', 'soon'], /--dormant-days/],
  ]) {
    const bad = await cli(dir, args);
    assert.equal(bad.code, 2, args.join(' '));
    assert.match(bad.err, message);
  }
  const empty = await tempDir(t);
  const none = await cli(path.join(empty, 'nothing-here'));
  assert.equal(none.code, 1);
  assert.match(none.err, /base44-exit pull/);
});

test('names that hold a dollar-quote tag stay inside their quotes', async (t) => {
  const entity = 'E$fn$x';
  const closing = 'c$fn$;\nselect 1;';
  const dir = await tempDir(t);
  await makeSmallExport(dir, { [entity]: [{ id: 'e1', 'a$fn$ b': 1, [closing]: 'two', $$: true }] }, {
    schemas: { [entity]: { name: entity, type: 'object', properties: {}, rls: { read: { 'data.a$fn$ b': 1, created_by: '{{user.email}}' } } } },
  });
  const got = await generate(dir);
  // Outside the comment lines, the only dollar signs left are the tags the generator wrote itself.
  for (const file of ['10_tables.sql', '20_loaders.sql']) {
    const code = got.files[file].split('\n').filter((line) => !line.startsWith('--')).join('\n');
    assert.equal((code.split('$fn$').length - 1) % 2, 0, `${file}: every body that opens also closes`);
    assert.doesNotMatch(code.replaceAll('$fn$', '').replaceAll('$guard$', ''), /\$/, `${file}: no other dollar sign`);
  }

  const db = await newDb(t);
  await applySql(db, got.files);
  await applySql(db, got.files);
  await loadLanding(db, dir);
  const ran = await runLoaders(db, got.tables, 500);
  assert.equal(ran[entity].rows, 1);
  const columns = Object.fromEntries(got.tables.entities[entity].columns.map((one) => [one.field, one.column]));
  const { rows: [row] } = await db.query(`select * from public."${got.tables.entities[entity].table}"`);
  assert.deepEqual([Number(row[columns['a$fn$ b']]), row[columns[closing]], row[columns.$$]], [1, 'two', true]);
  assert.deepEqual((await one(db, 'select public.base44_counts()')).tables, { [entity]: 1 });
  await db.exec(uncomment(got.files['30_policies.sql']));
  await db.exec(uncomment(got.files['40_suggestions.sql']));
});

test('the policies file runs three helpers and their grants, and nothing else', () => {
  const code = made.files['30_policies.sql'].split('\n').filter((line) => line !== '' && !line.startsWith('--')).join('\n');
  const statements = code.split(/;\n(?=create|grant)|;$/).map((one) => one.trim()).filter(Boolean);
  assert.deepEqual(statements.map((one) => one.split('\n')[0].replace(/\(.*$/, '')), [
    'create or replace function private.base44_user_id',
    'create or replace function private.base44_user_role',
    'create or replace function private.base44_user_field',
    'grant usage on schema private to authenticated',
    'grant execute on function private.base44_user_id',
  ]);
  assert.match(made.files['30_policies.sql'], /^-- Every policy below is a comment\. What does run is three small helper functions/m);
  assert.match(made.files['README.md'], /`30_policies\.sql` \| Your Base44 access rules as policies, \*\*every policy commented out\*\*, and three helper functions they need/);
  assert.doesNotMatch(made.files['README.md'], /policies, \*\*all commented out\*\*/);
});
