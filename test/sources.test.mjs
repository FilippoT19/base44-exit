import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SAMPLE } from '../examples/mock-base44/seed.mjs';
import { startMockBase44 } from '../examples/mock-base44/server.mjs';
import { main } from '../src/cli/main.mjs';
import { Failure } from '../src/core/errors.mjs';
import { createApiClient } from '../src/sources/appsapi.mjs';
import { createDoorClient } from '../src/sources/door.mjs';
import { renderDoor } from '../src/sources/doorfile.mjs';
import { walkJoined } from '../src/sources/paging.mjs';
import { VERSION } from '../src/version.mjs';
import { fakeIo, tempDir, writeTree } from './support/io.mjs';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const KEY = 'door-key-for-tests-0123456789abcdef';
const SAMPLE_APP = fileURLToPath(new URL('../examples/sample-app/', import.meta.url));

/** The stand-in for Base44, with the door installed unless told otherwise. */
async function standIn(t, { door = true, entities } = {}) {
  const mock = await startMockBase44({ now: NOW });
  t.after(() => mock.close());
  if (door) mock.setDoor(renderDoor({ entities: entities ?? mock.store.entities(), version: VERSION }), KEY);
  return mock;
}

/** A sleep that takes no time and keeps what it was asked for. */
function fakeSleep() {
  const slept = [];
  return { slept, sleep: async (ms) => void slept.push(ms) };
}

/** A fetch that answers every request the same way, and keeps the requests. */
function fixed(status, body, headers = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  };
  return { fetch, calls };
}

const failure = async (promise) => {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof Failure, `a Failure, not ${err?.name}: ${err?.message}`);
    return err;
  }
  return assert.fail('it should have failed');
};

const said = (err) => `${err.message}\n${err.hint ?? ''}`;
const bodies = (mock) => mock.requests.map((request) => (request.body === '' ? null : JSON.parse(request.body)));
const sorted = (list) => [...list].sort();

/** Nothing in these tests waits for real. */
const noWait = async () => {};

/** Read an entity to its end in pages by position. A walk that would never end fails instead. */
async function walkAll(client, entity, pageSize) {
  let requests = 0;
  const fetchPage = async ({ skip, limit }) => {
    requests += 1;
    assert.ok(requests <= 200, `${entity}: the walk comes to an end`);
    return (await client.page(entity, { skip, limit })).items;
  };
  const all = [];
  for await (const page of walkJoined(fetchPage, { pageSize })) all.push(...page);
  return all;
}

// ---------------------------------------------------------------- the door

test('the door client asks the door what it serves', async (t) => {
  const mock = await standIn(t);
  const door = createDoorClient({ url: mock.doorUrl, key: KEY, sleep: noWait });
  assert.equal(door.kind, 'door');

  const described = await door.describe();
  assert.deepEqual(described, {
    entities: mock.store.entities(),
    capabilities: { count: true, cursor: true, skip: true },
    redacts: true,
  });

  assert.equal(mock.requests.length, 1);
  const [sent] = mock.requests;
  assert.equal(sent.method, 'POST');
  assert.equal(sent.path, '/functions/exportEntities');
  assert.equal(sent.headers['x-api-key'], KEY);
  assert.match(sent.headers['content-type'], /^application\/json/);
  assert.equal(sent.body, '{}');
});

test('the door client reads pages by position, by cursor, and counts', async (t) => {
  const mock = await standIn(t);
  const door = createDoorClient({ url: mock.doorUrl, key: KEY, sleep: noWait });

  const first = await door.page('Bike', { skip: 0, limit: 10 });
  assert.equal(first.items.length, 10);
  assert.deepEqual(first.redacted, []);
  assert.deepEqual(Object.keys(first), ['items', 'redacted']);
  const rest = await door.page('Bike', { skip: 20, limit: 10 });
  assert.equal(rest.items.length, 4);
  assert.deepEqual(bodies(mock), [{ entity: 'Bike', limit: 10, skip: 0 }, { entity: 'Bike', limit: 10, skip: 20 }]);

  // fields that look like secrets arrive hidden, and the page says which
  assert.deepEqual((await door.page('AppSetting', { skip: 0, limit: 10 })).redacted, ['api_token']);

  // by cursor, to the end
  const rentals = [];
  let cursor = null;
  for (let i = 0; i < 10; i += 1) {
    const page = await door.cursorPage('Rental', { cursor, limit: 500 });
    assert.deepEqual(Object.keys(page), ['items', 'next_cursor', 'has_more', 'redacted']);
    rentals.push(...page.items);
    if (!page.has_more) break;
    cursor = page.next_cursor;
  }
  assert.equal(new Set(rentals.map((rental) => rental.id)).size, SAMPLE.counts.Rental);
  const cursorBodies = bodies(mock).filter((body) => 'cursor' in body);
  assert.deepEqual(cursorBodies[0], { entity: 'Rental', limit: 500, cursor: null });
  assert.equal(typeof cursorBodies[1].cursor, 'string');

  assert.equal(await door.count('Rental'), SAMPLE.counts.Rental);
  assert.equal(await door.count('Coupon'), 0);
  assert.deepEqual(bodies(mock).at(-1), { entity: 'Coupon', count: true });

  // only what changed after a moment
  const dates = sorted(mock.store.list('Rental').map((rental) => rental.updated_date));
  const since = dates[dates.length - 41];
  assert.equal(await door.count('Rental', { updatedSince: since }), 40);
  assert.deepEqual(bodies(mock).at(-1), { entity: 'Rental', count: true, updated_since: since });
  assert.equal((await door.page('Rental', { skip: 0, limit: 100, updatedSince: since })).items.length, 40);
  assert.equal(bodies(mock).at(-1).updated_since, since);
  assert.equal((await door.cursorPage('Rental', { cursor: null, limit: 100, updatedSince: since })).items.length, 40);
  assert.equal(bodies(mock).at(-1).updated_since, since);
});

