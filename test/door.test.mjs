import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadDoor } from '../examples/mock-base44/load-door.mjs';
import { createFakeSdk } from '../examples/mock-base44/sdk.mjs';
import { SAMPLE, seedSample } from '../examples/mock-base44/seed.mjs';
import { createStore, toB44Time } from '../examples/mock-base44/store.mjs';
import { main } from '../src/cli/main.mjs';
import { renderDoor } from '../src/sources/doorfile.mjs';
import { VERSION } from '../src/version.mjs';
import { fakeIo, tempDir, writeTree } from './support/io.mjs';

const REPO = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const SAMPLE_APP = path.join(REPO, 'examples', 'sample-app');
const NOW = new Date('2026-12-01T12:00:00.000Z');
const KEY = 'door-key-for-tests-0123456789-abcdefghijklm';
const ADDRESS = 'https://pedal-and-co.base44.app/functions/exportEntities';
const CONTRACT = 'base44-exit/1';
const SAMPLE_ENTITIES = ['AppSetting', 'Bike', 'Coupon', 'Customer', 'Location', 'MaintenanceLog', 'Rental', 'Review', 'User'];
const IMPORT = "import { createClientFromRequest } from 'npm:@base44/sdk@0.8.65';";
const KEY_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const time = (raw) => Date.parse(`${raw.slice(0, 23)}Z`);
const stamp = (minutes) => toB44Time(new Date(NOW.getTime() + minutes * 60_000));

/** An SDK that notes every read the door makes, and can be told to fail. */
function watched(sdk, { failing = {} } = {}) {
  const calls = [];
  const createClientFromRequest = (req) => {
    const client = sdk.createClientFromRequest(req);
    const entities = new Proxy({}, {
      get: (_target, entity) => {
        const real = client.asServiceRole.entities[entity];
        return Object.fromEntries(
          ['filter', 'list', 'count', 'create', 'update', 'delete'].map((method) => [
            method,
            async (...args) => {
              calls.push({ entity, method, args });
              if (failing[method]) throw new Error(failing[method]);
              return real[method](...args);
            },
          ]),
        );
      },
    });
    return { ...client, asServiceRole: { entities } };
  };
  return { createClientFromRequest, calls };
}

/** The generated function, loaded the way Base44 would run it, over the sample data or over `records`. */
function door(options = {}) {
  const { entities = SAMPLE_ENTITIES, redact = true, records, failing } = options;
  // `secret: undefined` means an app with no secret at all, so a default value would be wrong here.
  const secret = Object.hasOwn(options, 'secret') ? options.secret : KEY;
  const store = createStore(records ?? seedSample({ now: NOW }).records);
  const sdk = createFakeSdk(store);
  const spy = watched(sdk, { failing });
  const source = renderDoor({ entities, redact, version: VERSION });
  const handler = loadDoor(source, {
    secrets: secret === undefined ? {} : { MIGRATION_API_KEY: secret },
    createClientFromRequest: spy.createClientFromRequest,
  });
  const call = async (body, { key = KEY, method = 'POST', raw } = {}) => {
    const headers = { 'content-type': 'application/json' };
    if (key !== null) headers['x-api-key'] = key;
    const init = { method, headers };
    if (method === 'POST') init.body = raw ?? JSON.stringify(body);
    const res = await handler(new Request(ADDRESS, init));
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
  return { call, store, sdk, calls: spy.calls, source };
}

const tiny = (count) =>
  Array.from({ length: count }, (_, i) => ({ id: `id${String(i).padStart(6, '0')}`, created_date: stamp(i), updated_date: stamp(i) }));

// ---------------------------------------------------------------- who may ask

test('the door answers only POST requests', async () => {
  const { call, calls } = door();
  const { status, body } = await call(undefined, { method: 'GET' });
  assert.equal(status, 405);
  assert.equal(body.contract, CONTRACT);
  assert.equal(body.error, 'method_not_allowed');
  assert.deepEqual(calls, []);
});

test('a door with no secret, or a short one, says it is not switched on', async () => {
  for (const secret of [undefined, '', 'x'.repeat(23)]) {
    const { call, calls } = door({ secret });
    const { status, body } = await call({}, { key: secret ?? 'anything' });
    assert.equal(status, 503, `secret: ${secret}`);
    assert.equal(body.error, 'door_not_configured');
    assert.match(body.message, /MIGRATION_API_KEY/);
    assert.deepEqual(calls, []);
  }

  const shortest = 'x'.repeat(24);
  assert.equal((await door({ secret: shortest }).call({}, { key: shortest })).status, 200);
});

test('a wrong or missing key is refused, and learns nothing', async () => {
  const { call, calls } = door();
  // (Spaces around a header's value are dropped on the way, so only one inside the key can differ.)
  for (const key of [null, '', 'wrong', KEY.slice(0, -1), `${KEY}x`, KEY.toUpperCase(), `${KEY.slice(0, 8)} ${KEY.slice(8)}`]) {
    const { status, body } = await call({ entity: 'Customer' }, { key });
    assert.equal(status, 401, `key: ${key}`);
    assert.deepEqual(Object.keys(body).sort(), ['contract', 'error', 'message']);
    assert.equal(body.error, 'unauthorized');
    assert.ok(!JSON.stringify(body).includes(KEY));
  }
  assert.deepEqual(calls, [], 'nothing was read');
});

test('a key with accented letters is compared whole', async () => {
  const secret = 'clé-très-secrète-0123456789-abc';
  const { call } = door({ secret });
  assert.equal((await call({}, { key: secret })).status, 200);
  assert.equal((await call({}, { key: 'cle-tres-secrete-0123456789-abc' })).status, 401);
  assert.equal((await call({}, { key: 'clè-très-secrète-0123456789-abc' })).status, 401);
});

// ---------------------------------------------------------------- what it serves

test('an empty request says what the door serves', async () => {
  const { call } = door();
  const { status, headers, body } = await call({});
  assert.equal(status, 200);
  assert.deepEqual(body, {
    contract: CONTRACT,
    entities: SAMPLE_ENTITIES,
    redacts: true,
    capabilities: { count: true, cursor: true },
    max_limit: 5000,
  });
  assert.equal(headers.get('cache-control'), 'no-store');

  assert.equal((await door({ redact: false }).call({})).body.redacts, false);

  // a request with no body, or one that is not JSON, is answered the same way: it is how a person checks the door by hand
  for (const raw of ['', 'hello', '[1, 2]', '"text"', 'null']) {
    assert.deepEqual((await call(undefined, { raw })).body, body, `body: ${raw}`);
  }
  // so is a request that names no entity
  assert.deepEqual((await call({ entity: null })).body, body);
});

test('an entity that is not in the list is refused, even when the app has it', async () => {
  const { call, calls } = door({ entities: ['Bike', 'User'] });
  for (const entity of ['Rental', 'Nope', 'constructor', '__proto__', 'toString', 5, ['Bike'], '']) {
    const { status, body } = await call({ entity });
    assert.equal(status, 400, `entity: ${JSON.stringify(entity)}`);
    assert.equal(body.error, 'unknown_entity');
    assert.deepEqual(body.entities, ['Bike', 'User']);
  }
  assert.deepEqual(calls, []);

  assert.equal((await call({ entity: 'Bike' })).status, 200);
});

// ---------------------------------------------------------------- reading

test('a walk through Rental in pages of 100 returns every record once, oldest change first', async () => {
  const { call, calls } = door();
  const pages = [];
  for (let skip = 0, more = true; more; ) {
    assert.ok(pages.length < 30, 'the walk comes to an end');
    const { status, body } = await call({ entity: 'Rental', limit: 100, skip });
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(body).sort(), ['contract', 'entity', 'has_more', 'items', 'next_skip', 'redacted']);
    assert.equal(body.entity, 'Rental');
    assert.equal(body.next_skip, skip + body.items.length);
    pages.push(body);
    more = body.has_more;
    skip = body.next_skip;
  }

  assert.equal(pages.length, 14);
  assert.deepEqual(pages.map((page) => page.items.length), [...Array(13).fill(100), 50]);
  assert.deepEqual(pages.map((page) => page.has_more), [...Array(13).fill(true), false]);

  const items = pages.flatMap((page) => page.items);
  assert.equal(new Set(items.map((item) => item.id)).size, 1350);
  for (let i = 1; i < items.length; i++) assert.ok(time(items[i - 1].updated_date) <= time(items[i].updated_date), `row ${i}`);

  // one row more than asked is read, to know whether there is another page
  assert.deepEqual(calls[0], { entity: 'Rental', method: 'filter', args: [{}, 'updated_date', 101, 0] });
  assert.ok(calls.every((call) => call.method === 'filter'));
});

