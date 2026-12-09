import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';

import { SAMPLE } from '../examples/mock-base44/seed.mjs';
import { readSampleSchemas, SAMPLE_APP_DIR, startMockBase44 } from '../examples/mock-base44/server.mjs';
import { toB44Time } from '../examples/mock-base44/store.mjs';
import { main } from '../src/cli/main.mjs';
import { Failure, UsageError } from '../src/core/errors.mjs';
import { ensureSafeLocation, EXPORT_FORMAT, openExport, stripNul } from '../src/core/exportdir.mjs';
import { readJsonl } from '../src/core/fsx.mjs';
import { shiftB44Time, toIsoUtc } from '../src/core/time.mjs';
import { createApiClient } from '../src/sources/appsapi.mjs';
import { createDoorClient } from '../src/sources/door.mjs';
import { renderDoor } from '../src/sources/doorfile.mjs';
import { runPull } from '../src/sources/pull.mjs';
import { VERSION } from '../src/version.mjs';
import { fakeIo, tempDir } from './support/io.mjs';
import { DOOR_KEY, makeSampleExport, SAMPLE_NOW as NOW } from './support/sample-export.mjs';

const LATER = new Date(NOW.getTime() + 3_600_000);
const noWait = async () => {};
const hasGit = spawnSync('git', ['--version']).status === 0;

/** The sample app in a fresh export folder, removed when the test ends. */
async function sample(t) {
  const made = await makeSampleExport();
  t.after(made.cleanup);
  return made;
}

const reopen = (dir, now = NOW, options = {}) => openExport(dir, { create: true, now: () => now, ...options });

/** One more pull through the sample's door, an hour after the first unless told otherwise. */
async function pullAgain(made, options = {}, now = LATER) {
  return runPull({ source: made.source, exp: await reopen(made.dir, now), origin: { door_url: made.mock.doorUrl }, now: () => now, ...options });
}

async function records(file) {
  const all = [];
  for await (const { value } of readJsonl(file)) all.push(value);
  return all;
}

const byId = (list) => new Map(list.map((record) => [record.id, record]));
const dataFiles = (dir) => readdirSync(path.join(dir, 'data')).sort();
const doorBodies = (mock, from = 0) => mock.requests.slice(from).filter((request) => request.method === 'POST').map((request) => JSON.parse(request.body));

const failure = async (promise, kind = Failure) => {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof kind, `a ${kind.name}, not ${err?.name}: ${err?.message}`);
    return err;
  }
  return assert.fail('it should have failed');
};

const stamp = (n) => toB44Time(new Date(Date.UTC(2026, 5, 1) + n * 60_000));
/** `count` plain records for a table kept in memory. */
const rows = (count, prefix = 'r') => Array.from({ length: count }, (_, i) => ({
  id: `${prefix}${String(i + 1).padStart(4, '0')}`,
  created_date: stamp(i),
  updated_date: stamp(i),
  n: i + 1,
}));

/**
 * A source that serves tables kept in memory, the way the door does: by position, oldest change
 * first. It keeps every request, and fails a test that would ask for ever.
 */
function memorySource(tables, { kind = 'door', count = true, counts = {}, redacted = {}, cursor = false } = {}) {
  const calls = [];
  const seen = (call) => {
    calls.push(call);
    assert.ok(calls.length < 5000, 'the pull comes to an end');
  };
  const sorted = (entity, since) => [...tables[entity]]
    .filter((record) => since === undefined || record.updated_date > since)
    .sort((a, b) => (a.updated_date === b.updated_date ? (a.id < b.id ? -1 : 1) : a.updated_date < b.updated_date ? -1 : 1));
  return {
    kind,
    calls,
    async describe() {
      return { entities: Object.keys(tables), capabilities: { count, cursor, skip: kind === 'door' }, ...(kind === 'api' ? { schemas: {} } : { redacts: true }) };
    },
    async page(entity, { skip = 0, limit, updatedSince } = {}) {
      seen({ how: 'page', entity, skip, limit, updatedSince });
      return { items: sorted(entity, updatedSince).slice(skip, skip + limit), redacted: redacted[entity]?.[skip === 0 ? 0 : 1] ?? [] };
    },
    async cursorPage(entity, { cursor: at = null, limit, updatedSince } = {}) {
      seen({ how: 'cursor', entity, cursor: at, limit, updatedSince });
      const from = at === null ? 0 : Number(at);
      const all = sorted(entity, updatedSince);
      const more = from + limit < all.length;
      return { items: all.slice(from, from + limit), next_cursor: more ? String(from + limit) : null, has_more: more, redacted: [] };
    },
    async count(entity) {
      seen({ how: 'count', entity });
      return counts[entity] ?? tables[entity].length;
    },
  };
}

/** A pull from a memory source into a new folder. */
async function pullMemory(t, source, options = {}) {
  const dir = options.dir ?? (await tempDir(t));
  const exp = await reopen(dir, options.now ?? NOW);
  const { dir: _dir, now = NOW, ...rest } = options;
  const pulled = await runPull({ source, exp, now: () => now, ...rest });
  return { dir, exp, pulled };
}

// ---------------------------------------------------------------- a whole copy

test('a full pull through the door copies every record', async (t) => {
  const { dir, mock, pulled } = await sample(t);
  const exp = await openExport(dir);
  const at = NOW.toISOString();

  let total = 0;
  for (const [entity, count] of Object.entries(SAMPLE.counts)) {
    const lines = await records(exp.dataPath(entity));
    assert.equal(lines.length, count, entity);
    assert.equal(new Set(lines.map((record) => record.id)).size, count, `${entity}: each record once`);
    total += lines.length;

    const entry = exp.manifest.entities[entity];
    const stored = mock.store.list(entity);
    const newest = stored.map((record) => record.updated_date).sort().at(-1) ?? null;
    const oldest = stored.map((record) => record.created_date).sort()[0] ?? null;
    assert.deepEqual(entry, {
      count,
      watermark: newest,
      first_created: toIsoUtc(oldest),
      last_updated: toIsoUtc(newest),
      pulled_at: at,
      mode: 'full',
      complete: true,
      source: 'door',
      may_be_incomplete: false,
      redacted_fields: entity === 'AppSetting' ? ['api_token'] : [],
      source_count: count,
      count_match: true,
      deleted_detected: 0,
      rereads: 0,
      last_days: null,
      held_since: null,
      file: entity,
    }, entity);
  }
  assert.equal(total, SAMPLE.total);
  assert.equal(total, 1906);
  assert.equal(readFileSync(exp.dataPath('Coupon'), 'utf8'), '', 'an entity with no records has an empty file');

  const { entities: _entities, runs, ...top } = exp.manifest;
  assert.deepEqual(top, {
    format: 'base44-exit/export@1',
    tool_version: VERSION,
    created_at: at,
    updated_at: at,
    source: { kind: 'door', door_url: mock.doorUrl, app_id: null },
  });
  assert.equal(EXPORT_FORMAT, 'base44-exit/export@1');
  assert.equal(runs.length, 1);
  const { id, ...run } = runs[0];
  assert.match(id, /^20261201T120000Z-[0-9a-f]{6}$/);
  assert.deepEqual(run, { command: 'pull', mode: 'full', started_at: at, finished_at: at, entities: 9, records: 1906, errors: [] });

  assert.deepEqual(pulled.run, runs[0]);
  assert.deepEqual(pulled.entities, exp.manifest.entities);
  assert.deepEqual(pulled.warnings, []);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')), exp.manifest);

  // the schemas of the project that was named, with their access rules
  const schemas = readSampleSchemas();
  assert.ok(Object.keys(schemas).length >= 8);
  for (const [entity, schema] of Object.entries(schemas)) {
    assert.deepEqual(JSON.parse(readFileSync(exp.schemaPath(entity), 'utf8')), schema, entity);
  }
  assert.ok(JSON.parse(readFileSync(exp.schemaPath('Customer'), 'utf8')).rls.read);

  // nothing half-done is left behind
  assert.deepEqual(dataFiles(dir), Object.keys(SAMPLE.counts).map((entity) => `${entity}.jsonl`).sort());
  assert.equal(existsSync(path.join(dir, '.lock')), false);
});

test('a second pull fetches only what changed', async (t) => {
  const made = await sample(t);
  const { dir, mock } = made;
  const first = await openExport(dir);
  const before = byId(await records(first.dataPath('Rental')));
  const { watermark } = first.manifest.entities.Rental;

  const changed = mock.store.list('Rental').slice(100, 105).map((record) => record.id);
  for (const id of changed) mock.store.update('Rental', id, { note_for_test: 'changed' }, LATER);
  const added = [1, 2].map((n) => mock.store.insert('Rental', { status: 'booked', total: 10 * n }, LATER).id);

  const asked = mock.requests.length;
  const second = await pullAgain(made);
  // a few requests per entity (the last of them checks that the end of the table is still the end), not a full copy
  assert.ok(mock.requests.length - asked < 45, `${mock.requests.length - asked} requests`);
  assert.deepEqual(second.run.errors, []);

  const exp = await openExport(dir);
  const lines = await records(exp.dataPath('Rental'));
  const after = byId(lines);
  assert.equal(lines.length, 1352);
  assert.equal(after.size, 1352, 'each record once');
  for (const id of changed) {
    assert.equal(after.get(id).note_for_test, 'changed');
    assert.equal(after.get(id).updated_date, toB44Time(LATER));
  }
  for (const id of added) assert.equal(after.get(id).status, 'booked');
  const untouched = [...before.keys()].find((id) => !changed.includes(id));
  assert.deepEqual(after.get(untouched), before.get(untouched));

  const entry = exp.manifest.entities.Rental;
  assert.equal(entry.count, 1352);
  assert.equal(entry.mode, 'incremental');
  assert.equal(entry.watermark, toB44Time(LATER));
  assert.equal(entry.last_updated, LATER.toISOString());
  assert.equal(entry.first_created, first.manifest.entities.Rental.first_created);
  assert.equal(entry.pulled_at, LATER.toISOString());
  assert.equal(entry.source_count, null, 'the count is asked after a full copy only');
  assert.equal(entry.count_match, null);

  // every other entity is asked too, and stays as it was
  assert.equal(exp.manifest.entities.Bike.count, 24);
  assert.equal(exp.manifest.entities.Bike.mode, 'incremental');
  assert.equal(exp.manifest.entities.Bike.pulled_at, LATER.toISOString());
  assert.equal(exp.manifest.entities.Coupon.mode, 'incremental');

  assert.equal(exp.manifest.runs.length, 2);
  assert.equal(exp.manifest.created_at, NOW.toISOString());
  assert.equal(exp.manifest.updated_at, LATER.toISOString());
  assert.equal(second.run.mode, 'incremental');
  assert.equal(second.run.entities, 9);
  assert.ok(second.run.records >= 7 && second.run.records < 60, `${second.run.records} records came over the wire`);

  // what was asked: everything changed since two minutes before the newest change already held
  const sent = doorBodies(mock, asked);
  const forRentals = sent.filter((body) => body.entity === 'Rental');
  assert.ok(forRentals.length > 0);
  for (const body of forRentals) assert.equal(body.updated_since, shiftB44Time(watermark, -120_000));
  assert.ok(sent.every((body) => body.count !== true), 'no count is asked');
  assert.equal(sent.find((body) => body.entity === 'Coupon').updated_since, undefined, 'nothing is held of an empty entity');
});