test('walking the door reads every record of every entity', async (t) => {
  const mock = await standIn(t);
  const door = createDoorClient({ url: mock.doorUrl, key: KEY, sleep: noWait });
  for (const [entity, count] of Object.entries(SAMPLE.counts)) {
    const records = await walkAll(door, entity, 500);
    assert.equal(new Set(records.map((record) => record.id)).size, count, entity);
  }
});

test('a wrong key is explained with the two names that must match', async (t) => {
  const mock = await standIn(t);
  const { sleep, slept } = fakeSleep();
  const door = createDoorClient({ url: mock.doorUrl, key: 'not-the-key-0123456789-abcdefgh', sleep });
  for (const call of [() => door.describe(), () => door.page('Bike', { skip: 0, limit: 5 }), () => door.count('Bike')]) {
    const err = await failure(call());
    assert.equal(err.status, 401);
    assert.equal(err.code, 'unauthorized');
    assert.match(err.message, /did not accept the key/);
    assert.match(err.hint, /MIGRATION_API_KEY/);
    assert.match(err.hint, /BASE44_EXIT_DOOR_KEY/);
    assert.doesNotMatch(said(err), /not-the-key/);
  }
  assert.equal(mock.requests.length, 3, 'a wrong key is not tried again');
  assert.deepEqual(slept, []);
});

test('an address where no function answers is said in plain words', async (t) => {
  const mock = await standIn(t);
  const wrongName = `${mock.url}/functions/exportEntitys`;
  const err = await failure(createDoorClient({ url: `${wrongName}?x=1`, key: KEY, sleep: noWait }).describe());
  assert.equal(err.status, 404);
  assert.equal(err.code, 'not_found');
  assert.equal(err.message, `No function answered at ${wrongName}.`);
  assert.match(err.hint, /\/functions\//);
  assert.match(err.hint, /published/);
  assert.equal(mock.requests.length, 1);

  // an app with no door at all
  const bare = await standIn(t, { door: false });
  const none = await failure(createDoorClient({ url: bare.doorUrl, key: KEY, sleep: noWait }).page('Bike', { skip: 0, limit: 5 }));
  assert.match(none.message, /^No function answered at /);
});

test('a web page instead of data is recognised, whatever its status says', async () => {
  const page = '<!DOCTYPE html><html><head><title>Sign in</title></head><body>secret-looking page text</body></html>';
  const { fetch, calls } = fixed(200, page, { 'content-type': 'text/html' });
  const door = createDoorClient({ url: 'https://pedal.example/', key: KEY, fetch });
  const err = await failure(door.describe());
  assert.equal(err.message, 'https://pedal.example/ answered with a web page instead of data.');
  assert.equal(err.code, 'not_a_door');
  assert.match(err.hint, /\/functions\//);
  assert.doesNotMatch(said(err), /secret-looking|Sign in/);
  assert.equal(calls.length, 1);

  // text that is neither JSON nor a page
  const text = fixed(200, 'OK');
  const plain = await failure(createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch: text.fetch }).describe());
  assert.match(plain.message, /not the answer of the export function/);
  assert.equal(plain.code, 'not_a_door');
});

test('another function at the address, or a door of another version, is told apart', async () => {
  const other = fixed(200, { ok: true, entities: ['Bike'] });
  const err = await failure(createDoorClient({ url: 'https://pedal.example/functions/hello', key: KEY, fetch: other.fetch }).describe());
  assert.match(err.message, /https:\/\/pedal\.example\/functions\/hello answered, but not the way the export function does/);
  assert.equal(err.code, 'not_a_door');
  assert.match(err.hint, /base44-exit door/);

  const newer = fixed(200, { contract: 'base44-exit/2', entities: ['Bike'] });
  const version = await failure(createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch: newer.fetch }).describe());
  assert.match(version.message, /speaks base44-exit\/2/);
  assert.match(version.message, /base44-exit\/1/);
  assert.equal(version.code, 'contract');

  // a contract that is not one of ours is not repeated
  const odd = fixed(200, { contract: '<script>alert(1)</script>', entities: [] });
  const strange = await failure(createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch: odd.fetch }).describe());
  assert.equal(strange.code, 'not_a_door');
  assert.doesNotMatch(said(strange), /script/);

  // the right contract with the wrong content
  for (const body of [{ contract: 'base44-exit/1' }, { contract: 'base44-exit/1', entities: ['Bike', 7] }, { contract: 'base44-exit/1', entities: 'Bike' }]) {
    const shape = await failure(createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch: fixed(200, body).fetch }).describe());
    assert.equal(shape.code, 'not_a_door', JSON.stringify(body));
  }
  for (const body of [{ contract: 'base44-exit/1', entity: 'Bike' }, { contract: 'base44-exit/1', entity: 'Bike', items: {} }]) {
    const client = createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch: fixed(200, body).fetch });
    assert.equal((await failure(client.page('Bike', { skip: 0, limit: 5 }))).code, 'not_a_door');
    assert.equal((await failure(client.cursorPage('Bike', { cursor: null, limit: 5 }))).code, 'not_a_door');
  }
});

test('a door that is switched off says which secret is missing, and is not tried again', async (t) => {
  const mock = await startMockBase44({ now: NOW });
  t.after(() => mock.close());
  mock.setDoor(renderDoor({ entities: ['Bike'], version: VERSION }), 'too-short');
  const { sleep, slept } = fakeSleep();
  const err = await failure(createDoorClient({ url: mock.doorUrl, key: KEY, sleep }).describe());
  assert.equal(err.status, 503);
  assert.equal(err.code, 'door_not_configured');
  assert.match(err.message, /switched off/);
  assert.match(err.hint, /MIGRATION_API_KEY/);
  assert.match(err.hint, /24 characters/);
  assert.equal(mock.requests.length, 1);
  assert.deepEqual(slept, []);
});

