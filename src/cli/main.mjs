import { statSync } from 'node:fs';
import path from 'node:path';

import { parseCommandLine } from '../core/args.mjs';
import { loadDotEnv } from '../core/config.mjs';
import { Failure, UsageError } from '../core/errors.mjs';
import { createUi } from '../core/ui.mjs';
import { VERSION } from '../version.mjs';
import { COMMANDS } from './commands.mjs';
import { commandHelp, globalHelp } from './help.mjs';

/** Colour only on a real terminal; --no-color and NO_COLOR switch it off, FORCE_COLOR switches it on. */
function wantsColor({ noColor, env, stream }) {
  if (noColor) return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '' && env.FORCE_COLOR !== '0') return true;
  return stream.isTTY === true && env.TERM !== 'dumb';
}

/** Print an error the way it deserves and return the exit code. */
function report(err, { ui, stdout, stderr, env, json }) {
  let code = 1;
  let message;
  let hint = null;
  if (err instanceof UsageError) {
    code = 2;
    message = err.message;
    hint = err.hint ?? 'Run "base44-exit --help" to see what is possible.';
  } else if (err instanceof Failure) {
    message = err.message;
    hint = err.hint;
  } else {
    message = `Unexpected error: ${err?.message ?? String(err)}`;
    hint = env.BASE44_EXIT_DEBUG ? null : 'Set BASE44_EXIT_DEBUG=1 and run again to see where it happened.';
  }

  ui.fail(message);
  if (hint) ui.hint(hint);
  if (env.BASE44_EXIT_DEBUG && err?.stack) stderr.write(`${err.stack}\n`);
  // A command that got part of its work done hands that over with the failure (`result`).
  const done = typeof err?.result === 'object' && err.result !== null ? err.result : {};
  // Where the result has an `error` of its own (a count, say), the failure goes beside it.
  const key = 'error' in done ? 'error_details' : 'error';
  if (json) stdout.write(`${JSON.stringify({ ...done, [key]: hint ? { message, hint } : { message } }, null, 2)}\n`);
  return code;
}

/**
 * Run the command line and return the exit code: 0 success, 1 failure, 2 wrong usage.
 * Everything the outside world provides comes in through `io`, so tests can stand in for it.
 *
 * @param {string[]} argv the arguments after the program name
 * @param {{stdout?: object, stderr?: object, env?: Record<string, string|undefined>, cwd?: string,
 *   fetch?: typeof fetch, now?: () => Date, commands?: Record<string, object>}} [io]
 * @returns {Promise<number>}
 */
export async function main(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const commands = io.commands ?? COMMANDS;

  let parsed;
  try {
    parsed = parseCommandLine(argv, commands);
  } catch (err) {
    const json = argv.includes('--json');
    const color = wantsColor({ noColor: argv.includes('--no-color'), env, stream: stderr });
    return report(err, { ui: createUi({ stdout, stderr, json, color }), stdout, stderr, env, json });
  }

  const { command, positionals, flags } = parsed;
  const json = flags.json === true;
  const color = wantsColor({ noColor: flags.noColor === true, env, stream: stdout });
  const ui = createUi({ stdout, stderr, json, color, quiet: flags.quiet === true });

  if (flags.version) {
    stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (command === null) {
    stdout.write(globalHelp(commands, ui.paint));
    return 0;
  }
  if (flags.help) {
    stdout.write(commandHelp(command, commands[command], ui.paint));
    return 0;
  }

  try {
    // Secrets come from the environment, and from a .env file for whatever the environment lacks.
    const envFile = path.resolve(cwd, flags.envFile ?? '.env');
    if (flags.envFile !== undefined && !(flags.envFile.trim() !== '' && statSync(envFile, { throwIfNoEntry: false })?.isFile())) {
      throw new UsageError(`There is no file at ${flags.envFile === '' ? 'the path given with --env-file' : flags.envFile}.`, {
        hint: 'Check the path given with --env-file. Without that option, base44-exit reads .env in this folder if there is one.',
      });
    }

    const { run } = await commands[command].load();
    const result = await run({
      args: { positionals, flags },
      ui,
      env: loadDotEnv(envFile, env),
      envFile,
      cwd,
      fetch: io.fetch ?? globalThis.fetch,
      now: io.now ?? (() => new Date()),
    });
    if (result !== undefined) ui.result(result);
    return 0;
  } catch (err) {
    return report(err, { ui, stdout, stderr, env, json });
  }
}
