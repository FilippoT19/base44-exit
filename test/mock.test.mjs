import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SAMPLE, seedSample } from '../examples/mock-base44/seed.mjs';
import { createStore } from '../examples/mock-base44/store.mjs';
import { evaluateRead } from '../examples/mock-base44/rules.mjs';
import { createFakeSdk } from '../examples/mock-base44/sdk.mjs';
import { loadDoor } from '../examples/mock-base44/load-door.mjs';
import { startMockBase44 } from '../examples/mock-base44/server.mjs';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const DAY = 86_400_000;
const APP = '5f3e2d1c0b9a8f7e6d5c4b3a';
const OWNER = { id: 'owner-id', email: 'owner@pedal.example', role: 'admin' };
const time = (raw) => Date.parse(`${raw.slice(0, 23)}Z`);

const TINY_DOOR = `import { createClientFromRequest } from 'npm:@base44/sdk@0.8.65';
Deno.serve(async (req) => {
  if (req.headers.get('x-api-key') !== Deno.env.get('MIGRATION_API_KEY')) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const base44 = createClientFromRequest(req);
  const body = await req.json();
  return Response.json({ count: await base44.asServiceRole.entities[body.entity].count() });
});
`;

async function withMock(t, options = {}) {
  const mock = await startMockBase44({ now: NOW, ...options });
  t.after(() => mock.close());
  return mock;
}

// ------------------------------------------------------------------ seed

test('seedSample is deterministic and has the promised counts', () => {
  const first = seedSample({ now: NOW });
  const second = seedSample({ now: NOW });
  assert.deepEqual(first.records, second.records);
  assert.deepEqual([...first.files.keys()], [...second.files.keys()]);

  const counts = Object.fromEntries(Object.entries(first.records).map(([entity, rows]) => [entity, rows.length]));
  assert.deepEqual(counts, {
    User: 60, Location: 3, Bike: 24, Customer: 180, Rental: 1350, Review: 240, MaintenanceLog: 45, Coupon: 0, AppSetting: 4,
  });
  assert.deepEqual(SAMPLE.counts, counts);
  assert.equal(SAMPLE.total, 1906);
  assert.equal(SAMPLE.appId, APP);
  assert.equal(SAMPLE.slug, 'pedal-and-co');

  const other = seedSample({ now: NOW, seed: 7 });
  assert.notDeepEqual(other.records.Bike[0].id, first.records.Bike[0].id);
});