test('a redirect is reported, not followed, and the key is not sent on', async () => {
  for (const status of [301, 302, 307, 308]) {
    const { fetch, calls } = fixed(status, '', { location: 'https://login.example/signin?next=%2Ffunctions&token=abc' });
    const err = await failure(createDoorClient({ url: 'https://pedal.example/functions/exportEntities', key: KEY, fetch }).describe());
    assert.equal(calls.length, 1, String(status));
    assert.equal(calls[0].init.redirect, 'manual');
    assert.equal(err.code, 'redirect');
    assert.match(err.message, /https:\/\/pedal\.example\/functions\/exportEntities sends callers on to https:\/\/login\.example\/signin\./);
    assert.doesNotMatch(said(err), /token=abc|next=/);
    assert.match(err.hint, /sign-in/);
  }

  // a place written from where the door is, and no place at all
  const relative = fixed(302, '', { location: '/login?from=door' });
  const near = await failure(createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch: relative.fetch }).describe());
  assert.match(near.message, /sends callers on to https:\/\/pedal\.example\/login\./);
  const nowhere = await failure(createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch: fixed(302, '').fetch }).describe());
  assert.match(nowhere.message, /sends callers on to another address\./);
});

test('an entity the door does not serve is named, with the ones it does serve', async (t) => {
  const mock = await standIn(t, { entities: ['Bike', 'Location', 'User'] });
  const door = createDoorClient({ url: mock.doorUrl, key: KEY, sleep: noWait });
  for (const call of [() => door.page('Rental', { skip: 0, limit: 5 }), () => door.cursorPage('Rental', { cursor: null, limit: 5 }), () => door.count('Rental')]) {
    const err = await failure(call());
    assert.equal(err.status, 400);
    assert.equal(err.code, 'unknown_entity');
    assert.equal(err.message, 'The door does not serve Rental.');
    assert.match(err.hint, /It serves Bike, Location and User\./);
    assert.match(err.hint, /base44-exit door/);
  }
  assert.equal(mock.requests.length, 3);
});

test('an entity the door lists but the app does not have fails with what Base44 said', async (t) => {
  const mock = await standIn(t, { entities: ['Bike', 'Ghost'] });
  const { sleep } = fakeSleep();
  const door = createDoorClient({ url: mock.doorUrl, key: KEY, sleep });

  const counted = await failure(door.count('Ghost'));
  assert.equal(counted.status, 500);
  assert.equal(counted.code, 'door_error');
  assert.match(counted.message, /^The door could not read Ghost: Entity Ghost was not found in this app\.$/);
  assert.equal(mock.requests.length, 1, 'a count is asked once');

  const byCursor = await failure(door.cursorPage('Ghost', { cursor: null, limit: 100 }));
  assert.equal(byCursor.code, 'door_error');
  assert.equal(mock.requests.length, 2, 'a cursor page is asked once');
});

test('a 500 on a page of 1,000 halves the page size and the walk still completes', async (t) => {
  const mock = await standIn(t);
  const events = [];
  const door = createDoorClient({ url: mock.doorUrl, key: KEY, sleep: fakeSleep().sleep, onEvent: (event) => events.push(event) });

  mock.failNext(1, 500);
  const records = await walkAll(door, 'Rental', 1000);
  assert.equal(new Set(records.map((record) => record.id)).size, SAMPLE.counts.Rental);
  assert.deepEqual(events, [{ type: 'smaller-pages', entity: 'Rental', limit: 500 }]);
  const limits = bodies(mock).map((body) => body.limit);
  assert.deepEqual(limits.slice(0, 3), [1000, 500, 500]);
  assert.ok(limits.slice(1).every((limit) => limit === 500), 'the smaller size is kept for this entity');

  // another entity starts at the size that was asked for, and a smaller request stays as small as it is
  await door.page('Customer', { skip: 0, limit: 1000 });
  assert.equal(bodies(mock).at(-1).limit, 1000);
  await door.page('Rental', { skip: 0, limit: 20 });
  assert.equal(bodies(mock).at(-1).limit, 20);
});

test('502, 504 and an answer that takes too long make pages smaller as well', async (t) => {
  for (const status of [502, 504]) {
    const mock = await standIn(t);
    const { sleep, slept } = fakeSleep();
    const door = createDoorClient({ url: mock.doorUrl, key: KEY, sleep });
    mock.failNext(2, status);
    const page = await door.page('Rental', { skip: 0, limit: 1000 });
    assert.equal(page.items.length, 250, String(status));
    assert.deepEqual(slept, [], 'nothing is tried twice at a size that failed');
  }

  // too slow above a hundred records
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.limit);
    if (body.limit > 100) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    return new Response(JSON.stringify({ contract: 'base44-exit/1', entity: 'Bike', items: [{ id: 'b1' }], has_more: false, next_skip: 1, redacted: [] }));
  };
  const door = createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch, sleep: fakeSleep().sleep });
  assert.deepEqual((await door.page('Bike', { skip: 0, limit: 400 })).items, [{ id: 'b1' }]);
  assert.deepEqual(calls, [400, 200, 100]);
});

test('a page that fails at every size gives up with what the door said', async (t) => {
  const mock = await standIn(t, { entities: ['Bike', 'Ghost'] });
  const events = [];
  const door = createDoorClient({ url: mock.doorUrl, key: KEY, sleep: fakeSleep().sleep, onEvent: (event) => events.push(event) });
  const err = await failure(door.page('Ghost', { skip: 0, limit: 1000 }));
  assert.equal(err.code, 'door_error');
  assert.match(err.message, /Entity Ghost was not found in this app/);
  assert.deepEqual(bodies(mock).map((body) => body.limit), [1000, 500, 250, 125, 62, 31, 15, 7, 3, 1]);
  assert.equal(events.length, 9);

  // a failure that is not the door's own
  const down = await standIn(t);
  down.failNext(100, 500);
  const plain = await failure(createDoorClient({ url: down.doorUrl, key: KEY, sleep: fakeSleep().sleep }).page('Bike', { skip: 0, limit: 4 }));
  assert.equal(plain.status, 500);
  assert.match(plain.message, /The door answered 500/);
  assert.equal(down.requests.length, 3);
});

