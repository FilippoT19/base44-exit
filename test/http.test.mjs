import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { Failure } from '../src/core/errors.mjs';
import { canBeSent, createPacer, placeOf, remoteText, request } from '../src/core/http.mjs';

const URL_ = 'https://pedal.example/functions/exportEntities';

/**
 * A stand-in for fetch that answers from a script. Each step is `[status, body, headers]`, an
 * Error to throw, or a function of `(url, init)`. The last step answers every later call.
 */
function scripted(...steps) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step instanceof Error) throw step;
    if (typeof step === 'function') return step(url, init);
    const [status, body = '', headers = {}] = step;
    return new Response(status === 204 || status === 304 ? null : body, { status, headers });
  };
  return { fetch, calls };
}

/** A sleep that takes no time and keeps what it was asked for. */
function fakeSleep() {
  const slept = [];
  return { slept, sleep: async (ms) => void slept.push(ms) };
}

/** What a failed connection looks like when fetch reports it. */
function networkError(code = 'ECONNREFUSED') {
  const cause = Object.assign(new Error(`connect ${code} 10.1.2.3:443 secret-in-cause`), { code });
  return new TypeError('fetch failed', { cause });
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

test('bytes are sent as they are, not as JSON', async () => {
  const { fetch, calls } = scripted([200, 'ok']);
  const bytes = Buffer.from([0, 1, 2, 255]);
  await request(URL_, { method: 'POST', body: bytes, headers: { 'content-type': 'image/png' }, fetch });
  assert.equal(calls[0].init.body, bytes);
  assert.equal(calls[0].init.headers['content-type'], 'image/png');
  await request(URL_, { method: 'POST', body: new Uint8Array([7]), fetch });
  assert.deepEqual(calls[1].init.body, new Uint8Array([7]));
  assert.equal(calls[1].init.headers['content-type'], undefined);
});

test('a 503 then a 200 succeeds after one sleep', async () => {
  const { fetch, calls } = scripted([503, 'busy'], [200, '{"ok":true}', { 'content-type': 'application/json', 'x-seen': 'yes' }]);
  const { sleep, slept } = fakeSleep();
  const res = await request(URL_, { fetch, sleep });
  assert.equal(res.status, 200);
  assert.equal(res.text, '{"ok":true}');
  assert.deepEqual(res.json(), { ok: true });
  assert.equal(res.headers.get('x-seen'), 'yes');
  assert.equal(calls.length, 2);
  assert.deepEqual(slept, [500]);
});

test('429, 500, 502, 503 and 504 are tried again; other answers are handed back as they are', async () => {
  for (const status of [429, 500, 502, 503, 504]) {
    const { fetch, calls } = scripted([status], [200, 'fine']);
    const res = await request(URL_, { fetch, sleep: fakeSleep().sleep });
    assert.equal(res.status, 200, String(status));
    assert.equal(calls.length, 2, String(status));
  }
  for (const status of [200, 204, 301, 302, 400, 401, 403, 404, 405, 422, 501]) {
    const { fetch, calls } = scripted([status, status === 204 ? '' : 'body', { location: 'https://elsewhere.example/' }]);
    const { sleep, slept } = fakeSleep();
    const res = await request(URL_, { fetch, sleep });
    assert.equal(res.status, status);
    assert.equal(calls.length, 1, String(status));
    assert.deepEqual(slept, []);
  }
});

test('the wait doubles from half a second and stops growing at thirty seconds', async () => {
  const { fetch } = scripted([503]);
  const { sleep, slept } = fakeSleep();
  await failure(request(URL_, { fetch, sleep, retries: 8 }));
  assert.deepEqual(slept, [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);
});

test('Retry-After says how long to wait', async () => {
  const waits = async (value) => {
    const { fetch } = scripted([429, '', { 'retry-after': value }], [200, 'ok']);
    const { sleep, slept } = fakeSleep();
    await request(URL_, { fetch, sleep });
    return slept;
  };
  assert.deepEqual(await waits('2'), [2000]);
  assert.deepEqual(await waits('0'), [0]);
  assert.deepEqual(await waits(' 7 '), [7000]);
  assert.deepEqual(await waits('3600'), [120000], 'never longer than two minutes at a time');
  assert.deepEqual(await waits('soon'), [500], 'a value that says nothing falls back to the usual wait');
  assert.deepEqual(await waits('-5'), [500]);
  assert.deepEqual(await waits('1.5'), [500]);

  // a date instead of a number of seconds
  const [fromDate] = await waits(new Date(Date.now() + 10_000).toUTCString());
  assert.ok(fromDate > 7000 && fromDate <= 10_000, String(fromDate));
  assert.deepEqual(await waits(new Date(Date.now() - 60_000).toUTCString()), [0], 'a moment that has passed');
  assert.deepEqual(await waits(new Date(Date.now() + 3_600_000).toUTCString()), [120000], 'a far moment is capped like a large number');
});

test('five failures throw a Failure that carries the status', async () => {
  const { fetch, calls } = scripted([503, '<html>Service Unavailable</html>']);
  const { sleep, slept } = fakeSleep();
  const err = await failure(request(`${URL_}?token=in-the-query`, { fetch, sleep, retries: 4, headers: { 'x-api-key': 'key-in-a-header' } }));
  assert.equal(err.status, 503);
  assert.equal(calls.length, 5);
  assert.equal(slept.length, 4);
  assert.match(err.message, /https:\/\/pedal\.example\/functions\/exportEntities answered 503/);
  assert.match(err.message, /5 times/);
  assert.match(err.hint, /again/);
  assert.doesNotMatch(said(err), /in-the-query|key-in-a-header|Service Unavailable/);

  // one try that fails is "once", and it is not a row
  const once = await failure(request(URL_, { fetch, sleep, retries: 0 }));
  assert.match(once.message, /answered 503\b/);
  assert.doesNotMatch(once.message, /times/);
});

test('without other instructions a request is tried six times', async () => {
  const { fetch, calls } = scripted([500]);
  const err = await failure(request(URL_, { fetch, sleep: fakeSleep().sleep }));
  assert.equal(calls.length, 6);
  assert.equal(err.status, 500);

  const five = scripted([500], [500], [500], [500], [500], [200, 'at last']);
  assert.equal((await request(URL_, { fetch: five.fetch, sleep: fakeSleep().sleep })).text, 'at last');
});

test('429 is explained as too many requests', async () => {
  const { fetch } = scripted([429]);
  const err = await failure(request(URL_, { fetch, sleep: fakeSleep().sleep, retries: 1 }));
  assert.equal(err.status, 429);
  assert.match(err.message, /too many requests/i);
});

test('a connection that fails is tried again, then reported without anything secret', async () => {
  const flaky = scripted(networkError(), [200, 'ok']);
  const one = fakeSleep();
  assert.equal((await request(URL_, { fetch: flaky.fetch, sleep: one.sleep })).status, 200);
  assert.deepEqual(one.slept, [500]);

  const { fetch, calls } = scripted(networkError('ENOTFOUND'));
  const err = await failure(request(`${URL_}?k=query-secret`, { fetch, sleep: fakeSleep().sleep, retries: 2, headers: { authorization: 'Bearer header-secret' } }));
  assert.equal(calls.length, 3);
  assert.match(err.message, /https:\/\/pedal\.example\/functions\/exportEntities could not be reached/);
  assert.match(err.message, /ENOTFOUND/);
  assert.match(err.hint, /address/);
  assert.equal(err.status, undefined);
  assert.equal(err.code, 'network');
  assert.doesNotMatch(said(err), /query-secret|header-secret|secret-in-cause|10\.1\.2\.3/);

  // an error with no code, or with a message of its own, adds nothing to the sentence
  const odd = scripted(new TypeError('Headers.append: "line\nbreak header-secret" is an invalid header value.'));
  const plain = await failure(request(URL_, { fetch: odd.fetch, sleep: fakeSleep().sleep, retries: 0 }));
  assert.match(plain.message, /could not be reached\.$/);
  assert.doesNotMatch(said(plain), /header-secret|invalid header/);

  // and a "code" that is a sentence is not a code
  const wordy = scripted(networkError('connect to 10.1.2.3 with header-secret failed'));
  const quiet = await failure(request(URL_, { fetch: wordy.fetch, sleep: fakeSleep().sleep, retries: 0 }));
  assert.match(quiet.message, /could not be reached\.$/);
});

test('nobody listening is a plain failure', async () => {
  // a port that was open a moment ago and is closed now
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));

  const err = await failure(request(`http://127.0.0.1:${port}/functions/x`, { retries: 1, sleep: fakeSleep().sleep }));
  assert.match(err.message, new RegExp(`http://127\\.0\\.0\\.1:${port}/functions/x could not be reached \\(ECONNREFUSED\\)`));
});

