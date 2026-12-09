import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { SAMPLE } from '../examples/mock-base44/seed.mjs';
import { main } from '../src/cli/main.mjs';
import { Failure } from '../src/core/errors.mjs';
import { openExport } from '../src/core/exportdir.mjs';
import { readJsonl, walk } from '../src/core/fsx.mjs';
import { formatSize, runFiles } from '../src/sources/filecopy.mjs';
import { census, classifyUrl, extractUrls, MIME_BY_EXT } from '../src/sources/fileurls.mjs';
import { runPull } from '../src/sources/pull.mjs';
import { fakeIo, tempDir } from './support/io.mjs';
import { makeSampleExport, SAMPLE_NOW as NOW } from './support/sample-export.mjs';

const APP = SAMPLE.appId;
const noWait = async () => {};
const sha = (data) => createHash('sha256').update(data).digest('hex');

async function lines(file) {
  const all = [];
  for await (const { value } of readJsonl(file)) all.push(value);
  return all;
}

/** The sample app, pulled, in a folder that is removed when the test ends. */
async function sample(t, options) {
  const made = await makeSampleExport(options);
  t.after(made.cleanup);
  return made;
}

const fileRequests = (mock, from = 0) => mock.requests.slice(from).filter((request) => request.path.startsWith('/__host/'));
const copy = async (made, options = {}) => runFiles({ exp: await openExport(made.dir), hostMap: made.mock.hostMap, sleep: noWait, now: () => NOW, ...options });
const entriesByUrl = async (dir) => new Map((await lines(path.join(dir, 'files.jsonl'))).map((entry) => [entry.source_url, entry]));

/** An export folder that holds these records, written by a pull like any other. */
async function exportOf(t, tables) {
  const dir = await tempDir(t);
  const withDates = Object.fromEntries(Object.entries(tables).map(([entity, list]) => [entity, list.map((record, i) => ({
    updated_date: `2026-06-01T10:00:${String(i % 60).padStart(2, '0')}.000000`,
    ...record,
  }))]));
  const source = {
    kind: 'door',
    describe: async () => ({ entities: Object.keys(withDates), capabilities: { count: false, cursor: false, skip: true } }),
    page: async (entity, { skip, limit }) => ({ items: withDates[entity].slice(skip, skip + limit), redacted: [] }),
  };
  const pulled = await runPull({ source, exp: await openExport(dir, { create: true, now: () => NOW }), now: () => NOW });
  assert.deepEqual(pulled.run.errors, []);
  return dir;
}

/** A fetch that answers from a table of addresses, and keeps what it was asked. */
function serving(table) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(String(url));
    const hit = table[String(url)];
    if (typeof hit === 'function') return hit(init);
    if (hit === undefined) return new Response('not here', { status: 404, headers: { 'content-type': 'text/html' } });
    const { body = 'data', status = 200, type = 'image/png', headers = {} } = hit;
    return new Response(body, { status, headers: { ...(type === null ? {} : { 'content-type': type }), ...headers } });
  };
  return { fetch, calls };
}

const MEDIA = 'https://media.base44.com/images/public/app1';
const run = async (dir, served, options = {}) => runFiles({ exp: await openExport(dir), fetch: served.fetch, sleep: noWait, now: () => NOW, ...options });

// ---------------------------------------------------------------- addresses

test('finds whole-value, nested and embedded addresses', () => {
  // a text that is one address is taken whole, whatever it ends with
  assert.deepEqual(extractUrls('https://a.example/x(1).png)'), ['https://a.example/x(1).png)']);
  assert.deepEqual(extractUrls('https://a.example/report.'), ['https://a.example/report.']);
  assert.deepEqual(extractUrls('  HTTPS://A.example/x?y=1&z=2#top \n'), ['HTTPS://A.example/x?y=1&z=2#top']);
  assert.deepEqual(extractUrls('  https://a.example/x). '), ['https://a.example/x).']);
  assert.deepEqual(extractUrls('HTTPS://a.example/x)'), ['HTTPS://a.example/x)']);
  // inside a longer text it ends where prose or markup goes on
  assert.deepEqual(extractUrls('see HTTP://a.example/x now'), ['HTTP://a.example/x']);
  assert.deepEqual(extractUrls('a broken link https://. and one more https://, here'), []);
  assert.deepEqual(extractUrls('See https://a.example/doc.pdf. Thanks'), ['https://a.example/doc.pdf']);
  assert.deepEqual(extractUrls('<p><img src="https://s.example/a.png" alt=x> and (https://b.example/y), then https://c.example/z; or <https://d.example/w>: done</p>'),
    ['https://s.example/a.png', 'https://b.example/y', 'https://c.example/z', 'https://d.example/w']);
  assert.deepEqual(extractUrls("[a photo](https://a.example/p.png) and 'https://a.example/q.png'"), ['https://a.example/p.png', 'https://a.example/q.png']);
  assert.deepEqual(extractUrls('{"url":"https://a.example/in-json.png","next":"https:\\/\\/a.example"} https://a.example/a\\nhttps://b.example/b,;:.'),
    ['https://a.example/in-json.png', 'https://a.example/a', 'https://b.example/b']);
  assert.deepEqual(extractUrls('twice https://a.example/x and again https://a.example/x'), ['https://a.example/x', 'https://a.example/x']);

  // at any depth, in the order of the record
  assert.deepEqual(extractUrls({ photo: 'https://x.example/1', list: ['https://x.example/2', { deep: [{ deeper: 'go to http://x.example/3 now' }] }], n: 5, none: null, yes: true }),
    ['https://x.example/1', 'https://x.example/2', 'http://x.example/3']);
  assert.deepEqual(extractUrls(['https://x.example/1']), ['https://x.example/1']);

  // what is not an address
  for (const nothing of ['', 'no address here', 'http://', 'https:// spaced', 'ftp://x.example/a', 'mailto:a@x.example', 'www.x.example/a', 'xhttps://', 12, null, undefined, {}, []]) {
    assert.deepEqual(extractUrls(nothing), [], String(nothing));
  }
  // field names are not looked at
  assert.deepEqual(extractUrls({ 'https://key.example/a': 1 }), []);
});