test('too many requests and a busy server are waited out', async (t) => {
  const mock = await standIn(t);
  const { sleep, slept } = fakeSleep();
  const door = createDoorClient({ url: mock.doorUrl, key: KEY, sleep });

  mock.failNext(2, 429, { 'retry-after': '1' });
  assert.equal((await door.page('Bike', { skip: 0, limit: 1000 })).items.length, SAMPLE.counts.Bike);
  assert.deepEqual(slept, [1000, 1000]);
  assert.equal(bodies(mock).at(-1).limit, 1000, 'the page stays as large as it was');

  mock.failNext(1, 503);
  assert.equal(await door.count('Bike'), SAMPLE.counts.Bike);
  assert.deepEqual(slept, [1000, 1000, 500]);

  // a 500 outside a page request is tried again too
  mock.failNext(1, 500);
  assert.equal((await door.describe()).entities.length, mock.store.entities().length);
  assert.equal(slept.length, 4);
});

test('a key that cannot be sent is refused before anything is asked', async () => {
  const { fetch, calls } = fixed(200, { contract: 'base44-exit/1', entities: [] });
  for (const key of ['line\nbreak-in-the-key-0123456789', 'tab\tin-the-key-0123456789abcd', 'kéy-with-an-accent-0123456789', '', undefined]) {
    const err = await failure((async () => createDoorClient({ url: 'https://pedal.example/functions/x', key, fetch }).describe())());
    assert.match(err.message, /BASE44_EXIT_DOOR_KEY/, String(key));
    if (key) assert.doesNotMatch(said(err), /in-the-key|with-an-accent/);
  }
  assert.equal(calls.length, 0);
});

test('no message of the door client repeats the key', async (t) => {
  const mock = await standIn(t, { entities: ['Bike', 'Ghost'] });
  const { sleep } = fakeSleep();
  const texts = [];
  const collect = async (promise) => texts.push(said(await failure(promise)));

  await collect(createDoorClient({ url: `${mock.url}/functions/nope`, key: KEY, sleep }).describe());
  await collect(createDoorClient({ url: mock.doorUrl, key: KEY, sleep }).page('Rental', { skip: 0, limit: 5 }));
  await collect(createDoorClient({ url: mock.doorUrl, key: KEY, sleep }).count('Ghost'));
  mock.failNext(100, 503);
  await collect(createDoorClient({ url: mock.doorUrl, key: KEY, sleep }).describe());
  await collect(createDoorClient({ url: 'http://127.0.0.1:1/functions/x', key: KEY, sleep, retries: 0 }).describe());
  assert.equal(texts.length, 5);
  for (const text of texts) assert.ok(!text.includes(KEY), text);
});

// ---------------------------------------------------------------- the Apps API

test('what a door says beyond its records is read with care', async () => {
  const answering = (status, body, headers) => {
    const { fetch, calls } = fixed(status, body, headers);
    return { calls, door: createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch, sleep: noWait }) };
  };
  const from = (extra) => ({ contract: 'base44-exit/1', ...extra });
  const sent = (calls, i) => JSON.parse(calls[i].init.body);

  // a door that does not say what it can do can do nothing special
  assert.deepEqual(await answering(200, from({ entities: ['Bike'] })).door.describe(), {
    entities: ['Bike'],
    capabilities: { count: false, cursor: false, skip: true },
    redacts: false,
  });

  // pages start at the top unless told otherwise, and the hidden fields are a list of names
  const pages = answering(200, from({ items: [{ id: 'b1' }], redacted: ['email', 5, null], has_more: true, next_cursor: null }));
  assert.deepEqual(await pages.door.page('Bike', { limit: 10 }), { items: [{ id: 'b1' }], redacted: ['email'] });
  assert.deepEqual(sent(pages.calls, 0), { entity: 'Bike', limit: 10, skip: 0 });

  // "there is more" without a cursor to ask for it is the end
  assert.deepEqual(await pages.door.cursorPage('Bike', { limit: 10 }), { items: [{ id: 'b1' }], next_cursor: null, has_more: false, redacted: ['email'] });
  assert.deepEqual(sent(pages.calls, 1), { entity: 'Bike', limit: 10, cursor: null });
  await pages.door.cursorPage('Bike', { cursor: 'c2', limit: 10, updatedSince: '2026-11-01T00:00:00.000Z' });
  assert.deepEqual(sent(pages.calls, 2), { entity: 'Bike', limit: 10, cursor: 'c2', updated_since: '2026-11-01T00:00:00.000Z' });

  // a count that is no count is no number
  for (const count of ['many', -1, 1.5, null]) assert.equal(await answering(200, from({ entity: 'Bike', count })).door.count('Bike'), null, String(count));
  assert.equal(await answering(200, from({ entity: 'Bike', count: 0 })).door.count('Bike'), 0);
});

test('more answers that stop the door client, each in words', async () => {
  const door = (status, body, headers) => createDoorClient({ url: 'https://pedal.example/functions/x', key: KEY, fetch: fixed(status, body, headers).fetch, sleep: noWait, retries: 1 });
  const from = (extra) => ({ contract: 'base44-exit/1', ...extra });

  const refused = await failure(door(403, 'Forbidden').describe());
  assert.equal(refused.status, 403);
  assert.equal(refused.code, 'forbidden');
  assert.match(refused.message, /refused the request before it reached the door \(403\)/);
  assert.match(refused.hint, /published/);

  // one entity is not a list with "and" in it; no list at all is left out
  const one = await failure(door(400, from({ error: 'unknown_entity', entities: ['Bike'] })).count('Ghost'));
  assert.match(one.hint, /^It serves Bike\. Write the door again/);
  const unlisted = await failure(door(400, from({ error: 'unknown_entity', entities: 'Bike' })).count('Ghost'));
  assert.match(unlisted.hint, /^Write the door again/);
  assert.deepEqual(unlisted.entities, []);

  // a failure that is about no entity in particular
  assert.equal((await failure(door(500, from({ error: 'door_error', message: 'The SDK did not start.\n  at line 3' })).describe())).message, 'The door failed: The SDK did not start.');
  assert.equal((await failure(door(500, from({ error: 'door_error', message: 42 })).describe())).message, 'The door failed.');

  // a 503 the door wrote that is not the one for a missing secret
  const other = await failure(door(503, from({ error: 'something_else' })).describe());
  assert.equal(other.message, 'The door answered 503.');
  assert.equal(other.code, 'door');

  // a web page is known by how it starts, or by what it says it is
  assert.match((await failure(door(200, '<html><body>Sign in</body></html>').describe())).message, /answered with a web page instead of data/);
  assert.match((await failure(door(200, 'Sign in to Pedal', { 'content-type': 'text/html; charset=utf-8' }).describe())).message, /answered with a web page instead of data/);
  // JSON that is no object is not the door either
  for (const body of ['null', '5', '"door"', '[]']) {
    assert.equal((await failure(door(200, body).describe())).code, 'not_a_door', body);
    assert.equal((await failure(door(500, body).describe())).message, 'https://pedal.example/functions/x answered 500 (an error on the other side) 2 times in a row.', body);
  }
});