test('records come back exactly as they are stored', async () => {
  const { call, store } = door();
  const { body } = await call({ entity: 'Customer', limit: 5000 });
  assert.equal(body.items.length, 180);
  const stored = new Map(store.list('Customer').map((row) => [row.id, row]));
  for (const item of body.items) assert.deepEqual(item, stored.get(item.id));
  assert.deepEqual(body.redacted, []);
});

test('updated_since returns only the records changed later', async () => {
  const { call, store, calls } = door();
  const sorted = store.list('Rental').map((row) => row.updated_date).sort((a, b) => time(a) - time(b));
  const since = sorted[999];
  const later = sorted.filter((value) => time(value) > time(since)).length;
  assert.ok(later > 0 && later < 1350);

  const { body } = await call({ entity: 'Rental', limit: 5000, updated_since: since });
  assert.equal(body.items.length, later);
  assert.ok(body.items.every((item) => time(item.updated_date) > time(since)));
  assert.equal(body.has_more, false);
  assert.deepEqual(calls[0].args[0], { updated_date: { $gt: since } }, 'the time is sent back exactly as it was received');

  assert.equal((await call({ entity: 'Rental', count: true, updated_since: since })).body.count, later);
});

test('count returns how many records an entity has now', async () => {
  const { call } = door();
  for (const [entity, count] of Object.entries(SAMPLE.counts)) {
    assert.deepEqual((await call({ entity, count: true })).body, { contract: CONTRACT, entity, count }, entity);
  }
});

test('when the SDK cannot count, the door counts by reading', async () => {
  const broken = door({ failing: { count: 'count is not available' } });
  assert.deepEqual((await broken.call({ entity: 'Rental', count: true })).body, { contract: CONTRACT, entity: 'Rental', count: 1350 });
  assert.deepEqual((await broken.call({ entity: 'Coupon', count: true })).body, { contract: CONTRACT, entity: 'Coupon', count: 0 });

  // with updated_since, only the records changed later are counted
  const dates = broken.store.list('Rental').map((row) => row.updated_date).sort((a, b) => time(a) - time(b));
  const later = dates.filter((value) => time(value) > time(dates[999])).length;
  assert.ok(later > 0 && later < 1350);
  assert.equal((await broken.call({ entity: 'Rental', count: true, updated_since: dates[999] })).body.count, later);

  // more records than one request can return
  const big = door({ entities: ['Thing'], records: { Thing: tiny(5001) }, failing: { count: 'no' } });
  assert.equal((await big.call({ entity: 'Thing', count: true })).body.count, 5001);
});

test('a walk with cursors returns every record once', async () => {
  const { call, calls } = door();
  const items = [];
  let cursor = null;
  let requests = 0;
  for (;;) {
    assert.ok(requests < 30, 'the walk comes to an end');
    const { status, body } = await call({ entity: 'Rental', cursor, limit: 200 });
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(body).sort(), ['contract', 'entity', 'has_more', 'items', 'next_cursor', 'redacted']);
    items.push(...body.items);
    requests++;
    if (!body.has_more) {
      assert.equal(body.next_cursor, null);
      break;
    }
    assert.equal(typeof body.next_cursor, 'string');
    cursor = body.next_cursor;
  }
  assert.equal(requests, 7);
  assert.equal(new Set(items.map((item) => item.id)).size, 1350);
  for (let i = 1; i < items.length; i++) assert.ok(time(items[i - 1].updated_date) <= time(items[i].updated_date), `row ${i}`);
  assert.deepEqual(calls[0], { entity: 'Rental', method: 'filter', args: [{}, { cursor: null, limit: 200, sort: 'updated_date' }] });
});