test('tells Base44 file addresses from other Base44 addresses and from the outside', () => {
  const file = (form, host) => ({ kind: 'base44-file', host, form });
  // the five forms of the sample
  assert.deepEqual(classifyUrl(`https://base44.app/api/apps/${APP}/files/public/${APP}/0a1b2c3d_bike-01.jpg`), file('app-files', 'base44.app'));
  assert.deepEqual(classifyUrl(`https://base44.app/api/apps/${APP}/files/mp/public/${APP}/0a1b2c3d_contract-01.pdf`), file('app-files', 'base44.app'));
  assert.deepEqual(classifyUrl(`https://media.base44.com/images/public/${APP}/0a1b2c3d_review-01.png`), file('media', 'media.base44.com'));
  assert.deepEqual(classifyUrl(`https://media.base44.com/files/public/${APP}/0a1b2c3d_frame-scan.tif`), file('media', 'media.base44.com'));
  assert.deepEqual(classifyUrl(`https://storage.base44.com/${APP}/0a1b2c3d_map-1.png`), file('storage', 'storage.base44.com'));
  // the older storage, and the host in capitals
  assert.deepEqual(classifyUrl('https://abcdefgh.supabase.co/storage/v1/object/public/base44-prod/public/x/y.png'), file('legacy-storage', 'abcdefgh.supabase.co'));
  assert.deepEqual(classifyUrl(`HTTPS://Media.Base44.COM/images/public/${APP}/a.png`), file('media', 'media.base44.com'));
  assert.deepEqual(classifyUrl(`http://base44.app/api/apps/${APP}/files/public/a.png?download=1`), file('app-files', 'base44.app'));

  // on Base44, and not a file that is known
  const other = (host) => ({ kind: 'base44-other', host, form: null });
  assert.deepEqual(classifyUrl('https://pedal-and-co.base44.app/Bikes'), other('pedal-and-co.base44.app'));
  assert.deepEqual(classifyUrl(`https://base44.app/api/apps/${APP}/entities/Bike`), other('base44.app'));
  assert.deepEqual(classifyUrl(`https://base44.app/api/apps/${APP}/files/public/`), other('base44.app'));
  assert.deepEqual(classifyUrl('https://media.base44.com/videos/public/a.mp4'), other('media.base44.com'));
  assert.deepEqual(classifyUrl('https://media.base44.com/images/public/'), other('media.base44.com'));
  assert.deepEqual(classifyUrl('https://storage.base44.com/'), other('storage.base44.com'));
  assert.deepEqual(classifyUrl('https://app.base44.com/apps/1'), other('app.base44.com'));
  assert.deepEqual(classifyUrl('https://base44.com'), other('base44.com'));
  assert.deepEqual(classifyUrl('https://abcdefgh.supabase.co/storage/v1/object/public/base44-prod/'), { kind: 'external', host: 'abcdefgh.supabase.co', form: null });

  // outside
  const outside = (host) => ({ kind: 'external', host, form: null });
  assert.deepEqual(classifyUrl('https://images.example.org/bikes/heron-1.jpg'), outside('images.example.org'));
  assert.deepEqual(classifyUrl('https://notbase44.app/api/apps/x/files/public/y.png'), outside('notbase44.app'));
  assert.deepEqual(classifyUrl('https://base44.app.evil.example/api/apps/x/files/public/y.png'), outside('base44.app.evil.example'));
  assert.deepEqual(classifyUrl('https://media.base44.com.evil.example/images/public/y.png'), outside('media.base44.com.evil.example'));
  assert.deepEqual(classifyUrl('https://abc.supabase.co/storage/v1/object/public/other-bucket/y.png'), outside('abc.supabase.co'));
  assert.deepEqual(classifyUrl('https://files.example/storage/v1/object/public/base44-prod/y.png'), outside('files.example'));
  assert.deepEqual(classifyUrl('not an address'), outside(''));

  // a pattern of the user's makes a file of whatever it matches, and of nothing else
  const extra = [/^https:\/\/cdn\.example\.net\/u\//, /\.heic$/];
  assert.deepEqual(classifyUrl('https://cdn.example.net/u/1.png', extra), file('custom', 'cdn.example.net'));
  assert.deepEqual(classifyUrl('https://pedal-and-co.base44.app/photo.heic', extra), file('custom', 'pedal-and-co.base44.app'));
  assert.deepEqual(classifyUrl('https://cdn.example.net/v/1.png', extra), outside('cdn.example.net'));
  // a pattern that remembers where it stopped still matches the next address
  const sticky = [/cdn\.example\.net\/u\/.+/g];
  assert.equal(classifyUrl('https://cdn.example.net/u/a-long-name.png', sticky).form, 'custom');
  assert.equal(classifyUrl('https://cdn.example.net/u/b.png', sticky).form, 'custom');
  assert.deepEqual(classifyUrl(`https://storage.base44.com/${APP}/a.heic`, extra), file('storage', 'storage.base44.com'), 'a known form keeps its name');
});

test('the census counts every host', async (t) => {
  assert.deepEqual(census([
    'https://images.example.org/a.jpg', 'https://zeta.example/1', 'https://images.example.org/b.jpg', 'https://alpha.example/1',
    'https://app.base44.com/x', `https://storage.base44.com/${APP}/a.png`, `https://storage.base44.com/${APP}/b.png`, 'https://storage.base44.com/',
    `https://media.base44.com/images/public/${APP}/a.png`, 'not an address',
  ]), [
    { host: 'storage.base44.com', kind: 'base44-file', count: 2 },
    { host: 'media.base44.com', kind: 'base44-file', count: 1 },
    { host: 'app.base44.com', kind: 'base44-other', count: 1 },
    { host: 'storage.base44.com', kind: 'base44-other', count: 1 },
    { host: 'images.example.org', kind: 'external', count: 2 },
    { host: 'alpha.example', kind: 'external', count: 1 },
    { host: 'zeta.example', kind: 'external', count: 1 },
  ]);
  assert.deepEqual(census([]), []);
  assert.deepEqual(census(['https://cdn.example.net/u/1.png'], [/cdn\.example\.net/]), [{ host: 'cdn.example.net', kind: 'base44-file', count: 1 }]);

  // the five rows of the sample
  const made = await sample(t, { withFiles: true });
  assert.deepEqual(made.files.census, [
    { host: 'base44.app', kind: 'base44-file', count: 36 },
    { host: 'media.base44.com', kind: 'base44-file', count: 31 },
    { host: 'storage.base44.com', kind: 'base44-file', count: 3 },
    { host: 'pedal-and-co.base44.app', kind: 'base44-other', count: 1 },
    { host: 'images.example.org', kind: 'external', count: 10 },
  ]);
  assert.deepEqual(Object.fromEntries(made.files.census.map((row) => [row.host, row.count])), SAMPLE.files.census);
  assert.deepEqual(made.files.unrecognised, ['https://pedal-and-co.base44.app/Bikes']);
});

// ---------------------------------------------------------------- the sample

test('downloads each file once', async (t) => {
  const made = await sample(t, { withFiles: true });
  const { dir, mock, files } = made;
  assert.equal(SAMPLE.files.base44, 70);

  const entries = await lines(path.join(dir, 'files.jsonl'));
  assert.equal(entries.length, 70);
  assert.equal(new Set(entries.map((entry) => entry.source_url)).size, 70);
  const ok = entries.filter((entry) => entry.status === 'ok');
  assert.equal(ok.length, 68);
  assert.equal(entries.filter((entry) => entry.status === 'error').length, 1);
  assert.equal(entries.filter((entry) => entry.status === 'skipped').length, 1);

  let total = 0;
  for (const entry of ok) {
    const served = mock.files.get(entry.fetched_from ?? entry.source_url);
    assert.match(entry.path, /^files\/[0-9a-f]{2}\/[0-9a-f]{64}\.(jpg|pdf|png)$/);
    const name = sha(entry.source_url);
    assert.equal(entry.path, `files/${name.slice(0, 2)}/${name}.${/\.([a-z]+)$/.exec(entry.source_url)[1]}`, 'the path follows from the address alone');
    const bytes = readFileSync(path.join(dir, entry.path));
    assert.ok(bytes.equals(served.bytes), entry.source_url);
    assert.equal(entry.bytes, bytes.length);
    assert.equal(entry.sha256, sha(bytes));
    assert.equal(entry.refs, 1);
    assert.equal(entry.error, undefined);
    assert.equal(entry.form, classifyUrl(entry.source_url).form);
    total += bytes.length;
  }
  assert.deepEqual(Object.keys(ok.find((entry) => entry.fetched_from === undefined)), ['source_url', 'form', 'status', 'path', 'bytes', 'content_type', 'sha256', 'refs']);
  assert.deepEqual(new Set(ok.map((entry) => entry.content_type)), new Set(['image/jpeg', 'application/pdf', 'image/png']));

  // what is on disk is what the list says, and nothing else
  assert.deepEqual(walk(path.join(dir, 'files')).map((rel) => `files/${rel}`).sort(), ok.map((entry) => entry.path).sort());

  // every place an address was found in
  const refs = await lines(path.join(dir, 'file-refs.jsonl'));
  assert.equal(refs.length, 70);
  for (const ref of refs) assert.deepEqual(Object.keys(ref), ['entity', 'id', 'source_url']);
  assert.deepEqual([...new Set(refs.map((ref) => ref.entity))].sort(), ['Bike', 'Location', 'MaintenanceLog', 'Rental', 'Review']);
  assert.equal(refs.filter((ref) => ref.entity === 'Review').length, 30);
  assert.equal(new Set(refs.filter((ref) => ref.entity === 'Review').map((ref) => ref.id)).size, 20);
  const bike = mock.store.list('Bike')[0];
  assert.deepEqual(refs.filter((ref) => ref.id === bike.id), [{ entity: 'Bike', id: bike.id, source_url: bike.photo_url }]);

  // the result, and the manifest
  const { census: _census, unrecognised: _unrecognised, privateHints: _hints, ...counts } = files;
  assert.deepEqual(counts, { found: 70, ok: 68, error: 1, skipped: 1, pending: 0, bytes: total, downloaded: 68, stopped: false });
  const exp = await openExport(dir);
  assert.deepEqual(exp.manifest.files, { found: 70, ok: 68, error: 1, skipped: 1, bytes: total, updated_at: NOW.toISOString() });
  assert.equal(existsSync(path.join(dir, '.lock')), false);
  assert.equal(exp.manifest.entities.Rental.count, 1350, 'the rest of the manifest is as it was');

  // one request a file: two for the one that moved, none twice
  const asked = fileRequests(mock).map((request) => request.path);
  assert.equal(asked.length, 71);
  assert.equal(new Set(asked).size, 71);
  assert.ok(fileRequests(mock).every((request) => request.method === 'GET' && request.headers['x-api-key'] === undefined && request.headers.authorization === undefined));
});

test('a file that could not be copied says why', async (t) => {
  const { dir } = await sample(t, { withFiles: true });
  const entries = await lines(path.join(dir, 'files.jsonl'));
  const failed = entries.find((entry) => entry.status === 'error');
  assert.match(failed.source_url, /_review-19\.png$/);
  assert.deepEqual(failed, { source_url: failed.source_url, form: 'media', status: 'error', path: null, bytes: null, content_type: null, sha256: null, error: 'The address answered 404: the file is not there any more.', refs: 1 });
});

test('a generic binary type is replaced by the extension\'s', async (t) => {
  const { dir, mock } = await sample(t, { withFiles: true });
  const entries = await entriesByUrl(dir);
  const bike11 = [...entries.values()].find((entry) => /_bike-11\.jpg$/.test(entry.source_url));
  assert.equal(mock.files.get(bike11.source_url).contentType, 'application/octet-stream');
  assert.equal(bike11.content_type, 'image/jpeg');
  assert.equal(MIME_BY_EXT.jpg, 'image/jpeg');
  for (const [ext, type] of Object.entries({ jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf', csv: 'text/csv', mp4: 'video/mp4', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip', txt: 'text/plain', json: 'application/json', tif: 'image/tiff' })) {
    assert.equal(MIME_BY_EXT[ext], type, ext);
  }
});

test('a moved file is fetched from the media host', async (t) => {
  const { dir, mock } = await sample(t, { withFiles: true });
  const entries = await entriesByUrl(dir);
  const bike07 = [...entries.values()].find((entry) => /_bike-07\.jpg$/.test(entry.source_url));
  const fileName = bike07.source_url.split('/').at(-1);
  assert.equal(bike07.source_url, `https://base44.app/api/apps/${APP}/files/public/${APP}/${fileName}`, 'the address of the record is kept');
  assert.equal(bike07.fetched_from, `https://media.base44.com/images/public/${APP}/${fileName}`);
  assert.equal(bike07.status, 'ok');
  assert.equal(bike07.path, `files/${sha(bike07.source_url).slice(0, 2)}/${sha(bike07.source_url)}.jpg`);
  assert.ok(readFileSync(path.join(dir, bike07.path)).equals(mock.files.get(bike07.fetched_from).bytes));
  assert.deepEqual(Object.keys(bike07), ['source_url', 'form', 'status', 'path', 'bytes', 'content_type', 'sha256', 'fetched_from', 'refs']);
});

test('a file over the limit is skipped without reading its body', async (t) => {
  const made = await sample(t);
  const started = Date.now();
  const files = await copy(made);
  // the stand-in announces 73 MB, sends a little, and holds the rest back for five seconds
  assert.ok(Date.now() - started < 4000, `${Date.now() - started} ms`);
  assert.equal(files.skipped, 1);
  const scan = [...(await entriesByUrl(made.dir)).values()].find((entry) => entry.status === 'skipped');
  assert.deepEqual(scan, { source_url: scan.source_url, form: 'media', status: 'skipped', path: null, bytes: 73_000_000, content_type: 'image/tiff', sha256: null, error: 'It is 69.6 MB, over the limit of 50 MB for one file.', refs: 1 });
  assert.match(scan.source_url, /_frame-scan\.tif$/);
  assert.equal(walk(path.join(made.dir, 'files')).some((rel) => rel.includes('tmp')), false, 'nothing half-written stays');

  // a smaller limit skips more, and what was skipped is tried again when the limit allows it
  const dir = made.dir;
  const tight = await copy(made, { maxFileMb: 0.0001 });
  assert.equal(tight.skipped, 1, 'files that were copied stay copied');
  for (const rel of walk(path.join(dir, 'files'))) rmSync(path.join(dir, 'files', rel));
  const before = made.mock.requests.length;
  const none = await copy(made, { maxFileMb: 0.0001 });
  assert.deepEqual([none.ok, none.skipped, none.error, none.downloaded], [0, 69, 1, 0]);
  assert.equal(fileRequests(made.mock, before).length, 69, 'each was asked once, to learn its size');
  const stillNone = await copy(made, { maxFileMb: 0.0001 });
  assert.equal(stillNone.skipped, 69);
  assert.equal(fileRequests(made.mock, before).length, 69, 'a size that is known is not asked again');
  const roomy = await copy(made);
  assert.deepEqual([roomy.ok, roomy.skipped, roomy.error, roomy.downloaded], [68, 1, 1, 68]);
});

test('--max-total-mb stops the run, and the next one continues', async (t) => {
  const made = await sample(t);
  const first = await copy(made, { maxTotalMb: 0.02, concurrency: 2 });
  assert.equal(first.stopped, true);
  assert.ok(first.ok >= 10 && first.ok < 40, `${first.ok} files fit in 20 KB`);
  assert.ok(first.bytes <= 0.02 * 1024 * 1024, 'the limit holds');
  assert.equal(first.pending, 70 - first.ok - first.error - first.skipped);
  assert.ok(first.pending > 20);
  assert.equal(first.downloaded, first.ok);
  const listed = await lines(path.join(made.dir, 'files.jsonl'));
  assert.equal(listed.length, 70 - first.pending, 'what was not tried is not in the list');
  assert.equal((await openExport(made.dir)).manifest.files.found, 70);

  const before = made.mock.requests.length;
  const second = await copy(made);
  assert.deepEqual([second.ok, second.error, second.skipped, second.pending, second.stopped], [68, 1, 1, 0, false]);
  assert.equal(second.downloaded, 68 - first.ok);
  const again = new Set(fileRequests(made.mock, before).map((request) => request.path));
  const earlier = new Set(fileRequests(made.mock, 0).slice(0, fileRequests(made.mock, 0).length - fileRequests(made.mock, before).length).map((request) => request.path));
  // only what was under way when the limit was reached is asked for again
  assert.ok([...again].filter((one) => earlier.has(one)).length <= 2);
});

test('a second run downloads nothing, and --retry-errors tries the failed one again', async (t) => {
  const made = await sample(t, { withFiles: true });
  const { dir, mock } = made;
  const listBefore = readFileSync(path.join(dir, 'files.jsonl'), 'utf8');

  let before = mock.requests.length;
  const second = await copy(made);
  assert.equal(fileRequests(mock, before).length, 0);
  assert.deepEqual([second.found, second.ok, second.error, second.skipped, second.downloaded], [70, 68, 1, 1, 0]);
  assert.equal(readFileSync(path.join(dir, 'files.jsonl'), 'utf8'), listBefore);
  assert.equal(second.bytes, made.files.bytes);

  before = mock.requests.length;
  const retried = await copy(made, { retryErrors: true });
  const asked = fileRequests(mock, before);
  assert.equal(asked.length, 1);
  assert.match(asked[0].path, /_review-19\.png$/);
  assert.equal(retried.error, 1);

  // the file is there now
  const failed = [...(await entriesByUrl(dir)).values()].find((entry) => entry.status === 'error');
  mock.files.set(failed.source_url, { bytes: Buffer.from('found again'), contentType: 'image/png', status: 200 });
  const mended = await copy(made, { retryErrors: true });
  assert.deepEqual([mended.ok, mended.error, mended.downloaded], [69, 0, 1]);
  assert.equal((await entriesByUrl(dir)).get(failed.source_url).error, undefined);

  // a file that was removed from the folder is fetched again
  const one = [...(await entriesByUrl(dir)).values()].find((entry) => entry.status === 'ok');
  rmSync(path.join(dir, one.path));
  before = mock.requests.length;
  const restored = await copy(made);
  assert.equal(fileRequests(mock, before).length, 1);
  assert.equal(restored.downloaded, 1);
  assert.ok(existsSync(path.join(dir, one.path)));
});

test('--match turns a custom pattern into a file', async (t) => {
  const made = await sample(t);
  const { mock } = made;
  const gallery = mock.store.list('Bike').flatMap((bike) => bike.gallery);
  assert.equal(gallery.length, 10);
  mock.files.set(gallery[0], { bytes: Buffer.from('a picture kept somewhere else'), contentType: 'image/jpeg', status: 200 });
  const hostMap = { ...mock.hostMap, 'https://images.example.org': `${mock.url}/__host/images.example.org` };

  const files = await copy(made, { match: ['^https://images\\.example\\.org/'], hostMap });
  assert.equal(files.found, 80);
  assert.deepEqual([files.ok, files.error, files.skipped], [69, 10, 1]);
  assert.deepEqual(files.census.find((row) => row.host === 'images.example.org'), { host: 'images.example.org', kind: 'base44-file', count: 10 });
  assert.equal(files.census.some((row) => row.kind === 'external'), false);
  const entry = (await entriesByUrl(made.dir)).get(gallery[0]);
  assert.equal(entry.form, 'custom');
  assert.equal(entry.status, 'ok');
  assert.equal(readFileSync(path.join(made.dir, entry.path), 'utf8'), 'a picture kept somewhere else');
  // two bikes of five have a gallery of two: two references each
  assert.equal((await lines(path.join(made.dir, 'file-refs.jsonl'))).length, 80);
});

test('fields that may hold private files are reported', async (t) => {
  const made = await sample(t, { withFiles: true });
  assert.equal(SAMPLE.facts.maintenanceLogsWithReportUri, 2);
  assert.deepEqual(made.files.privateHints, [{ entity: 'MaintenanceLog', field: 'report_uri', count: 2 }]);

  // by the name of the field, whatever the value looks like, and by a value that says so itself
  const dir = await exportOf(t, {
    Doc: [
      { id: 'd1', file_uri: 'a1b2c3d4e5', scanUri: 'whatever this app kept', nested: { signed_uri: 'x/y', list: [{ doc_uri: 'z' }, { doc_uri: 'w' }] } },
      { id: 'd2', file_uri: '', scanUri: null, attachment: 'private/app1/0a1b2c3d_report.pdf', photo: 'images/cover.png', uri: 'https://x.example/public.png' },
      { id: 'd3', file_uri: 'q9', note: 'kept in the private/ folder of the office', link: 'base44://private/app1/contract.docx' },
      { id: 'd4', curious: 'a word with uri in it', missouri: 'and one that ends with it', where: 'private/ is the folder', see: 'look in private/app1/x.pdf' },
    ],
    Alpha: [{ id: 'a1', z_uri: 'k' }],
    Other: [{ id: 'o1', title: 'nothing of the kind' }],
  });
  const files = await run(dir, serving({}));
  assert.deepEqual(files.privateHints, [
    { entity: 'Alpha', field: 'z_uri', count: 1 },
    { entity: 'Doc', field: 'attachment', count: 1 },
    { entity: 'Doc', field: 'file_uri', count: 2 },
    { entity: 'Doc', field: 'link', count: 1 },
    { entity: 'Doc', field: 'nested.list.doc_uri', count: 2 },
    { entity: 'Doc', field: 'nested.signed_uri', count: 1 },
    { entity: 'Doc', field: 'scanUri', count: 1 },
  ]);
});

// ---------------------------------------------------------------- one address at a time

test('an address found in several places is downloaded once, and every place is listed', async (t) => {
  const shared = `${MEDIA}/logo.png`;
  const dir = await exportOf(t, {
    Page: [
      { id: 'p1', logo: shared, body: `<img src="${shared}"> and again ${shared}` },
      { id: 'p2', logo: shared },
    ],
    Post: [{ id: 'x1', images: [shared, `${MEDIA}/other.png`] }],
  });
  const served = serving({ [shared]: { body: 'logo' }, [`${MEDIA}/other.png`]: { body: 'other' } });
  const files = await run(dir, served);
  assert.deepEqual([files.found, files.ok], [2, 2]);
  assert.deepEqual(served.calls.sort(), [shared, `${MEDIA}/other.png`].sort());
  assert.deepEqual(await lines(path.join(dir, 'file-refs.jsonl')), [
    { entity: 'Page', id: 'p1', source_url: shared },
    { entity: 'Page', id: 'p2', source_url: shared },
    { entity: 'Post', id: 'x1', source_url: shared },
    { entity: 'Post', id: 'x1', source_url: `${MEDIA}/other.png` },
  ]);
  const entries = await entriesByUrl(dir);
  assert.equal(entries.get(shared).refs, 3);
  assert.equal(entries.get(`${MEDIA}/other.png`).refs, 1);
  assert.deepEqual([...entries.keys()], [shared, `${MEDIA}/other.png`], 'in the order they were found');

  // a record that no longer points to a file: the file stays, with nothing pointing to it
  const smaller = await exportOf(t, { Page: [{ id: 'p1', logo: shared }] });
  writeFileSync(path.join(smaller, 'files.jsonl'), readFileSync(path.join(dir, 'files.jsonl')));
  const after = await run(smaller, serving({ [shared]: { body: 'logo' } }));
  assert.equal(after.found, 1);
  const kept = await entriesByUrl(smaller);
  assert.equal(kept.get(`${MEDIA}/other.png`).refs, 0);
  assert.equal(kept.get(shared).refs, 1);
});

test('the name and the type of a file come from its address and from what is served', async (t) => {
  const urls = {
    plain: `${MEDIA}/a.PNG`,
    query: `${MEDIA}/b.jpeg?width=200&x=.gif`,
    noExt: `${MEDIA}/c`,
    noExtNoType: `${MEDIA}/d`,
    params: `${MEDIA}/e.csv`,
    odd: `${MEDIA}/f.this-is-no-extension`,
    dotted: `${MEDIA}/v1.2/g`,
    unknown: `${MEDIA}/h.xyz`,
    octet: `${MEDIA}/i.unknownext`,
    long: `${MEDIA}/j.abcdefghijk`,
    photo: `${MEDIA}/k`,
    sizeless: `${MEDIA}/l.png`,
    empty: `${MEDIA}/m.txt`,
  };
  const dir = await exportOf(t, { Thing: [{ id: 't1', ...urls }] });
  const files = await run(dir, serving({
    [urls.plain]: { type: 'image/png' },
    [urls.query]: { type: 'application/octet-stream' },
    [urls.noExt]: { type: 'image/webp' },
    [urls.noExtNoType]: { type: null, body: new Uint8Array(4) },
    [urls.params]: { type: 'Text/CSV; charset=utf-8' },
    [urls.odd]: { type: 'application/pdf' },
    [urls.dotted]: { type: 'application/x-unheard-of' },
    [urls.unknown]: { type: 'application/x-unheard-of' },
    [urls.octet]: { type: 'binary/octet-stream' },
    [urls.long]: { type: '' },
    [urls.photo]: { type: 'image/jpeg' },
    [urls.sizeless]: { headers: { 'content-length': 'a lot' } },
    [urls.empty]: () => new Response(null, { headers: { 'content-type': 'text/plain' } }),
  }));
  assert.equal(files.ok, 13);
  const entries = await entriesByUrl(dir);
  const got = (key) => [entries.get(urls[key]).path.split('.').at(-1), entries.get(urls[key]).content_type];
  assert.deepEqual(got('plain'), ['png', 'image/png']);
  assert.deepEqual(got('query'), ['jpeg', 'image/jpeg']);
  assert.deepEqual(got('noExt'), ['webp', 'image/webp']);
  assert.deepEqual(got('noExtNoType'), ['bin', 'application/octet-stream']);
  assert.deepEqual(got('params'), ['csv', 'text/csv']);
  assert.deepEqual(got('odd'), ['pdf', 'application/pdf']);
  assert.deepEqual(got('dotted'), ['bin', 'application/x-unheard-of']);
  assert.deepEqual(got('unknown'), ['xyz', 'application/x-unheard-of']);
  assert.deepEqual(got('octet'), ['unknownext', 'application/octet-stream']);
  assert.deepEqual(got('long'), ['bin', 'application/octet-stream']);
  assert.deepEqual(got('photo'), ['jpg', 'image/jpeg']);
  assert.deepEqual(got('sizeless'), ['png', 'image/png']);
  assert.deepEqual(got('empty'), ['txt', 'text/plain']);
  assert.equal(entries.get(urls.empty).bytes, 0);
  assert.equal(readFileSync(path.join(dir, entries.get(urls.empty).path)).length, 0);
  for (const entry of entries.values()) assert.match(entry.path, /^files\/[0-9a-f]{2}\/[0-9a-f]{64}\.[a-z0-9]{1,10}$/);
});

test('a busy host is tried again, a dead one is not', async (t) => {
  const urls = Object.fromEntries(['flaky', 'down', 'offline', 'gone', 'forbidden', 'login', 'odd', 'short', 'page', 'pageOk', 'cut'].map((name) => [name, `${MEDIA}/${name}.png`]));
  urls.pageOk = `${MEDIA}/pageOk.html`;
  const dir = await exportOf(t, { Thing: [{ id: 't1', ...urls }] });
  let flaky = 0;
  let offline = 0;
  const served = serving({
    [urls.flaky]: () => ((flaky += 1) < 3 ? new Response('busy', { status: flaky === 1 ? 503 : 429 }) : new Response('there', { headers: { 'content-type': 'image/png' } })),
    [urls.down]: { status: 500, body: 'no' },
    [urls.offline]: () => {
      offline += 1;
      throw Object.assign(new TypeError('fetch failed: secret-looking detail'), { cause: { code: 'ECONNREFUSED' } });
    },
    [urls.forbidden]: { status: 403, body: 'no' },
    [urls.login]: { status: 401, body: 'no' },
    [urls.odd]: () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'not a code: secret-looking' } });
    },
    [urls.short]: { body: 'four', headers: { 'content-length': '10' } },
    [urls.page]: { type: 'text/html; charset=utf-8', body: '<!doctype html><title>App</title>' },
    [urls.pageOk]: { type: 'text/html', body: '<!doctype html><title>A page that was uploaded</title>' },
    [urls.cut]: () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('half'));
        controller.error(new Error('the line dropped'));
      },
    }), { headers: { 'content-type': 'image/png' } }),
  });
  const waits = [];
  const files = await run(dir, served, { sleep: async (ms) => waits.push(ms) });
  assert.deepEqual([files.ok, files.error], [2, 9]);
  const entries = await entriesByUrl(dir);
  const error = (name) => entries.get(urls[name]).error;
  assert.equal(entries.get(urls.flaky).status, 'ok');
  assert.equal(flaky, 3);
  assert.equal(error('down'), 'The address answered 500.');
  assert.equal(served.calls.filter((url) => url === urls.down).length, 3, 'three tries');
  assert.equal(error('offline'), 'The host could not be reached (ECONNREFUSED).');
  assert.equal(offline, 3);
  assert.equal(error('gone'), 'The address answered 404: the file is not there any more.');
  assert.equal(served.calls.filter((url) => url === urls.gone).length, 1, 'what is gone is gone');
  assert.equal(error('forbidden'), 'The address answered 403: the file is not public.');
  assert.equal(served.calls.filter((url) => url === urls.forbidden).length, 1);
  assert.equal(error('login'), 'The address answered 401: the file is not public.');
  assert.equal(served.calls.filter((url) => url === urls.login).length, 1);
  assert.equal(error('odd'), 'The host could not be reached.');
  assert.equal(error('short'), 'The download broke off before the end.');
  assert.equal(served.calls.filter((url) => url === urls.short).length, 3);
  assert.equal(error('page'), 'The address answered with a web page instead of the file.');
  assert.equal(served.calls.filter((url) => url === urls.page).length, 1);
  assert.equal(entries.get(urls.pageOk).status, 'ok', 'a file that is a web page is a file');
  assert.equal(error('cut'), 'The download broke off before the end.');
  assert.equal(served.calls.filter((url) => url === urls.cut).length, 3);
  // six addresses were tried three times: a second's wait, then two
  assert.deepEqual(waits.sort((a, b) => a - b), [...Array(6).fill(1000), ...Array(6).fill(2000)]);
  assert.deepEqual(walk(path.join(dir, 'files')).length, 2, 'no half-written file stays');
  assert.doesNotMatch(JSON.stringify([...entries.values()]), /secret-looking/);
});

