import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Failure, UsageError } from '../src/core/errors.mjs';
import { parseJsonc } from '../src/core/jsonc.mjs';
import { readZip } from '../src/core/zip.mjs';
import { countLines, readJsonl, walk, writeFileAtomic } from '../src/core/fsx.mjs';
import { pgIdent, pgLiteral, snakeCase, uniqueNames } from '../src/core/names.mjs';
import { parseB44Time, shiftB44Time, toIsoUtc } from '../src/core/time.mjs';
import { createUi } from '../src/core/ui.mjs';
import { makeZip } from './support/makezip.mjs';

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'b44x-core-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function sink(isTTY = false) {
  const chunks = [];
  return { isTTY, write: (s) => { chunks.push(String(s)); return true; }, text: () => chunks.join('') };
}

// ---------------------------------------------------------------- errors

test('a Failure carries a hint and a UsageError is a different thing', () => {
  const failure = new Failure('The door did not answer.', { hint: 'Check the address.' });
  assert.equal(failure.message, 'The door did not answer.');
  assert.equal(failure.hint, 'Check the address.');
  assert.ok(failure instanceof Error);
  assert.ok(!(failure instanceof UsageError));
  assert.ok(new UsageError('Pass a path.') instanceof Error);
});

// ----------------------------------------------------------------- jsonc

test('parseJsonc reads comments, trailing commas and a BOM', () => {
  const text = '﻿{ // c\n "a": [1,2,], /* x */ "b": "//not" }';
  assert.deepEqual(parseJsonc(text), { a: [1, 2], b: '//not' });
});

test('parseJsonc names the file and line of a syntax error', () => {
  assert.throws(
    () => parseJsonc('{\n  "a": 1,\n  "b": oops\n}', { file: 'entities/Bike.jsonc' }),
    (err) => err instanceof Failure && err.message.includes('entities/Bike.jsonc') && /line 3\b/.test(err.message),
  );
});

test('parseJsonc decodes strings and numbers the way JSON does', () => {
  const value = parseJsonc('{"s": "a\\n\\u00e9\\"\\\\", "n": [-1.5e3, 0, 12.25], "t": true, "f": false, "z": null, "e": {}, "l": []}');
  assert.deepEqual(value, { s: 'a\né"\\', n: [-1500, 0, 12.25], t: true, f: false, z: null, e: {}, l: [] });
});

test('parseJsonc keeps a "__proto__" key as plain data', () => {
  const value = parseJsonc('{"__proto__": {"polluted": true}, "a": 1}');
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(Object.keys(value), ['__proto__', 'a']);
});

test('parseJsonc rejects text after the value, an unfinished file and an empty one', () => {
  assert.throws(() => parseJsonc('{"a": 1} x'), Failure);
  assert.throws(() => parseJsonc('{"a": [1, 2'), Failure);
  assert.throws(() => parseJsonc('{"a": "never closed'), Failure);
  assert.throws(() => parseJsonc('  \n'), Failure);
});

// ------------------------------------------------------------------- zip

test('readZip reads stored and deflated entries', () => {
  for (const deflate of [false, true]) {
    const zip = readZip(makeZip({
      'app/base44/config.jsonc': '{"name": "x"}',
      'app/src/main.jsx': 'export default 1;\n'.repeat(200),
    }, { deflate }));
    assert.deepEqual([...zip.keys()].sort(), ['app/base44/config.jsonc', 'app/src/main.jsx']);
    assert.equal(zip.get('app/base44/config.jsonc').read().toString('utf8'), '{"name": "x"}');
    assert.equal(zip.get('app/src/main.jsx').size, 3600);
    assert.equal(zip.get('app/src/main.jsx').read().toString('utf8'), 'export default 1;\n'.repeat(200));
  }
});

test('readZip turns backslash paths into forward slashes', () => {
  const zip = readZip(makeZip({ 'app/base44/entities/Bike.jsonc': '{}' }, { backslashes: true }));
  assert.deepEqual([...zip.keys()], ['app/base44/entities/Bike.jsonc']);
});

test('readZip leaves out folders and paths that point outside the archive', () => {
  const zip = readZip(makeZip({ 'app/': '', 'app/a.txt': 'x', '../evil.txt': 'y', '/etc/passwd': 'z' }));
  assert.deepEqual([...zip.keys()], ['app/a.txt']);
});

