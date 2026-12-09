import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { main } from '../src/cli/main.mjs';
import { CONFIG_FILE, DEFAULT_CONFIG, loadConfig, loadDotEnv, requireSetting } from '../src/core/config.mjs';
import { Failure, UsageError } from '../src/core/errors.mjs';
import { fakeIo, tempDir, writeTree } from './support/io.mjs';

const REPO = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const SAMPLE_APP = path.join(REPO, 'examples', 'sample-app');
const NOW = new Date('2026-12-01T12:00:00.000Z');

const DEFAULTS = {
  project: null,
  exportDir: './base44-export',
  door: { url: null, key: null, function: 'exportEntities' },
  api: { url: 'https://app.base44.com', token: null, appId: null },
  pull: { pageSize: 1000, concurrency: 3, lastDays: {} },
  files: { maxFileMb: 50, maxTotalMb: null, match: [], concurrency: 6 },
  schema: { dormantDays: 60, usersTable: 'profiles' },
  supabase: { url: null, key: null, bucket: 'base44-files' },
};

/** A working folder holding the given config file (an object, or text to write as it is). */
async function folder(t, config, files = {}) {
  const cwd = await tempDir(t);
  const all = { ...files };
  if (config !== undefined) all[CONFIG_FILE] = typeof config === 'string' ? config : JSON.stringify(config, null, 2);
  await writeTree(cwd, all);
  return cwd;
}

const thrown = (fn) => {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return assert.fail('nothing was thrown');
};

// ---------------------------------------------------------------- loadConfig

test('with nothing set, every setting has its default', async (t) => {
  const cwd = await folder(t);
  assert.deepEqual(loadConfig({ cwd, env: {}, flags: {} }), DEFAULTS);
  assert.equal(CONFIG_FILE, 'base44-exit.config.json');
});

test('the config file written by init is the documented one', () => {
  assert.deepEqual(DEFAULT_CONFIG, {
    project: null,
    exportDir: './base44-export',
    door: { url: null, function: 'exportEntities' },
    app: { id: null },
    pull: { pageSize: 1000, concurrency: 3, lastDays: {} },
    files: { maxFileMb: 50, maxTotalMb: null, match: [] },
    schema: { dormantDays: 60, usersTable: 'profiles' },
    supabase: { url: null, bucket: 'base44-files' },
  });
});