test('--full records what was deleted', async (t) => {
  const made = await sample(t);
  const { dir, mock } = made;
  const gone = mock.store.list('Rental').slice(10, 13).map((record) => ({ ...record }));
  for (const record of gone) mock.store.remove('Rental', record.id);

  // a pull that only asks for changes cannot know
  await pullAgain(made);
  let exp = await openExport(dir);
  assert.equal(exp.manifest.entities.Rental.count, 1350);
  assert.equal(existsSync(exp.deletedPath('Rental')), false);

  const full = await pullAgain(made, { full: true });
  exp = await openExport(dir);
  assert.equal(full.run.mode, 'full');
  assert.equal((await records(exp.dataPath('Rental'))).length, 1347);
  const deleted = await records(exp.deletedPath('Rental'));
  assert.deepEqual(deleted.map((line) => line.id).sort(), gone.map((record) => record.id).sort());
  for (const line of deleted) {
    assert.deepEqual(Object.keys(line), ['id', 'detected_at', 'record']);
    assert.equal(line.detected_at, LATER.toISOString());
    assert.deepEqual(line.record, gone.find((record) => record.id === line.id), 'the record as it was last seen');
  }
  const entry = exp.manifest.entities.Rental;
  assert.equal(entry.count, 1347);
  assert.equal(entry.deleted_detected, 3);
  assert.equal(entry.mode, 'full');
  assert.equal(entry.source_count, 1347);
  assert.equal(entry.count_match, true);
  assert.equal(exp.manifest.entities.Bike.deleted_detected, 0);
  assert.equal(existsSync(exp.deletedPath('Bike')), false, 'no file where nothing was deleted');

  // once recorded, a deletion is not recorded again, and later pulls keep the count
  mock.store.remove('Rental', mock.store.list('Rental')[0].id);
  await pullAgain(made, { full: true });
  exp = await openExport(dir);
  assert.equal((await records(exp.deletedPath('Rental'))).length, 4);
  assert.equal(exp.manifest.entities.Rental.deleted_detected, 4);
  await pullAgain(made);
  assert.equal((await openExport(dir)).manifest.entities.Rental.deleted_detected, 4);
});

test('records are stored exactly as returned, minus NUL', async (t) => {
  const { dir, mock } = await sample(t);
  const exp = await openExport(dir);

  const withNul = mock.store.list('Customer').filter((record) => JSON.stringify(record).includes('\\u0000'));
  assert.equal(withNul.length, SAMPLE.facts.customersWithNulInNotes);
  const text = readFileSync(exp.dataPath('Customer'), 'utf8');
  assert.ok(!text.includes('\\u0000') && !text.includes('\u0000'), 'no NUL in the file, written either way');
  assert.equal(byId(await records(exp.dataPath('Customer'))).get(withNul[0].id).notes, withNul[0].notes.replaceAll('\u0000', ''));

  for (const entity of Object.keys(SAMPLE.counts)) {
    const hidden = exp.manifest.entities[entity].redacted_fields;
    const without = (record) => Object.fromEntries(Object.entries(record).filter(([key]) => !hidden.includes(key)));
    const held = byId((await records(exp.dataPath(entity))).map(without));
    for (const record of mock.store.list(entity)) {
      assert.deepEqual(held.get(record.id), without(stripNul(record)), `${entity} ${record.id}`);
      // same fields in the same order
      assert.deepEqual(Object.keys(held.get(record.id)), Object.keys(without(record)));
    }
  }
});

test('stripNul removes NUL characters wherever a text can be, and nothing else', () => {
  const clean = { a: 'text', b: [1, 'two', { c: null, d: true }], e: 2.5 };
  assert.equal(stripNul(clean), clean, 'what holds none is handed back as it is');
  assert.equal(stripNul('a\u0000b\u0000'), 'ab');
  assert.equal(stripNul('the letters \\u0000, not the character'), 'the letters \\u0000, not the character');
  assert.deepEqual(stripNul({ 'ke\u0000y': ['x\u0000', { deep: { deeper: '\u0000y' } }], n: 0, nothing: null }), { key: ['x', { deep: { deeper: 'y' } }], n: 0, nothing: null });
  for (const other of [0, 1.5, true, false, null, undefined]) assert.equal(stripNul(other), other);
  const dirty = { keep: clean, fix: 'a\u0000' };
  assert.equal(stripNul(dirty).keep, clean);
  assert.equal(dirty.fix, 'a\u0000', 'the value handed in is not changed');
});

test('redacted fields are listed in the manifest', async (t) => {
  // the door names them page by page: the manifest holds each once, in order
  const source = memorySource({ Account: rows(30) }, { redacted: { Account: [['token'], ['password', 'token']] } });
  const { exp } = await pullMemory(t, source, { pageSize: 10 });
  assert.deepEqual(exp.manifest.entities.Account.redacted_fields, ['password', 'token']);

  // and a later pull that sees none keeps what is known of the records it holds
  const again = await runPull({ source: memorySource({ Account: rows(30) }), exp: await reopen(exp.dir, LATER), now: () => LATER });
  assert.deepEqual(again.entities.Account.redacted_fields, ['password', 'token']);
  const full = await runPull({ source: memorySource({ Account: rows(30) }), exp: await reopen(exp.dir, LATER), now: () => LATER, full: true });
  assert.deepEqual(full.entities.Account.redacted_fields, [], 'a full copy starts the list again');
});

test('token mode marks entities that may be incomplete', async (t) => {
  const mock = await startMockBase44({ now: NOW });
  t.after(() => mock.close());
  const dir = await tempDir(t);
  const source = createApiClient({ baseUrl: mock.apiUrl, token: mock.token, appId: SAMPLE.appId, sleep: noWait, pacer: noWait });
  const pulled = await runPull({ source, exp: await reopen(dir), origin: { app_id: SAMPLE.appId }, now: () => NOW });
  assert.deepEqual(pulled.run.errors, []);

  const exp = await openExport(dir);
  assert.deepEqual(exp.manifest.source, { kind: 'api', door_url: null, app_id: SAMPLE.appId });
  assert.equal((await records(exp.dataPath('Customer'))).length, SAMPLE.facts.customersCreatedByOwner);
  assert.equal(SAMPLE.facts.customersCreatedByOwner, 12);
  assert.equal((await records(exp.dataPath('User'))).length, SAMPLE.counts.User, 'users come by position');
  assert.equal((await records(exp.dataPath('Bike'))).length, SAMPLE.counts.Bike);

  const flagged = Object.keys(exp.manifest.entities).filter((entity) => exp.manifest.entities[entity].may_be_incomplete).sort();
  assert.deepEqual(flagged, ['AppSetting', 'Customer', 'MaintenanceLog', 'Rental']);
  assert.ok(Object.values(exp.manifest.entities).every((entry) => entry.source === 'api' && entry.complete));
  assert.equal(exp.manifest.entities.Customer.count_match, true, 'the count is what the token can see too');

  assert.equal(pulled.warnings.length, 1);
  assert.match(pulled.warnings[0], /AppSetting, Customer, MaintenanceLog and Rental/);
  assert.match(pulled.warnings[0], /may be incomplete/);
  assert.match(pulled.warnings[0], /base44-exit door/);

  // the schemas come with the answer of the Apps API
  assert.deepEqual(JSON.parse(readFileSync(exp.schemaPath('Customer'), 'utf8')), readSampleSchemas().Customer);

  // The door sees everything. What the token copied is not taken for a complete copy to build on.
  mock.setDoor(renderDoor({ entities: mock.store.entities(), version: VERSION }), DOOR_KEY);
  const door = createDoorClient({ url: mock.doorUrl, key: DOOR_KEY, sleep: noWait });
  const again = await runPull({ source: door, exp: await reopen(dir, LATER), origin: { door_url: mock.doorUrl }, now: () => LATER });
  assert.deepEqual(again.warnings, []);
  assert.equal(again.entities.Customer.count, 180);
  assert.equal(again.entities.Customer.mode, 'full');
  assert.equal(again.entities.Customer.source, 'door');
  assert.equal(again.entities.Customer.may_be_incomplete, false);
  assert.deepEqual((await openExport(dir)).manifest.source, { kind: 'door', door_url: mock.doorUrl, app_id: null });
});

test('a count that differs is reported, not hidden', async (t) => {
  const source = memorySource({ Thing: rows(10), Other: rows(4, 'o') }, { counts: { Thing: 11 } });
  const { pulled } = await pullMemory(t, source);
  assert.deepEqual(pulled.run.errors, [], 'it is not a failure');
  assert.equal(pulled.entities.Thing.count, 10);
  assert.equal(pulled.entities.Thing.source_count, 11);
  assert.equal(pulled.entities.Thing.count_match, false);
  assert.equal(pulled.entities.Other.count_match, true);
  assert.equal(pulled.warnings.length, 1);
  assert.match(pulled.warnings[0], /^Thing: Base44 counts 11 records and the copy holds 10\./);
  assert.match(pulled.warnings[0], /quiet/);

  // a source that cannot count, or gives no number, leaves the question open
  const mute = await pullMemory(t, memorySource({ Thing: rows(10) }, { count: false }));
  assert.equal(mute.pulled.entities.Thing.source_count, null);
  assert.equal(mute.pulled.entities.Thing.count_match, null);
  assert.deepEqual(mute.pulled.warnings, []);
  const unsure = memorySource({ Thing: rows(10) });
  unsure.count = async () => null;
  assert.equal((await pullMemory(t, unsure)).pulled.entities.Thing.count_match, null);
});

