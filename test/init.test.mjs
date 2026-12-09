import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { main } from '../src/cli/main.mjs';
import { CONFIG_FILE, DEFAULT_CONFIG, loadConfig } from '../src/core/config.mjs';
import { gitignoreEntry } from '../src/core/gitignore.mjs';
import { fakeIo, tempDir, writeTree } from './support/io.mjs';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const ENV_EXAMPLE = '.env.example';
const DOOR_ADDRESS = 'https://pedal.example/functions/exportEntities';
/** Every setting base44-exit reads from the environment, in the order they are needed. */
const NAMES = [
  'BASE44_EXIT_DOOR_URL',
  'BASE44_EXIT_DOOR_KEY',
  'BASE44_ACCESS_TOKEN',
  'BASE44_APP_ID',
  'BASE44_API_URL',
  'SUPABASE_URL',
  'SUPABASE_SECRET_KEY',
];

const run = async (cwd, args, env = {}) => {
  const io = fakeIo({ cwd, env, now: () => NOW });
  const code = await main(args, io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
};

const read = (cwd, file) => readFileSync(path.join(cwd, file), 'utf8');
const lines = (cwd, file) => read(cwd, file).split('\n').filter((line) => line !== '');
/** The NAME=value lines of a text, in order. */
const settings = (text) => text.split('\n').filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line));
/** Every file at the top of a folder, with its text. */
const everything = (cwd) => Object.fromEntries(
  readdirSync(cwd, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => [entry.name, read(cwd, entry.name)]),
);