test('a file with no announced size is cut off at the limit', async (t) => {
  const big = `${MEDIA}/endless.bin`;
  const small = `${MEDIA}/small.bin`;
  const exact = `${MEDIA}/exact.bin`;
  const dir = await exportOf(t, { Thing: [{ id: 't1', big, small, exact }] });
  let sent = 0;
  const signals = [];
  const justFits = () => new Response(new Uint8Array(1024 * 1024), { headers: { 'content-length': String(1024 * 1024) } });
  const stream = ({ signal }) => new Response((signals.push(signal), new ReadableStream({
    pull(controller) {
      sent += 1;
      assert.ok(sent < 500, 'the download is stopped');
      controller.enqueue(new Uint8Array(64 * 1024));
    },
  })));
  const files = await run(dir, serving({ [big]: stream, [small]: () => new Response(new Uint8Array(1000)), [exact]: justFits }), { maxFileMb: 1 });
  assert.deepEqual([files.ok, files.skipped], [2, 1]);
  assert.deepEqual(signals.map((signal) => signal.aborted), [true], 'the connection is given up');
  const entry = (await entriesByUrl(dir)).get(big);
  assert.equal(entry.status, 'skipped');
  assert.equal(entry.error, 'It is over the limit of 1 MB for one file.');
  assert.equal(entry.bytes, null);
  assert.equal(walk(path.join(dir, 'files')).length, 2);
  // a size that was never learnt is asked again
  const again = serving({ [big]: stream, [small]: { body: 'x' }, [exact]: justFits });
  sent = 0;
  await run(dir, again, { maxFileMb: 1 });
  assert.deepEqual(again.calls, [big]);
});