// ---------------------------------------------------------------- runs that stop, and runs that meet

test('a failure in the middle of an entity leaves the previous data file untouched and a re-run completes', async (t) => {
  const made = await sample(t);
  const { dir, mock } = made;
  const first = await openExport(dir);
  const fileBefore = readFileSync(first.dataPath('Rental'));
  const entryBefore = first.manifest.entities.Rental;

  const target = mock.store.list('Rental')[200].id;
  mock.store.update('Rental', target, { note_for_test: 'changed' }, LATER);
  mock.store.update('Bike', mock.store.list('Bike')[0].id, { note_for_test: 'changed' }, LATER);

  // the second request for rentals fails, after the first has brought records
  let rentalRequests = 0;
  const failing = {
    ...made.source,
    async page(entity, options) {
      if (entity === 'Rental' && (rentalRequests += 1) === 2) throw new Failure('The door could not read Rental: boom', { hint: 'Try later.' });
      return made.source.page(entity, options);
    },
  };
  const broken = await pullAgain({ ...made, source: failing });
  assert.deepEqual(broken.run.errors, [{ entity: 'Rental', message: 'The door could not read Rental: boom', hint: 'Try later.' }]);
  assert.equal(broken.run.entities, 8, 'the others were copied');

  let exp = await openExport(dir);
  assert.deepEqual(readFileSync(exp.dataPath('Rental')), fileBefore);
  assert.deepEqual(exp.manifest.entities.Rental, entryBefore);
  assert.deepEqual(broken.entities.Rental, entryBefore);
  assert.equal(exp.manifest.entities.Bike.pulled_at, LATER.toISOString());
  assert.equal(byId(await records(exp.dataPath('Bike'))).get(mock.store.list('Bike')[0].id).note_for_test, 'changed');
  assert.deepEqual(dataFiles(dir), Object.keys(SAMPLE.counts).map((entity) => `${entity}.jsonl`).sort(), 'no half-written file stays');
  assert.equal(existsSync(path.join(dir, '.lock')), false, 'the folder is free again');
  assert.deepEqual(exp.manifest.runs.at(-1), broken.run);

  const mended = await pullAgain(made);
  assert.deepEqual(mended.run.errors, []);
  exp = await openExport(dir);
  assert.equal(byId(await records(exp.dataPath('Rental'))).get(target).note_for_test, 'changed');
  assert.equal(exp.manifest.entities.Rental.pulled_at, LATER.toISOString());
});

test('an entity that fails on its first copy is marked as not there yet', async (t) => {
  const source = memorySource({ Good: rows(5), Bad: rows(5, 'b') });
  const page = source.page;
  source.page = async (entity, options) => {
    if (entity === 'Bad') throw new Failure('The door could not read Bad.');
    return page(entity, options);
  };
  const { dir, exp, pulled } = await pullMemory(t, source);
  assert.deepEqual(pulled.run.errors, [{ entity: 'Bad', message: 'The door could not read Bad.' }]);
  assert.equal(pulled.run.entities, 1);
  assert.equal(pulled.entities.Good.complete, true);
  assert.equal(pulled.entities.Bad.complete, false);
  assert.equal(pulled.entities.Bad.count, 0);
  assert.equal(pulled.entities.Bad.watermark, null);
  assert.equal(existsSync(exp.dataPath('Bad')), false);
  assert.deepEqual(dataFiles(dir), ['Good.jsonl']);
  assert.equal((await openExport(dir)).manifest.entities.Bad.complete, false, 'and the manifest in the folder says so');

  // the next run reads it from the start
  source.page = page;
  const again = await runPull({ source, exp: await reopen(dir, LATER), now: () => LATER });
  assert.equal(again.entities.Bad.complete, true);
  assert.equal(again.entities.Bad.mode, 'full');
  assert.equal(again.entities.Bad.count, 5);
});

test('a fault that is not about the data stops the run and frees the folder', async (t) => {
  const source = memorySource({ A: rows(5), B: rows(5, 'b') });
  source.page = async () => {
    throw new TypeError('a bug, not an answer');
  };
  const dir = await tempDir(t);
  await assert.rejects(runPull({ source, exp: await reopen(dir), now: () => NOW }), /a bug, not an answer/);
  assert.equal(existsSync(path.join(dir, '.lock')), false);
  assert.deepEqual(existsSync(path.join(dir, 'data')) ? dataFiles(dir) : [], []);

  // and so does a source that cannot say what it serves
  const silent = memorySource({ A: rows(1) });
  silent.describe = async () => {
    throw new Failure('The door did not accept the key.');
  };
  await assert.rejects(runPull({ source: silent, exp: await reopen(dir), now: () => NOW }), /did not accept the key/);
  assert.equal(existsSync(path.join(dir, '.lock')), false);
});

test('a second pull on a locked folder refuses, and a lock left by a dead process is taken over', async (t) => {
  const made = await sample(t);
  const { dir } = made;
  const lock = path.join(dir, '.lock');
  const manifestBefore = readFileSync(path.join(dir, 'manifest.json'), 'utf8');

  // held by a process that is alive: this one
  writeFileSync(lock, JSON.stringify({ pid: process.pid, host: hostname(), started_at: NOW.toISOString(), command: 'pull' }));
  const err = await failure(pullAgain(made));
  assert.match(err.message, /Another base44-exit is working in this export folder/);
  assert.match(err.message, new RegExp(`process ${process.pid}`));
  assert.match(err.hint, /\.lock/);
  assert.equal(readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, 'nothing was touched');
  assert.ok(existsSync(lock), 'and the lock of the other is left alone');

  // held by a process that is alive and belongs to somebody else: it cannot be signalled, and it is there
  if (process.platform !== 'win32' && process.getuid() !== 0) {
    writeFileSync(lock, JSON.stringify({ pid: 1, host: hostname(), started_at: NOW.toISOString(), command: 'pull' }));
    assert.match((await failure(pullAgain(made))).message, /process 1,/);
  }

  // held by a process that has ended
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  writeFileSync(lock, JSON.stringify({ pid: dead, host: hostname(), started_at: NOW.toISOString(), command: 'pull' }));
  const taken = await pullAgain(made);
  assert.deepEqual(taken.run.errors, []);
  assert.equal(existsSync(lock), false);

  // a lock from another computer, or one that cannot be read, is not for this one to judge
  for (const content of [JSON.stringify({ pid: dead, host: 'another-computer.example', started_at: NOW.toISOString() }), 'not json', '{}']) {
    writeFileSync(lock, content);
    const unsure = await failure(pullAgain(made));
    assert.match(unsure.hint, /delete .*\.lock/i, content);
    assert.equal(readFileSync(lock, 'utf8'), content);
  }
});

test('the lock is held while a pull runs, and two at once cannot both go on', async (t) => {
  const exp = await reopen(await tempDir(t));
  const release = await exp.lock();
  const held = JSON.parse(readFileSync(path.join(exp.dir, '.lock'), 'utf8'));
  assert.deepEqual(held, { pid: process.pid, host: hostname(), started_at: NOW.toISOString(), command: 'pull' });
  await failure(exp.lock());
  await release();
  assert.equal(existsSync(path.join(exp.dir, '.lock')), false);
  await release();

  // a lock that someone else has taken in the meantime is not removed by the one who lost it
  const mine = await exp.lock('files');
  assert.equal(JSON.parse(readFileSync(path.join(exp.dir, '.lock'), 'utf8')).command, 'files');
  writeFileSync(path.join(exp.dir, '.lock'), JSON.stringify({ pid: 1, host: 'another-computer.example' }));
  await mine();
  assert.ok(existsSync(path.join(exp.dir, '.lock')));
});