test('init writes the config file, .env.example and the .gitignore lines', async (t) => {
  const cwd = await tempDir(t);
  const { code, out, err } = await run(cwd, ['init', '--json']);
  assert.equal(code, 0);
  assert.equal(err, '');
  assert.deepEqual(JSON.parse(out), { created: [CONFIG_FILE, ENV_EXAMPLE, '.gitignore'], updated: [], unchanged: [] });
  assert.deepEqual(readdirSync(cwd).sort(), [ENV_EXAMPLE, '.gitignore', CONFIG_FILE], 'and no .env: that one is yours to make');

  // the config file: every setting, at its default, easy to read and to edit
  assert.equal(read(cwd, CONFIG_FILE), `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);

  // .env.example: every name, no value, and a word on what each one is
  const example = read(cwd, ENV_EXAMPLE);
  assert.deepEqual(settings(example), NAMES.map((name) => `${name}=`));
  assert.ok(example.split('\n').filter((line) => line.startsWith('# ')).length >= NAMES.length);
  assert.deepEqual(example.split('\n').filter((line) => line.length > 100), []);
  assert.ok(example.endsWith('\n'));

  // the export folder holds personal data and .env holds keys: neither belongs in git
  assert.equal(read(cwd, '.gitignore'), '.env\nbase44-export/\n');
});

test('init says what it wrote and what to run next', async (t) => {
  const cwd = await tempDir(t);
  const { code, out, err } = await run(cwd, ['init']);
  assert.equal(code, 0);
  assert.equal(err, '');
  for (const file of [CONFIG_FILE, ENV_EXAMPLE, '.gitignore']) assert.ok(out.includes(file), file);
  assert.match(out, /created/);
  assert.doesNotMatch(out, /already/);
  assert.match(out, /base44-exit door \.\/my-app/);
  assert.deepEqual(out.split('\n').filter((line) => line.length > 100), []);
  assert.ok(!out.includes(cwd));

  // once the config names the project, the next command needs no path
  const other = await tempDir(t);
  await mkdir(path.join(other, 'shop'));
  const named = await run(other, ['init', '--project', './shop']);
  assert.equal(named.err, '');
  assert.match(named.out, /base44-exit door$/m);
});

test('a second run changes nothing', async (t) => {
  const cwd = await tempDir(t);
  await mkdir(path.join(cwd, 'my-app'));
  const args = ['init', '--project', './my-app', '--door-url', DOOR_ADDRESS, '--json'];
  assert.equal((await run(cwd, args)).code, 0);
  const before = everything(cwd);

  const again = await run(cwd, args);
  assert.equal(again.code, 0);
  assert.equal(again.err, '');
  assert.deepEqual(JSON.parse(again.out), { created: [], updated: [], unchanged: [CONFIG_FILE, ENV_EXAMPLE, '.gitignore'] });
  assert.deepEqual(everything(cwd), before);

  const plain = await run(cwd, ['init']);
  assert.equal(plain.code, 0);
  assert.match(plain.out, /already/);
  assert.doesNotMatch(plain.out, /created|updated/);
  assert.deepEqual(everything(cwd), before);
});

test('--project, --door-url and --supabase-url go into the config file', async (t) => {
  const cwd = await tempDir(t);
  await mkdir(path.join(cwd, 'my-app'));
  const { code } = await run(cwd, ['init', '--project', './my-app', '--door-url', DOOR_ADDRESS, '--supabase-url', 'https://abc.supabase.co']);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(read(cwd, CONFIG_FILE)), {
    ...DEFAULT_CONFIG,
    project: './my-app',
    door: { ...DEFAULT_CONFIG.door, url: DOOR_ADDRESS },
    supabase: { ...DEFAULT_CONFIG.supabase, url: 'https://abc.supabase.co' },
  });

  // and the other commands read them from there
  const config = loadConfig({ cwd, env: {}, flags: {} });
  assert.equal(config.project, './my-app');
  assert.equal(config.door.url, DOOR_ADDRESS);
  assert.equal(config.supabase.url, 'https://abc.supabase.co');
});

test('a value init cannot use is refused before anything is written', async (t) => {
  const cwd = await tempDir(t);
  for (const [flag, value] of [
    ['--door-url', 'pedal.example/functions/exportEntities'],
    ['--door-url', 'ftp://pedal.example/functions/exportEntities'],
    ['--door-url', ''],
    ['--door-url', 'https://someone:hunter2@pedal.example/functions/exportEntities'],
    ['--supabase-url', 'abc'],
    ['--project', ''],
  ]) {
    const { code, err } = await run(cwd, ['init', flag, value]);
    assert.equal(code, 2, `${flag} ${value}`);
    assert.ok(err.includes(flag), err);
    assert.ok(!err.includes('hunter2'), 'a password typed by mistake is not repeated');
  }
  assert.equal((await run(cwd, ['init', 'extra'])).code, 2);
  assert.deepEqual(readdirSync(cwd), []);
});

test('init says so when the project folder it was given is not there', async (t) => {
  const cwd = await tempDir(t);
  const { code, err } = await run(cwd, ['init', '--project', './my-app']);
  assert.equal(code, 0, 'the export may simply not be downloaded yet');
  assert.match(err, /\.\/my-app/);
  assert.equal(JSON.parse(read(cwd, CONFIG_FILE)).project, './my-app');
});

test('a config file that is already there is kept', async (t) => {
  const mine = '{\n  // my notes\n  "project": "./shop",\n  "exportDir": "./data/out"\n}\n';
  const cwd = await tempDir(t);
  await writeTree(cwd, { [CONFIG_FILE]: mine, 'shop/package.json': '{}' });

  const { code, out } = await run(cwd, ['init', '--json']);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out), { created: [ENV_EXAMPLE, '.gitignore'], updated: [], unchanged: [CONFIG_FILE] });
  assert.equal(read(cwd, CONFIG_FILE), mine);

  // the export folder it names is the one kept out of git
  assert.deepEqual(lines(cwd, '.gitignore'), ['.env', 'data/out/']);

  // an option that says what the file already says is no conflict
  assert.equal((await run(cwd, ['init', '--project', './shop'])).code, 0);
  assert.equal(read(cwd, CONFIG_FILE), mine);
});

test('an option that the existing config file contradicts is not dropped in silence', async (t) => {
  for (const existing of [JSON.stringify({ project: './shop' }), '{ broken']) {
    const cwd = await tempDir(t);
    await writeTree(cwd, { [CONFIG_FILE]: existing });

    const { code, err } = await run(cwd, ['init', '--project', './other', '--door-url', DOOR_ADDRESS]);
    assert.equal(code, 1, existing);
    assert.ok(err.includes(CONFIG_FILE));
    assert.match(err, /--force/);
    // it says which of the two is in the way
    assert.equal(/cannot be read as JSON/.test(err), existing === '{ broken', existing);
    assert.equal(/says something else/.test(err), existing !== '{ broken', existing);
    assert.equal(read(cwd, CONFIG_FILE), existing);
    assert.deepEqual(readdirSync(cwd), [CONFIG_FILE], 'nothing else was written');
  }

  // the message names the options that could not be applied
  const cwd = await tempDir(t);
  await writeTree(cwd, { [CONFIG_FILE]: JSON.stringify({ project: './shop', door: { url: DOOR_ADDRESS } }) });
  const { err } = await run(cwd, ['init', '--project', './other', '--door-url', DOOR_ADDRESS, '--supabase-url', 'https://abc.supabase.co']);
  assert.match(err, /--project/);
  assert.match(err, /--supabase-url/);
  assert.doesNotMatch(err, /--door-url/, 'this one already says the same');
});

test('--force writes the config file anew', async (t) => {
  const cwd = await tempDir(t);
  await writeTree(cwd, { [CONFIG_FILE]: '{ broken', 'other/package.json': '{}' });

  const { code, out } = await run(cwd, ['init', '--force', '--project', './other', '--json']);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out), { created: [ENV_EXAMPLE, '.gitignore'], updated: [CONFIG_FILE], unchanged: [] });
  assert.deepEqual(JSON.parse(read(cwd, CONFIG_FILE)), { ...DEFAULT_CONFIG, project: './other' });

  // forcing a file that already is what would be written changes nothing
  const again = JSON.parse((await run(cwd, ['init', '--force', '--project', './other', '--json'])).out);
  assert.deepEqual(again, { created: [], updated: [], unchanged: [CONFIG_FILE, ENV_EXAMPLE, '.gitignore'] });
});

test('init adds to a .gitignore only the lines it lacks', async (t) => {
  const cwd = await tempDir(t);
  await writeTree(cwd, { '.gitignore': 'node_modules/\n/.env' });
  const first = JSON.parse((await run(cwd, ['init', '--json'])).out);
  assert.deepEqual(first.updated, ['.gitignore']);
  assert.equal(read(cwd, '.gitignore'), 'node_modules/\n/.env\nbase44-export/\n');

  const already = await tempDir(t);
  const text = '# data\r\n/base44-export\r\n.env\r\n';
  await writeTree(already, { '.gitignore': text });
  const second = JSON.parse((await run(already, ['init', '--json'])).out);
  assert.deepEqual(second.unchanged, ['.gitignore']);
  assert.equal(read(already, '.gitignore'), text);
});

test('an export folder outside the working folder gets no .gitignore line', async (t) => {
  const outside = await tempDir(t);
  for (const exportDir of ['../elsewhere', outside, '.']) {
    const cwd = await tempDir(t);
    await writeTree(cwd, { [CONFIG_FILE]: JSON.stringify({ exportDir }) });
    assert.equal((await run(cwd, ['init'])).code, 0);
    assert.deepEqual(lines(cwd, '.gitignore'), ['.env'], exportDir);
  }

  // a config file that names no export folder means the usual one
  const bare = await tempDir(t);
  await writeTree(bare, { [CONFIG_FILE]: '{}' });
  assert.equal((await run(bare, ['init'])).code, 0);
  assert.deepEqual(lines(bare, '.gitignore'), ['.env', 'base44-export/']);
});

test('a .gitignore line is the path from the folder, with a slash at the end for a folder', () => {
  const dir = path.resolve('some', 'project');
  assert.equal(gitignoreEntry(dir, '.env'), '.env');
  assert.equal(gitignoreEntry(dir, 'out', { folder: true }), 'out/');
  assert.equal(gitignoreEntry(dir, path.join('data', 'out'), { folder: true }), 'data/out/');
  assert.equal(gitignoreEntry(dir, path.join(dir, 'data', '.env')), 'data/.env');
  assert.equal(gitignoreEntry(dir, '.', { folder: true }), null, 'the folder itself');
  assert.equal(gitignoreEntry(dir, dir), null);
  assert.equal(gitignoreEntry(dir, '..', { folder: true }), null);
  assert.equal(gitignoreEntry(dir, path.join('..', 'elsewhere')), null);
  assert.equal(gitignoreEntry(dir, '..hidden'), '..hidden', 'a name that only starts with two dots is inside');
});

test('an .env.example that is already there keeps its lines and gains the names it lacks', async (t) => {
  const mine = '# my own app\nVITE_API_URL=http://localhost:3000\nSUPABASE_URL=\n# BASE44_APP_ID=\n';
  const cwd = await tempDir(t);
  await writeTree(cwd, { [ENV_EXAMPLE]: mine });

  const result = JSON.parse((await run(cwd, ['init', '--json'])).out);
  assert.deepEqual(result.updated, [ENV_EXAMPLE]);
  const text = read(cwd, ENV_EXAMPLE);
  assert.ok(text.startsWith(mine));
  assert.deepEqual(settings(text), [
    'VITE_API_URL=http://localhost:3000',
    'SUPABASE_URL=',
    ...NAMES.filter((name) => name !== 'SUPABASE_URL' && name !== 'BASE44_APP_ID').map((name) => `${name}=`),
  ]);

  const again = JSON.parse((await run(cwd, ['init', '--json'])).out);
  assert.deepEqual(again.unchanged, [CONFIG_FILE, ENV_EXAMPLE, '.gitignore']);
  assert.equal(read(cwd, ENV_EXAMPLE), text);

  // a file whose last line has no line break keeps that line whole, and the names go under a heading
  const open = await tempDir(t);
  await writeTree(open, { [ENV_EXAMPLE]: 'VITE_API_URL=http://localhost:3000' });
  assert.equal((await run(open, ['init'])).code, 0);
  assert.ok(read(open, ENV_EXAMPLE).startsWith(
    'VITE_API_URL=http://localhost:3000\n\n# --- Settings for base44-exit ---\n',
  ));
  assert.ok(read(open, ENV_EXAMPLE).endsWith('=\n'));
});

test('--config names where the config file goes', async (t) => {
  const cwd = await tempDir(t);
  const result = JSON.parse((await run(cwd, ['init', '--config', 'settings/exit.json', '--json'])).out);
  assert.deepEqual(result.created, ['settings/exit.json', ENV_EXAMPLE, '.gitignore']);
  assert.deepEqual(JSON.parse(read(cwd, 'settings/exit.json')), DEFAULT_CONFIG);
  assert.equal(existsSync(path.join(cwd, CONFIG_FILE)), false);
});