test('only the public address that moved is looked for on the media host', async (t) => {
  const moved = 'https://base44.app/api/apps/app1/files/public/app1/moved.png';
  const movedNowhere = 'https://base44.app/api/apps/app1/files/public/app1/nowhere.png';
  const contract = 'https://base44.app/api/apps/app1/files/mp/public/app1/contract.pdf';
  const movedBadly = 'https://base44.app/api/apps/app1/files/public/app1/badly.png';
  const closed = 'https://base44.app/api/apps/app1/files/public/app1/closed.png';
  const elsewhere = 'https://files.example/api/apps/app1/files/public/app1/elsewhere.png';
  const dir = await exportOf(t, { Thing: [{ id: 't1', moved, movedNowhere, contract, movedBadly, closed, elsewhere }] });
  const served = serving({
    'https://media.base44.com/images/public/app1/moved.png': { body: 'here now' },
    'https://media.base44.com/images/public/app1/badly.png': { status: 410, body: 'no' },
    [closed]: { status: 403, body: 'no' },
  });
  const files = await run(dir, served, { concurrency: 1, match: ['^https://files\\.example/'] });
  assert.deepEqual([files.ok, files.error], [1, 5]);
  assert.deepEqual(served.calls, [
    moved, 'https://media.base44.com/images/public/app1/moved.png',
    movedNowhere, 'https://media.base44.com/images/public/app1/nowhere.png',
    contract,
    movedBadly, 'https://media.base44.com/images/public/app1/badly.png',
    closed,
    elsewhere,
  ]);
  assert.equal((await entriesByUrl(dir)).get(movedBadly).error, 'The address answered 404: the file is not there any more.');
  const entries = await entriesByUrl(dir);
  assert.equal(entries.get(moved).fetched_from, 'https://media.base44.com/images/public/app1/moved.png');
  assert.equal(entries.get(movedNowhere).fetched_from, undefined);
  assert.equal(entries.get(movedNowhere).error, 'The address answered 404: the file is not there any more.');
});