test('readZip says clearly when it cannot read an archive', () => {
  assert.throws(() => readZip(Buffer.from('this is not a zip file at all')),
    (err) => err instanceof Failure && /not a zip/i.test(err.message));
  assert.throws(() => readZip(makeZip({ 'a.txt': 'x' }, { encrypted: true })),
    (err) => err instanceof Failure && /password/i.test(err.message) && typeof err.hint === 'string');
  const zip64 = makeZip({ 'a.txt': 'x' });
  zip64.writeUInt32LE(0xffffffff, zip64.length - 22 + 16); // what the end record of a zip64 archive looks like
  assert.throws(() => readZip(zip64), (err) => err instanceof Failure && /too large|zip64/i.test(err.message));
});

// ------------------------------------------------------------------ time

test('shiftB44Time keeps the shape', () => {
  assert.equal(shiftB44Time('2026-06-01T09:23:41.481000', -120000), '2026-06-01T09:21:41.481000');
  assert.equal(shiftB44Time('2026-06-01T00:00:30Z', -60000), '2026-05-31T23:59:30Z');
  assert.equal(shiftB44Time('2026-06-01T09:23:41.481Z', 1000), '2026-06-01T09:23:42.481Z');
  assert.equal(shiftB44Time('2026-06-01T09:23:41.481273', -500), '2026-06-01T09:23:40.981273');
  assert.equal(shiftB44Time('2026-03-01T01:00:00+02:00', -3600000), '2026-03-01T00:00:00+02:00');
  assert.equal(shiftB44Time('2026-06-01 09:23:41', -41000), '2026-06-01 09:23:00');
});

test('shiftB44Time returns a value it cannot read unchanged', () => {
  assert.equal(shiftB44Time('yesterday', -120000), 'yesterday');
});

test('parseB44Time reads a time without a zone as UTC', () => {
  assert.equal(parseB44Time('2026-06-01T09:23:41.481000').toISOString(), '2026-06-01T09:23:41.481Z');
  assert.equal(parseB44Time('2026-06-01T10:00:00+02:00').toISOString(), '2026-06-01T08:00:00.000Z');
  assert.equal(parseB44Time('2026-06-01T10:00:00Z').toISOString(), '2026-06-01T10:00:00.000Z');
  assert.equal(parseB44Time('2026-06-01').toISOString(), '2026-06-01T00:00:00.000Z');
  assert.equal(toIsoUtc('2026-06-01T09:23:41.481000'), '2026-06-01T09:23:41.481Z');
});

test('parseB44Time gives null for a date that cannot exist or is not a date', () => {
  for (const raw of ['2026-13-45', '2026-02-30', '2026-06-01T25:00:00', 'N/A', '', null, undefined, 20260601, {}]) {
    assert.equal(parseB44Time(raw), null, String(raw));
  }
  assert.equal(toIsoUtc('2026-13-45'), null);
});

// ----------------------------------------------------------------- names

test('snakeCase makes a plain lower-case name', () => {
  const cases = {
    OrderItem: 'order_item',
    Order_Item: 'order_item',
    'order item': 'order_item',
    MaintenanceLog: 'maintenance_log',
    APIKey: 'api_key',
    userID: 'user_id',
    daily_rate: 'daily_rate',
    'a.b': 'a_b',
    'Bad"Name': 'bad_name',
    '  spaced  out ': 'spaced_out',
    Größe: 'größe',
    '$$$': '',
  };
  for (const [input, expected] of Object.entries(cases)) assert.equal(snakeCase(input), expected, input);
});

test('uniqueNames keeps names apart', () => {
  const taken = new Set();
  const out = uniqueNames(['OrderItem', 'Order_Item', 'order item'], taken);
  assert.deepEqual([...out.entries()], [
    ['OrderItem', 'order_item'],
    ['Order_Item', 'order_item_2'],
    ['order item', 'order_item_3'],
  ]);
  assert.deepEqual([...taken].sort(), ['order_item', 'order_item_2', 'order_item_3']);
});

test('uniqueNames steps around names that are already taken and names nothing can be made from', () => {
  const out = uniqueNames(['Profiles', '$$$', '***'], new Set(['profiles']));
  assert.deepEqual([...out.values()], ['profiles_2', 'unnamed', 'unnamed_2']);
});

test('uniqueNames cuts long names to 63 bytes and keeps them unique', () => {
  const first = 'A' + 'x'.repeat(69);
  const second = 'A' + 'x'.repeat(68) + 'y';
  const out = uniqueNames([first, second], new Set());
  assert.equal(out.get(first), 'a' + 'x'.repeat(62));
  assert.equal(out.get(second), 'a' + 'x'.repeat(60) + '_2');
  assert.equal(Buffer.byteLength(out.get(second)), 63);

  const accents = uniqueNames(['é'.repeat(40)], new Set());
  assert.equal(accents.get('é'.repeat(40)), 'é'.repeat(31)); // 62 bytes: a character is never cut in half
});