test('a flag wins over the environment, the environment over the config file, the file over the default', async (t) => {
  const cwd = await folder(t, {
    project: './from-config',
    exportDir: './export-from-config',
    door: { url: 'https://config.example/functions/door', function: 'configDoor' },
    app: { id: 'app-from-config' },
    pull: { pageSize: 500, concurrency: 2, lastDays: { AuditLog: 90 } },
    files: { maxFileMb: 10, maxTotalMb: 2000, match: ['cdn\\.example\\.com'] },
    schema: { dormantDays: 30, usersTable: 'members' },
    supabase: { url: 'https://config.supabase.co', bucket: 'config-bucket' },
  });
  const env = {
    BASE44_EXIT_DOOR_URL: 'https://env.example/functions/door',
    BASE44_APP_ID: 'app-from-env',
    BASE44_API_URL: 'http://127.0.0.1:9999',
    SUPABASE_URL: 'https://env.supabase.co',
  };

  // the config file alone
  assert.deepEqual(loadConfig({ cwd, env: {}, flags: {} }), {
    project: './from-config',
    exportDir: './export-from-config',
    door: { url: 'https://config.example/functions/door', key: null, function: 'configDoor' },
    api: { url: 'https://app.base44.com', token: null, appId: 'app-from-config' },
    pull: { pageSize: 500, concurrency: 2, lastDays: { AuditLog: 90 } },
    files: { maxFileMb: 10, maxTotalMb: 2000, match: ['cdn\\.example\\.com'], concurrency: 6 },
    schema: { dormantDays: 30, usersTable: 'members' },
    supabase: { url: 'https://config.supabase.co', key: null, bucket: 'config-bucket' },
  });

  // the environment over the file
  const withEnv = loadConfig({ cwd, env, flags: {} });
  assert.equal(withEnv.door.url, 'https://env.example/functions/door');
  assert.equal(withEnv.api.appId, 'app-from-env');
  assert.equal(withEnv.api.url, 'http://127.0.0.1:9999');
  assert.equal(withEnv.supabase.url, 'https://env.supabase.co');

  // flags over both
  const withFlags = loadConfig({
    cwd,
    env,
    flags: {
      project: './from-flag',
      export: './export-from-flag',
      doorUrl: 'https://flag.example/functions/door',
      function: 'flagDoor',
      appId: 'app-from-flag',
      pageSize: '250',
      concurrency: '5',
      lastDays: ['AuditLog=365', 'Event=30'],
      maxFileMb: '200',
      maxTotalMb: '5000',
      match: ['files\\.example\\.org'],
      dormantDays: '90',
      usersTable: 'people',
      supabaseUrl: 'https://flag.supabase.co',
      bucket: 'flag-bucket',
    },
  });
  assert.deepEqual(withFlags, {
    project: './from-flag',
    exportDir: './export-from-flag',
    door: { url: 'https://flag.example/functions/door', key: null, function: 'flagDoor' },
    api: { url: 'http://127.0.0.1:9999', token: null, appId: 'app-from-flag' },
    pull: { pageSize: 250, concurrency: 5, lastDays: { AuditLog: 365, Event: 30 } },
    files: { maxFileMb: 200, maxTotalMb: 5000, match: ['cdn\\.example\\.com', 'files\\.example\\.org'], concurrency: 5 },
    schema: { dormantDays: 90, usersTable: 'people' },
    supabase: { url: 'https://flag.supabase.co', key: null, bucket: 'flag-bucket' },
  });
});

test('an empty value counts as not set', async (t) => {
  const cwd = await folder(t, { door: { url: '' }, supabase: { url: '  ' } });
  const config = loadConfig({ cwd, env: { BASE44_EXIT_DOOR_URL: '', SUPABASE_URL: '', BASE44_API_URL: '' }, flags: {} });
  assert.equal(config.door.url, null);
  assert.equal(config.supabase.url, null);
  assert.equal(config.api.url, 'https://app.base44.com');
});

test('secrets come from the environment, and from nowhere else', async (t) => {
  const cwd = await folder(t);
  const config = loadConfig({
    cwd,
    env: { BASE44_EXIT_DOOR_KEY: 'door-secret', BASE44_ACCESS_TOKEN: 'token-secret', SUPABASE_SECRET_KEY: 'sb-secret', SUPABASE_SERVICE_ROLE_KEY: 'older-name' },
    flags: {},
  });
  assert.equal(config.door.key, 'door-secret');
  assert.equal(config.api.token, 'token-secret');
  assert.equal(config.supabase.key, 'sb-secret');

  // the older name of the Supabase key is understood too
  assert.equal(loadConfig({ cwd, env: { SUPABASE_SERVICE_ROLE_KEY: 'older-name' }, flags: {} }).supabase.key, 'older-name');
});

test('a secret in the config file is refused, and its value is not repeated', async (t) => {
  for (const [config, where] of [
    [{ door: { url: null, key: 'abc123-do-not-print' } }, 'door.key'],
    [{ supabase: { secretKey: 'abc123-do-not-print' } }, 'supabase.secretKey'],
    [{ app: { id: 'x', token: 'abc123-do-not-print' } }, 'app.token'],
    [{ BASE44_ACCESS_TOKEN: 'abc123-do-not-print' }, 'BASE44_ACCESS_TOKEN'],
    [{ supabase: { password: 'abc123-do-not-print' } }, 'supabase.password'],
  ]) {
    const cwd = await folder(t, config);
    const err = thrown(() => loadConfig({ cwd, env: {}, flags: {} }));
    assert.ok(err instanceof UsageError, where);
    assert.ok(err.message.includes(where), err.message);
    assert.match(`${err.message} ${err.hint}`, /\.env/);
    assert.ok(!`${err.message} ${err.hint}`.includes('abc123'), 'the value is not shown');
  }

  // an empty place for a secret is harmless
  const cwd = await folder(t, { door: { key: '' }, supabase: { key: null } });
  assert.equal(loadConfig({ cwd, env: {}, flags: {} }).door.key, null);

  // the names under pull.lastDays are entity names, whatever they look like
  const days = await folder(t, { pull: { lastDays: { AccessToken: '30', ApiKey: 7 } } });
  assert.deepEqual(loadConfig({ cwd: days, env: {}, flags: {} }).pull.lastDays, { AccessToken: 30, ApiKey: 7 });

  // a name that only starts like one of those words is an ordinary setting
  const fine = await folder(t, { keywords: 'bike rental', secretary: 'Anna', tokenNote: 'the token is in .env' });
  assert.deepEqual(loadConfig({ cwd: fine, env: {}, flags: {} }), DEFAULTS);
});