test('no more files are downloaded at once than allowed, and hosts are replaced only where asked', async (t) => {
  const urls = Array.from({ length: 20 }, (_, i) => `${MEDIA}/f${i}.png?v=${i}`);
  const dir = await exportOf(t, { Thing: [{ id: 't1', urls, elsewhere: 'https://media.base44.com.example/images/public/app1/x.png' }] });
  for (const [limit, expected] of [[undefined, 6], [2, 2]]) {
    for (const rel of existsSync(path.join(dir, 'files')) ? walk(path.join(dir, 'files')) : []) rmSync(path.join(dir, 'files', rel));
    let running = 0;
    let most = 0;
    const asked = [];
    const fetch = async (url) => {
      asked.push(String(url));
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return new Response('x', { headers: { 'content-type': 'image/png' } });
    };
    const files = await runFiles({ exp: await openExport(dir), fetch, concurrency: limit, hostMap: { 'https://media.base44.com': 'http://127.0.0.1:9/__host/media' }, now: () => NOW });
    assert.equal(files.ok, 20);
    assert.equal(most, expected);
    assert.deepEqual(asked.sort(), urls.map((url) => url.replace('https://media.base44.com', 'http://127.0.0.1:9/__host/media')).sort());
  }
  const entries = await entriesByUrl(dir);
  assert.deepEqual([...entries.keys()], urls, 'the list names the addresses of the records');
});