test('limit is kept between 1 and 5,000, and is 1,000 when it is not a number', async () => {
  const { call, calls } = door();
  const asked = async (body) => {
    calls.length = 0;
    const answer = await call({ entity: 'Rental', ...body });
    assert.equal(answer.status, 200);
    return { rows: answer.body.items.length, sdk: calls[0].args };
  };

  assert.deepEqual(await asked({ limit: 0 }), { rows: 1, sdk: [{}, 'updated_date', 2, 0] });
  assert.deepEqual(await asked({ limit: -3 }), { rows: 1, sdk: [{}, 'updated_date', 2, 0] });
  assert.deepEqual(await asked({ limit: 2.9 }), { rows: 2, sdk: [{}, 'updated_date', 3, 0] });
  assert.deepEqual(await asked({ limit: '25' }), { rows: 25, sdk: [{}, 'updated_date', 26, 0] });
  assert.deepEqual(await asked({ limit: 999999 }), { rows: 1350, sdk: [{}, 'updated_date', 5000, 0] });
  for (const limit of ['x', null, undefined, '', {}, []]) {
    assert.deepEqual(await asked({ limit }), { rows: 1000, sdk: [{}, 'updated_date', 1001, 0] }, `limit: ${JSON.stringify(limit)}`);
  }
  assert.deepEqual((await asked({ limit: 999999, cursor: null })).sdk, [{}, { cursor: null, limit: 5000, sort: 'updated_date' }]);
  assert.deepEqual((await asked({ limit: 10, skip: -5 })).sdk, [{}, 'updated_date', 11, 0]);
  assert.deepEqual((await asked({ limit: 10, skip: '40' })).sdk, [{}, 'updated_date', 11, 40]);
});

test('a full page of 5,000 always says there may be more', async () => {
  for (const [count, second] of [[5000, 0], [5001, 1]]) {
    const { call } = door({ entities: ['Thing'], records: { Thing: tiny(count) } });
    const first = (await call({ entity: 'Thing', limit: 5000 })).body;
    assert.equal(first.items.length, 5000);
    assert.equal(first.has_more, true);
    assert.equal(first.next_skip, 5000);
    const last = (await call({ entity: 'Thing', limit: 5000, skip: first.next_skip })).body;
    assert.equal(last.items.length, second);
    assert.equal(last.has_more, false);
  }
});

// ---------------------------------------------------------------- secrets in the data

test('values of secret-looking fields are replaced, and the door says which fields', async () => {
  const { call, store } = door();
  const { body } = await call({ entity: 'AppSetting' });
  assert.equal(body.items.length, 4);
  const stored = new Map(store.list('AppSetting').map((row) => [row.id, row]));
  for (const item of body.items) {
    const before = stored.get(item.id);
    // a record without the field, or with an empty one, has nothing to hide
    assert.equal(item.api_token, before.api_token ? '[redacted]' : before.api_token);
    assert.deepEqual({ ...item, api_token: null }, { ...before, api_token: null }, 'nothing else changed');
  }
  assert.equal(body.items.filter((item) => item.api_token === '[redacted]').length, 2);
  // "key" alone is the name of an ordinary field, as in a table of settings
  assert.ok(body.items.every((item) => item.key === stored.get(item.id).key));
  assert.deepEqual(body.redacted, ['api_token']);
  assert.ok(!JSON.stringify(body).includes('demo-token'));

  // a page read with a cursor is treated the same way
  const byCursor = (await call({ entity: 'AppSetting', cursor: null })).body;
  assert.deepEqual(byCursor.items, body.items);
  assert.deepEqual(byCursor.redacted, ['api_token']);
});

const ODD = {
  id: 'a1',
  created_date: stamp(0),
  updated_date: stamp(0),
  name: 'plain',
  secretary: 'Anna',
  tokens_used: 12,
  keyword: 'bike',
  passport_number: 'X123',
  password: 'hunter2',
  passwordHash: 'abc',
  Passwd: 'old',
  apiKey: 'k-1',
  API_KEY: 'k-2',
  apikey: 'k-3',
  authtoken: 'k-4',
  'api-key': 'k-5',
  'Api Key': 'k-6',
  client_secret: 's',
  accessToken: 't',
  refresh_token: 'r',
  'private-key': 'p',
  privateKey: 'p2',
  private_key: 'p3',
  'door token': 'spaced',
  pin_token: 1234,
  zero_token: 0,
  empty_token: '',
  null_token: null,
  flag_token: true,
  nested: { smtp: { password: 'x', host: 'mail.example' }, list: [{ token: 'y', label: 'z' }, { token: '', label: 'w' }] },
  credentials: { secret: { id: 'i', value: ['v1', 2], on: false } },
};

test('secret-looking names are found at any depth, and nothing else is touched', async () => {
  const { call } = door({ entities: ['Thing'], records: { Thing: [structuredClone(ODD)] } });
  const { body } = await call({ entity: 'Thing' });
  const R = '[redacted]';

  assert.deepEqual(body.items, [
    {
      ...ODD,
      password: R,
      passwordHash: R,
      Passwd: R,
      apiKey: R,
      API_KEY: R,
      apikey: R,
      authtoken: R,
      'api-key': R,
      'Api Key': R,
      client_secret: R,
      accessToken: R,
      refresh_token: R,
      'private-key': R,
      privateKey: R,
      private_key: R,
      'door token': R,
      pin_token: R,
      zero_token: R,
      nested: { smtp: { password: R, host: 'mail.example' }, list: [{ token: R, label: 'z' }, { token: '', label: 'w' }] },
      credentials: { secret: { id: R, value: [R, R], on: false } },
    },
  ]);
  const hidden = [
    'API_KEY',
    'Api Key',
    'Passwd',
    'accessToken',
    'api-key',
    'apiKey',
    'apikey',
    'authtoken',
    'client_secret',
    'credentials.secret',
    'door token',
    'nested.list.token',
    'nested.smtp.password',
    'password',
    'passwordHash',
    'pin_token',
    'private-key',
    'privateKey',
    'private_key',
    'refresh_token',
    'zero_token',
  ];
  assert.deepEqual(body.redacted, [...hidden].sort(), 'each field once, in the order of a sorted list');
});