test('refuses a git repository that would commit the folder', { skip: hasGit ? false : 'git is not installed' }, async (t) => {
  const repo = await tempDir(t);
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  const inside = path.join(repo, 'backup', 'base44-export');
  const source = memorySource({ Thing: rows(3) });

  const err = await failure(openExport(inside, { create: true, cwd: repo }));
  assert.match(err.message, /^backup\/base44-export is inside a git repository that does not ignore it\./);
  assert.match(err.hint, /personal data/);
  assert.match(err.hint, /backup\/base44-export\//);
  assert.match(err.hint, /\.gitignore/);
  assert.match(err.hint, /--force/);
  assert.equal(existsSync(path.join(repo, 'backup')), false, 'nothing was created');

  // with --force
  const forced = await openExport(inside, { create: true, force: true, cwd: repo, now: () => NOW });
  assert.deepEqual((await runPull({ source, exp: forced, now: () => NOW })).run.errors, []);

  // once it is ignored
  const other = path.join(repo, 'export-two');
  await failure(openExport(other, { create: true, cwd: repo }));
  await writeFile(path.join(repo, '.gitignore'), 'node_modules\nexport-two/\n');
  assert.deepEqual((await runPull({ source, exp: await openExport(other, { create: true, cwd: repo, now: () => NOW }), now: () => NOW })).run.errors, []);

  // a folder nobody keeps in git
  await ensureSafeLocation(path.join(await tempDir(t), 'base44-export'));
  // reading an export that is already there asks nothing
  assert.equal((await openExport(inside)).manifest.entities.Thing.count, 3);
});

test('without git on this computer, the .gitignore of the repository is read', async (t) => {
  const repo = await tempDir(t);
  await mkdir(path.join(repo, '.git'));
  const noGit = () => null;
  const target = path.join(repo, 'base44-export');

  await failure(ensureSafeLocation(target, { git: noGit }));
  await ensureSafeLocation(target, { git: noGit, force: true });
  for (const line of ['base44-export', 'base44-export/', '/base44-export/']) {
    await writeFile(path.join(repo, '.gitignore'), `.env\n${line}\n`);
    await ensureSafeLocation(target, { git: noGit });
    await ensureSafeLocation(path.join(target, 'deeper'), { git: noGit });
  }
  await writeFile(path.join(repo, '.gitignore'), '.env\nbase44-export-old/\n');
  await failure(ensureSafeLocation(target, { git: noGit }));

  // git itself is asked when it is there: what it says is what counts
  const asked = [];
  await ensureSafeLocation(target, { git: (root, rel) => (asked.push([root, rel]), true) });
  assert.deepEqual(asked, [[repo, 'base44-export/manifest.json']]);
  await failure(ensureSafeLocation(target, { git: () => false }));
});

test('an export folder is told apart from any other folder', async (t) => {
  const dir = await tempDir(t);

  // not there, and not asked to create it
  const missing = await failure(openExport(path.join(dir, 'nothing-here'), { cwd: dir }));
  assert.match(missing.message, /^There is no export in nothing-here\./);
  assert.match(missing.hint, /base44-exit pull/);

  // a folder with other things in it is not written into
  const busy = path.join(dir, 'documents');
  await mkdir(busy);
  await writeFile(path.join(busy, 'notes.txt'), 'mine');
  const taken = await failure(openExport(busy, { create: true, cwd: dir }));
  assert.match(taken.message, /^documents is not empty and is not an export folder\./);
  assert.match(taken.hint, /--export/);

  // hidden files a computer leaves around do not count
  const fresh = path.join(dir, 'fresh');
  await mkdir(fresh);
  await writeFile(path.join(fresh, '.DS_Store'), '');
  assert.deepEqual((await openExport(fresh, { create: true, cwd: dir, now: () => NOW })).manifest, {
    format: EXPORT_FORMAT,
    tool_version: VERSION,
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
    source: { kind: null, door_url: null, app_id: null },
    entities: {},
    runs: [],
  });
  assert.equal(existsSync(path.join(fresh, 'manifest.json')), false, 'opening writes nothing');

  // a manifest of another kind
  const other = path.join(dir, 'other');
  await mkdir(other);
  await writeFile(path.join(other, 'manifest.json'), JSON.stringify({ format: 'base44-exit/export@2', entities: {} }));
  const newer = await failure(openExport(other, { create: true, cwd: dir }));
  assert.match(newer.message, /base44-exit\/export@2/);
  assert.match(newer.hint, /newer version/);
  await writeFile(path.join(other, 'manifest.json'), JSON.stringify({ format: 'someone-else/export@1', entities: {}, source: {}, runs: [] }));
  assert.match((await failure(openExport(other, { cwd: dir }))).message, /^other\/manifest\.json is not the manifest of an export folder\./);
  for (const cut of [{ source: {}, runs: [] }, { entities: {}, runs: [] }, { entities: {}, source: {} }]) {
    await writeFile(path.join(other, 'manifest.json'), JSON.stringify({ format: EXPORT_FORMAT, ...cut }));
    assert.match((await failure(openExport(other, { cwd: dir }))).message, /^other\/manifest\.json lacks parts that every export folder has\./);
  }

  // how the folder is named in a message depends on where the command runs
  assert.match((await failure(openExport(dir, { cwd: dir }))).message, /^There is no export in \.\.$/);
  assert.equal((await failure(openExport(path.join(dir, 'x'), { cwd: path.join(dir, 'fresh') }))).message, `There is no export in ${path.join(dir, 'x')}.`);
  assert.equal((await failure(openExport(path.join(dir, '..x'), { cwd: dir }))).message, 'There is no export in ..x.');
  await writeFile(path.join(other, 'manifest.json'), '{"name": "something else"}');
  assert.match((await failure(openExport(other, { cwd: dir }))).message, /^other\/manifest\.json is not the manifest of an export folder\./);
  await writeFile(path.join(other, 'manifest.json'), '{ cut short');
  assert.match((await failure(openExport(other, { cwd: dir }))).message, /^other\/manifest\.json cannot be read as JSON\./);
});

test('one folder holds one app', async (t) => {
  const made = await sample(t);
  const elsewhere = await failure(runPull({ source: made.source, exp: await reopen(made.dir, LATER), origin: { door_url: 'https://another-app.example/functions/exportEntities' }, now: () => LATER }));
  assert.match(elsewhere.message, /holds the copy of another app/);
  assert.match(elsewhere.message, new RegExp(made.mock.doorUrl.replace(/[.]/g, '\\.')));
  assert.match(elsewhere.hint, /--export/);
  assert.match(elsewhere.hint, /--force/);
  assert.equal(existsSync(path.join(made.dir, '.lock')), false);

  // with --force it is the user's word that it is the same app at a new address
  const forced = await runPull({ source: made.source, exp: await reopen(made.dir, LATER, { force: true }), origin: { door_url: 'https://another-app.example/functions/exportEntities?x=1' }, now: () => LATER });
  assert.deepEqual(forced.run.errors, []);
  assert.equal((await openExport(made.dir)).manifest.source.door_url, 'https://another-app.example/functions/exportEntities', 'kept without its query');

  // the same with app ids
  const api = memorySource({ Thing: rows(2) }, { kind: 'api' });
  const { dir } = await pullMemory(t, api, { origin: { app_id: 'app-one' } });
  await failure(runPull({ source: api, exp: await reopen(dir), origin: { app_id: 'app-two' }, now: () => NOW }));
  assert.deepEqual((await runPull({ source: api, exp: await reopen(dir), origin: { app_id: 'app-one' }, now: () => NOW })).run.errors, []);
});

// ---------------------------------------------------------------- options

test('--last-days limits one entity', async (t) => {
  const made = await sample(t);
  const { mock } = made;
  const dir = await tempDir(t);
  const cutoff = toB44Time(new Date(NOW.getTime() - 30 * 86_400_000));
  const recent = mock.store.list('Rental').filter((record) => record.updated_date > cutoff);
  assert.ok(recent.length > 20 && recent.length < 1300, `${recent.length} of the sample's rentals changed in the last 30 days`);

  const run = (options, now = NOW) => reopen(dir, now).then((exp) => runPull({ source: made.source, exp, origin: { door_url: mock.doorUrl }, now: () => now, ...options }));
  const asked = mock.requests.length;
  const limited = await run({ lastDays: { Rental: 30 } });
  assert.deepEqual(limited.run.errors, []);
  assert.equal(limited.entities.Rental.count, recent.length);
  assert.equal(limited.entities.Rental.last_days, 30);
  assert.equal(limited.entities.Rental.held_since, cutoff);
  assert.equal(limited.entities.Rental.source_count, null, 'no count to compare a part with');
  assert.equal(limited.entities.Rental.count_match, null);
  assert.equal(limited.entities.Customer.count, 180, 'the other entities are whole');
  assert.equal(limited.entities.Customer.last_days, null);
  const sent = doorBodies(mock, asked);
  assert.ok(sent.filter((body) => body.entity === 'Rental').every((body) => body.updated_since === cutoff));
  assert.ok(sent.filter((body) => body.entity === 'Customer').every((body) => body.updated_since === undefined));

  // with --full, what is not in the last days is not taken for deleted
  const gone = recent[0].id;
  mock.store.remove('Rental', gone);
  const full = await run({ lastDays: { Rental: 30 }, full: true }, LATER);
  const exp = await openExport(dir);
  assert.equal(existsSync(exp.deletedPath('Rental')), false);
  assert.equal(full.entities.Rental.deleted_detected, 0);
  assert.ok(byId(await records(exp.dataPath('Rental'))).has(gone), 'what was copied stays');

  // a later run with the same limit asks only for changes
  const { watermark } = (await openExport(dir)).manifest.entities.Rental;
  const before = mock.requests.length;
  const next = await run({ lastDays: { Rental: 30 } }, LATER);
  assert.equal(next.entities.Rental.mode, 'incremental');
  // from the later of the two moments: here, the newest change already held
  assert.ok(doorBodies(mock, before).filter((body) => body.entity === 'Rental').every((body) => body.updated_since === shiftB44Time(watermark, -120_000)));
  // and much later, when the limit has moved past everything held, from the limit
  const muchLater = new Date(NOW.getTime() + 90 * 86_400_000);
  const beforeThat = mock.requests.length;
  await run({ lastDays: { Rental: 30 } }, muchLater);
  const cut = toB44Time(new Date(muchLater.getTime() - 30 * 86_400_000));
  assert.ok(doorBodies(mock, beforeThat).filter((body) => body.entity === 'Rental').every((body) => body.updated_since === cut));

  // without the limit the whole entity is read, and now a count can be compared
  const whole = await run({}, LATER);
  assert.equal(whole.entities.Rental.mode, 'full');
  assert.equal(whole.entities.Rental.last_days, null);
  assert.equal(whole.entities.Rental.count, 1349);
  assert.equal(whole.entities.Rental.count_match, true);
  assert.equal(whole.entities.Rental.deleted_detected, 1);
});

test('only the entities that were asked for are copied, and a name nobody serves is refused', async (t) => {
  const source = memorySource({ A: rows(3), B: rows(4, 'b'), C: rows(5, 'c') });
  const started = [];
  const { dir, pulled } = await pullMemory(t, source, { entities: ['C', 'A', 'C'], onEvent: (event) => event.type === 'start' && started.push(event) });
  assert.deepEqual(Object.keys(pulled.entities).sort(), ['A', 'C']);
  assert.equal(pulled.run.entities, 2);
  assert.deepEqual(started, [{ type: 'start', source: 'door', entities: ['A', 'C'] }], 'each once, in the order of the source');
  assert.deepEqual(dataFiles(dir), ['A.jsonl', 'C.jsonl']);
  assert.ok(source.calls.every((call) => call.entity !== 'B'));

  // a later pull of another entity keeps what is there, and the result names everything held
  const more = await runPull({ source, exp: await reopen(dir, LATER), entities: ['B'], now: () => LATER });
  assert.deepEqual(Object.keys(more.entities).sort(), ['A', 'B', 'C']);
  assert.equal(more.run.entities, 1);
  assert.equal(more.entities.A.pulled_at, NOW.toISOString());
  assert.equal(more.run.mode, 'full');

  // a run that reads some entities for the first time and checks others for changes
  const mixedDir = await tempDir(t);
  await runPull({ source, exp: await reopen(mixedDir), entities: ['A'], now: () => NOW });
  assert.equal((await runPull({ source, exp: await reopen(mixedDir, LATER), now: () => LATER })).run.mode, 'mixed');
  assert.equal((await failure(runPull({ source, exp: await reopen(dir), entities: ['Ghost', 'Ghost'], now: () => NOW }), UsageError)).message, 'The door does not serve Ghost.');
  const twoUnknown = await failure(pullMemory(t, memorySource({ A: rows(1) }, { kind: 'api' }), { entities: ['Ghost', 'Spook'] }), UsageError);
  assert.equal(twoUnknown.message, 'The app has no entities called Ghost and Spook.');
  assert.equal(twoUnknown.hint, 'It has A.');
  const many = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`E${String(i).padStart(2, '0')}`, []]));
  assert.match((await failure(pullMemory(t, memorySource(many), { entities: ['Ghost'] }), UsageError)).hint, /^It serves E00, E01, .*, E19 and 3 more\./);

  const unknown = await failure(runPull({ source, exp: await reopen(dir), entities: ['A', 'Ghost', 'Spook'], now: () => NOW }), UsageError);
  assert.equal(unknown.message, 'The door does not serve Ghost and Spook.');
  assert.match(unknown.hint, /^It serves A, B and C\./);
  const apiUnknown = await failure(pullMemory(t, memorySource({ A: rows(1) }, { kind: 'api' }), { entities: ['Ghost'] }), UsageError);
  assert.equal(apiUnknown.message, 'The app has no entity called Ghost.');
  const days = await failure(pullMemory(t, source, { lastDays: { Ghost: 3 } }), UsageError);
  assert.equal(days.message, '--last-days names Ghost, which the door does not serve.');
  // a limit for an entity that is not copied this time is no mistake
  assert.deepEqual((await pullMemory(t, source, { entities: ['A'], lastDays: { B: 3 } })).pulled.run.errors, []);
  assert.equal(existsSync(path.join(dir, '.lock')), false);

  // nothing to copy at all
  const empty = await pullMemory(t, memorySource({}));
  assert.deepEqual(empty.pulled.entities, {});
  assert.equal(empty.pulled.run.entities, 0);
});