test('the sample data holds the facts the other tests rely on', () => {
  const { records } = seedSample({ now: NOW });
  const rentals = records.Rental;
  const customers = records.Customer;

  assert.equal(rentals.filter((r) => 'legacy_code' in r).length, 40);
  assert.equal(rentals.filter((r) => r.total === '12,50').length, 3);
  assert.equal(rentals.filter((r) => typeof r.total === 'number' && !Number.isInteger(r.total)).length, 1347);
  assert.equal(rentals.filter((r) => r.start_date === '2026-13-45').length, 1);

  const bikeIds = new Set(records.Bike.map((b) => b.id));
  assert.equal(rentals.filter((r) => !bikeIds.has(r.bike_id)).length, 5);

  const uses = new Map();
  for (const c of customers) uses.set(c.email, (uses.get(c.email) ?? 0) + 1);
  assert.equal(rentals.filter((r) => !uses.has(r.customer_email)).length, 4);
  assert.equal([...uses.values()].filter((n) => n === 2).length, 2);
  assert.equal([...uses.values()].filter((n) => n > 2).length, 0);

  assert.equal(customers.filter((c) => c.phone === 'N/A').length, 9);
  assert.equal(customers.filter((c) => typeof c.notes === 'string' && c.notes.includes('\u0000')).length, 1);
  assert.equal(customers.filter((c) => c.created_by === 'owner@pedal.example').length, 12);
  assert.equal(records.Review.filter((r) => /&(amp|quot|lt|gt|#\d+);/.test(r.comment ?? '')).length, 17);
  assert.equal(records.Bike.filter((b) => b.is_sample === true).length, 2);
  assert.equal(records.MaintenanceLog.filter((m) => typeof m.report_uri === 'string' && m.report_uri !== '').length, 2);
  assert.equal(records.AppSetting.filter((s) => typeof s.api_token === 'string' && s.api_token !== '').length, 2);

  const newest = (entity) => Math.max(...records[entity].map((r) => time(r.updated_date)));
  assert.ok(NOW.getTime() - newest('MaintenanceLog') > 200 * DAY, 'MaintenanceLog is dormant');
  for (const entity of ['User', 'Location', 'Bike', 'Customer', 'Rental', 'Review', 'AppSetting']) {
    assert.ok(NOW.getTime() - newest(entity) < 60 * DAY, `${entity} changed in the last 60 days`);
  }

  assert.deepEqual(SAMPLE.facts, {
    rentalsWithLegacyCode: 40,
    rentalsWithTextTotal: 3,
    rentalsWithImpossibleDate: 1,
    rentalsWithMissingBike: 5,
    rentalsWithUnknownEmail: 4,
    customerEmailsUsedTwice: 2,
    customersWithPlaceholderPhone: 9,
    customersWithNulInNotes: 1,
    customersCreatedByOwner: 12,
    reviewsWithHtmlEntities: 17,
    sampleBikes: 2,
    maintenanceLogsWithReportUri: 2,
    maintenanceDormantForDays: 200,
  });
});

test('every record carries the built-in fields, in the shape Base44 writes them', () => {
  const { records } = seedSample({ now: NOW });
  const ids = new Set();
  let total = 0;
  for (const rows of Object.values(records)) {
    for (const row of rows) {
      total++;
      assert.match(row.id, /^[0-9a-f]{24}$/);
      assert.match(row.created_date, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}000$/);
      assert.match(row.updated_date, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}000$/);
      assert.ok(time(row.created_date) <= time(row.updated_date));
      assert.ok(time(row.updated_date) <= NOW.getTime());
      assert.match(row.created_by, /@(pedal|mail)\.example$/);
      assert.match(row.created_by_id, /^[0-9a-f]{24}$/);
      assert.equal(typeof row.is_sample, 'boolean');
      ids.add(row.id);
    }
  }
  assert.equal(total, 1906);
  assert.equal(ids.size, 1906);

  // Several rentals share one instant, so sorting by time alone is not enough to order them.
  const stamps = new Map();
  for (const r of records.Rental) stamps.set(r.updated_date, (stamps.get(r.updated_date) ?? 0) + 1);
  assert.ok(Math.max(...stamps.values()) >= 20);
});

test('the web addresses in the data add up to the promised census', () => {
  const { records, files } = seedSample({ now: NOW });
  const hosts = {};
  const base44 = new Set();
  for (const match of JSON.stringify(records).matchAll(/https?:\/\/[^"\\\s<>)]+/g)) {
    const host = new URL(match[0]).host;
    hosts[host] = (hosts[host] ?? 0) + 1;
    if (/(^|\.)base44\.(app|com)$/.test(host) && host !== 'pedal-and-co.base44.app') base44.add(match[0]);
  }
  assert.deepEqual(hosts, {
    'base44.app': 36,
    'media.base44.com': 31,
    'storage.base44.com': 3,
    'pedal-and-co.base44.app': 1,
    'images.example.org': 10,
  });
  assert.deepEqual(SAMPLE.files.census, hosts);
  assert.equal(base44.size, 70);
  for (const url of base44) assert.ok(files.has(url), `${url} is known to the stand-in`);

  const forms = [...base44].reduce((acc, url) => {
    const form = url.includes('/files/mp/public/') ? 'mp'
      : url.includes('/files/public/') && url.startsWith('https://base44.app/') ? 'app'
      : url.includes('/images/public/') ? 'images'
      : url.includes('media.base44.com/files/public/') ? 'media-files' : 'storage';
    acc[form] = (acc[form] ?? 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(forms, { app: 24, mp: 12, images: 30, 'media-files': 1, storage: 3 });
});

test('the file map says how each address answers', () => {
  const { files } = seedSample({ now: NOW });
  const all = [...files.entries()];
  assert.equal(all.length, 71); // the 70 in the data, plus the address bike-07 moved to
  assert.equal(all.filter(([, f]) => f.status === 200 && f.bytes !== null).length, 68);
  assert.equal(all.filter(([, f]) => f.status === 200 && f.bytes === null).length, 1); // the file that is too large
  assert.equal(all.filter(([, f]) => f.status === 404).length, 2);
  assert.equal(new Set(all.filter(([, f]) => f.bytes).map(([, f]) => f.bytes.toString('base64'))).size, 68, 'no two files are alike');

  const find = (part) => all.filter(([url]) => url.includes(part));
  const bike07 = find('_bike-07.jpg');
  assert.equal(bike07.length, 2);
  assert.equal(bike07.find(([url]) => url.startsWith('https://base44.app/'))[1].status, 404);
  const moved = bike07.find(([url]) => url.startsWith(`https://media.base44.com/images/public/${APP}/`));
  assert.equal(moved[1].status, 200);
  assert.equal(moved[1].contentType, 'image/jpeg');

  assert.equal(find('_bike-11.jpg')[0][1].contentType, 'application/octet-stream');
  assert.equal(find('_bike-01.jpg')[0][1].contentType, 'image/jpeg');
  assert.equal(find('_contract-01.pdf')[0][1].contentType, 'application/pdf');
  assert.equal(find('_review-19.png')[0][1].status, 404);

  const tif = find('_frame-scan.tif')[0][1];
  assert.equal(tif.bytes, null);
  assert.equal(tif.declaredLength, 73_000_000);
  assert.deepEqual({ base44: SAMPLE.files.base44, ok: SAMPLE.files.ok, error: SAMPLE.files.error, skipped: SAMPLE.files.skipped },
    { base44: 70, ok: 68, error: 1, skipped: 1 });
});

// ----------------------------------------------------------------- store

test('the store stamps inserts and updates and forgets removed records', () => {
  const store = createStore({ Bike: [{ id: 'a'.repeat(24), name: 'Heron', updated_date: '2026-01-01T00:00:00.000000' }] });
  const later = new Date('2026-12-02T08:30:00.250Z');

  store.update('Bike', 'a'.repeat(24), { name: 'Heron II' }, later);
  assert.deepEqual(store.list('Bike'), [{ id: 'a'.repeat(24), name: 'Heron II', updated_date: '2026-12-02T08:30:00.250000' }]);

  const added = store.insert('Bike', { name: 'Kite' }, later);
  assert.match(added.id, /^[0-9a-f]{24}$/);
  assert.equal(added.created_date, '2026-12-02T08:30:00.250000');
  assert.equal(added.updated_date, '2026-12-02T08:30:00.250000');
  assert.equal(store.list('Bike').length, 2);

  store.remove('Bike', added.id);
  assert.deepEqual(store.list('Bike').map((b) => b.name), ['Heron II']);
  assert.equal(store.has('Bike'), true);
  assert.equal(store.has('Nope'), false);
  assert.throws(() => store.update('Bike', 'missing', {}, later), /no Bike record/i);
});

// ----------------------------------------------------------------- rules

test('evaluateRead follows the rule shapes Base44 uses', () => {
  const record = { created_by: 'ada@mail.example', customer_email: 'ben@mail.example', tags: ['a', 'b'], status: 'open' };
  const ada = { id: 'u1', email: 'ada@mail.example', role: 'user', data: { team: 'north' } };
  const ben = { id: 'u2', email: 'ben@mail.example', role: 'user' };
  const admin = { id: 'u3', email: 'owner@pedal.example', role: 'admin' };
  const own = { read: { created_by: '{{user.email}}' } };
  const mineOrAdmin = { read: { $or: [{ 'data.customer_email': '{{user.email}}' }, { user_condition: { role: 'admin' } }] } };
  const adminOnly = { read: { user_condition: { role: 'admin' } } };

  const cases = [
    [undefined, ada, true],
    [{}, ada, true],
    [{ read: true }, null, true],
    [{ read: false }, admin, false],
    [own, ada, true],
    [own, ben, false],
    [own, admin, false],
    [mineOrAdmin, ben, true],
    [mineOrAdmin, ada, false],
    [mineOrAdmin, admin, true],
    [adminOnly, ada, false],
    [adminOnly, admin, true],
    [{ read: { $and: [{ created_by: '{{user.email}}' }, { 'data.status': 'open' }] } }, ada, true],
    [{ read: { $and: [{ created_by: '{{user.email}}' }, { 'data.status': 'closed' }] } }, ada, false],
    [{ read: { $nor: [{ 'data.status': 'open' }] } }, ada, false],
    [{ read: { 'data.status': { $in: ['open', 'held'] } } }, ada, true],
    [{ read: { 'data.status': { $nin: ['open', 'held'] } } }, ada, false],
    [{ read: { 'data.tags': { $all: ['a', 'b'] } } }, ada, true],
    [{ read: { 'data.tags': { $all: ['a', 'z'] } } }, ada, false],
    [{ read: { user_condition: { 'data.team': 'north' } } }, ada, true],
    [{ read: { 'data.status': { $regex: '^o' } } }, ada, false], // an operator the stand-in does not know never lets a row through
  ];
  cases.forEach(([rls, user, expected], index) => {
    assert.equal(evaluateRead(rls, record, user), expected, `case ${index}`);
  });
});

// ------------------------------------------------------------------- sdk

test('the fake SDK pages by skip and by cursor, in the same order, and counts', async () => {
  const { records } = seedSample({ now: NOW });
  const sdk = createFakeSdk(createStore(records));
  const rentals = sdk.createClientFromRequest(new Request('http://x.test/')).asServiceRole.entities.Rental;

  const bySkip = [];
  for (let skip = 0; ; skip += 100) {
    const page = await rentals.filter({}, 'updated_date', 100, skip);
    bySkip.push(...page);
    if (page.length < 100) break;
  }
  assert.equal(bySkip.length, 1350);
  assert.equal(new Set(bySkip.map((r) => r.id)).size, 1350);
  for (let k = 1; k < bySkip.length; k++) {
    const a = bySkip[k - 1];
    const b = bySkip[k];
    assert.ok(a.updated_date < b.updated_date || (a.updated_date === b.updated_date && a.id < b.id), `row ${k} is in order`);
  }

  const byCursor = [];
  let cursor = null;
  let pages = 0;
  for (;;) {
    const page = await rentals.filter({}, { cursor, limit: 200, sort: 'updated_date' });
    byCursor.push(...page.items);
    pages++;
    if (!page.has_more) { assert.equal(page.next_cursor, null); break; }
    cursor = page.next_cursor;
  }
  assert.equal(pages, 7);
  assert.deepEqual(byCursor.map((r) => r.id), bySkip.map((r) => r.id));

  assert.equal(await rentals.count(), 1350);
  const since = bySkip[1299].updated_date;
  const later = await rentals.filter({ updated_date: { $gt: since } }, 'updated_date', 5000, 0);
  assert.deepEqual(later.map((r) => r.id), bySkip.filter((r) => r.updated_date > since).map((r) => r.id));
  assert.equal(await rentals.count({ updated_date: { $gt: since } }), later.length);

  const newest = await rentals.list('-created_date', 3);
  assert.equal(newest.length, 3);
  assert.ok(newest[0].created_date >= newest[1].created_date && newest[1].created_date >= newest[2].created_date);

  // What comes back is a copy: changing it does not change the store.
  bySkip[0].status = 'changed by the caller';
  assert.notEqual((await rentals.filter({}, 'updated_date', 1, 0))[0].status, 'changed by the caller');
});

test('an entity the app does not have is an error, as on Base44', async () => {
  const sdk = createFakeSdk(createStore({ Bike: [] }));
  const client = sdk.createClientFromRequest(new Request('http://x.test/'));
  await assert.rejects(() => client.asServiceRole.entities.Nope.list(), /Nope/);
  await assert.rejects(() => client.asServiceRole.entities.Nope.count(), /Nope/);
});

test('user-scoped reads apply the read rules; the service role does not', async () => {
  const { records } = seedSample({ now: NOW });
  const rules = { Customer: { read: { created_by: '{{user.email}}' } } };
  const sdk = createFakeSdk(createStore(records), { applyRules: true, user: OWNER, rules });
  const client = sdk.createClientFromRequest(new Request('http://x.test/'));
  assert.equal((await client.entities.Customer.list('created_date', 5000)).length, 12);
  assert.equal(await client.entities.Customer.count(), 12);
  assert.equal(await client.asServiceRole.entities.Customer.count(), 180);
  assert.equal((await client.auth.me()).email, 'owner@pedal.example');
});

test('the fake SDK applies writes and records them, so a test can prove that nothing wrote', async () => {
  const store = createStore({ Bike: [{ id: 'b'.repeat(24), name: 'Heron', updated_date: '2026-01-01T00:00:00.000000' }] });
  const sdk = createFakeSdk(store, { now: () => new Date('2026-12-02T08:30:00.250Z') });
  const bikes = sdk.createClientFromRequest(new Request('http://x.test/')).asServiceRole.entities.Bike;

  await bikes.list();
  await bikes.filter({}, 'updated_date', 10, 0);
  await bikes.count();
  assert.deepEqual(sdk.writes, []);

  const created = await bikes.create({ name: 'Kite' });
  await bikes.update('b'.repeat(24), { name: 'Heron II' });
  await bikes.delete(created.id);
  assert.deepEqual(sdk.writes, [
    { entity: 'Bike', method: 'create' },
    { entity: 'Bike', method: 'update' },
    { entity: 'Bike', method: 'delete' },
  ]);
  assert.deepEqual(store.list('Bike'), [{ id: 'b'.repeat(24), name: 'Heron II', updated_date: '2026-12-02T08:30:00.250000' }]);
});

// ------------------------------------------------------------- load-door

test('loadDoor runs a door written for Base44 and hands it the secrets', async () => {
  const sdk = createFakeSdk(createStore({ Bike: [{ id: '1' }, { id: '2' }] }));
  const door = loadDoor(TINY_DOOR, { secrets: { MIGRATION_API_KEY: 'k'.repeat(30) }, createClientFromRequest: sdk.createClientFromRequest });
  const call = (key) => door(new Request('http://x.test/functions/exportEntities', {
    method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ entity: 'Bike' }),
  }));
  assert.equal((await call('wrong')).status, 401);
  const ok = await call('k'.repeat(30));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { count: 2 });
});

test('loadDoor refuses a file with other imports or without a server', () => {
  const options = { secrets: {}, createClientFromRequest: () => ({}) };
  assert.throws(() => loadDoor(`import fs from 'node:fs';\n${TINY_DOOR}`, options), /one import/i);
  assert.throws(() => loadDoor("import { createClientFromRequest } from 'npm:@base44/sdk@0.8.65';\nconst x = 1;\n", options), /Deno\.serve/);
});

// ---------------------------------------------------------------- server

test('the stand-in answers the Apps API in the documented shapes', async (t) => {
  const mock = await withMock(t);
  const auth = { authorization: 'Bearer test-token' };
  const get = async (path, headers = auth) => {
    const res = await fetch(`${mock.apiUrl}${path}`, { headers });
    return { status: res.status, body: await res.json() };
  };

  const schemas = await get(`/api/apps/${APP}/entity-schemas`);
  assert.equal(schemas.status, 200);
  assert.deepEqual(schemas.body.schemas.map((s) => s.entity_name).sort(),
    ['AppSetting', 'Bike', 'Coupon', 'Customer', 'Location', 'MaintenanceLog', 'Rental', 'Review', 'User']);
  const rental = schemas.body.schemas.find((s) => s.entity_name === 'Rental').entity_schema;
  assert.equal(rental.properties.total.type, 'number');
  assert.ok(rental.rls.read.$or);

  const first = await get(`/api/apps/${APP}/entities/Bike/v2/list?limit=10&sort=updated_date`);
  assert.equal(first.status, 200);
  assert.equal(first.body.items.length, 10);
  assert.equal(first.body.has_more, true);
  const second = await get(`/api/apps/${APP}/entities/Bike/v2/list?limit=20&sort=updated_date&cursor=${encodeURIComponent(first.body.next_cursor)}`);
  assert.equal(second.body.items.length, 14);
  assert.equal(second.body.has_more, false);
  assert.equal(new Set([...first.body.items, ...second.body.items].map((b) => b.id)).size, 24);

  const since = encodeURIComponent(JSON.stringify({ updated_date: { $gt: first.body.items[9].updated_date } }));
  const filtered = await get(`/api/apps/${APP}/entities/Bike/v2/list?limit=100&sort=updated_date&q=${since}`);
  assert.equal(filtered.body.items.length, 14);

  assert.deepEqual((await get(`/api/apps/${APP}/entities/Rental/count`)).body, { count: 1350 });

  const users = await get(`/api/apps/${APP}/entities/User?limit=25&skip=50&sort=created_date`);
  assert.equal(users.status, 200);
  assert.ok(Array.isArray(users.body));
  assert.equal(users.body.length, 10);
  assert.equal((await get(`/api/apps/${APP}/entities/User/v2/list`)).status, 404);

  assert.equal((await get(`/api/apps/${APP}/entity-schemas`, { authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await get(`/api/apps/${APP}/entity-schemas`, {})).status, 401);
  assert.equal((await get('/api/apps/000000000000000000000000/entity-schemas')).status, 404);
  assert.equal((await get(`/api/apps/${APP}/entities/Nope/v2/list`)).status, 404);
});

test('read rules hide rows from the token user', async (t) => {
  const mock = await withMock(t);
  const res = await fetch(`${mock.apiUrl}/api/apps/${APP}/entities/Customer/v2/list?limit=5000`, {
    headers: { authorization: 'Bearer test-token' },
  });
  const body = await res.json();
  assert.equal(body.items.length, 12);
  assert.ok(body.items.every((c) => c.created_by === 'owner@pedal.example'));
  const count = await (await fetch(`${mock.apiUrl}/api/apps/${APP}/entities/Customer/count`, {
    headers: { authorization: 'Bearer test-token' },
  })).json();
  assert.deepEqual(count, { count: 12 });
  assert.equal(mock.store.list('Customer').length, 180);
});

test('file routes behave as declared', async (t) => {
  const mock = await withMock(t);
  const local = (url) => {
    const { origin, pathname } = new URL(url);
    return `${mock.hostMap[origin]}${pathname}`;
  };
  const urls = [...mock.files.keys()];
  const one = (part, start = 'https://') => urls.find((url) => url.includes(part) && url.startsWith(start));

  const old07 = await fetch(local(one('_bike-07.jpg', 'https://base44.app/')));
  assert.equal(old07.status, 404);
  await old07.arrayBuffer();
  const new07 = await fetch(local(one('_bike-07.jpg', 'https://media.base44.com/')));
  assert.equal(new07.status, 200);
  assert.equal(new07.headers.get('content-type'), 'image/jpeg');
  const bytes = Buffer.from(await new07.arrayBuffer());
  assert.ok(bytes.equals(mock.files.get(one('_bike-07.jpg', 'https://media.base44.com/')).bytes));

  const bike11 = await fetch(local(one('_bike-11.jpg')));
  assert.equal(bike11.headers.get('content-type'), 'application/octet-stream');
  assert.equal(Number(bike11.headers.get('content-length')), (await bike11.arrayBuffer()).byteLength);

  const tif = await fetch(local(one('_frame-scan.tif')));
  assert.equal(tif.status, 200);
  assert.equal(tif.headers.get('content-length'), '73000000');
  await tif.body.cancel();

  const unknown = await fetch(`${mock.hostMap['https://media.base44.com']}/images/public/${APP}/nothing.png`);
  assert.equal(unknown.status, 404);
  await unknown.arrayBuffer();
  assert.deepEqual(Object.keys(mock.hostMap).sort(),
    ['https://base44.app', 'https://media.base44.com', 'https://pedal-and-co.base44.app', 'https://storage.base44.com']);
});

test('a door set on the stand-in answers at /functions/<name>; without one there is only a web page', async (t) => {
  const mock = await withMock(t);
  assert.equal(mock.doorUrl, `${mock.url}/functions/exportEntities`);
  const post = (key) => fetch(mock.doorUrl, {
    method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ entity: 'Rental' }),
  });

  const before = await post('anything');
  assert.equal(before.status, 404);
  assert.match(before.headers.get('content-type'), /text\/html/);
  await before.text();

  mock.setDoor(TINY_DOOR, 'a-key-that-is-long-enough-123');
  assert.equal((await post('wrong')).status, 401);
  assert.deepEqual(await (await post('a-key-that-is-long-enough-123')).json(), { count: 1350 });
});

test('the stand-in keeps a request log and can be told to fail or to call back', async (t) => {
  const mock = await withMock(t);
  const url = `${mock.apiUrl}/api/apps/${APP}/entities/Bike/count`;
  const headers = { authorization: 'Bearer test-token' };

  mock.failNext(2, 503, { 'retry-after': '1' });
  const a = await fetch(url, { headers });
  assert.equal(a.status, 503);
  assert.equal(a.headers.get('retry-after'), '1');
  await a.text();
  const b = await fetch(url, { headers });
  assert.equal(b.status, 503);
  await b.text();

  const seen = [];
  mock.onRequest((req) => { seen.push(`${req.method} ${req.path}`); mock.store.remove('Bike', mock.store.list('Bike')[0].id); });
  assert.deepEqual(await (await fetch(url, { headers })).json(), { count: 23 });
  assert.deepEqual(seen, [`GET /api/apps/${APP}/entities/Bike/count`]);

  assert.equal(mock.requests.length, 3);
  assert.equal(mock.requests[2].method, 'GET');
  assert.equal(mock.requests[2].path, `/api/apps/${APP}/entities/Bike/count`);
  assert.equal(mock.requests[2].headers.authorization, 'Bearer test-token');
});