test('pgIdent and pgLiteral quote what they are given', () => {
  assert.equal(pgIdent('Bad"Name'), '"Bad""Name"');
  assert.equal(pgIdent('select'), '"select"');
  assert.equal(pgLiteral("it's"), "'it''s'");
  assert.equal(pgLiteral('plain'), "'plain'");
  assert.equal(pgIdent('nul\u0000byte'), '"nulbyte"');
  assert.equal(pgLiteral('nul\u0000byte'), "'nulbyte'");
});

// ------------------------------------------------------------------- fsx

test('walk lists files with forward slashes and skips the named folders', async (t) => {
  const dir = await tempDir(t);
  await mkdir(path.join(dir, 'src', 'pages'), { recursive: true });
  await mkdir(path.join(dir, 'node_modules', 'x'), { recursive: true });
  await writeFile(path.join(dir, 'src', 'pages', 'Home.jsx'), '');
  await writeFile(path.join(dir, 'b.txt'), '');
  await writeFile(path.join(dir, 'node_modules', 'x', 'index.js'), '');
  assert.deepEqual(walk(dir, { skipDirs: ['node_modules'] }), ['b.txt', 'src/pages/Home.jsx']);
  assert.deepEqual(walk(path.join(dir, 'missing')), []);
});

test('readJsonl yields each record with its line number', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'Bike.jsonl');
  await writeFile(file, '{"id":"a"}\n\n{"id":"b","n":2}\n');
  const seen = [];
  for await (const row of readJsonl(file)) seen.push(row);
  assert.deepEqual(seen, [{ line: 1, value: { id: 'a' } }, { line: 3, value: { id: 'b', n: 2 } }]);
});

test('readJsonl names the file and line of a broken record, and yields nothing for a missing file', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'Rental.jsonl');
  await writeFile(file, '{"id":"a"}\n{oops\n');
  await assert.rejects(async () => { for await (const _ of readJsonl(file)) { /* drain */ } },
    (err) => err instanceof Failure && err.message.includes('Rental.jsonl') && /line 2\b/.test(err.message));
  const none = [];
  for await (const row of readJsonl(path.join(dir, 'nothing.jsonl'))) none.push(row);
  assert.deepEqual(none, []);
});

test('writeFileAtomic replaces the file and leaves nothing else behind', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'sub', 'manifest.json');
  await writeFileAtomic(file, 'one');
  await writeFileAtomic(file, 'two');
  assert.equal(await readFile(file, 'utf8'), 'two');
  assert.deepEqual(await readdir(path.join(dir, 'sub')), ['manifest.json']);
});

test('countLines counts records and is zero for a missing file', async (t) => {
  const dir = await tempDir(t);
  const file = path.join(dir, 'Review.jsonl');
  await writeFile(file, '{"a":1}\n{"a":2}\n\n{"a":3}');
  assert.equal(await countLines(file), 3);
  assert.equal(await countLines(path.join(dir, 'nothing.jsonl')), 0);
});

// -------------------------------------------------------------------- ui