test('the page size is what was asked for, and no more entities are read at once than allowed', async (t) => {
  const tables = Object.fromEntries(['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name) => [name, rows(12, name.toLowerCase())]));
  for (const [limit, expected] of [[undefined, 3], [1, 1], [5, 5]]) {
    const source = memorySource(tables);
    // An entity is being read from the moment it starts until it is done, whatever the timing.
    const active = new Set();
    let most = 0;
    const page = source.page;
    source.page = async (entity, options) => {
      await new Promise((resolve) => setImmediate(resolve));
      return page(entity, options);
    };
    const onEvent = (event) => {
      if (event.type === 'entity-start') active.add(event.entity);
      if (event.type === 'entity-done' || event.type === 'entity-failed') active.delete(event.entity);
      most = Math.max(most, active.size);
    };
    const { pulled } = await pullMemory(t, source, { concurrency: limit, pageSize: 5, onEvent });
    assert.equal(pulled.run.records, 84);
    assert.equal(most, expected, `at most ${expected} at once`);
    assert.ok(source.calls.filter((call) => call.how === 'page').every((call) => call.limit === 5));
  }
  const usual = memorySource({ A: rows(3) });
  await pullMemory(t, usual);
  assert.equal(usual.calls.find((call) => call.how === 'page').limit, 1000);
});

test('what happens during a pull can be followed', async (t) => {
  const events = [];
  const source = memorySource({ A: rows(25), B: rows(0) });
  await pullMemory(t, source, { pageSize: 10, concurrency: 1, onEvent: (event) => events.push(event) });
  assert.deepEqual(events[0], { type: 'start', source: 'door', entities: ['A', 'B'] });
  const ofA = events.filter((event) => event.entity === 'A');
  assert.deepEqual(ofA[0], { type: 'entity-start', entity: 'A', mode: 'full' });
  assert.deepEqual(ofA.filter((event) => event.type === 'records').map((event) => event.records), [10, 15, 20, 25]);
  const done = ofA.at(-1);
  assert.equal(done.type, 'entity-done');
  assert.equal(done.fetched, 25);
  assert.equal(done.entry.count, 25);
  assert.deepEqual(events.filter((event) => event.entity === 'B').map((event) => event.type), ['entity-start', 'entity-done']);

  // a failure is an event too
  const failing = memorySource({ A: rows(3) });
  failing.page = async () => {
    throw new Failure('no');
  };
  const seen = [];
  await pullMemory(t, failing, { onEvent: (event) => seen.push(event) });
  assert.deepEqual(seen.at(-1), { type: 'entity-failed', entity: 'A', message: 'no' });
});

// ---------------------------------------------------------------- paging

test('--paging cursor reads the same records through the door', async (t) => {
  const made = await sample(t);
  const dir = await tempDir(t);
  const asked = made.mock.requests.length;
  const pulled = await runPull({ source: made.source, exp: await reopen(dir), paging: 'cursor', pageSize: 200, origin: { door_url: made.mock.doorUrl }, now: () => NOW });
  assert.deepEqual(pulled.run.errors, []);
  assert.equal(pulled.run.records, 1906);
  assert.deepEqual(pulled.entities.AppSetting.redacted_fields, ['api_token']);
  for (const [entity, count] of Object.entries(SAMPLE.counts)) assert.equal(pulled.entities[entity].count, count, entity);
  const sent = doorBodies(made.mock, asked).filter((body) => body.entity === 'Rental' && body.count !== true);
  assert.ok(sent.length >= 7);
  assert.ok(sent.every((body) => 'cursor' in body && body.skip === undefined && body.limit === 200));
  assert.equal(sent[0].cursor, null);
});

test('a door that cannot page by cursor is read by position instead', async (t) => {
  // it says so
  const plain = memorySource({ A: rows(25) }, { cursor: false });
  const events = [];
  const first = await pullMemory(t, plain, { paging: 'cursor', pageSize: 10, onEvent: (event) => events.push(event) });
  assert.equal(first.pulled.entities.A.count, 25);
  assert.ok(plain.calls.every((call) => call.how !== 'cursor'));
  assert.deepEqual(events.filter((event) => event.type === 'cursor-fallback'), [{ type: 'cursor-fallback', entity: 'A' }]);

  // it says it can, and then fails at it
  const broken = memorySource({ A: rows(25) }, { cursor: true });
  broken.cursorPage = async (entity) => {
    broken.calls.push({ how: 'cursor', entity });
    throw Object.assign(new Failure('The door could not read A: cursor is not a function'), { code: 'door_error', status: 500 });
  };
  const again = [];
  const second = await pullMemory(t, broken, { paging: 'cursor', pageSize: 10, onEvent: (event) => again.push(event) });
  assert.deepEqual(second.pulled.run.errors, []);
  assert.equal(second.pulled.entities.A.count, 25);
  assert.equal(broken.calls.filter((call) => call.how === 'cursor').length, 1);
  assert.equal(again.filter((event) => event.type === 'cursor-fallback').length, 1);

  // any other failure of a cursor request is a failure
  const refused = memorySource({ A: rows(25) }, { cursor: true });
  refused.cursorPage = async () => {
    throw Object.assign(new Failure('The door did not accept the key.'), { code: 'unauthorized', status: 401 });
  };
  assert.deepEqual((await pullMemory(t, refused, { paging: 'cursor' })).pulled.run.errors, [{ entity: 'A', message: 'The door did not accept the key.' }]);
});

test('the Apps API is read by cursor, users by position, whatever --paging says', async (t) => {
  for (const paging of ['skip', 'cursor']) {
    const source = memorySource({ Bike: rows(25), User: rows(12, 'u') }, { kind: 'api', cursor: true });
    const { pulled } = await pullMemory(t, source, { paging, pageSize: 10 });
    assert.deepEqual(pulled.run.errors, []);
    assert.equal(pulled.entities.Bike.count, 25);
    assert.equal(pulled.entities.User.count, 12);
    assert.ok(source.calls.filter((call) => call.entity === 'Bike' && call.how !== 'count').every((call) => call.how === 'cursor'), paging);
    assert.ok(source.calls.filter((call) => call.entity === 'User' && call.how !== 'count').every((call) => call.how === 'page'), paging);
    assert.deepEqual(source.calls.filter((call) => call.entity === 'Bike' && call.how === 'cursor').map((call) => call.cursor), [null, '10', '20']);
  }
});

test('a cursor that leads back to where it has been fails instead of going round for ever', async (t) => {
  const source = memorySource({ Loop: rows(30) }, { kind: 'api', cursor: true });
  source.cursorPage = async (entity, { cursor }) => {
    source.calls.push({ how: 'cursor', entity, cursor });
    assert.ok(source.calls.length < 100, 'the pull gives up');
    return { items: rows(10, `x${source.calls.length}`), next_cursor: cursor === 'b' ? 'a' : 'b', has_more: true };
  };
  const { pulled, exp } = await pullMemory(t, source, { pageSize: 10 });
  assert.equal(pulled.run.errors.length, 1);
  assert.match(pulled.run.errors[0].message, /^Loop: the same cursor came back twice/);
  assert.equal(existsSync(exp.dataPath('Loop')), false);
  assert.equal(source.calls.filter((call) => call.how === 'cursor').length, 3);
});

// ---------------------------------------------------------------- odd records, odd names

test('odd records survive', async (t) => {
  let deep = { bottom: true };
  for (let level = 0; level < 50; level += 1) deep = { level, inner: [deep] };
  const odd = [
    { id: 'big', updated_date: stamp(1), blob: 'x'.repeat(3 * 1024 * 1024) },
    { id: 'deep', updated_date: stamp(2), deep },
    { id: 'emoji', updated_date: stamp(3), text: 'bike 🚲 and family 👨‍👩‍👧‍👦, and "quotes"', lone: 'half a pair: \ud83d.' },
    { id: 'names', updated_date: stamp(4), 'field.with.dots': 1, 'field "quoted"': 2, 'field with spaces': 3, '': 4, 'ключ': 5, __proto__x: 6 },
    { id: 'lines', updated_date: stamp(5), text: 'line one\nline two\r\nline three separator paragraph\ttab\\backslash' },
    { id: 'numbers', updated_date: stamp(6), big: 12345678901234567890, small: 1e-9, negative: -0.5, zero: 0, list: [null, [], {}, [[]]] },
    { id: 'id with spaces / and "quotes"', updated_date: stamp(7) },
    { id: 12345, updated_date: stamp(8), note: 'a number for an id' },
    { id: 'no-dates' },
    { id: 'odd-dates', created_date: 'yesterday', updated_date: 20261201 },
  ];
  const { exp, pulled } = await pullMemory(t, memorySource({ Odd: odd.map((record) => structuredClone(record)) }), { pageSize: 4 });
  assert.deepEqual(pulled.run.errors, []);
  assert.equal(pulled.entities.Odd.count, odd.length);

  const text = readFileSync(exp.dataPath('Odd'), 'utf8');
  const lines = text.split('\n');
  assert.equal(lines.pop(), '', 'the file ends with a line break');
  assert.equal(lines.length, odd.length, 'one line a record, whatever the record holds');
  const held = new Map(lines.map((line) => JSON.parse(line)).map((record) => [record.id, record]));
  for (const record of odd) assert.deepEqual(held.get(record.id), record, String(record.id));
  assert.deepEqual((await records(exp.dataPath('Odd'))).length, odd.length);

  // dates that are no dates are left out of the manifest's dates, not guessed at
  assert.equal(pulled.entities.Odd.watermark, stamp(8));
  assert.equal(pulled.entities.Odd.first_created, null);

  // pulled again, each is still there once
  const again = await runPull({ source: memorySource({ Odd: odd }), exp: await reopen(exp.dir, LATER), now: () => LATER, pageSize: 4 });
  assert.equal(again.entities.Odd.count, odd.length);
});

test('a record without an id cannot be copied, and says so', async (t) => {
  for (const id of [undefined, null, '', {}, true]) {
    const { pulled } = await pullMemory(t, memorySource({ Thing: [{ id: 'a', updated_date: stamp(1) }, { id, updated_date: stamp(2), name: 'nameless' }] }));
    assert.equal(pulled.run.errors.length, 1, String(id));
    assert.match(pulled.run.errors[0].message, /^Thing: a record came without an id\./);
  }
});

test('entity names that make poor file names get a file name of their own', async (t) => {
  const names = ['Order', 'order', 'ORDER', 'Price/List', 'Price_List', '..', '.', 'CON', 'nul', '-rf', 'Été', 'x.deleted', 'with space', 'A'.repeat(300), 'A'.repeat(301)];
  const tables = Object.fromEntries(names.map((name, i) => [name, [{ id: `only-${i}`, updated_date: stamp(i), name }]]));
  const { dir, exp, pulled } = await pullMemory(t, memorySource(tables));
  assert.deepEqual(pulled.run.errors, []);
  assert.deepEqual(Object.keys(pulled.entities).sort(), [...names].sort());

  const stems = names.map((name) => pulled.entities[name].file);
  assert.equal(new Set(stems.map((stem) => stem.toLowerCase())).size, names.length, 'no two share a file, whatever the disk thinks of capitals');
  for (const [i, name] of names.entries()) {
    const file = exp.dataPath(name);
    assert.equal(path.dirname(file), path.join(dir, 'data'), `${name} stays in the data folder`);
    assert.equal(path.basename(file), `${stems[i]}.jsonl`);
    assert.match(stems[i], /^[A-Za-z0-9_][A-Za-z0-9_~-]{0,99}$/, name);
    assert.deepEqual(await records(file), tables[name], name);
    assert.equal(exp.deletedPath(name), path.join(dir, 'data', `${stems[i]}.deleted.jsonl`));
    assert.equal(exp.schemaPath(name), path.join(dir, 'schemas', `${stems[i]}.json`));
  }
  // plain names keep their name; the first of those that differ by capitals only keeps it too
  assert.equal(pulled.entities.Price_List.file, 'Price_List');
  assert.equal(pulled.entities.ORDER.file, 'ORDER');
  assert.match(pulled.entities.Order.file, /^Order~[0-9a-f]{10}$/);
  assert.match(pulled.entities['Price/List'].file, /^Price_List~[0-9a-f]{10}$/);
  assert.match(pulled.entities.CON.file, /^CON~[0-9a-f]{10}$/);
  assert.equal(readdirSync(path.join(dir, 'data')).length, names.length);

  // the names are kept: opened again, each entity finds its file
  const opened = await openExport(dir);
  for (const name of names) assert.equal(opened.dataPath(name), exp.dataPath(name), name);
  // and an entity that comes later does not take a name that is in use
  const later = await runPull({ source: memorySource({ ...tables, price_list: rows(1) }), exp: await reopen(dir, LATER), now: () => LATER });
  assert.match(later.entities.price_list.file, /^price_list~[0-9a-f]{10}$/);
  assert.equal(later.entities.Price_List.file, 'Price_List');
});

test('--full replaces a data file that was damaged', async (t) => {
  const source = memorySource({ Thing: rows(6) });
  const { dir, exp } = await pullMemory(t, source);
  writeFileSync(exp.dataPath('Thing'), `${readFileSync(exp.dataPath('Thing'), 'utf8').slice(0, 150)}\n{"id": "cut sho`);

  // a pull that builds on what is held cannot go on, and says how to mend it
  const stuck = await runPull({ source, exp: await reopen(dir, LATER), now: () => LATER });
  assert.equal(stuck.run.errors.length, 1);
  assert.match(stuck.run.errors[0].message, /is not valid JSON/);
  assert.match(stuck.run.errors[0].hint, /pull --full/);
  assert.deepEqual(dataFiles(dir), ['Thing.jsonl'], 'nothing half-written stays');

  const mended = await runPull({ source, exp: await reopen(dir, LATER), now: () => LATER, full: true });
  assert.deepEqual(mended.run.errors, []);
  assert.equal(mended.entities.Thing.count, 6);
  assert.deepEqual(await records(exp.dataPath('Thing')), rows(6));
  assert.deepEqual(mended.warnings, ['Thing: the copy held before could not be read, so it was replaced without looking for records deleted on Base44.']);
  assert.equal(mended.entities.Thing.deleted_detected, 0);
});

test('git has the last word on what it ignores', { skip: hasGit ? false : 'git is not installed' }, async (t) => {
  const repo = await tempDir(t);
  assert.equal(spawnSync('git', ['init', '-q', repo]).status, 0);
  // ignored through a pattern, which only git can read
  await writeFile(path.join(repo, '.gitignore'), '*-export/\n');
  await ensureSafeLocation(path.join(repo, 'base44-export'));
  // listed, and then taken back
  await writeFile(path.join(repo, '.gitignore'), 'base44-export/\n!base44-export/\n');
  await failure(ensureSafeLocation(path.join(repo, 'base44-export')));

  // a folder that looks like a repository to which git says nothing: the .gitignore is all there is
  const odd = await tempDir(t);
  await mkdir(path.join(odd, '.git'));
  await failure(ensureSafeLocation(path.join(odd, 'base44-export')));
  await writeFile(path.join(odd, '.gitignore'), 'base44-export/\n');
  await ensureSafeLocation(path.join(odd, 'base44-export'));
});

test('what was copied one way is not judged by what the other way can see', async (t) => {
  const all = rows(10);
  const { dir } = await pullMemory(t, memorySource({ Thing: all }));
  // the same app through a token that sees three records, none of them the newest
  const few = memorySource({ Thing: all.slice(0, 3) }, { kind: 'api', cursor: true });
  const again = await runPull({ source: few, exp: await reopen(dir, LATER), full: true, now: () => LATER });
  assert.deepEqual(again.run.errors, []);
  const exp = await openExport(dir);
  assert.equal(again.entities.Thing.count, 10, 'nothing is dropped');
  assert.equal(again.entities.Thing.deleted_detected, 0);
  assert.equal(existsSync(exp.deletedPath('Thing')), false, 'and nothing is taken for deleted');
  assert.equal(again.entities.Thing.watermark, all.at(-1).updated_date, 'the newest change held is still the newest');
  assert.equal(again.entities.Thing.first_created, toIsoUtc(all[0].created_date));
  assert.equal(again.entities.Thing.source, 'api');

  // a later record created before all the others moves the first date back
  const older = { id: 'older', created_date: '2020-01-01T00:00:00.000000', updated_date: stamp(500) };
  const more = await runPull({ source: memorySource({ Thing: [...all.slice(0, 3), older] }, { kind: 'api', cursor: true }), exp: await reopen(dir, LATER), now: () => LATER });
  assert.equal(more.entities.Thing.first_created, '2020-01-01T00:00:00.000Z');
  assert.equal(more.entities.Thing.watermark, stamp(500));
  // later runs through the Apps API ask for changes, by cursor too
  const calls = [];
  const watching = memorySource({ Thing: all.slice(0, 3) }, { kind: 'api', cursor: true });
  await runPull({ source: watching, exp: await reopen(dir, LATER), now: () => LATER });
  for (const call of watching.calls.filter((one) => one.how === 'cursor')) calls.push(call.updatedSince);
  assert.deepEqual(calls, [shiftB44Time(stamp(500), -120_000)]);
});

test('a record that comes twice is kept once, in its newest version', async (t) => {
  const source = memorySource({ Thing: [] }, { kind: 'api', cursor: true, count: false });
  const pages = {
    null: { items: [{ id: 'a', updated_date: stamp(1), v: 1 }, { id: 'b', updated_date: stamp(2), v: 1 }], next_cursor: 'two', has_more: true },
    two: { items: [{ id: 'a', updated_date: stamp(3), v: 2 }, { id: 'c', updated_date: stamp(4), v: 1 }], next_cursor: null, has_more: false },
  };
  source.cursorPage = async (entity, { cursor }) => pages[cursor];
  const { exp, pulled } = await pullMemory(t, source);
  assert.equal(pulled.entities.Thing.count, 3);
  assert.equal(pulled.run.records, 4, 'four came over the wire');
  assert.deepEqual((await records(exp.dataPath('Thing'))).map((record) => [record.id, record.v]), [['b', 1], ['a', 2], ['c', 1]]);
});

test('a table that moves while it is read is read again where the pages do not join', async (t) => {
  const table = rows(30);
  const source = memorySource({ Thing: table });
  const page = source.page;
  source.page = async (entity, options) => {
    const answer = await page(entity, options);
    // after the first page, six of the records just read are deleted: everything moves up by six
    if (table.length === 30) table.splice(0, 6);
    return answer;
  };
  const events = [];
  const { exp, pulled } = await pullMemory(t, source, { pageSize: 10, onEvent: (event) => events.push(event) });
  assert.deepEqual(pulled.run.errors, []);
  const rereads = events.filter((event) => event.type === 'reread');
  assert.ok(rereads.length >= 1);
  assert.ok(rereads.every((event) => event.entity === 'Thing' && Number.isInteger(event.skip)));
  assert.equal(pulled.entities.Thing.rereads, rereads.length);
  // every record that is still there was copied, and the count says that six are gone
  const held = new Set((await records(exp.dataPath('Thing'))).map((record) => record.id));
  for (const record of table) assert.ok(held.has(record.id), record.id);
  assert.equal(pulled.entities.Thing.source_count, 24);
  assert.equal(pulled.entities.Thing.count_match, false);
});

test('reading by position instead of by cursor is for the door, and for its first answer only', async (t) => {
  const doorError = () => Object.assign(new Failure('The door could not read A: boom'), { code: 'door_error', status: 500 });
  // the Apps API has no other way to read an entity
  const api = memorySource({ A: rows(5) }, { kind: 'api', cursor: true });
  api.cursorPage = async () => {
    throw doorError();
  };
  const first = await pullMemory(t, api);
  assert.equal(first.pulled.run.errors.length, 1);
  assert.ok(api.calls.every((call) => call.how !== 'page'));

  // a door that fails halfway through has not shown that it cannot page by cursor
  const door = memorySource({ A: rows(25) }, { cursor: true });
  const cursorPage = door.cursorPage;
  door.cursorPage = async (entity, options) => {
    if (options.cursor !== null) throw doorError();
    return cursorPage(entity, options);
  };
  const second = await pullMemory(t, door, { paging: 'cursor', pageSize: 10 });
  assert.equal(second.pulled.run.errors.length, 1);
  assert.ok(door.calls.every((call) => call.how !== 'page'));
});

test('each entity is recorded as soon as it is copied, and a fault stops the others', async (t) => {
  const boom = (source, failing) => {
    const page = source.page;
    source.page = async (entity, options) => {
      if (entity === failing) throw new TypeError('a bug, not an answer');
      await new Promise((resolve) => setImmediate(resolve));
      return page(entity, options);
    };
    return source;
  };

  // one at a time: what came before the fault is in the manifest, what comes after is not asked for
  const inTurn = boom(memorySource({ A: rows(5), B: rows(5, 'b'), C: rows(5, 'c') }), 'B');
  const dir = await tempDir(t);
  await assert.rejects(runPull({ source: inTurn, exp: await reopen(dir), concurrency: 1, now: () => NOW }), /a bug/);
  const exp = await openExport(dir);
  assert.equal(exp.manifest.entities.A.count, 5);
  assert.deepEqual(Object.keys(exp.manifest.entities), ['A']);
  assert.ok(inTurn.calls.every((call) => call.entity !== 'C'));

  // side by side: the one that is being read stops at its next page
  const sideBySide = boom(memorySource({ Long: rows(2000), B: [] }), 'B');
  const other = await tempDir(t);
  await assert.rejects(runPull({ source: sideBySide, exp: await reopen(other), concurrency: 2, pageSize: 4, now: () => NOW }), /a bug/);
  assert.ok(sideBySide.calls.length < 100, `${sideBySide.calls.length} requests, of the thousand it would take`);
  assert.deepEqual(dataFiles(other), []);
});

test('failures are listed in the order of the entities, and a count that fails does not undo a copy', async (t) => {
  const source = memorySource({ A: rows(3), B: rows(3, 'b'), C: rows(3, 'c') });
  const page = source.page;
  source.page = async (entity, options) => {
    if (entity === 'A') await new Promise((resolve) => setTimeout(resolve, 20));
    if (entity !== 'C') throw new Failure(`no ${entity}`);
    return page(entity, options);
  };
  source.count = async () => {
    throw new Failure('The door could not count.');
  };
  const { pulled, dir } = await pullMemory(t, source);
  assert.deepEqual(pulled.run.errors.map((error) => error.entity), ['A', 'B']);
  assert.equal(pulled.entities.C.count, 3);
  assert.equal(pulled.entities.C.source_count, null);
  assert.equal(pulled.entities.C.count_match, null);
  assert.deepEqual(dataFiles(dir), ['C.jsonl']);
  // a fault in the count is a fault
  source.count = async () => {
    throw new TypeError('a bug in the count');
  };
  await assert.rejects(runPull({ source, exp: await reopen(dir), full: true, now: () => NOW }), /a bug in the count/);
  assert.deepEqual(dataFiles(dir), ['C.jsonl']);
});

test('schemas are saved for the entities that are copied, and the manifest names the version that wrote it', async (t) => {
  const made = await sample(t);
  const dir = await tempDir(t);
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ ...(await openExport(made.dir)).manifest, tool_version: '0.0.1', entities: {}, runs: [] }));
  const project = await (await import('../src/scan/project.mjs')).openProject(SAMPLE_APP_DIR);
  await runPull({ source: made.source, exp: await reopen(dir), entities: ['Bike'], project, origin: { door_url: made.mock.doorUrl }, now: () => NOW });
  assert.deepEqual(readdirSync(path.join(dir, 'schemas')), ['Bike.json']);
  assert.equal((await openExport(dir)).manifest.tool_version, VERSION);
});