test('an answer that does not come in time is given up on', async () => {
  // a fetch that never answers, and gives up when it is told to (or the test would wait for ever)
  const hang = (url, { signal }) => new Promise((resolve, reject) => {
    const tooLong = setTimeout(() => reject(new Error('nobody told this request to give up')), 4000);
    signal.addEventListener('abort', () => {
      clearTimeout(tooLong);
      reject(signal.reason);
    });
  });
  const { fetch, calls } = scripted(hang);
  const { sleep, slept } = fakeSleep();
  const err = await failure(request(URL_, { fetch, sleep, timeoutMs: 20, retries: 1 }));
  assert.equal(calls.length, 2, 'it is tried again like a failed connection');
  assert.deepEqual(slept, [500]);
  assert.match(err.message, /did not answer within 0\.02 seconds/);
  assert.equal(err.code, 'timeout');

  const seen = scripted([200, 'ok']);
  await request(URL_, { fetch: seen.fetch });
  assert.ok(seen.calls[0].init.signal instanceof AbortSignal);
});

test('how long a request may take: one minute unless told otherwise', async (t) => {
  // The clock that ends a request is replaced by one that has already run out, and says what it was set to.
  const asked = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    asked.push(ms);
    return AbortSignal.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  });
  const fetch = async (url, { signal }) => {
    if (signal.aborted) throw signal.reason;
    return new Response('ok');
  };
  const options = { fetch, sleep: fakeSleep().sleep, retries: 0 };

  assert.equal((await failure(request(URL_, options))).message, `${URL_} did not answer within 60 seconds.`);
  assert.equal((await failure(request(URL_, { ...options, timeoutMs: 1500 }))).message, `${URL_} did not answer within 1.5 seconds.`);
  assert.equal((await failure(request(URL_, { ...options, timeoutMs: 1000 }))).message, `${URL_} did not answer within 1 second.`);
  assert.deepEqual(asked, [60_000, 1500, 1000]);
});