test('good news goes to stdout, warnings and failures to stderr, with no colour codes when colour is off', () => {
  const out = sink();
  const err = sink();
  const ui = createUi({ stdout: out, stderr: err, json: false, color: false, quiet: false });
  ui.heading('Scan');
  ui.ok('Copied 24 records');
  ui.info('Next: run pull');
  ui.warn('3 entities are open');
  ui.fail('The door did not answer');
  assert.match(out.text(), /Scan/);
  assert.match(out.text(), /Copied 24 records/);
  assert.match(out.text(), /Next: run pull/);
  assert.doesNotMatch(out.text(), /entities are open|did not answer/);
  assert.match(err.text(), /3 entities are open/);
  assert.match(err.text(), /The door did not answer/);
  assert.doesNotMatch(out.text() + err.text(), /\u001b\[/);
});

test('with colour on, lines carry colour codes', () => {
  const out = sink(true);
  const ui = createUi({ stdout: out, stderr: sink(true), json: false, color: true, quiet: false });
  ui.ok('Copied 24 records');
  assert.match(out.text(), /\u001b\[/);
});

test('ui.table lines up its columns', () => {
  const out = sink();
  const ui = createUi({ stdout: out, stderr: sink(), json: false, color: false, quiet: false });
  ui.table([['Bike', 24], ['MaintenanceLog', 1350]], { head: ['Entity', 'Records'], align: ['left', 'right'] });
  const lines = out.text().trimEnd().split('\n');
  const bike = lines.find((l) => l.includes('Bike'));
  const log = lines.find((l) => l.includes('MaintenanceLog'));
  const head = lines.find((l) => l.includes('Entity'));
  assert.ok(bike.endsWith('24') && log.endsWith('1350') && head.endsWith('Records'));
  assert.equal(bike.length, log.length);
  assert.equal(head.length, log.length);
  assert.equal(bike.indexOf('Bike'), log.indexOf('MaintenanceLog'));
});

test('ui.kv lines up its values', () => {
  const out = sink();
  const ui = createUi({ stdout: out, stderr: sink(), json: false, color: false, quiet: false });
  ui.kv([['Entities', 9], ['Backend functions', 6]]);
  const [first, second] = out.text().trimEnd().split('\n');
  assert.equal(first.indexOf('9'), second.indexOf('6'));
});

test('ui.columns follows the terminal width, within sensible limits', () => {
  const columnsFor = (width) => {
    const out = sink();
    if (width !== undefined) out.columns = width;
    return createUi({ stdout: out, stderr: sink() }).columns;
  };
  assert.equal(columnsFor(undefined), 100);
  assert.equal(columnsFor(90), 90);
  assert.equal(columnsFor(40), 60);
  assert.equal(columnsFor(250), 120);
});

test('with --json the result alone goes to stdout', () => {
  const out = sink();
  const err = sink();
  const ui = createUi({ stdout: out, stderr: err, json: true, color: false, quiet: false });
  ui.heading('Scan');
  ui.ok('done');
  ui.info('x');
  ui.table([['a', 1]]);
  ui.kv([['k', 'v']]);
  ui.progress('Rental').done('1,350 records');
  ui.warn('careful');
  ui.result({ records: 1906 });
  assert.deepEqual(JSON.parse(out.text()), { records: 1906 });
  assert.match(err.text(), /careful/);
});

test('without --json the result is not printed a second time', () => {
  const out = sink();
  const ui = createUi({ stdout: out, stderr: sink(), json: false, color: false, quiet: false });
  ui.result({ records: 1906 });
  assert.equal(out.text(), '');
});

test('quiet hides good news and keeps warnings', () => {
  const out = sink();
  const err = sink();
  const ui = createUi({ stdout: out, stderr: err, json: false, color: false, quiet: true });
  ui.heading('Scan');
  ui.ok('done');
  ui.info('x');
  ui.table([['a', 1]]);
  ui.warn('careful');
  assert.equal(out.text(), '');
  assert.match(err.text(), /careful/);
});

test('progress on a plain stream prints one final line', () => {
  const out = sink(false);
  const ui = createUi({ stdout: out, stderr: sink(), json: false, color: false, quiet: false });
  const progress = ui.progress('Rental');
  progress.update('100 of 1,350');
  progress.update('200 of 1,350');
  progress.done('1,350 records');
  const lines = out.text().split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Rental/);
  assert.match(lines[0], /1,350 records/);
});

test('on a terminal, a line printed while another progress line shows starts on a clean line', () => {
  // What a terminal shows: a carriage return goes back to the start of the line, and ESC[2K wipes it.
  const screen = (raw) => raw.split('\n').map((line) => line.slice(line.lastIndexOf('\r') + 1).replaceAll('\u001b[2K', ''));
  const out = sink(true);
  const ui = createUi({ stdout: out, stderr: sink(), json: false, color: false, quiet: false });
  const rental = ui.progress('Rental');
  const coupon = ui.progress('Coupon');
  rental.update('4 records');
  coupon.done('no records');
  rental.update('8 records');
  ui.ok('a plain line');
  rental.done('8 records');
  assert.deepEqual(screen(out.text()).filter(Boolean), ['✓ Coupon  no records', '✓ a plain line', '✓ Rental  8 records']);
});

test('a dollar sign never leaves the quotes, so a name cannot end a dollar-quoted body', () => {
  assert.equal(pgLiteral('a$fn$ b'), "U&'a\\0024fn\\0024 b'");
  assert.equal(pgIdent('t$fn$'), 'U&"t\\0024fn\\0024"');
  assert.equal(pgLiteral("it's 5$ \\ now"), "U&'it''s 5\\0024 \\\\ now'");
  assert.equal(pgIdent('a"b$c\\d'), 'U&"a""b\\0024c\\\\d"');
  assert.equal(pgLiteral('back\\slash'), "'back\\slash'", 'without a dollar sign nothing changes');
  for (const name of ['$fn$', 'x$fn$;\ndrop table y;', '$$', '$a$b$']) {
    assert.doesNotMatch(pgLiteral(name), /\$/);
    assert.doesNotMatch(pgIdent(name), /\$/);
  }
});