test('the manifest keeps the last fifty runs', async (t) => {
  const source = memorySource({ A: rows(1) });
  const dir = await tempDir(t);
  let last;
  for (let i = 0; i < 53; i += 1) last = await runPull({ source, exp: await reopen(dir), now: () => new Date(NOW.getTime() + i * 1000) });
  const { runs } = (await openExport(dir)).manifest;
  assert.equal(runs.length, 50);
  assert.deepEqual(runs.at(-1), last.run);
  assert.equal(new Set(runs.map((run) => run.id)).size, 50);
});

// ---------------------------------------------------------------- the command

const KEYS = (mock) => ({ BASE44_EXIT_DOOR_URL: mock.doorUrl, BASE44_EXIT_DOOR_KEY: DOOR_KEY });

async function cli(cwd, args, env = {}, { now = NOW, ...extra } = {}) {
  const io = fakeIo({ cwd, env, now: () => now, ...extra });
  const code = await main(['pull', ...args], io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
}

/** The stand-in with its door, and an empty folder to work in. */
async function ready(t, { entities } = {}) {
  const mock = await startMockBase44({ now: NOW });
  t.after(() => mock.close());
  mock.setDoor(renderDoor({ entities: entities ?? mock.store.entities(), version: VERSION }), DOOR_KEY);
  return { mock, cwd: await tempDir(t) };
}

test('pull without credentials says which settings to give', async (t) => {
  const cwd = await tempDir(t);
  const none = await cli(cwd, []);
  assert.equal(none.code, 2);
  assert.equal(none.out, '');
  for (const name of ['BASE44_EXIT_DOOR_URL', 'BASE44_EXIT_DOOR_KEY', 'BASE44_APP_ID', 'BASE44_ACCESS_TOKEN']) assert.match(none.err, new RegExp(name));
  assert.match(none.err, /base44-exit door/);

  const noKey = await cli(cwd, ['--door-url', 'https://pedal.example/functions/exportEntities']);
  assert.equal(noKey.code, 2);
  assert.match(noKey.err, /needs the key of your app's export function/);
  assert.match(noKey.err, /BASE44_EXIT_DOOR_KEY/);

  const noToken = await cli(cwd, ['--app-id', 'a1']);
  assert.equal(noToken.code, 2);
  assert.match(noToken.err, /needs a Base44 access token/);
  assert.match(noToken.err, /BASE44_ACCESS_TOKEN/);

  const badPaging = await cli(cwd, ['--paging', 'sideways'], { BASE44_EXIT_DOOR_URL: 'https://pedal.example/functions/x', BASE44_EXIT_DOOR_KEY: DOOR_KEY });
  assert.equal(badPaging.code, 2);
  assert.match(badPaging.err, /--paging takes skip or cursor/);
  assert.equal(existsSync(path.join(cwd, 'base44-export')), false, 'nothing was created on the way');
});

test('pull copies the app and says what it did', async (t) => {
  const { mock, cwd } = await ready(t);
  const first = await cli(cwd, ['--project', SAMPLE_APP_DIR], KEYS(mock));
  assert.equal(first.code, 0, first.err);
  assert.equal(first.err, '');
  assert.match(first.out, new RegExp(`through the door at ${mock.doorUrl.replace(/[.]/g, '\\.')}`));
  assert.match(first.out, /✓ Rental\s+1,350 records/);
  assert.match(first.out, /✓ Coupon\s+no records/);
  assert.match(first.out, /Copied 1,906 records of 9 entities into \.\/base44-export/);
  assert.match(first.out, /Next: base44-exit files/);
  assert.doesNotMatch(first.out + first.err, new RegExp(DOOR_KEY));

  const exp = await openExport(path.join(cwd, 'base44-export'));
  assert.equal(exp.manifest.entities.Rental.count, 1350);
  assert.deepEqual(exp.manifest.source, { kind: 'door', door_url: mock.doorUrl, app_id: null });
  assert.ok(existsSync(exp.schemaPath('Rental')), 'the schemas of the project were saved');
  assert.equal(doorBodies(mock).find((body) => body.entity === 'Rental').limit, 1000);

  // again: only what changed, said in a line each
  mock.store.update('Bike', mock.store.list('Bike')[0].id, { note_for_test: 'x' }, LATER);
  const second = await cli(cwd, [], KEYS(mock));
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /✓ Bike\s+24 records \(\d+ read again\)/);
  assert.match(second.out, /Checked 9 entities for changes: \d+ records read\. \.\/base44-export holds 1,906 records\./);

  // quietly
  const quiet = await cli(cwd, ['--quiet'], KEYS(mock));
  assert.equal(quiet.code, 0);
  assert.equal(quiet.out, '');

  // the lines are in columns, and each says what kind of copy it was
  assert.ok(first.out.includes('✓ Bike            24 records\n'), first.out);
  assert.match(second.out, /✓ Coupon\s+no records, nothing new\n/);
  const limited = await cli(cwd, ['--entities', 'Rental', '--last-days', 'Rental=3650'], KEYS(mock));
  assert.match(limited.out, /✓ Rental  1,350 records, changed in the last 3,650 days\n/);
  // what a run says it copied is what that run copied
  const one = await cli(cwd, ['--full', '--entities', 'Location'], KEYS(mock), { now: LATER });
  assert.match(one.out, /Copied 3 records of 1 entity into \.\/base44-export/);

  // the requests go through the fetch that the caller gave
  let fetched = 0;
  const counting = (...args) => {
    fetched += 1;
    return fetch(...args);
  };
  assert.equal((await cli(cwd, ['--entities', 'Coupon'], KEYS(mock), { fetch: counting })).code, 0);
  assert.ok(fetched >= 2);

  // a door that had too much to do is asked for less, and the user is told
  const forget = mock.onRequest((request) => {
    if (request.method === 'POST' && JSON.parse(request.body).limit === 1000) mock.failNext(1, 504);
  });
  const smaller = await cli(cwd, ['--full', '--entities', 'Bike'], KEYS(mock));
  if (typeof forget === 'function') forget();
  assert.equal(smaller.code, 0, smaller.err);
  assert.match(smaller.out, /→ Bike: Base44 could not answer that many records at once; asking for 500 at a time\./);
});

test('pull --json prints the run summary', async (t) => {
  const { mock, cwd } = await ready(t);
  const asked = mock.requests.length;
  const { code, out, err } = await cli(cwd, ['--json', '--export', 'copy', '--entities', 'Bike, Rental', '--page-size', '400', '--last-days', 'Rental=3650', '--concurrency', '1'], KEYS(mock));
  assert.equal(code, 0, err);
  const result = JSON.parse(out);
  assert.deepEqual(Object.keys(result), ['export', 'source', 'run', 'entities', 'warnings']);
  assert.equal(result.export, path.join(cwd, 'copy'));
  assert.deepEqual(result.source, { kind: 'door', door_url: mock.doorUrl, app_id: null });
  assert.equal(result.run.command, 'pull');
  assert.equal(result.run.entities, 2);
  assert.deepEqual(Object.keys(result.entities).sort(), ['Bike', 'Rental']);
  assert.equal(result.entities.Rental.last_days, 3650);
  assert.equal(result.entities.Bike.last_days, null);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.run.started_at, NOW.toISOString());
  // one entity at a time, as asked: the requests for one are not mixed with those for the other
  const order = doorBodies(mock, asked).filter((body) => body.entity !== undefined).map((body) => body.entity);
  assert.deepEqual(order.filter((entity, i) => entity !== order[i - 1]), ['Bike', 'Rental']);
  assert.deepEqual(result.entities, (await openExport(path.join(cwd, 'copy'))).manifest.entities);
  const sent = doorBodies(mock, asked).filter((body) => body.entity === 'Rental' && body.count !== true);
  assert.ok(sent.every((body) => body.limit === 400 && typeof body.updated_since === 'string'));

  // --full and --paging reach the pull
  const before = mock.requests.length;
  const full = JSON.parse((await cli(cwd, ['--json', '--export', 'copy', '--full', '--paging', 'cursor'], KEYS(mock))).out);
  assert.equal(full.run.mode, 'full');
  assert.equal(full.run.entities, 9);
  assert.ok(doorBodies(mock, before).some((body) => 'cursor' in body));
});