test('files needs a pulled export, waits for no other run, and leaves the folder free after a fault', async (t) => {
  const empty = await tempDir(t);
  await assert.rejects(openExport(path.join(empty, 'nothing')), /There is no export in/);

  const dir = await exportOf(t, { Thing: [{ id: 't1', a: `${MEDIA}/a.png` }], Empty: [] });
  const exp = await openExport(dir);
  const release = await exp.lock('pull');
  await assert.rejects(run(dir, serving({})), /Another base44-exit is working in this export folder/);
  await release();

  const broken = async () => {
    throw new RangeError('a bug, not an answer');
  };
  await assert.rejects(runFiles({ exp: await openExport(dir), fetch: () => broken(), sleep: noWait, now: () => NOW, onEvent: (event) => {
    if (event.type === 'file') throw new RangeError('a bug in the listener');
  } }), /a bug/);
  assert.equal(existsSync(path.join(dir, '.lock')), false);

  // an entity whose copy never completed has no data file, and that is no obstacle
  const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  manifest.entities.Never = { ...manifest.entities.Empty, complete: false, file: 'Never' };
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  const files = await run(dir, serving({ [`${MEDIA}/a.png`]: { body: 'a' } }));
  assert.deepEqual([files.found, files.ok], [1, 1]);

  // what happens can be followed
  const events = [];
  rmSync(path.join(dir, 'files'), { recursive: true });
  await run(dir, serving({ [`${MEDIA}/a.png`]: { body: 'a' } }), { onEvent: (event) => events.push(event) });
  assert.deepEqual(events, [
    { type: 'scan', entity: 'Empty', records: 0 },
    { type: 'scan', entity: 'Never', records: 0 },
    { type: 'scan', entity: 'Thing', records: 1 },
    { type: 'found', found: 1, todo: 1 },
    { type: 'file', status: 'ok', source_url: `${MEDIA}/a.png`, bytes: 1, done: 1, todo: 1 },
  ]);
});

test('sizes are said in bytes, KB or MB', () => {
  assert.deepEqual([0, 1, 1023, 1024, 1536, 1024 * 1024 - 1, 1024 * 1024, 73_000_000].map(formatSize),
    ['0 bytes', '1 byte', '1023 bytes', '1.0 KB', '1.5 KB', '1024.0 KB', '1.0 MB', '69.6 MB']);
});

/** A response of this many bytes that says how long it is. */
const sized = (bytes) => () => new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/png', 'content-length': String(bytes) } });
/** A response of this many bytes that does not. */
const unsized = (bytes) => () => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new Uint8Array(bytes));
    controller.close();
  },
}), { headers: { 'content-type': 'image/png' } });

test('a host that stays silent is given up on', async (t) => {
  const silent = `${MEDIA}/silent.png`;
  const stalls = `${MEDIA}/stalls.png`;
  const slow = `${MEDIA}/slow.png`;
  const dir = await exportOf(t, { Thing: [{ id: 't1', silent, stalls, slow }] });
  const calls = [];
  // a body that sends ten bytes every 25 ms, `chunks` times, and then ends or says nothing more
  const body = (signal, chunks, ends) => new ReadableStream({
    start(controller) {
      let sentChunks = 0;
      signal.addEventListener('abort', () => {
        try {
          controller.error(new Error('aborted'));
        } catch {
          // it had ended
        }
      });
      const tick = () => {
        if (signal.aborted) return;
        if (sentChunks === chunks) {
          if (ends) controller.close();
          return;
        }
        sentChunks += 1;
        controller.enqueue(new Uint8Array(10));
        setTimeout(tick, 25);
      };
      tick();
    },
  });
  const fetch = (url, { signal }) => {
    calls.push(url);
    if (url === silent) {
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
      });
    }
    return Promise.resolve(new Response(body(signal, url === slow ? 6 : 1, url === slow), { headers: { 'content-type': 'image/png' } }));
  };
  const files = await run(dir, { fetch }, { timeoutMs: 90 });
  const entries = await entriesByUrl(dir);
  assert.deepEqual([files.ok, files.error], [1, 2]);
  assert.equal(entries.get(slow).bytes, 60, 'a file that keeps coming is not cut off, however long it takes');
  assert.equal(entries.get(silent).error, 'The host did not answer in time.');
  assert.equal(entries.get(stalls).error, 'The host did not answer in time.');
  assert.equal(calls.filter((url) => url === silent).length, 3);
  assert.equal(calls.filter((url) => url === stalls).length, 3);
  assert.equal(walk(path.join(dir, 'files')).length, 1);
});

test('a file that alone is over the limit for one run is skipped, and the run goes on', async (t) => {
  const [big, stream, small] = ['big.bin', 'stream.bin', 'small.bin'].map((name) => `${MEDIA}/${name}`);
  const dir = await exportOf(t, { Thing: [{ id: 't1', big, stream, small }] });
  const table = { [big]: sized(5000), [stream]: unsized(5000), [small]: sized(100) };
  const files = await run(dir, serving(table), { maxTotalMb: 0.001, concurrency: 1 });
  assert.deepEqual([files.ok, files.skipped, files.pending, files.stopped, files.bytes], [1, 2, 0, false, 100]);
  const entries = await entriesByUrl(dir);
  assert.equal(entries.get(big).error, 'It is 4.9 KB, over the limit of 0.001 MB for one run.');
  assert.equal(entries.get(big).bytes, 5000);
  assert.equal(entries.get(stream).error, 'It is over the limit of 0.001 MB for one run.');
  assert.equal(entries.get(stream).bytes, null);

  // under the same limit the one whose size is known is not asked for again
  const again = serving(table);
  await run(dir, again, { maxTotalMb: 0.001 });
  assert.deepEqual(again.calls, [stream]);
  // and with room, both are
  const roomy = serving(table);
  const all = await run(dir, roomy, { maxTotalMb: 1 });
  assert.deepEqual(roomy.calls.sort(), [big, stream]);
  assert.deepEqual([all.ok, all.skipped, all.bytes], [3, 0, 10_100]);
});

