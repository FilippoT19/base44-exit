import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { main } from '../src/cli/main.mjs';
import { COMMANDS } from '../src/cli/commands.mjs';
import { Failure, UsageError } from '../src/core/errors.mjs';
import { REPOSITORY } from '../src/version.mjs';

const NINE = ['scan', 'demo', 'init', 'door', 'pull', 'files', 'schema', 'push', 'verify'];

function sink(isTTY = false) {
  const chunks = [];
  return { isTTY, write: (s) => { chunks.push(String(s)); return true; }, text: () => chunks.join('') };
}

function fakeIo({ env = {}, tty = false, commands } = {}) {
  return { stdout: sink(tty), stderr: sink(tty), env, cwd: process.cwd(), commands };
}

/** A registry with one made-up command, so the shell around commands can be tested on its own. */
function registry(run, options = {}) {
  return { echo: { summary: 'Repeat what it was given', usage: 'echo [words]', options, load: async () => ({ run }) } };
}

test('--help lists every command and returns 0', async () => {
  const io = fakeIo();
  assert.equal(await main(['--help'], io), 0);
  for (const name of NINE) assert.match(io.stdout.text(), new RegExp(`^\\s+${name}\\b`, 'm'), name);
  assert.deepEqual(Object.keys(COMMANDS).sort(), [...NINE].sort());
  assert.equal(io.stderr.text(), '');
});

test('no arguments shows the same help', async () => {
  const io = fakeIo();
  const helpIo = fakeIo();
  assert.equal(await main([], io), 0);
  await main(['--help'], helpIo);
  assert.equal(io.stdout.text(), helpIo.stdout.text());
});

test('--version prints the version in package.json', async () => {
  const io = fakeIo();
  assert.equal(await main(['--version'], io), 0);
  assert.equal(io.stdout.text().trim(), '0.1.0');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, '0.1.0');
});

test('the project address used in the reports is the one in package.json', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(REPOSITORY, 'https://github.com/FilippoT19/base44-exit');
  assert.equal(pkg.homepage, `${REPOSITORY}#readme`);
  assert.equal(pkg.bugs, `${REPOSITORY}/issues`);
  assert.equal(pkg.repository.url, `git+${REPOSITORY}.git`);
});

test('an unknown command is a usage error that points to the nearest real one', async () => {
  const io = fakeIo();
  assert.equal(await main(['nope'], io), 2);
  assert.match(io.stderr.text(), /nope/);
  assert.match(io.stderr.text(), /--help/);

  const typo = fakeIo();
  assert.equal(await main(['pul'], typo), 2);
  assert.match(typo.stderr.text(), /pull/);
});

test('an unknown flag is a usage error', async () => {
  const io = fakeIo();
  assert.equal(await main(['scan', '--bogus'], io), 2);
  assert.match(io.stderr.text(), /--bogus/);
});

test('a flag that needs a value says so', async () => {
  const io = fakeIo();
  assert.equal(await main(['pull', '--page-size'], io), 2);
  assert.match(io.stderr.text(), /--page-size/);
});

test('<command> --help shows its usage and its flags', async () => {
  const io = fakeIo();
  assert.equal(await main(['pull', '--help'], io), 0);
  assert.match(io.stdout.text(), /base44-exit pull/);
  assert.match(io.stdout.text(), /--page-size/);
  assert.match(io.stdout.text(), /--last-days/);
  assert.match(io.stdout.text(), /--json/);

  const viaHelpWord = fakeIo();
  assert.equal(await main(['help', 'pull'], viaHelpWord), 0);
  assert.equal(viaHelpWord.stdout.text(), io.stdout.text());
});

test('a command that fails prints its message and its hint, not a stack, and returns 1', async () => {
  const io = fakeIo({
    commands: registry(() => { throw new Failure('The door did not answer.', { hint: 'Check the address.' }); }),
  });
  assert.equal(await main(['echo'], io), 1);
  assert.match(io.stderr.text(), /The door did not answer\./);
  assert.match(io.stderr.text(), /Check the address\./);
  assert.doesNotMatch(io.stderr.text(), /\n\s+at /);
  assert.equal(io.stdout.text(), '');
});