test('the door client hands on how patient to be', async () => {
  const at = 'https://pedal.example/functions/x';
  const busy = fixed(503, 'busy');
  await failure(createDoorClient({ url: at, key: KEY, fetch: busy.fetch, sleep: noWait, retries: 2 }).describe());
  assert.equal(busy.calls.length, 3);

  // a page request that cannot connect is asked again as it is, not for less
  let tries = 0;
  const flaky = async () => {
    tries += 1;
    if (tries === 1) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ contract: 'base44-exit/1', items: [] }));
  };
  const events = [];
  const door = createDoorClient({ url: at, key: KEY, fetch: flaky, sleep: noWait, onEvent: (event) => events.push(event) });
  assert.deepEqual(await door.page('Bike', { skip: 0, limit: 100 }), { items: [], redacted: [] });
  assert.equal(tries, 2);
  assert.deepEqual(events, []);

  // how long an answer may take
  const never = (url, { signal }) => new Promise((resolve, reject) => {
    const tooLong = setTimeout(() => reject(new Error('nobody told this request to give up')), 4000);
    signal.addEventListener('abort', () => {
      clearTimeout(tooLong);
      reject(signal.reason);
    });
  });
  const late = await failure(createDoorClient({ url: at, key: KEY, fetch: never, sleep: noWait, timeoutMs: 20, retries: 0 }).describe());
  assert.equal(late.code, 'timeout');
  assert.match(late.message, /within 0\.02 seconds/);
});

const api = (mock, extra = {}) => createApiClient({ baseUrl: mock.apiUrl, token: mock.token, appId: SAMPLE.appId, sleep: fakeSleep().sleep, ...extra });

test('the API client reads the entity list and the schemas', async (t) => {
  const mock = await standIn(t, { door: false });
  const client = api(mock);
  assert.equal(client.kind, 'api');

  const described = await client.describe();
  assert.deepEqual(sorted(described.entities), sorted(mock.store.entities()));
  assert.deepEqual(described.capabilities, { count: true, cursor: true, skip: false });
  assert.deepEqual(sorted(Object.keys(described.schemas)), sorted(Object.keys(mock.schemas)));
  assert.deepEqual(described.schemas.Bike, mock.schemas.Bike);

  assert.equal(mock.requests.length, 1);
  const [sent] = mock.requests;
  assert.equal(sent.method, 'GET');
  assert.equal(sent.path, `/api/apps/${SAMPLE.appId}/entity-schemas`);
  assert.equal(sent.headers.authorization, `Bearer ${mock.token}`);
  assert.equal(sent.body, '');
});

test('User is always in the list, because every app has users', async () => {
  const { fetch } = fixed(200, { schemas: [{ entity_name: 'Bike', entity_schema: { type: 'object' } }, { entity_name: 7 }, null] });
  const described = await createApiClient({ baseUrl: 'https://app.example', token: 't', appId: 'a1', fetch }).describe();
  assert.deepEqual(described.entities, ['Bike', 'User']);
  assert.deepEqual(described.schemas, { Bike: { type: 'object' } });

  const withUser = fixed(200, { schemas: [{ entity_name: 'User', entity_schema: {} }] });
  assert.deepEqual((await createApiClient({ baseUrl: 'https://app.example', token: 't', appId: 'a1', fetch: withUser.fetch }).describe()).entities, ['User']);
});

test('the API client pages entities by cursor and counts them', async (t) => {
  const mock = await standIn(t, { door: false });
  const client = api(mock);

  const reviews = [];
  let cursor = null;
  for (let i = 0; i < 10; i += 1) {
    const page = await client.cursorPage('Review', { cursor, limit: 100 });
    assert.deepEqual(Object.keys(page), ['items', 'next_cursor', 'has_more']);
    reviews.push(...page.items);
    if (!page.has_more) break;
    cursor = page.next_cursor;
  }
  const visible = await client.count('Review');
  assert.equal(new Set(reviews.map((review) => review.id)).size, visible);
  assert.ok(visible > 100, 'more than one page');

  const first = mock.requests[0];
  assert.equal(first.path, `/api/apps/${SAMPLE.appId}/entities/Review/v2/list`);
  assert.deepEqual(first.query, { limit: '100', sort: 'updated_date' });
  assert.equal(typeof mock.requests[1].query.cursor, 'string');
  assert.equal(mock.requests.at(-1).path, `/api/apps/${SAMPLE.appId}/entities/Review/count`);
  assert.deepEqual(mock.requests.at(-1).query, {});

  // the access token reads what its owner may read: twelve customers, not all of them
  assert.equal(await client.count('Customer'), SAMPLE.facts.customersCreatedByOwner);
  assert.equal((await client.cursorPage('Customer', { cursor: null, limit: 500 })).items.length, SAMPLE.facts.customersCreatedByOwner);

  // only what changed after a moment
  const dates = sorted(reviews.map((review) => review.updated_date));
  const since = dates[dates.length - 11];
  assert.equal(await client.count('Review', { updatedSince: since }), 10);
  assert.deepEqual(JSON.parse(mock.requests.at(-1).query.q), { updated_date: { $gt: since } });
  assert.equal((await client.cursorPage('Review', { cursor: null, limit: 100, updatedSince: since })).items.length, 10);
  assert.deepEqual(JSON.parse(mock.requests.at(-1).query.q), { updated_date: { $gt: since } });

  // no more than Base44 gives at a time
  await client.cursorPage('Bike', { cursor: null, limit: 9000 });
  assert.equal(mock.requests.at(-1).query.limit, '5000');
});