test('the limit for one run counts what was downloaded, with or without an announced size', async (t) => {
  const names = (list) => list.map((name) => `${MEDIA}/${name}.bin`);
  // 1,048 bytes of room
  const limit = { maxTotalMb: 0.001, concurrency: 1 };

  const [a, b, c] = names(['a', 'b', 'c']);
  const first = await exportOf(t, { Thing: [{ id: 't1', a, b, c }] });
  const stopped = await run(first, serving({ [a]: sized(600), [b]: sized(600), [c]: sized(100) }), limit);
  assert.deepEqual([stopped.ok, stopped.pending, stopped.stopped, stopped.bytes, stopped.downloaded], [1, 2, true, 600, 1]);
  assert.equal((await lines(path.join(first, 'files.jsonl'))).length, 1);

  const second = await exportOf(t, { Thing: [{ id: 't1', a, b }] });
  const streamed = await run(second, serving({ [a]: unsized(600), [b]: unsized(600) }), limit);
  assert.deepEqual([streamed.ok, streamed.pending, streamed.stopped, streamed.bytes], [1, 1, true, 600]);
  assert.equal(walk(path.join(second, 'files')).length, 1);

  // a download that fails gives its room back
  const third = await exportOf(t, { Thing: [{ id: 't1', a, b }] });
  const cut = { body: 'half', headers: { 'content-length': '900' } };
  const after = await run(third, serving({ [a]: cut, [b]: sized(600) }), limit);
  assert.deepEqual([after.ok, after.error, after.stopped], [1, 1, false]);

  // a file that was listed and is still to fetch when the run stops is not counted as there
  const fourth = await exportOf(t, { Thing: [{ id: 't1', a, b }] });
  const table = { [a]: sized(600), [b]: sized(600) };
  assert.equal((await run(fourth, serving(table))).ok, 2);
  for (const rel of walk(path.join(fourth, 'files'))) rmSync(path.join(fourth, 'files', rel));
  const partly = await run(fourth, serving(table), limit);
  assert.deepEqual([partly.found, partly.ok, partly.pending, partly.stopped, partly.bytes], [2, 1, 1, true, 600]);
  assert.equal((await lines(path.join(fourth, 'files.jsonl'))).length, 2);
});

test('what a later step wrote into the list is kept while the file is the same', async (t) => {
  const a = `${MEDIA}/a.png`;
  const dir = await exportOf(t, { Thing: [{ id: 't1', a }] });
  const list = path.join(dir, 'files.jsonl');
  await run(dir, serving({ [a]: { body: 'first' } }));
  const uploaded = { bucket: 'base44-files', path: 'aa/a.png', public_url: 'https://project.example/a.png' };
  const tamper = async (change) => {
    const [entry] = await lines(list);
    writeFileSync(list, `${JSON.stringify(change(entry))}\n`);
    return entry;
  };

  const original = await tamper((entry) => ({ ...entry, refs: 9, uploaded }));
  const kept = serving({});
  await run(dir, kept);
  assert.deepEqual(kept.calls, []);
  assert.deepEqual(await lines(list), [{ ...original, uploaded }], 'the number of records is counted again, the rest stays');
  assert.deepEqual(Object.keys((await lines(list))[0]).slice(-2), ['refs', 'uploaded']);

  rmSync(path.join(dir, original.path));
  await run(dir, serving({ [a]: { body: 'first' } }));
  assert.deepEqual((await lines(list))[0].uploaded, uploaded, 'the same file, fetched again');

  rmSync(path.join(dir, original.path));
  await run(dir, serving({ [a]: { body: 'another file now' } }));
  assert.equal((await lines(list))[0].uploaded, undefined, 'a different file was never uploaded');

  // a path in the list that is not one of this tool's is not believed
  await tamper((entry) => ({ ...entry, path: 'manifest.json' }));
  const fresh = serving({ [a]: { body: 'another file now' } });
  await run(dir, fresh);
  assert.deepEqual(fresh.calls, [a]);
  assert.equal((await lines(list))[0].path, original.path);
});

test('a run that dies keeps what it had copied', async (t) => {
  const [a, b, c] = ['a', 'b', 'c'].map((name) => `${MEDIA}/${name}.png`);
  const dir = await exportOf(t, { Thing: [{ id: 't1', a, b, c }] });
  const list = path.join(dir, 'files.jsonl');
  // the list of an earlier run that was cut off in the middle of a line
  const failed = { source_url: a, form: 'media', status: 'error', path: null, bytes: null, content_type: null, sha256: null, error: 'It failed.', refs: 1 };
  writeFileSync(list, `${JSON.stringify(failed)}\n{"source_url":"${b}","sta`);

  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    if (url === b) throw new RangeError('a bug, not an answer');
    return new Response('here', { headers: { 'content-type': 'image/png' } });
  };
  await assert.rejects(run(dir, { fetch }, { concurrency: 1, retryErrors: true }), /a bug, not an answer/);
  assert.deepEqual(calls, [a, b], 'nothing more is started after a fault');
  const kept = readFileSync(list, 'utf8').split('\n').filter((line) => line !== '').map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  });
  assert.deepEqual(kept.map((entry) => entry && [entry.source_url, entry.status]), [[a, 'error'], null, [a, 'ok']]);

  const next = serving({ [b]: { body: 'b' }, [c]: { body: 'c' } });
  const files = await run(dir, next);
  assert.deepEqual(next.calls.sort(), [b, c]);
  assert.deepEqual([files.ok, files.error], [3, 0]);
  assert.deepEqual((await lines(list)).map((entry) => entry.source_url), [a, b, c]);

  // of two faults, the first is the one reported
  rmSync(path.join(dir, 'files'), { recursive: true });
  const faulty = (url) => new Promise((_, reject) => {
    setTimeout(() => reject(new RangeError(url === a ? 'the first fault' : 'a later fault')), url === a ? 5 : 40);
  });
  await assert.rejects(run(dir, { fetch: faulty }, { concurrency: 2 }), /the first fault/);

  // records that cannot be read stop the run, and leave no half-written list behind
  writeFileSync(path.join(dir, 'data', 'Thing.jsonl'), 'not a record\n', { flag: 'a' });
  await assert.rejects(run(dir, serving({})), /is not valid JSON/);
  assert.deepEqual(readdirSync(dir).filter((name) => name.includes('.tmp')), []);
});

// ---------------------------------------------------------------- the command

/** Run `base44-exit files` in the folder above the sample's export, with the file hosts played by the stand-in. */
async function cli(made, args, { now = NOW } = {}) {
  const { hostMap } = made.mock;
  let running = 0;
  let most = 0;
  const mapped = async (url, init) => {
    const text = String(url);
    const origin = Object.keys(hostMap).find((one) => text.startsWith(`${one}/`));
    if (origin === undefined) throw new Failure(`The test asked for ${text}, which the stand-in does not play.`);
    running += 1;
    most = Math.max(most, running);
    try {
      return await fetch(hostMap[origin] + text.slice(origin.length), init);
    } finally {
      running -= 1;
    }
  };
  const io = fakeIo({ cwd: path.dirname(made.dir), env: {}, now: () => now, fetch: mapped });
  const code = await main(['files', '--export', path.basename(made.dir), ...args], io);
  return { code, out: io.stdout.text(), err: io.stderr.text(), most };
}