test('addresses must be http or https, carry no user name or password, and lose their last slash', async (t) => {
  const cwd = await folder(t);
  const config = loadConfig({
    cwd,
    env: { SUPABASE_URL: 'https://abc.supabase.co/', BASE44_APP_ID: '  app-1  ', BASE44_EXIT_DOOR_KEY: ' spaced-key ' },
    flags: { doorUrl: 'https://pedal.example/functions/exportEntities//' },
  });
  assert.equal(config.door.url, 'https://pedal.example/functions/exportEntities');
  assert.equal(config.supabase.url, 'https://abc.supabase.co');
  // spaces around a variable's value are not part of it
  assert.equal(config.api.appId, 'app-1');
  assert.equal(config.door.key, 'spaced-key');

  for (const [flags, env, named] of [
    [{ doorUrl: 'pedal.example/functions/x' }, {}, '--door-url'],
    [{ doorUrl: 'ftp://pedal.example/x' }, {}, '--door-url'],
    [{ doorUrl: 'https://someone@pedal.example/x' }, {}, '--door-url'],
    [{ doorUrl: 'https://someone:pw-do-not-print@pedal.example/x' }, {}, '--door-url'],
    [{ supabaseUrl: 'https://:pw-do-not-print@db.pedal.example' }, {}, '--supabase-url'],
    [{}, { SUPABASE_URL: 'abc.supabase.co' }, 'SUPABASE_URL'],
    [{}, { BASE44_API_URL: 'app.base44.com' }, 'BASE44_API_URL'],
    [{}, { BASE44_EXIT_DOOR_URL: 'javascript:alert(1)' }, 'BASE44_EXIT_DOOR_URL'],
  ]) {
    const err = thrown(() => loadConfig({ cwd, env, flags }));
    assert.ok(err instanceof UsageError, named);
    assert.ok(err.message.includes(named), err.message);
    assert.ok(!`${err.message} ${err.hint}`.includes('do-not-print'), 'the address is not repeated');
  }
});

test('a config file that cannot be read as JSON is a plain failure that names it', async (t) => {
  const cwd = await folder(t, '{ "project": "./my-app", ');
  const err = thrown(() => loadConfig({ cwd, env: {}, flags: {} }));
  assert.ok(err instanceof Failure);
  assert.ok(err.message.includes(CONFIG_FILE));

  // comments and a trailing comma are fine, because people edit this file by hand
  const lenient = await folder(t, '{\n  // where the export lives\n  "exportDir": "./out",\n}\n');
  assert.equal(loadConfig({ cwd: lenient, env: {}, flags: {} }).exportDir, './out');

  // something that is JSON but not an object
  const list = await folder(t, '[1, 2]');
  assert.ok(thrown(() => loadConfig({ cwd: list, env: {}, flags: {} })) instanceof Failure);
});