test('a usage error raised by a command returns 2', async () => {
  const io = fakeIo({ commands: registry(() => { throw new UsageError('Pass the folder of your export.'); }) });
  assert.equal(await main(['echo'], io), 2);
  assert.match(io.stderr.text(), /Pass the folder of your export\./);
});

test('an unexpected error is reported in one line and returns 1', async () => {
  const io = fakeIo({ commands: registry(() => { throw new TypeError('x is not a function'); }) });
  assert.equal(await main(['echo'], io), 1);
  assert.match(io.stderr.text(), /x is not a function/);
  assert.doesNotMatch(io.stderr.text(), /\n\s+at /);

  const debug = fakeIo({
    env: { BASE44_EXIT_DEBUG: '1' },
    commands: registry(() => { throw new TypeError('x is not a function'); }),
  });
  assert.equal(await main(['echo'], debug), 1);
  assert.match(debug.stderr.text(), /\n\s+at /);
});

test('--json prints exactly what the command returned', async () => {
  const io = fakeIo({ commands: registry(() => ({ records: 1906, entities: ['Bike'] })) });
  assert.equal(await main(['echo', '--json'], io), 0);
  assert.deepEqual(JSON.parse(io.stdout.text()), { records: 1906, entities: ['Bike'] });
});

test('without --json the returned value is not printed', async () => {
  const io = fakeIo({ commands: registry(() => ({ records: 1906 })) });
  assert.equal(await main(['echo'], io), 0);
  assert.equal(io.stdout.text(), '');
});

test('with --json a failure is an error object on stdout', async () => {
  const io = fakeIo({
    commands: registry(() => { throw new Failure('The door did not answer.', { hint: 'Check the address.' }); }),
  });
  assert.equal(await main(['echo', '--json'], io), 1);
  assert.deepEqual(JSON.parse(io.stdout.text()), {
    error: { message: 'The door did not answer.', hint: 'Check the address.' },
  });
});

test('flags and words reach the command; a global flag may come first', async () => {
  let seen = null;
  const io = fakeIo({
    env: { SOME: 'value' },
    commands: registry((ctx) => { seen = ctx; }, {
      tag: { type: 'string', multiple: true, help: 'A tag' },
      'page-size': { type: 'string', short: 'p', help: 'Page size' },
      'no-report': { type: 'boolean', help: 'No report' },
    }),
  });
  const code = await main(['--quiet', 'echo', 'one', '--tag', 'a', '--tag=b', '-p', '5', '--no-report', 'two'], io);
  assert.equal(code, 0);
  assert.deepEqual(seen.args.positionals, ['one', 'two']);
  assert.deepEqual(seen.args.flags.tag, ['a', 'b']);
  assert.equal(seen.args.flags.pageSize, '5');
  assert.equal(seen.args.flags.noReport, true);
  assert.equal(seen.args.flags.quiet, true);
  assert.equal(seen.env.SOME, 'value');
  assert.equal(seen.cwd, process.cwd());
  assert.equal(typeof seen.ui.ok, 'function');
  assert.equal(typeof seen.now, 'function');
});

test('colour appears only on a terminal, and NO_COLOR or --no-color switch it off', async () => {
  const run = (ctx) => { ctx.ui.ok('done'); };
  const coloured = fakeIo({ tty: true, commands: registry(run) });
  await main(['echo'], coloured);
  assert.match(coloured.stdout.text(), /\u001b\[/);

  const piped = fakeIo({ tty: false, commands: registry(run) });
  await main(['echo'], piped);
  assert.doesNotMatch(piped.stdout.text(), /\u001b\[/);

  const noColorEnv = fakeIo({ tty: true, env: { NO_COLOR: '1' }, commands: registry(run) });
  await main(['echo'], noColorEnv);
  assert.doesNotMatch(noColorEnv.stdout.text(), /\u001b\[/);

  const noColorFlag = fakeIo({ tty: true, commands: registry(run) });
  await main(['echo', '--no-color'], noColorFlag);
  assert.doesNotMatch(noColorFlag.stdout.text(), /\u001b\[/);

  const forced = fakeIo({ tty: false, env: { FORCE_COLOR: '1' }, commands: registry(run) });
  await main(['echo'], forced);
  assert.match(forced.stdout.text(), /\u001b\[/);
});