test('with redaction off, every value comes through', async () => {
  const { call } = door({ entities: ['Thing', 'AppSetting'], redact: false, records: { Thing: [structuredClone(ODD)], AppSetting: seedSample({ now: NOW }).records.AppSetting } });
  const thing = (await call({ entity: 'Thing' })).body;
  assert.deepEqual(thing.items, [ODD]);
  assert.deepEqual(thing.redacted, []);
  assert.ok(JSON.stringify((await call({ entity: 'AppSetting' })).body).includes('demo-token'));
});

// ---------------------------------------------------------------- when things go wrong

test('an error from the SDK is answered as door_error, in one sentence', async () => {
  const { call } = door({ failing: { filter: 'The database did not answer.' } });
  const { status, body } = await call({ entity: 'Rental' });
  assert.equal(status, 500);
  assert.deepEqual(body, { contract: CONTRACT, error: 'door_error', message: 'The database did not answer.' });

  // an entity in the list that the app does not have
  const ghost = await door({ entities: ['Ghost', 'User'] }).call({ entity: 'Ghost' });
  assert.equal(ghost.status, 500);
  assert.equal(ghost.body.error, 'door_error');
  assert.match(ghost.body.message, /Ghost/);
  assert.ok(!JSON.stringify(ghost.body).includes('\n    at '));

  // only the first line of a long complaint, and not all of it
  const wordy = await door({ failing: { filter: `Query failed.\n  at line 2\n  at line 3` } }).call({ entity: 'Rental' });
  assert.equal(wordy.body.message, 'Query failed.');
  const endless = await door({ failing: { filter: 'x'.repeat(5000) } }).call({ entity: 'Rental' });
  assert.equal(endless.body.message, 'x'.repeat(300));
});