test('--config names another file, which must exist', async (t) => {
  const cwd = await folder(t, { exportDir: './default-file' }, { 'other/settings.json': JSON.stringify({ exportDir: './other-file' }) });
  assert.equal(loadConfig({ cwd, env: {}, flags: { config: 'other/settings.json' } }).exportDir, './other-file');

  const err = thrown(() => loadConfig({ cwd, env: {}, flags: { config: 'nope.json' } }));
  assert.ok(err instanceof UsageError);
  assert.match(err.message, /nope\.json/);

  // what is wrong with that file is said with its own name
  const broken = await folder(t, { exportDir: './fine' }, { 'other/broken.json': '{ "pull": { "pageSize": "lots" } }', 'other/not-json.json': '{ nope' });
  const badValue = thrown(() => loadConfig({ cwd: broken, env: {}, flags: { config: 'other/broken.json' } }));
  assert.ok(badValue.message.includes('other/broken.json'), badValue.message);
  assert.ok(!badValue.message.includes(CONFIG_FILE));
  const notJson = thrown(() => loadConfig({ cwd: broken, env: {}, flags: { config: 'other/not-json.json' } }));
  assert.ok(notJson instanceof Failure);
  assert.ok(notJson.message.includes('other/not-json.json'), notJson.message);
});

test('numbers are checked, and the message says where the bad one is', async (t) => {
  const cwd = await folder(t);
  for (const [flags, named] of [
    [{ pageSize: '0' }, '--page-size'],
    [{ pageSize: '5001' }, '--page-size'],
    [{ pageSize: 'many' }, '--page-size'],
    [{ pageSize: '12.5' }, '--page-size'],
    [{ pageSize: '' }, '--page-size'],
    // a number is written with digits: nothing a person would have to decode
    [{ pageSize: '1e3' }, '--page-size'],
    [{ pageSize: '0x10' }, '--page-size'],
    [{ concurrency: '0' }, '--concurrency'],
    [{ concurrency: '17' }, '--concurrency'],
    [{ concurrency: '99' }, '--concurrency'],
    [{ maxFileMb: '-1' }, '--max-file-mb'],
    [{ maxFileMb: '0' }, '--max-file-mb'],
    [{ maxFileMb: '1e2' }, '--max-file-mb'],
    [{ maxTotalMb: 'x' }, '--max-total-mb'],
    [{ maxTotalMb: '0x10' }, '--max-total-mb'],
    [{ dormantDays: '0' }, '--dormant-days'],
    [{ lastDays: ['AuditLog'] }, '--last-days'],
    [{ lastDays: ['AuditLog=0'] }, '--last-days'],
    [{ lastDays: ['AuditLog=soon'] }, '--last-days'],
    [{ lastDays: ['AuditLog=1.5'] }, '--last-days'],
    [{ lastDays: ['AuditLog='] }, '--last-days'],
    [{ lastDays: ['=30'] }, '--last-days'],
    [{ usersTable: '' }, '--users-table'],
    [{ usersTable: 'Profiles' }, '--users-table'],
    [{ usersTable: 'my-table' }, '--users-table'],
    [{ usersTable: '1st' }, '--users-table'],
    [{ usersTable: 'a'.repeat(64) }, '--users-table'],
    [{ function: '9lives' }, '--function'],
    [{ function: '_hidden' }, '--function'],
    [{ function: 'a/b' }, '--function'],
    [{ bucket: '' }, '--bucket'],
    [{ export: '' }, '--export'],
    [{ config: '' }, '--config'],
  ]) {
    const err = thrown(() => loadConfig({ cwd, env: {}, flags }));
    assert.ok(err instanceof UsageError, JSON.stringify(flags));
    assert.ok(err.message.includes(named), `${JSON.stringify(flags)}: ${err.message}`);
  }

  const inFile = await folder(t, { pull: { pageSize: 'lots' } });
  const err = thrown(() => loadConfig({ cwd: inFile, env: {}, flags: {} }));
  assert.ok(err instanceof UsageError);
  assert.ok(err.message.includes('pull.pageSize'));
  assert.ok(err.message.includes(CONFIG_FILE));

  // the largest and smallest values that are allowed
  const edge = loadConfig({
    cwd,
    env: {},
    flags: { pageSize: '5000', concurrency: '1', maxFileMb: '0.5', dormantDays: '1', usersTable: `_${'a'.repeat(62)}`, function: 'a-b_C9' },
  });
  assert.equal(edge.pull.pageSize, 5000);
  assert.equal(edge.pull.concurrency, 1);
  assert.equal(edge.files.maxFileMb, 0.5);
  assert.equal(edge.schema.dormantDays, 1);
  assert.equal(edge.schema.usersTable.length, 63);
  assert.equal(edge.door.function, 'a-b_C9');

  // --concurrency is for both commands that take it, up to 16 at a time
  const busy = loadConfig({ cwd, env: {}, flags: { concurrency: '16' } });
  assert.equal(busy.pull.concurrency, 16);
  assert.equal(busy.files.concurrency, 16);
});