test('pull says which entities could not be copied, and fails', async (t) => {
  // a door that lists an entity the app does not have
  const { mock, cwd } = await ready(t, { entities: ['Bike', 'Ghost', 'Location'] });
  const plain = await cli(cwd, [], KEYS(mock));
  assert.equal(plain.code, 1);
  assert.match(plain.out, /✓ Bike\s+24 records/);
  assert.match(plain.err, /✗ Ghost\s+The door could not read Ghost: /);
  assert.match(plain.err, /1 of 3 entities could not be copied: Ghost\./);
  assert.match(plain.err, /base44-exit pull/);
  assert.equal((await openExport(path.join(cwd, 'base44-export'))).manifest.entities.Bike.count, 24, 'what could be copied was');

  const json = await cli(cwd, ['--json'], KEYS(mock));
  assert.equal(json.code, 1);
  const result = JSON.parse(json.out);
  assert.match(result.error.message, /1 of 3 entities could not be copied: Ghost\./);
  assert.equal(result.run.errors.length, 1);
  assert.equal(result.run.errors[0].entity, 'Ghost');
  assert.equal(result.entities.Bike.count, 24);

  // a name that is not served is a matter of usage
  // when nothing could be copied, nothing is said to have been
  const nothing = await cli(cwd, ['--entities', 'Ghost', '--export', 'empty'], KEYS(mock));
  assert.equal(nothing.code, 1);
  assert.doesNotMatch(nothing.out, /Copied|Checked|Next:/);
  assert.match(nothing.err, /1 of 1 entity could not be copied: Ghost\./);

  // a door that cannot page by cursor is read by position, and the user is told
  mock.setDoor(renderDoor({ entities: ['Bike'], version: VERSION }).replace('cursor: true }', 'cursor: false }'), DOOR_KEY);
  const byPosition = await cli(cwd, ['--paging', 'cursor', '--export', 'no-cursor'], KEYS(mock));
  assert.equal(byPosition.code, 0, byPosition.err);
  assert.match(byPosition.out, /→ Bike: the door could not page by cursor; reading by position\./);
  mock.setDoor(renderDoor({ entities: ['Bike', 'Ghost', 'Location'], version: VERSION }), DOOR_KEY);

  const typo = await cli(cwd, ['--entities', 'Bike,Customer'], KEYS(mock));
  assert.equal(typo.code, 2);
  assert.match(typo.err, /The door does not serve Customer\./);
  assert.match(typo.err, /It serves Bike, Ghost and Location\./);
  const days = await cli(cwd, ['--last-days', 'Customer=3'], KEYS(mock));
  assert.equal(days.code, 2);
  const blank = await cli(cwd, ['--entities', ' , '], KEYS(mock));
  assert.equal(blank.code, 2);
  assert.match(blank.err, /--entities takes the names of the entities to copy/);
});