test('the API client reads users by position, and counts them by reading them', async (t) => {
  const mock = await standIn(t, { door: false });
  const client = api(mock);

  const first = await client.page('User', { skip: 0, limit: 25 });
  assert.equal(first.items.length, 25);
  assert.deepEqual(Object.keys(first), ['items']);
  assert.equal(mock.requests[0].path, `/api/apps/${SAMPLE.appId}/entities/User`);
  assert.deepEqual(mock.requests[0].query, { limit: '25', skip: '0', sort: 'updated_date' });
  assert.equal((await client.page('User', { skip: 50, limit: 25 })).items.length, 10);

  const users = await walkAll(client, 'User', 25);
  assert.equal(new Set(users.map((user) => user.id)).size, SAMPLE.counts.User);

  await client.page('User', { skip: 0, limit: 50_000 });
  assert.equal(mock.requests.at(-1).query.limit, '10000', 'no more than Base44 gives at a time');

  const before = mock.requests.length;
  assert.equal(await client.count('User'), SAMPLE.counts.User);
  const counting = mock.requests.slice(before);
  assert.ok(counting.every((request) => request.path.endsWith('/entities/User') && request.query.fields === 'id'));
  assert.equal(counting[0].query.limit, '10000');

  const dates = sorted(mock.store.list('User').map((user) => user.updated_date));
  const since = dates[dates.length - 6];
  assert.equal(await client.count('User', { updatedSince: since }), 5);
  assert.equal((await client.page('User', { skip: 0, limit: 100, updatedSince: since })).items.length, 5);

  // other entities have no pages by position in the Apps API, and users none by cursor
  const requests = mock.requests.length;
  assert.match((await failure(client.page('Bike', { skip: 0, limit: 10 }))).message, /Bike in pages by cursor/);
  assert.match((await failure(client.cursorPage('User', { cursor: null, limit: 10 }))).message, /users in pages by position/);
  assert.equal(mock.requests.length, requests, 'nothing was asked');
});

test('counting users stops where the list stops, and gives no number when the position is ignored', async () => {
  // 3 users, then 2, then none: a short page is not the end, an empty one is
  const pages = [[{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }], [{ id: 'u4' }, { id: 'u5' }], []];
  const skips = [];
  const fetch = async (url) => {
    skips.push(new URL(url).searchParams.get('skip'));
    return new Response(JSON.stringify(pages[skips.length - 1]));
  };
  const client = createApiClient({ baseUrl: 'https://app.example', token: 'tok', appId: 'a1', fetch, sleep: fakeSleep().sleep });
  assert.equal(await client.count('User'), 5);
  assert.deepEqual(skips, ['0', '3', '5']);

  // the same users whatever the position
  let asked = 0;
  const stuck = async () => {
    asked += 1;
    assert.ok(asked <= 10, 'the count gives up');
    return new Response(JSON.stringify([{ id: 'u1' }, { id: 'u2' }]));
  };
  const same = createApiClient({ baseUrl: 'https://app.example', token: 'tok', appId: 'a1', fetch: stuck, sleep: noWait });
  assert.equal(await same.count('User'), null);
  assert.equal(asked, 2);
});

test('a token Base44 does not accept gives a clear message, and is not repeated', async (t) => {
  const mock = await standIn(t, { door: false });
  const { sleep, slept } = fakeSleep();
  const client = createApiClient({ baseUrl: mock.apiUrl, token: 'wrong-token-do-not-print', appId: SAMPLE.appId, sleep });
  for (const call of [() => client.describe(), () => client.cursorPage('Bike', { cursor: null, limit: 5 }), () => client.count('Bike'), () => client.page('User', { skip: 0, limit: 5 })]) {
    const err = await failure(call());
    assert.equal(err.status, 401);
    assert.equal(err.code, 'unauthorized');
    assert.match(err.message, /did not accept the access token/);
    assert.match(err.hint, /BASE44_ACCESS_TOKEN/);
    assert.doesNotMatch(said(err), /wrong-token/);
  }
  assert.equal(mock.requests.length, 4);
  assert.deepEqual(slept, []);

  for (const token of ['line\nbreak-token', '', undefined]) {
    const err = await failure((async () => createApiClient({ baseUrl: mock.apiUrl, token, appId: SAMPLE.appId }).describe())());
    assert.match(err.message, /BASE44_ACCESS_TOKEN/);
    assert.doesNotMatch(said(err), /break-token/);
  }
  assert.equal(mock.requests.length, 4);
});

test('an app or an entity Base44 does not know is named', async (t) => {
  const mock = await standIn(t, { door: false });
  const stranger = api(mock, { appId: 'no-such-app' });
  const noApp = await failure(stranger.describe());
  assert.equal(noApp.status, 404);
  assert.equal(noApp.code, 'not_found');
  assert.match(noApp.message, /knows no app with the id no-such-app/);
  assert.match(noApp.hint, /--app-id/);
  assert.match((await failure(stranger.count('Bike'))).message, /knows no app with the id no-such-app/);

  const noEntity = await failure(api(mock).cursorPage('Invoice', { cursor: null, limit: 5 }));
  assert.equal(noEntity.status, 404);
  assert.match(noEntity.message, /has no entity called Invoice/);

  // an app id with a slash in it stays one part of the address
  await failure(api(mock, { appId: 'a/b' }).describe());
  assert.equal(mock.requests.at(-1).path, '/api/apps/a/b/entity-schemas'.replace('a/b', 'a%2Fb'));
});