test('a part of the config file with the wrong shape is reported, not ignored', async (t) => {
  for (const [config, named] of [
    [{ door: 'https://x' }, 'door'],
    [{ pull: { lastDays: ['AuditLog=30'] } }, 'pull.lastDays'],
    [{ pull: { lastDays: 30 } }, 'pull.lastDays'],
    [{ pull: { lastDays: { AuditLog: 0 } } }, 'pull.lastDays.AuditLog'],
    [{ pull: { lastDays: { AuditLog: 'soon' } } }, 'pull.lastDays.AuditLog'],
    [{ pull: { concurrency: 0 } }, 'pull.concurrency'],
    [{ files: { match: 'cdn' } }, 'files.match'],
    [{ files: { match: ['('] } }, 'files.match'],
    [{ files: { match: [5] } }, 'files.match'],
    [{ schema: { usersTable: 'Members' } }, 'schema.usersTable'],
    [{ project: 5 }, 'project'],
  ]) {
    const cwd = await folder(t, config);
    const err = thrown(() => loadConfig({ cwd, env: {}, flags: {} }));
    assert.ok(err instanceof UsageError, named);
    assert.ok(err.message.includes(named), err.message);
  }
});

// ---------------------------------------------------------------- .env

test('loadDotEnv reads NAME=value lines and never replaces what is already set', async (t) => {
  const cwd = await tempDir(t);
  await writeTree(cwd, {
    '.env': [
      '# a comment',
      '',
      'BASE44_EXIT_DOOR_URL=https://pedal.example/functions/exportEntities',
      'export BASE44_EXIT_DOOR_KEY="quoted # not a comment"',
      "SUPABASE_URL='single quoted'",
      'SUPABASE_SECRET_KEY=plain # a comment after the value',
      'EMPTY=',
      '  SPACED = padded value  ',
      'TWO_LINES="first\\nsecond"',
      'WITH_EQUALS=a=b=c',
      'HASH_INSIDE=abc#def',
      'this line is not a setting',
      '1BAD=x',
      'ALREADY=from-file',
      'BLANK_IN_ENV=from-file',
      "LITERAL='a\\nb'",
      'ONLY_A_COMMENT= # nothing here yet',
      'TWICE=first',
      'TWICE=second',
      '',
    ].join('\r\n'),
  });
  const before = { ALREADY: 'from-env', BLANK_IN_ENV: '', OTHER: 'kept' };
  const env = loadDotEnv(path.join(cwd, '.env'), before);

  assert.deepEqual(env, {
    BASE44_EXIT_DOOR_URL: 'https://pedal.example/functions/exportEntities',
    BASE44_EXIT_DOOR_KEY: 'quoted # not a comment',
    SUPABASE_URL: 'single quoted',
    SUPABASE_SECRET_KEY: 'plain',
    EMPTY: '',
    SPACED: 'padded value',
    TWO_LINES: 'first\nsecond',
    WITH_EQUALS: 'a=b=c',
    HASH_INSIDE: 'abc#def',
    ALREADY: 'from-env',
    BLANK_IN_ENV: 'from-file',
    // between single quotes nothing is special
    LITERAL: 'a\\nb',
    ONLY_A_COMMENT: '',
    // as in a shell, the later line wins
    TWICE: 'second',
    OTHER: 'kept',
  });
  assert.deepEqual(before, { ALREADY: 'from-env', BLANK_IN_ENV: '', OTHER: 'kept' }, 'the environment it was given is not changed');

  // no file, or a folder of that name (some projects keep one): the environment as it is
  assert.deepEqual(loadDotEnv(path.join(cwd, 'missing.env'), { A: '1' }), { A: '1' });
  await writeTree(cwd, { 'venv/.env/pyvenv.cfg': 'home = /usr/bin\n' });
  assert.deepEqual(loadDotEnv(path.join(cwd, 'venv/.env'), { A: '1' }), { A: '1' });
});