test('an answer from the SDK that is not what was asked for is an error, not an empty page', async () => {
  const ask = async (filter, body) => {
    const handler = loadDoor(renderDoor({ entities: ['Thing'], version: VERSION }), {
      secrets: { MIGRATION_API_KEY: KEY },
      createClientFromRequest: () => ({ asServiceRole: { entities: { Thing: { filter, count: async () => 'many' } } } }),
    });
    const res = await handler(new Request(ADDRESS, { method: 'POST', headers: { 'x-api-key': KEY }, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };

  // a list where a page with a cursor was expected, and the other way round
  for (const [filter, body] of [
    [async () => [{ id: 'a' }], { entity: 'Thing', cursor: null }],
    [async () => ({ items: [{ id: 'a' }] }), { entity: 'Thing' }],
    [async () => null, { entity: 'Thing', count: true }],
  ]) {
    const answer = await ask(filter, body);
    assert.equal(answer.status, 500, JSON.stringify(body));
    assert.equal(answer.body.error, 'door_error');
    assert.match(answer.body.message, /SDK/);
  }

  // a page that says there is more but gives no cursor to go on with would never end
  const stuck = await ask(async () => ({ items: [{ id: 'a' }], has_more: true, next_cursor: null }), { entity: 'Thing', cursor: null });
  assert.equal(stuck.status, 200);
  assert.equal(stuck.body.has_more, false);
  assert.equal(stuck.body.next_cursor, null);
});

test('the door never writes', async () => {
  const { call, sdk, calls } = door();
  await call({});
  for (const entity of SAMPLE_ENTITIES) {
    assert.equal((await call({ entity, limit: 50 })).status, 200);
    assert.equal((await call({ entity, cursor: null, limit: 50 })).status, 200);
    assert.equal((await call({ entity, count: true })).status, 200);
  }
  assert.equal(calls.length, SAMPLE_ENTITIES.length * 3);
  assert.deepEqual([...new Set(calls.map((call) => call.method))].sort(), ['count', 'filter']);
  assert.deepEqual(sdk.writes, []);
});

// ---------------------------------------------------------------- the file itself

test('the generated file is plain JavaScript with one import, the pinned SDK', () => {
  const source = renderDoor({ entities: ['Bike', 'User'], functionName: 'dataDoor', version: '9.9.9' });
  const lines = source.split('\n');

  assert.deepEqual(lines.filter((line) => /^\s*import\b/.test(line)), [IMPORT]);
  assert.doesNotThrow(() => new Function('Deno', 'createClientFromRequest', lines.filter((line) => line !== IMPORT).join('\n')));
  assert.doesNotMatch(source, /__[A-Z_]+__/, 'no placeholder is left');
  assert.ok(source.endsWith('\n'));
  assert.ok(source.includes('const ENTITIES = [\n  "Bike",\n  "User"\n];'), 'one entity per line, so the list is easy to read and to change');
  assert.ok(source.includes('base44-exit 9.9.9'));
  assert.ok(source.includes('dataDoor'));
  assert.ok(source.includes('MIGRATION_API_KEY'));
  assert.doesNotMatch(source, /\.(create|update|delete|bulkCreate|deleteMany|updateMany)\s*\(/, 'no call that writes');
  assert.deepEqual(lines.filter((line) => line.length > 120), [], 'every line fits a code editor');

  // the same input gives the same file, byte for byte
  assert.equal(renderDoor({ entities: ['Bike', 'User'], functionName: 'dataDoor', version: '9.9.9' }), source);
  assert.ok(renderDoor({ entities: ['Bike'], version: VERSION }).includes('exportEntities'));
  assert.ok(renderDoor({ entities: ['Bike'], redact: false, version: VERSION }).includes('const REDACT = false;'));
});

test('an entity name cannot put code into the file', async () => {
  const odd = ['O\'Brien"; throw new Error("in") //', 'back\\slash\nnew line', '</script>', '${process.exit(1)}', '`tick`', 'User'];
  const records = Object.fromEntries(odd.map((name) => [name, tiny(2)]));
  const { call } = door({ entities: odd, records });
  assert.deepEqual((await call({})).body.entities, odd);
  assert.equal((await call({ entity: odd[0] })).body.items.length, 2);
});

test('renderDoor needs at least one entity name, and a version', () => {
  assert.throws(() => renderDoor({ entities: [], version: VERSION }), /entit/i);
  assert.throws(() => renderDoor({ entities: ['Bike', ''], version: VERSION }), /entit/i);
  assert.throws(() => renderDoor({ entities: ['Bike', 7], version: VERSION }), /entit/i);
  assert.throws(() => renderDoor({ entities: ['Bike'] }), /version/i);
  assert.throws(() => renderDoor({ entities: ['Bike'], functionName: 'bad name', version: VERSION }), /name/i);
});

// ---------------------------------------------------------------- the command

/** A working folder that holds a copy of the sample app as `my-app`. */
async function workspace(t, { app = true, files = {} } = {}) {
  const cwd = await tempDir(t);
  if (app) await cp(SAMPLE_APP, path.join(cwd, 'my-app'), { recursive: true });
  await writeTree(cwd, files);
  return cwd;
}

const run = async (cwd, args, env = {}) => {
  const io = fakeIo({ cwd, env, now: () => NOW });
  const code = await main(args, io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
};

const envOf = (cwd) => Object.fromEntries(
  readFileSync(path.join(cwd, '.env'), 'utf8').split('\n').filter((line) => line.includes('=')).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
);

const DOOR_FILE = 'my-app/base44/functions/exportEntities/entry.ts';

test('door writes the function for the entities the scan found', async (t) => {
  const cwd = await workspace(t);
  const { code, out, err } = await run(cwd, ['door', 'my-app']);
  assert.equal(code, 0);
  assert.equal(err, '');

  const written = readFileSync(path.join(cwd, DOOR_FILE), 'utf8');
  assert.equal(written, renderDoor({ entities: SAMPLE_ENTITIES, version: VERSION }));

  // it runs, and serves the nine entities
  const store = createStore(seedSample({ now: NOW }).records);
  const handler = loadDoor(written, { secrets: { MIGRATION_API_KEY: KEY }, createClientFromRequest: createFakeSdk(store).createClientFromRequest });
  const answer = await handler(new Request(ADDRESS, { method: 'POST', headers: { 'x-api-key': KEY }, body: '{}' }));
  assert.deepEqual((await answer.json()).entities, SAMPLE_ENTITIES);

  // what the person reads: the file, the entities, and the three steps
  assert.ok(out.includes(DOOR_FILE));
  assert.match(out, /9 entities/);
  for (const name of SAMPLE_ENTITIES) assert.ok(out.includes(name), name);
  for (const step of [/^\s*1\. /m, /^\s*2\. /m, /^\s*3\. /m, /MIGRATION_API_KEY/, /BASE44_EXIT_DOOR_KEY/, /\.env/, /\/functions\/exportEntities/, /[Pp]ublish/, /base44-exit pull/]) {
    assert.match(out, step);
  }
  assert.doesNotMatch(out, /^\s*4\. /m);
  assert.ok(out.includes(`Wrote ${DOOR_FILE}`));
  assert.match(out, /^  It reads 9 entities and writes nothing: /m);
  assert.match(out, /"\[redacted\]"/);
  assert.match(out, /Saved the door's key in \.env as BASE44_EXIT_DOOR_KEY/);
  assert.match(out, /\.env was added to \.gitignore/);
  assert.deepEqual(out.split('\n').filter((line) => line.length > 100), []);
  assert.ok(!out.includes(cwd), 'paths are shown the way they are typed from the working folder');

  // the key is in .env and nowhere on the screen
  const key = envOf(cwd).BASE44_EXIT_DOOR_KEY;
  assert.match(key, KEY_SHAPE);
  assert.ok(!out.includes(key));
});

test('the key is saved once, in a .env only its owner can read, and .env is kept out of git', async (t) => {
  const cwd = await workspace(t);
  assert.equal((await run(cwd, ['door', 'my-app'])).code, 0);

  const first = readFileSync(path.join(cwd, '.env'), 'utf8');
  assert.match(first, /^BASE44_EXIT_DOOR_KEY=[A-Za-z0-9_-]{43}\n$/, 'one line, and nothing before it');
  if (process.platform !== 'win32') assert.equal(statSync(path.join(cwd, '.env')).mode & 0o777, 0o600);
  assert.deepEqual(readFileSync(path.join(cwd, '.gitignore'), 'utf8').split('\n').filter(Boolean), ['.env']);

  // a second run keeps the key: the secret may already be in Base44
  const again = await run(cwd, ['door', 'my-app']);
  assert.equal(again.code, 0);
  assert.equal(readFileSync(path.join(cwd, '.env'), 'utf8'), first);
  assert.deepEqual(readFileSync(path.join(cwd, '.gitignore'), 'utf8').split('\n').filter(Boolean), ['.env']);
  assert.ok(again.out.includes(`${DOOR_FILE} is already the file this command writes`));
  assert.doesNotMatch(again.out, /Wrote/);
  assert.match(again.out, /BASE44_EXIT_DOOR_KEY is already set, so it was kept/);
  assert.doesNotMatch(again.out, /added to \.gitignore/);
});

test('door adds its key to a .env that is already there, and leaves the rest alone', async (t) => {
  const cwd = await workspace(t, { files: { '.env': 'SUPABASE_URL=https://abc.supabase.co', '.gitignore': 'node_modules/\n/.env\n' } });
  const { code, out } = await run(cwd, ['door', 'my-app']);
  assert.equal(code, 0);
  assert.doesNotMatch(out, /added to \.gitignore/, 'it was not');

  const lines = readFileSync(path.join(cwd, '.env'), 'utf8').split('\n');
  assert.equal(lines[0], 'SUPABASE_URL=https://abc.supabase.co');
  assert.match(envOf(cwd).BASE44_EXIT_DOOR_KEY, KEY_SHAPE);
  if (process.platform !== 'win32') assert.equal(statSync(path.join(cwd, '.env')).mode & 0o777, 0o600);
  assert.equal(readFileSync(path.join(cwd, '.gitignore'), 'utf8'), 'node_modules/\n/.env\n', '.env was already ignored');
});

test('an empty BASE44_EXIT_DOOR_KEY= line, as in a copy of .env.example, is filled in where it stands', async (t) => {
  const cwd = await workspace(t, { files: { '.env': '# door\nBASE44_EXIT_DOOR_URL=\nBASE44_EXIT_DOOR_KEY=\nSUPABASE_URL=\n' } });
  assert.equal((await run(cwd, ['door', 'my-app'])).code, 0);

  const lines = readFileSync(path.join(cwd, '.env'), 'utf8').split('\n');
  assert.deepEqual([lines[0], lines[1], lines[3], lines[4]], ['# door', 'BASE44_EXIT_DOOR_URL=', 'SUPABASE_URL=', '']);
  assert.match(lines[2], /^BASE44_EXIT_DOOR_KEY=[A-Za-z0-9_-]{43}$/);
  assert.equal(lines.length, 5, 'the name is in the file once');

  // the same for a line that holds a pair of empty quotes
  const quoted = await workspace(t, { files: { '.env': 'BASE44_EXIT_DOOR_KEY=""\nSUPABASE_URL=\n' } });
  assert.equal((await run(quoted, ['door', 'my-app'])).code, 0);
  assert.match(readFileSync(path.join(quoted, '.env'), 'utf8'), /^BASE44_EXIT_DOOR_KEY=[A-Za-z0-9_-]{43}\nSUPABASE_URL=\n$/);
});

test('a key that is already set is kept, wherever it comes from', async (t) => {
  // from the environment: no .env is written
  const cwd = await workspace(t);
  const fromEnv = await run(cwd, ['door', 'my-app', '--json'], { BASE44_EXIT_DOOR_KEY: KEY });
  assert.equal(fromEnv.code, 0);
  assert.equal(existsSync(path.join(cwd, '.env')), false);
  assert.equal(JSON.parse(fromEnv.out).key_written_to, null);
  assert.match(JSON.parse(fromEnv.out).steps[1], /the BASE44_EXIT_DOOR_KEY you already have/);
  assert.ok(!fromEnv.out.includes(KEY));

  // from another file given with --env-file
  const other = await workspace(t, { files: { 'secrets/local.env': `BASE44_EXIT_DOOR_KEY=${KEY}\n` } });
  const fromFile = await run(other, ['door', 'my-app', '--env-file', 'secrets/local.env']);
  assert.equal(fromFile.code, 0);
  assert.equal(existsSync(path.join(other, '.env')), false);
  assert.equal(readFileSync(path.join(other, 'secrets/local.env'), 'utf8'), `BASE44_EXIT_DOOR_KEY=${KEY}\n`);

  // --no-env prints a key it has just made, never one that was already there
  const shown = await run(cwd, ['door', 'my-app', '--no-env', '--json'], { BASE44_EXIT_DOOR_KEY: KEY });
  assert.equal(shown.code, 0);
  assert.ok(!shown.out.includes(KEY));
  assert.equal(Object.hasOwn(JSON.parse(shown.out), 'key'), false);
});

test('with --env-file, a new key is saved in that file: it is where the next command will look', async (t) => {
  const cwd = await workspace(t, { files: { 'secrets/local.env': 'SUPABASE_URL=https://abc.supabase.co\n' } });
  const result = JSON.parse((await run(cwd, ['door', 'my-app', '--env-file', 'secrets/local.env', '--json'])).out);

  assert.equal(result.key_written_to, 'secrets/local.env');
  assert.equal(existsSync(path.join(cwd, '.env')), false);
  assert.match(readFileSync(path.join(cwd, 'secrets/local.env'), 'utf8'), /^SUPABASE_URL=https:\/\/abc\.supabase\.co\nBASE44_EXIT_DOOR_KEY=[A-Za-z0-9_-]{43}\n$/);
  assert.deepEqual(readFileSync(path.join(cwd, '.gitignore'), 'utf8').split('\n').filter(Boolean), ['secrets/local.env']);
  assert.match(result.steps[1], /secrets\/local\.env/);
});

test('a key the door would refuse is reported before anything is written', async (t) => {
  const cwd = await workspace(t);
  const { code, err } = await run(cwd, ['door', 'my-app'], { BASE44_EXIT_DOOR_KEY: 'too-short' });
  assert.equal(code, 1);
  assert.match(err, /BASE44_EXIT_DOOR_KEY/);
  assert.match(err, /24/);
  assert.ok(!err.includes('too-short'));
  assert.equal(existsSync(path.join(cwd, DOOR_FILE)), false);
});

test('door refuses to replace a function file that is different, unless --force', async (t) => {
  const cwd = await workspace(t, { files: { [DOOR_FILE]: '// my own version\n' } });

  const refused = await run(cwd, ['door', 'my-app']);
  assert.equal(refused.code, 1);
  assert.ok(refused.err.includes(DOOR_FILE));
  assert.match(refused.err, /--force/);
  assert.equal(readFileSync(path.join(cwd, DOOR_FILE), 'utf8'), '// my own version\n');
  assert.equal(existsSync(path.join(cwd, '.env')), false, 'nothing else was written either');

  const forced = await run(cwd, ['door', 'my-app', '--force']);
  assert.equal(forced.code, 0);
  assert.equal(readFileSync(path.join(cwd, DOOR_FILE), 'utf8'), renderDoor({ entities: SAMPLE_ENTITIES, version: VERSION }));
});

test('--no-env writes no .env and prints the key', async (t) => {
  const cwd = await workspace(t);
  const { code, out } = await run(cwd, ['door', 'my-app', '--no-env']);
  assert.equal(code, 0);
  assert.equal(existsSync(path.join(cwd, '.env')), false);
  assert.equal(existsSync(path.join(cwd, '.gitignore')), false);
  const shown = out.split('\n').map((line) => line.trim()).filter((line) => KEY_SHAPE.test(line));
  assert.equal(shown.length, 1);
  assert.match(out, /MIGRATION_API_KEY/);

  const json = JSON.parse((await run(cwd, ['door', 'my-app', '--no-env', '--json'])).out);
  assert.match(json.key, KEY_SHAPE);
  assert.notEqual(json.key, shown[0], 'a key that was not saved is made anew each time');
  assert.equal(json.key_written_to, null);
  assert.match(json.steps[1], /the key shown here, which is saved nowhere/);
});

test('a key that cannot be saved, or a file that cannot be written, is a plain failure that says what to do', async (t) => {
  // a folder called .env stands where the file would go
  const cwd = await workspace(t, { files: { '.env/pyvenv.cfg': 'home = /usr/bin\n' } });
  const unsaved = await run(cwd, ['door', 'my-app']);
  assert.equal(unsaved.code, 1);
  assert.match(unsaved.err, /could not be saved in \.env/);
  assert.match(unsaved.err, /--no-env/);
  assert.doesNotMatch(unsaved.err, /\n\s+at /, 'no stack trace');

  // a file stands where a folder would be needed
  const blocked = await workspace(t, { files: { blocked: 'x' } });
  const unwritten = await run(blocked, ['door', 'my-app', '--out', 'blocked/door.ts']);
  assert.equal(unwritten.code, 1);
  assert.match(unwritten.err, /blocked\/door\.ts could not be written/);
  assert.match(unwritten.err, /--out/);
  assert.equal(existsSync(path.join(blocked, '.env')), false);
});

test('--entities works with no project, and always includes User', async (t) => {
  const cwd = await workspace(t, { app: false });
  const { code, out } = await run(cwd, ['door', '--entities', 'Order, Customer,Order,,', '--json']);
  assert.equal(code, 0);
  const result = JSON.parse(out);

  assert.deepEqual(Object.keys(result).sort(), ['entities', 'file', 'key_written_to', 'steps']);
  assert.deepEqual(result.entities, ['Order', 'Customer', 'User']);
  assert.equal(result.file, 'base44/functions/exportEntities/entry.ts');
  assert.equal(result.key_written_to, '.env');
  assert.equal(readFileSync(path.join(cwd, result.file), 'utf8'), renderDoor({ entities: ['Order', 'Customer', 'User'], version: VERSION }));

  assert.equal(result.steps.length, 3);
  assert.ok(result.steps[0].includes('base44/functions/exportEntities/entry.ts'));
  assert.match(result.steps[0], /GitHub/);
  assert.match(result.steps[0], /paste/);
  assert.match(result.steps[1], /MIGRATION_API_KEY/);
  assert.match(result.steps[1], /BASE44_EXIT_DOOR_KEY/);
  assert.match(result.steps[2], /[Pp]ublish/);
  assert.match(result.steps[2], /\/functions\/exportEntities/);
  assert.match(result.steps[2], /BASE44_EXIT_DOOR_URL/);
  assert.ok(!JSON.stringify(result).includes(envOf(cwd).BASE44_EXIT_DOOR_KEY));

  // the list can also narrow what a project's door serves
  const withApp = await workspace(t);
  const narrowed = JSON.parse((await run(withApp, ['door', 'my-app', '--entities', 'Bike', '--json'])).out);
  assert.deepEqual(narrowed.entities, ['Bike', 'User']);
  assert.equal(narrowed.file, DOOR_FILE);

  // one entity is "1 entity"
  const alone = await workspace(t, { app: false });
  assert.match((await run(alone, ['door', '--entities', 'User'])).out, /It reads 1 entity and writes nothing: User$/m);
});

test('--function, --out and --no-redact shape the file', async (t) => {
  const cwd = await workspace(t);

  const named = JSON.parse((await run(cwd, ['door', 'my-app', '--function', 'dataDoor', '--no-redact', '--json'])).out);
  assert.equal(named.file, 'my-app/base44/functions/dataDoor/entry.ts');
  assert.match(named.steps[2], /\/functions\/dataDoor/);
  const source = readFileSync(path.join(cwd, named.file), 'utf8');
  assert.equal(source, renderDoor({ entities: SAMPLE_ENTITIES, redact: false, functionName: 'dataDoor', version: VERSION }));

  const placed = JSON.parse((await run(cwd, ['door', 'my-app', '--out', 'elsewhere/door.ts', '--json'])).out);
  assert.equal(placed.file, 'elsewhere/door.ts');
  assert.ok(existsSync(path.join(cwd, 'elsewhere/door.ts')));
  assert.equal(existsSync(path.join(cwd, DOOR_FILE)), false);

  // a place outside the working folder is shown whole
  const outside = path.join(await tempDir(t), 'door.ts');
  assert.equal(JSON.parse((await run(cwd, ['door', 'my-app', '--out', outside, '--json'])).out).file, outside);
  assert.ok(existsSync(outside));

  const blank = await run(cwd, ['door', 'my-app', '--out', '']);
  assert.equal(blank.code, 2);
  assert.match(blank.err, /--out was given no value/);

  // what is printed says whether secrets are hidden
  assert.match((await run(cwd, ['door', 'my-app', '--no-redact'])).out, /sent as they are \(--no-redact\)/);

  for (const name of ['../up', 'bad name', '', 'a/b', '.hidden']) {
    const { code, err } = await run(cwd, ['door', 'my-app', '--function', name]);
    assert.equal(code, 2, `name: ${name}`);
    assert.match(err, /--function/);
  }
});

test('--print prints the function and writes nothing', async (t) => {
  const cwd = await workspace(t);
  const { code, out, err } = await run(cwd, ['door', 'my-app', '--print']);
  assert.equal(code, 0);
  assert.equal(out, renderDoor({ entities: SAMPLE_ENTITIES, version: VERSION }));
  assert.equal(err, '');
  assert.deepEqual(readdirSync(cwd), ['my-app']);
  assert.equal(existsSync(path.join(cwd, DOOR_FILE)), false);

  // --quiet silences the commentary, not the thing that was asked for
  assert.equal((await run(cwd, ['door', 'my-app', '--print', '--quiet'])).out, out);

  // with --json the function is in the result, and standard output is still one JSON document
  const json = JSON.parse((await run(cwd, ['door', 'my-app', '--print', '--json'])).out);
  assert.equal(json.source, out);
  assert.equal(json.file, null);
  assert.equal(json.key_written_to, null);
  assert.equal(json.steps.length, 3);
  assert.match(json.steps[0], /save it as base44\/functions\/exportEntities\/entry\.ts/);
  assert.ok(!json.steps[0].includes('null'));
  assert.match(json.steps[1], /a key of your own, 24 characters or longer/);
  assert.deepEqual(readdirSync(cwd), ['my-app']);

  // printing and writing a file are two different wishes
  const both = await run(cwd, ['door', 'my-app', '--print', '--out', 'door.ts']);
  assert.equal(both.code, 2);
  assert.match(both.err, /--print/);
  assert.match(both.err, /--out/);
});

test('the function file goes where the project keeps its functions', async (t) => {
  const order = JSON.stringify({ name: 'Order', type: 'object', properties: { title: { type: 'string' } } });
  const pkg = JSON.stringify({ name: 'shop', dependencies: { '@base44/sdk': '^0.8.6' } });
  const fn = 'Deno.serve(() => new Response("ok"));\n';

  for (const [files, expected] of [
    // an older export: one file per function, at the top of the project
    [{ 'entities/Order.json': order, 'functions/sendEmail.js': fn, 'functions/sendSms.js': fn, 'functions/odd.ts': fn }, 'shop/functions/exportEntities.js'],
    [{ 'entities/Order.json': order, 'functions/hello/index.ts': fn }, 'shop/functions/exportEntities/entry.ts'],
    [{ 'base44/entities/Order.json': order, 'base44/functions/hello/entry.ts': fn }, 'shop/base44/functions/exportEntities/entry.ts'],
    // no function yet: today's layout
    [{ 'base44/entities/Order.json': order }, 'shop/base44/functions/exportEntities/entry.ts'],
  ]) {
    const cwd = await workspace(t, { app: false, files: { 'shop/package.json': pkg, ...Object.fromEntries(Object.entries(files).map(([rel, text]) => [`shop/${rel}`, text])) } });
    const { code, out } = await run(cwd, ['door', 'shop', '--json']);
    assert.equal(code, 0);
    const result = JSON.parse(out);
    assert.deepEqual(result.entities, ['Order', 'User']);
    assert.equal(result.file, expected);
    assert.ok(existsSync(path.join(cwd, expected)), expected);
    assert.ok(result.steps[0].includes(expected));
  }
});

test('door warns about an entity name the project does not have, and about a list that was guessed', async (t) => {
  const cwd = await workspace(t);
  const typo = await run(cwd, ['door', 'my-app', '--entities', 'Bike,Rentals']);
  assert.equal(typo.code, 0);
  assert.match(typo.err, /Rentals/);
  assert.match(typo.err, /lists it anyway/);
  assert.doesNotMatch(typo.err, /Bike\b/);
  assert.equal((await run(cwd, ['door', 'my-app', '--entities', 'Bike', '--force'])).err, '');

  // the warning is given with --print too, and it does not end up in the function
  const printed = await run(cwd, ['door', 'my-app', '--entities', 'Bike,Rentals,Custmer', '--print']);
  assert.match(printed.err, /Rentals or Custmer/);
  assert.match(printed.err, /lists them anyway/);
  assert.equal(printed.out, renderDoor({ entities: ['Bike', 'Rentals', 'Custmer', 'User'], version: VERSION }));

  // an export with no entity files: the names come from what the code uses
  const guessed = await workspace(t, {
    app: false,
    files: {
      'shop/package.json': JSON.stringify({ name: 'shop', dependencies: { '@base44/sdk': '^0.8.6' } }),
      'shop/src/pages/Orders.jsx': "import { base44 } from '@/api/base44Client';\nexport const load = () => base44.entities.Order.list();\n",
    },
  });
  const { code, err, out } = await run(guessed, ['door', 'shop', '--json']);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out).entities, ['Order', 'User']);
  assert.match(err, /--entities/);
  assert.match(err, /no entity files/);

  // names given by hand need no such warning, and a guessed list is no reason to doubt them
  assert.equal((await run(guessed, ['door', 'shop', '--entities', 'Order,Invoice', '--print'])).err, '');
});

test('door needs a project or a list of entities', async (t) => {
  const cwd = await workspace(t);
  const { code, err, out } = await run(cwd, ['door']);
  assert.equal(code, 2);
  assert.match(err, /--entities/);
  assert.match(err, /base44-exit door \.\/my-app/);
  assert.equal(out, '');
  assert.deepEqual(readdirSync(cwd), ['my-app']);

  assert.equal((await run(cwd, ['door', 'my-app', 'other'])).code, 2);
  assert.equal((await run(cwd, ['door', '--entities', ' , '])).code, 2);
});

test('door takes the project from the config file when none is given', async (t) => {
  const cwd = await workspace(t, { files: { 'base44-exit.config.json': JSON.stringify({ project: './my-app', door: { function: 'fromConfig' } }) } });
  const result = JSON.parse((await run(cwd, ['door', '--json'])).out);
  assert.deepEqual(result.entities, SAMPLE_ENTITIES);
  assert.equal(result.file, 'my-app/base44/functions/fromConfig/entry.ts');

  // a path on the command line wins over the one in the file
  const other = await workspace(t, { files: { 'base44-exit.config.json': JSON.stringify({ project: './not-there' }) } });
  const typed = await run(other, ['door', 'my-app', '--json']);
  assert.equal(typed.code, 0);
  assert.equal(JSON.parse(typed.out).file, DOOR_FILE);
});

test('a project given as a zip gets its function file in the working folder', async (t) => {
  const cwd = await workspace(t, { app: false });
  const { makeZip } = await import('./support/makezip.mjs');
  await writeTree(cwd, {
    'app.zip': makeZip({
      'package.json': JSON.stringify({ name: 'shop', dependencies: { '@base44/sdk': '^0.8.6' } }),
      'base44/entities/Order.json': JSON.stringify({ name: 'Order', type: 'object', properties: { title: { type: 'string' } } }),
    }),
  });
  const result = JSON.parse((await run(cwd, ['door', 'app.zip', '--json'])).out);
  assert.deepEqual(result.entities, ['Order', 'User']);
  assert.equal(result.file, 'base44/functions/exportEntities/entry.ts');
  assert.ok(existsSync(path.join(cwd, result.file)));
});