test('the answers the Apps API can give are each put in words', async () => {
  const client = (status, body, headers) => createApiClient({ baseUrl: 'https://app.example/base', token: 'tok', appId: 'a1', fetch: fixed(status, body, headers).fetch, sleep: fakeSleep().sleep });

  const forbidden = await failure(client(403, { detail: 'Forbidden' }).cursorPage('Bike', { cursor: null, limit: 5 }));
  assert.equal(forbidden.code, 'forbidden');
  assert.match(forbidden.message, /does not let this access token read Bike/);

  const refused = await failure(client(422, { detail: 'limit must be less than 5000\nTraceback line two' }).cursorPage('Bike', { cursor: null, limit: 5 }));
  assert.equal(refused.status, 422);
  assert.match(refused.message, /did not accept the request for Bike \(422\): limit must be less than 5000$/);

  const long = await failure(client(400, { detail: 'x'.repeat(900) }).count('Bike'));
  assert.ok(long.message.length < 420);
  const silent = await failure(client(400, { detail: { loc: ['q'] } }).count('Bike'));
  assert.match(silent.message, /\(400\)\.$/);

  const page = await failure(client(200, '<!doctype html><html><body>app</body></html>', { 'content-type': 'text/html' }).describe());
  assert.equal(page.message, 'https://app.example/base/api/apps/a1/entity-schemas answered with a web page instead of data.');
  assert.match(page.hint, /BASE44_API_URL/);

  for (const body of [{ schemas: 'none' }, [], 'null']) {
    assert.equal((await failure(client(200, body).describe())).code, 'shape', JSON.stringify(body));
  }
  assert.equal((await failure(client(200, { items: 'none' }).cursorPage('Bike', { cursor: null, limit: 5 }))).code, 'shape');
  assert.equal((await failure(client(200, { items: [] }).page('User', { skip: 0, limit: 5 }))).code, 'shape');
  assert.match((await failure(client(200, { rows: [] }).cursorPage('Bike', { cursor: null, limit: 5 }))).hint, /door/);
  assert.equal(await client(200, { count: '12' }).count('Bike'), null, 'a count that is not a number is no count');
  assert.equal(await client(200, { count: 12 }).count('Bike'), 12);

  const odd = await failure(client(418, { detail: 'teapot' }).describe());
  assert.equal(odd.status, 418);
  assert.match(odd.message, /answered 418/);

  // has_more without a cursor to go on with is the last page
  const lastPage = await client(200, { items: [{ id: '1' }], has_more: true, next_cursor: null }).cursorPage('Bike', { cursor: null, limit: 5 });
  assert.deepEqual(lastPage, { items: [{ id: '1' }], next_cursor: null, has_more: false });
});

test('the pacer is called once per API request', async (t) => {
  const mock = await standIn(t, { door: false });
  let paced = 0;
  const client = api(mock, { pacer: async () => void (paced += 1) });
  await client.describe();
  await client.cursorPage('Bike', { cursor: null, limit: 10 });
  await client.count('Bike');
  await client.page('User', { skip: 0, limit: 10 });
  assert.equal(paced, 4);

  mock.failNext(2, 429);
  await client.count('Bike');
  assert.equal(paced, 7, 'a request that is tried again counts again');
  assert.equal(mock.requests.length, 7);
});

test('without a pacer of its own the API client keeps to sixty requests a minute', async (t) => {
  // The clock is the test's: sixty requests in one instant, and one more 59 seconds later.
  let now = NOW.getTime();
  t.mock.method(Date, 'now', () => now);
  const { sleep, slept } = fakeSleep();
  const { fetch, calls } = fixed(200, { count: 0 });
  const client = createApiClient({ baseUrl: 'https://app.example', token: 'tok', appId: 'a1', fetch, sleep });

  for (let i = 0; i < 60; i += 1) await client.count('Coupon');
  assert.deepEqual(slept, []);
  now += 59_000;
  await client.count('Coupon');
  assert.deepEqual(slept, [1000], 'the sixty-first waits until the first is a minute old, with the sleep that was handed in');
  assert.equal(calls.length, 61);
});

test('the API client builds its addresses and reads its answers with care', async () => {
  const client = (fetch) => createApiClient({ baseUrl: 'https://app.example/', token: 'tok', appId: 'a1', fetch, sleep: noWait });

  // a base address with a slash at its end, and an entity name that needs escaping
  const list = fixed(200, { items: [], has_more: false });
  await client(list.fetch).cursorPage('Price/List', { limit: 10 });
  assert.equal(list.calls[0].url, 'https://app.example/api/apps/a1/entities/Price%2FList/v2/list?limit=10&sort=updated_date');

  // users start at the top unless told otherwise
  const users = fixed(200, []);
  await client(users.fetch).page('User', { limit: 25 });
  assert.equal(new URL(users.calls[0].url).searchParams.get('skip'), '0');

  // a schema that is no schema is an empty one
  const odd = fixed(200, { schemas: [{ entity_name: 'Bike', entity_schema: null }, { entity_name: 'Tag', entity_schema: 'text' }] });
  assert.deepEqual((await client(odd.fetch).describe()).schemas, { Bike: {}, Tag: {} });

  // the entity list is about the app, whatever the 404 says; the hint for an entity names the entity too
  const noApp = await failure(client(fixed(404, '<html>Not found</html>').fetch).describe());
  assert.equal(noApp.message, 'Base44 knows no app with the id a1.');
  assert.doesNotMatch(noApp.hint, /name of the entity/);
  const noEntity = await failure(client(fixed(404, { detail: 'Entity Invoice not found.' }).fetch).count('Invoice'));
  assert.match(noEntity.hint, /--app-id.*and the name of the entity\.$/);

  // 200 with something that is neither data nor a web page
  const neither = await failure(client(fixed(200, 'OK').fetch).count('Bike'));
  assert.equal(neither.code, 'shape');
  assert.equal((await failure(client(fixed(200, '<!doctype html><title>Pedal</title>').fetch).count('Bike'))).code, 'not_the_api');

  // the waits between tries are the sleep that was handed in
  let tries = 0;
  const { sleep, slept } = fakeSleep();
  const busyOnce = async () => {
    tries += 1;
    return tries === 1 ? new Response('busy', { status: 503 }) : new Response(JSON.stringify({ count: 7 }));
  };
  assert.equal(await createApiClient({ baseUrl: 'https://app.example', token: 'tok', appId: 'a1', fetch: busyOnce, sleep, pacer: noWait }).count('Bike'), 7);
  assert.deepEqual(slept, [500]);
});