test('what is sent: the method, the headers, the body, and no following of redirects', async () => {
  const { fetch, calls } = scripted([200, '{}']);
  await request(URL_, { fetch });
  assert.equal(calls[0].url, URL_);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.body, undefined);

  await request(URL_, { fetch, method: 'POST', headers: { 'x-api-key': 'k' }, body: { entity: 'Bike', limit: 5 } });
  assert.equal(calls[1].init.method, 'POST');
  assert.equal(calls[1].init.body, '{"entity":"Bike","limit":5}');
  const sent = new Headers(calls[1].init.headers);
  assert.equal(sent.get('content-type'), 'application/json');
  assert.equal(sent.get('x-api-key'), 'k');

  await request(URL_, { fetch, method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'as it is' });
  assert.equal(calls[2].init.body, 'as it is');
  assert.equal(new Headers(calls[2].init.headers).get('content-type'), 'text/plain');

  // a content type the caller chose stays the only one, however it is spelled
  await request(URL_, { fetch, method: 'POST', headers: { 'Content-Type': 'application/vnd.pedal+json' }, body: { a: 1 } });
  assert.equal(calls[3].init.body, '{"a":1}');
  assert.equal(new Headers(calls[3].init.headers).get('content-type'), 'application/vnd.pedal+json');
});

test('a key or a token can be sent when it is one line of plain characters', () => {
  for (const good of ['k', 'door-key-0123456789', 'with space and ~!{}']) assert.equal(canBeSent(good), true, good);
  for (const bad of ['', 'line\nbreak', 'tab\there', 'accént', 'emoji 🚲', undefined, null, 42]) assert.equal(canBeSent(bad), false, String(bad));
});

test('a text from the other side is cut down to one short clean line', () => {
  assert.equal(remoteText('  Entity Ghost was not found.  \nat line 2\nat line 3'), 'Entity Ghost was not found.');
  assert.equal(remoteText('first\r\nsecond'), 'first');
  assert.equal(remoteText('bell\u0007and\u001b[31mcolour'), 'bell and [31mcolour');
  assert.equal(remoteText('x'.repeat(500)).length, 300);
  assert.equal(remoteText('abcdefgh', 3), 'abc');
  for (const nothing of [undefined, null, 42, { message: 'x' }, ['x']]) assert.equal(remoteText(nothing), '', String(nothing));
});

test('an answer that is not JSON says so when it is read as JSON', async () => {
  const { fetch } = scripted([200, '<!doctype html><title>Pedal</title>']);
  const res = await request(`${URL_}?q=1`, { fetch });
  assert.equal(res.text, '<!doctype html><title>Pedal</title>');
  assert.throws(() => res.json(), (err) => err instanceof Failure && /exportEntities answered with something that is not JSON/.test(err.message) && !/q=1|doctype/.test(err.message));
});

