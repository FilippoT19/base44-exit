import { parseArgs } from 'node:util';

import { UsageError } from './errors.mjs';

/** Flags every command understands. `value` is the placeholder shown in help. */
export const GLOBAL_OPTIONS = {
  help: { type: 'boolean', short: 'h', help: 'Show help' },
  version: { type: 'boolean', short: 'v', help: 'Print the version' },
  json: { type: 'boolean', help: 'Print the result as JSON, and nothing else, on standard output' },
  'no-color': { type: 'boolean', help: 'No colours (also when NO_COLOR is set)' },
  quiet: { type: 'boolean', short: 'q', help: 'Print warnings and errors only' },
  config: { type: 'string', value: 'file', help: 'Config file to use instead of ./base44-exit.config.json' },
  'env-file': { type: 'string', value: 'file', help: 'File to read secrets from instead of ./.env' },
};

const camel = (name) => name.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());

function forParseArgs(options) {
  const out = {};
  for (const [name, spec] of Object.entries(options)) {
    out[name] = { type: spec.type };
    if (spec.short) out[name].short = spec.short;
    if (spec.multiple) out[name].multiple = true;
  }
  return out;
}

function camelKeys(values) {
  const out = {};
  for (const [name, value] of Object.entries(values)) out[camel(name)] = value;
  return out;
}

/** How many single-character edits turn one word into the other. */
function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, k) => k);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

function nearest(word, candidates) {
  let best = null;
  for (const candidate of candidates) {
    const d = distance(word, candidate);
    if (d <= 2 && (best === null || d < best.d)) best = { candidate, d };
  }
  return best ? best.candidate : null;
}

function explain(err, command) {
  const scope = command ? `base44-exit ${command} --help` : 'base44-exit --help';
  if (err && err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    const option = /'(-{1,2}[^']*)'/.exec(err.message)?.[1] ?? 'that option';
    return new UsageError(command ? `Unknown option ${option} for "${command}".` : `Unknown option ${option}.`, {
      hint: `Run "${scope}" to see the options.`,
    });
  }
  const firstSentence = String(err?.message ?? err).split(/\. /)[0].replace(/\.$/, '');
  return new UsageError(`${firstSentence}.`, { hint: `Run "${scope}" to see the options.` });
}

/**
 * Split a command line into the command word, the other words and the flags.
 * Flags are checked strictly against the global options plus the command's own; flag names come
 * back in camel case (`--page-size` → `pageSize`). `help <command>` is the same as `<command> --help`.
 *
 * @param {string[]} argv
 * @param {Record<string, {options?: Record<string, object>}>} commands
 * @returns {{command: string|null, positionals: string[], flags: Record<string, any>}}
 */
export function parseCommandLine(argv, commands) {
  const globals = forParseArgs(GLOBAL_OPTIONS);

  // A first, forgiving pass only finds the command word.
  const loose = parseArgs({ args: argv, options: globals, allowPositionals: true, strict: false });
  let command = loose.positionals[0] ?? null;
  let args = argv;
  if (command === 'help') {
    const at = argv.indexOf('help');
    args = [...argv.slice(0, at), ...argv.slice(at + 1), '--help'];
    command = loose.positionals[1] ?? null;
  }

  if (command !== null && !Object.hasOwn(commands, command)) {
    const close = nearest(command, Object.keys(commands));
    throw new UsageError(`Unknown command "${command}".${close ? ` Did you mean "${close}"?` : ''}`, {
      hint: 'Run "base44-exit --help" to see the commands.',
    });
  }

  const options = command === null ? globals : { ...globals, ...forParseArgs(commands[command].options ?? {}) };
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (err) {
    throw explain(err, command);
  }
  return {
    command,
    positionals: command === null ? parsed.positionals : parsed.positionals.slice(1),
    flags: camelKeys(parsed.values),
  };
}