// ---------------------------------------------------------------- scan --app-id

/** The sample app without its entity files, in a folder of its own. */
async function withoutEntityFiles(t) {
  const cwd = await tempDir(t);
  const files = {};
  const walk = (dir, rel = '') => {
    for (const name of readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const at = rel === '' ? name : `${rel}/${name}`;
      if (statSync(full).isDirectory()) walk(full, at);
      else if (!at.startsWith('base44/entities/')) files[`app/${at}`] = readFileSync(full);
    }
  };
  walk(SAMPLE_APP);
  await writeTree(cwd, files);
  return cwd;
}

const scan = async (cwd, args, env = {}) => {
  const io = fakeIo({ cwd, env, now: () => NOW });
  const code = await main(['scan', ...args], io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
};

test('scan --app-id reads the entity list from the Apps API when the export has no entity files', async (t) => {
  const mock = await standIn(t, { door: false });
  const cwd = await withoutEntityFiles(t);
  const env = { BASE44_ACCESS_TOKEN: mock.token, BASE44_API_URL: mock.apiUrl };

  const { code, out, err } = await scan(cwd, ['app', '--app-id', SAMPLE.appId, '--json', '--no-report'], env);
  assert.equal(code, 0, err);
  const result = JSON.parse(out);
  assert.equal(result.summary.entity_source, 'apps-api');
  assert.deepEqual(sorted(result.entities.map((entity) => entity.name)), sorted(mock.store.entities()));
  assert.equal(result.entities.find((entity) => entity.name === 'Coupon').referenced, false, 'an entity no code mentions is in the list');
  assert.equal(mock.requests.length, 1);
  assert.equal(mock.requests[0].path, `/api/apps/${SAMPLE.appId}/entity-schemas`);
});

test('only the --app-id option makes scan ask Base44, and only when entity files are missing', async (t) => {
  const mock = await standIn(t, { door: false });
  const cwd = await withoutEntityFiles(t);
  const env = { BASE44_ACCESS_TOKEN: mock.token, BASE44_API_URL: mock.apiUrl, BASE44_APP_ID: SAMPLE.appId };

  // the app id in the environment is for the commands that copy data
  const quiet = await scan(cwd, ['app', '--json', '--no-report'], env);
  assert.equal(quiet.code, 0);
  assert.equal(JSON.parse(quiet.out).summary.entity_source, 'code');
  assert.equal(mock.requests.length, 0);

  // an export that has its entity files needs nothing from Base44
  const whole = await scan(path.dirname(SAMPLE_APP), [path.basename(SAMPLE_APP), '--app-id', SAMPLE.appId, '--json', '--no-report'], env);
  assert.equal(whole.code, 0);
  assert.equal(JSON.parse(whole.out).summary.entity_source, 'entity-files');
  assert.equal(mock.requests.length, 0);
});

test('scan --app-id without a token, or with one Base44 refuses, says what is wrong', async (t) => {
  const mock = await standIn(t, { door: false });
  const cwd = await withoutEntityFiles(t);

  const none = await scan(cwd, ['app', '--app-id', SAMPLE.appId, '--no-report'], { BASE44_API_URL: mock.apiUrl });
  assert.equal(none.code, 2);
  assert.match(none.err, /access token/);
  assert.match(none.err, /BASE44_ACCESS_TOKEN/);
  assert.equal(mock.requests.length, 0);

  const refused = await scan(cwd, ['app', '--app-id', SAMPLE.appId, '--no-report'], { BASE44_API_URL: mock.apiUrl, BASE44_ACCESS_TOKEN: 'wrong-token-do-not-print' });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /did not accept the access token/);
  assert.doesNotMatch(refused.err + refused.out, /wrong-token/);

  const blank = await scan(cwd, ['app', '--app-id', '', '--no-report'], { BASE44_API_URL: mock.apiUrl, BASE44_ACCESS_TOKEN: mock.token });
  assert.equal(blank.code, 2);
  assert.match(blank.err, /--app-id was given no value/);
});

test('scan asks Base44 through the fetch it was handed', async (t) => {
  const mock = await standIn(t, { door: false });
  const cwd = await withoutEntityFiles(t);
  const { fetch, calls } = fixed(200, { schemas: [{ entity_name: 'Bike', entity_schema: { properties: {} } }] });
  const io = fakeIo({ cwd, env: { BASE44_ACCESS_TOKEN: mock.token, BASE44_API_URL: mock.apiUrl }, now: () => NOW, fetch });
  const code = await main(['scan', 'app', '--app-id', SAMPLE.appId, '--json', '--no-report'], io);
  assert.equal(code, 0, io.stderr.text());
  assert.deepEqual(calls.map((call) => call.url), [`${mock.apiUrl}/api/apps/${SAMPLE.appId}/entity-schemas`]);
  assert.equal(mock.requests.length, 0, 'nothing went round it');
  assert.equal(JSON.parse(io.stdout.text()).summary.entity_source, 'apps-api');
});

test('the help of scan says when something is sent', async () => {
  const io = fakeIo();
  assert.equal(await main(['scan', '--help'], io), 0);
  assert.match(io.stdout.text().replace(/\s+/g, ' '), /Nothing is sent anywhere, unless you pass --app-id/);
});