test('pull reads through the Apps API when there is no door, and says what may be missing', async (t) => {
  const mock = await startMockBase44({ now: NOW });
  t.after(() => mock.close());
  const cwd = await tempDir(t);
  const env = { BASE44_ACCESS_TOKEN: mock.token, BASE44_API_URL: mock.apiUrl };

  const { code, out, err } = await cli(cwd, ['--app-id', SAMPLE.appId], env);
  assert.equal(code, 0, err);
  assert.match(out, new RegExp(`through the Apps API \\(app ${SAMPLE.appId}\\)`));
  assert.match(out, /✓ Customer\s+12 records/);
  assert.match(err, /! AppSetting, Customer, MaintenanceLog and Rental may be incomplete/);
  assert.match(err, /base44-exit door/);
  assert.doesNotMatch(out + err, new RegExp(mock.token));
  assert.equal((await openExport(path.join(cwd, 'base44-export'))).manifest.source.app_id, SAMPLE.appId);

  // --app-id typed on the command line is a choice, even where a door is set up
  mock.setDoor(renderDoor({ entities: mock.store.entities(), version: VERSION }), DOOR_KEY);
  const chosen = await cli(cwd, ['--app-id', SAMPLE.appId, '--export', 'by-token', '--json'], { ...env, ...KEYS(mock) });
  assert.equal(JSON.parse(chosen.out).source.kind, 'api');
  // and with both in the settings, the door is the one
  const both = await cli(cwd, ['--export', 'by-door', '--json'], { ...env, ...KEYS(mock), BASE44_APP_ID: SAMPLE.appId });
  assert.equal(JSON.parse(both.out).source.kind, 'door');
  // and so it is when both are typed
  const typed = await cli(cwd, ['--export', 'by-door', '--json', '--app-id', SAMPLE.appId, '--door-url', mock.doorUrl], { ...env, BASE44_EXIT_DOOR_KEY: DOOR_KEY });
  assert.equal(JSON.parse(typed.out).source.kind, 'door');

  // the Apps API is asked through the fetch that the caller gave
  let fetched = 0;
  const counting = (...args) => {
    fetched += 1;
    return fetch(...args);
  };
  assert.equal((await cli(cwd, ['--app-id', SAMPLE.appId, '--entities', 'Coupon', '--export', 'by-token'], env, { fetch: counting })).code, 0);
  assert.ok(fetched >= 2);
});

test('pull refuses to write personal data where git would pick it up, unless told to', { skip: hasGit ? false : 'git is not installed' }, async (t) => {
  const { mock, cwd } = await ready(t);
  assert.equal(spawnSync('git', ['init', '-q', cwd]).status, 0);
  const refused = await cli(cwd, [], KEYS(mock));
  assert.equal(refused.code, 1);
  assert.match(refused.err, /✗ base44-export is inside a git repository that does not ignore it/);
  assert.match(refused.err, /base44-exit init/);
  assert.equal(mock.requests.length, 0, 'before anything is asked');

  const forced = await cli(cwd, ['--force', '--entities', 'Bike'], KEYS(mock));
  assert.equal(forced.code, 0, forced.err);
  assert.match(forced.out, /Copied 24 records of 1 entity into \.\/base44-export/);
});