test('files copies what the records point to and says what it found', async (t) => {
  const made = await sample(t);
  const name = path.basename(made.dir);
  const { code, out, err, most } = await cli(made, []);
  assert.equal(code, 0, err);
  assert.ok(most > 1 && most <= 6, `${most} at once`);
  assert.match(out, /^✓ Downloading {2}68 files\n/);
  assert.equal((await openExport(made.dir)).manifest.files.updated_at, NOW.toISOString());

  // the three kinds of address, host by host
  assert.match(out, /Files on Base44\s+base44\.app\s+36\n\s+media\.base44\.com\s+31\n\s+storage\.base44\.com\s+3\n/);
  assert.match(out, /Other Base44 addresses\s+pedal-and-co\.base44\.app\s+1\n/);
  assert.match(out, /Outside hosts\s+images\.example\.org\s+10\n/);
  const rowOf = (host) => out.split('\n').find((line) => line.includes(` ${host} `));
  assert.equal(rowOf('base44.app').length, rowOf('storage.base44.com').length, 'the counts end in one column');
  assert.match(rowOf('storage.base44.com'), /^ +storage/, 'the name of a group is said once');
  assert.match(out, /✓ Copied 68 of 70 files into \S+\/files \(\d+(\.\d)? KB\)\n/);
  assert.ok(out.includes(`into ${name}/files`));
  assert.match(out, /Next: base44-exit schema/);

  // what needs a look goes to standard error, with the reason
  assert.match(err, /! 1 file could not be copied:\n\s+https:\/\/media\.base44\.com\/images\/public\/\S+_review-19\.png\n\s+The address answered 404: the file is not there any more\./);
  assert.match(err, /! 1 file was skipped:\n\s+https:\/\/media\.base44\.com\/files\/public\/\S+_frame-scan\.tif\n\s+It is 69\.6 MB, over the limit of 50 MB for one file\./);
  assert.match(err, /--retry-errors/);
  assert.match(err, /--max-file-mb/);
  assert.match(err, /! 1 address on a Base44 host is not a file this tool knows:\n\s+https:\/\/pedal-and-co\.base44\.app\/Bikes/);
  assert.match(err, /--match/);
  assert.match(err, /! MaintenanceLog\.report_uri \(2 values\) may point to private files/);
  assert.match(err, /not copied/);

  // again: nothing to do, said in a line
  const again = await cli(made, []);
  assert.equal(again.code, 0);
  assert.match(again.out, /✓ Nothing new to copy: 68 of 70 files are in \S+\/files\n/);
  assert.doesNotMatch(again.out, /Downloading/);

  // a file that failed is tried again only when asked
  const lost = [...made.mock.files.keys()].find((url) => url.endsWith('_review-19.png'));
  made.mock.files.set(lost, { bytes: Buffer.from('back again'), contentType: 'image/png', status: 200 });
  assert.match((await cli(made, [])).out, /Nothing new to copy: 68 of 70/);
  const retried = await cli(made, ['--retry-errors']);
  assert.match(retried.out, /✓ Copied 69 of 70 files/);
  assert.doesNotMatch(retried.err, /could not be copied/);

  const quiet = await cli(made, ['--quiet']);
  assert.equal(quiet.out, '');
  assert.match(quiet.err, /1 file was skipped/);
});

test('files --json prints the summary, and the options reach the copy', async (t) => {
  const made = await sample(t);
  const first = await cli(made, ['--json', '--max-total-mb', '0.02', '--concurrency', '1']);
  assert.equal(first.code, 1, 'a run that stopped at the limit has not finished');
  assert.equal(first.most, 1);
  const stopped = JSON.parse(first.out);
  assert.deepEqual(Object.keys(stopped), ['export', 'found', 'ok', 'error', 'skipped', 'pending', 'bytes', 'downloaded', 'stopped', 'census', 'unrecognised', 'privateHints', 'error_details']);
  assert.equal(stopped.export, made.dir);
  assert.equal(stopped.stopped, true);
  assert.ok(stopped.pending > 20);
  assert.match(stopped.error_details.message, /^Stopped at the limit of 0\.02 MB for one run: \d+ files are still to copy\.$/);

  const plain = await cli(made, ['--max-total-mb', '0.02']);
  assert.equal(plain.code, 1);
  assert.match(plain.err, /✗ Stopped at the limit of 0\.02 MB for one run: \d+ files are still to copy\./);
  assert.match(plain.err, /Run "base44-exit files" again/);

  const rest = await cli(made, ['--json', '--match', '^https://pedal-and-co\\.base44\\.app/', '--max-file-mb', '0.0001', '--retry-errors']);
  const result = JSON.parse(rest.out);
  assert.equal(rest.code, 0, rest.err);
  assert.equal(result.found, 71, 'the pattern made a file of the app address');
  assert.equal(result.stopped, false);
  assert.equal(result.pending, 0);
  assert.equal(result.error_details, undefined);
  assert.equal(result.census.find((row) => row.host === 'pedal-and-co.base44.app').kind, 'base44-file');
  assert.deepEqual(result.privateHints, [{ entity: 'MaintenanceLog', field: 'report_uri', count: 2 }]);
  // a limit of a hundred bytes: what the two short runs copied stays, the rest is skipped
  assert.ok(result.ok >= 10 && result.ok < 60, String(result.ok));
  assert.equal(result.skipped, 71 - result.ok - result.error);
  assert.ok(result.skipped > 10);
});

/** Run `base44-exit files` on an export folder made for one test, with a fetch of the test's. */
async function cliOn(dir, served, args = []) {
  const io = fakeIo({ cwd: path.dirname(dir), env: {}, now: () => NOW, fetch: served.fetch });
  const code = await main(['files', '--export', path.basename(dir), ...args], io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
}

test('files keeps long lists short and control characters off the screen', async (t) => {
  const hosts = Array.from({ length: 12 }, (_, i) => `https://h${i}.example/page`);
  const gone = Array.from({ length: 12 }, (_, i) => `${MEDIA}/gone-${i}.png`);
  const odd = 'https://app.base44.com/x\u001b[31m';
  const dir = await exportOf(t, { Thing: [{ id: 't1', hosts, gone, odd, 'bad\u001b[31m_uri': 'k' }] });
  const { code, out, err } = await cliOn(dir, serving({}));
  assert.equal(code, 0, err);
  assert.equal(out.match(/h\d+\.example/g).length, 10);
  assert.match(out, /Outside hosts +h0\.example +1\n/);
  assert.match(out, /\n +and 2 more hosts\n/);
  assert.match(err, /! 12 files could not be copied:/);
  assert.equal(err.match(/gone-\d+\.png/g).length, 10);
  assert.match(err, /\n {4}and 2 more, listed in \S+\/files\.jsonl\n/);
  assert.match(err, /! 1 address on a Base44 host is not a file this tool knows:\n {4}https:\/\/app\.base44\.com\/x/);
  assert.match(err, /! Thing\.bad \[31m_uri \(1 value\) may point to private files\./);
  assert.doesNotMatch(out + err, /\u001b/);
});

test('files reports only the files that records still point to', async (t) => {
  const large = `${MEDIA}/large.png`;
  const dir = await exportOf(t, { Thing: [{ id: 't1', large }] });
  const orphan = (name, status) => JSON.stringify({ source_url: `${MEDIA}/${name}.png`, form: 'media', status, path: null, bytes: null, content_type: null, sha256: null, error: 'Long ago.', refs: 1 });
  writeFileSync(path.join(dir, 'files.jsonl'), `${orphan('orphan-a', 'error')}\n${orphan('orphan-b', 'skipped')}\n`);
  const { code, out, err } = await cliOn(dir, serving({ [large]: sized(500) }), ['--max-file-mb', '0.0001']);
  assert.equal(code, 0, err);
  assert.match(out, /✓ Nothing new to copy: 0 of 1 file are in/);
  assert.match(err, /! 1 file was skipped:\n {4}\S+\/large\.png\n {6}It is 500 bytes, over the limit of 0\.0001 MB for one file\./);
  assert.doesNotMatch(err, /orphan|could not be copied/);
});

test('files says so when the records hold no address', async (t) => {
  const dir = await exportOf(t, { Thing: [{ id: 't1', title: 'nothing to see' }] });
  const { code, out, err } = await cliOn(dir, serving({}));
  assert.equal(code, 0, err);
  assert.equal(err, '');
  assert.equal(out, '\n→ The records hold no web address.\n\n✓ The records point to no file on Base44.\n→ Next: base44-exit schema\n');
});

test('files without an export says to pull first', async (t) => {
  const cwd = await tempDir(t);
  const io = fakeIo({ cwd, env: {}, now: () => NOW });
  assert.equal(await main(['files'], io), 1);
  assert.match(io.stderr.text(), /There is no export in base44-export\./);
  assert.match(io.stderr.text(), /base44-exit pull/);
  assert.deepEqual(readdirSync(cwd), [], 'and creates nothing');
});