test('the caller can say what is worth another try', async () => {
  const outcomes = [];
  const { fetch, calls } = scripted([503, '{"error":"door_not_configured"}'], [200, 'never asked']);
  const { sleep, slept } = fakeSleep();
  const res = await request(URL_, {
    fetch,
    sleep,
    retryOn: (outcome) => {
      outcomes.push(outcome);
      return !outcome.text?.includes('door_not_configured');
    },
  });
  assert.equal(res.status, 503, 'handed back, not thrown');
  assert.equal(calls.length, 1);
  assert.deepEqual(slept, []);
  assert.equal(outcomes[0].status, 503);
  assert.equal(outcomes[0].text, '{"error":"door_not_configured"}');

  // a failed connection is described too
  const broken = scripted(networkError());
  const errors = [];
  await failure(request(URL_, { fetch: broken.fetch, sleep, retryOn: (outcome) => void errors.push(outcome.error) }));
  assert.deepEqual(errors, ['network']);
  assert.equal(broken.calls.length, 1);

  // saying yes to a 404 makes it a failure in the end
  const missing = scripted([404]);
  const err = await failure(request(URL_, { fetch: missing.fetch, sleep, retries: 2, retryOn: () => true }));
  assert.equal(err.status, 404);
  assert.equal(missing.calls.length, 3);
});

test('the pacer is asked before every try', async () => {
  const order = [];
  const { fetch } = scripted(
    () => { order.push('fetch'); return new Response('', { status: 503 }); },
    () => { order.push('fetch'); return new Response('ok'); },
  );
  await request(URL_, { fetch, sleep: async () => void order.push('sleep'), pacer: async () => void order.push('pacer') });
  assert.deepEqual(order, ['pacer', 'fetch', 'sleep', 'pacer', 'fetch']);
});

test('placeOf shows where a request went, and nothing that could be secret', () => {
  assert.equal(placeOf('https://pedal.example/functions/exportEntities?key=abc#frag'), 'https://pedal.example/functions/exportEntities');
  assert.equal(placeOf('https://someone:pw@pedal.example:8443/a/b/'), 'https://pedal.example:8443/a/b/');
  assert.equal(placeOf(new URL('http://127.0.0.1:3000')), 'http://127.0.0.1:3000/');
  assert.equal(placeOf('not an address'), 'the address given');
  assert.equal(placeOf(undefined), 'the address given');
});

test('a pacer lets so many through in a minute, and makes the rest wait', async () => {
  let now = 1_000_000;
  const slept = [];
  const pace = createPacer(3, { now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } });

  await pace();
  await pace();
  now += 10_000;
  await pace();
  assert.deepEqual(slept, [], 'three within a minute pass at once');

  await pace();
  assert.deepEqual(slept, [50_000], 'the fourth waits until the first is a minute old');
  await pace();
  assert.deepEqual(slept, [50_000], 'the second is a minute old by then too');
  await pace();
  assert.deepEqual(slept, [50_000, 10_000]);

  // after a quiet minute nothing waits
  now += 60_000;
  await pace();
  await pace();
  await pace();
  assert.equal(slept.length, 2);
});

test('a pacer plans by what it promised, not by what the clock says afterwards', async () => {
  // A clock that stands still: a sleep that ended early must not let the next caller through sooner.
  let now = 0;
  const slept = [];
  const pace = createPacer(2, { now: () => now, sleep: async (ms) => void slept.push(ms) });
  await pace();
  now = 10_000;
  await pace();
  now = 20_000;
  await pace();
  await pace();
  assert.deepEqual(slept, [40_000, 50_000], 'the third takes the place of the first, the fourth that of the second');
});

test('a pacer keeps its count when it is asked from several places at once', async () => {
  let now = 0;
  const slept = [];
  const pace = createPacer(2, { now: () => now, sleep: async (ms) => { slept.push(ms); await null; now += ms; } });
  await Promise.all([pace(), pace(), pace(), pace(), pace()]);
  assert.deepEqual(slept, [60_000, 60_000]);
  assert.equal(now, 120_000);
});

test('a pacer needs a number of requests it can count to', () => {
  for (const bad of [0, -1, 1.5, NaN, '60', undefined]) assert.throws(() => createPacer(bad), /whole number/, String(bad));
  assert.equal(typeof createPacer(60), 'function');
});