// ---------------------------------------------------------------- requireSetting

test('requireSetting returns the value, or says in words what is missing and how to set it', async (t) => {
  const cwd = await folder(t);
  const config = loadConfig({ cwd, env: { BASE44_EXIT_DOOR_KEY: 'k' }, flags: { doorUrl: 'https://x.example/functions/door' } });
  assert.equal(requireSetting(config, 'door.url', 'unused'), 'https://x.example/functions/door');
  assert.equal(requireSetting(config, 'door.key', 'unused'), 'k');

  const err = thrown(() => requireSetting(config, 'supabase.url', 'Pass --supabase-url, or put SUPABASE_URL in .env.'));
  assert.ok(err instanceof UsageError);
  assert.match(err.message, /Supabase/);
  assert.doesNotMatch(err.message, /supabase\.url/, 'the message is for a person, not a path into an object');
  assert.equal(err.hint, 'Pass --supabase-url, or put SUPABASE_URL in .env.');

  for (const setting of ['project', 'door.url', 'door.key', 'api.token', 'api.appId', 'supabase.url', 'supabase.key']) {
    const missing = thrown(() => requireSetting(DEFAULTS, setting, 'how'));
    assert.ok(missing instanceof UsageError, setting);
    assert.ok(missing.message.length > 20, setting);
  }
});

// ---------------------------------------------------------------- the command line

const run = async (cwd, args, env = {}) => {
  const io = fakeIo({ cwd, env, now: () => NOW });
  const code = await main(args, io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
};

test('scan with no path reads the project named in the config file', async (t) => {
  const cwd = await folder(t, { project: './my-app' });
  await cp(SAMPLE_APP, path.join(cwd, 'my-app'), { recursive: true });

  const { code, out } = await run(cwd, ['scan', '--no-report']);
  assert.equal(code, 0);
  assert.match(out, /Pedal & Co\./);
  assert.ok(out.includes('base44-exit door ./my-app'));

  // a path on the command line still wins
  assert.equal((await run(cwd, ['scan', './nowhere', '--no-report'])).code, 1);
});

test('--env-file names the file to read secrets from, and it must exist', async (t) => {
  const cwd = await folder(t, undefined, { 'keys/prod.env': 'BASE44_EXIT_DOOR_KEY=short\n' });
  // `door` complains about a key that is too short: proof that the file was read
  const read = await run(cwd, ['door', '--entities', 'Order', '--env-file', 'keys/prod.env']);
  assert.equal(read.code, 1);
  assert.match(read.err, /BASE44_EXIT_DOOR_KEY/);

  const missing = await run(cwd, ['door', '--entities', 'Order', '--env-file', 'keys/none.env']);
  assert.equal(missing.code, 2);
  assert.match(missing.err, /keys\/none\.env/);
  assert.deepEqual(readdirSync(cwd), ['keys']);
});

test('a broken config file does not stop a command that needs no settings', async (t) => {
  const cwd = await folder(t, '{ broken');
  await cp(SAMPLE_APP, path.join(cwd, 'my-app'), { recursive: true });
  assert.equal((await run(cwd, ['scan', 'my-app', '--no-report'])).code, 0);
  assert.equal((await run(cwd, ['--help'])).code, 0);

  // one that does need them says what is wrong with the file
  const { code, err } = await run(cwd, ['scan', '--no-report']);
  assert.equal(code, 1);
  assert.ok(err.includes(CONFIG_FILE));
});
