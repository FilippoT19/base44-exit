import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { Failure, UsageError } from './errors.mjs';
import { writeFileAtomic } from './fsx.mjs';
import { parseJsonc } from './jsonc.mjs';

export const CONFIG_FILE = 'base44-exit.config.json';
export const DEFAULT_API_URL = 'https://app.base44.com';
/** What a backend function may be called: it becomes a folder name and a part of an address. */
export const FUNCTION_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** The names of the settings read from the environment, or from .env. */
export const ENV = Object.freeze({
  doorUrl: 'BASE44_EXIT_DOOR_URL',
  doorKey: 'BASE44_EXIT_DOOR_KEY',
  token: 'BASE44_ACCESS_TOKEN',
  appId: 'BASE44_APP_ID',
  apiUrl: 'BASE44_API_URL',
  supabaseUrl: 'SUPABASE_URL',
  supabaseKey: 'SUPABASE_SECRET_KEY',
  supabaseKeyOlderName: 'SUPABASE_SERVICE_ROLE_KEY',
});

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

/** The config file as `init` writes it. Secrets are not in it: they come from the environment or from .env. */
export const DEFAULT_CONFIG = deepFreeze({
  project: null,
  exportDir: './base44-export',
  door: { url: null, function: 'exportEntities' },
  app: { id: null },
  pull: { pageSize: 1000, concurrency: 3, lastDays: {} },
  files: { maxFileMb: 50, maxTotalMb: null, match: [] },
  schema: { dormantDays: 60, usersTable: 'profiles' },
  supabase: { url: null, bucket: 'base44-files' },
});

const FILES_AT_ONCE = 6;
const MOST_AT_ONCE = 16;
const SECTIONS = ['door', 'app', 'pull', 'files', 'schema', 'supabase'];
/** A property whose name ends in one of these words holds a secret, and secrets stay out of the config file. */
const SECRET_PROPERTY = /(?:key|token|secret|password|passwd)$/i;
/** A table name that needs no quoting in Postgres. */
const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isBlank = (value) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
const trimmed = (value) => (typeof value === 'string' ? value.trim() : value);

/**
 * Check that a value is an http or https address that carries no user name and no password.
 *
 * @param {unknown} value
 * @param {string} label how to name the setting in the message: `--door-url`, `SUPABASE_URL`…
 * @returns {string} the address
 */
export function checkAddress(value, label) {
  let url = null;
  try {
    url = new URL(String(value));
  } catch {
    // not an address at all
  }
  if (typeof value !== 'string' || url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new UsageError(`${label} must be an address that starts with http:// or https://.`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new UsageError(`${label} must not carry a user name or a password.`, { hint: 'Keys go in .env, never inside an address.' });
  }
  return value;
}

/** The config file as an object, or `{}` when there is none. `shown` is how messages name the file. */
function readConfigFile(cwd, flags) {
  let shown = CONFIG_FILE;
  let text;
  if (flags.config !== undefined) {
    if (isBlank(flags.config)) throw new UsageError('--config was given no value.');
    shown = flags.config;
    try {
      text = readFileSync(path.resolve(cwd, flags.config), 'utf8');
    } catch {
      throw new UsageError(`There is no config file at ${flags.config}.`, {
        hint: 'Check the path given with --config. "base44-exit init --config <file>" writes a new one there.',
      });
    }
  } else {
    try {
      text = readFileSync(path.join(cwd, CONFIG_FILE), 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return { file: {}, shown };
      throw new Failure(`${CONFIG_FILE} could not be read: ${err.message}`);
    }
  }
  const file = parseJsonc(text, { file: shown });
  if (!isObject(file)) throw new Failure(`${shown} must hold one group of settings, between { and }.`);
  return { file, shown };
}

/** Refuse a config file that holds a secret. The message names the property and never its value. */
function refuseSecrets(file, shown) {
  const visit = (value, where) => {
    for (const [key, inner] of Object.entries(value)) {
      const here = where === '' ? key : `${where}.${key}`;
      // The names under pull.lastDays are entity names, and an entity may be called Token.
      if (here === 'pull.lastDays') continue;
      if (isObject(inner)) {
        visit(inner, here);
      } else if (typeof inner === 'string' && inner.trim() !== '' && SECRET_PROPERTY.test(key)) {
        throw new UsageError(`${shown} holds a secret in "${here}". Secrets do not belong in the config file.`, {
          hint: `Move it to .env (.env.example lists the names) and delete it from ${shown}.`,
        });
      }
    }
  };
  visit(file, '');
}

/**
 * Read every setting, from the flags, then the environment, then the config file, then the defaults.
 * Secrets (the door key, the access token, the Supabase secret key) come from the environment only.
 * Paths come back as they were typed: the caller resolves them against the working folder.
 *
 * @param {{cwd: string, env?: Record<string, string|undefined>, flags?: Record<string, any>}} options
 *   `env` is the environment with .env already merged in (see `loadDotEnv`); `flags` are the parsed flags
 * @returns {{project: string|null, exportDir: string,
 *   door: {url: string|null, key: string|null, function: string},
 *   api: {url: string, token: string|null, appId: string|null},
 *   pull: {pageSize: number, concurrency: number, lastDays: Record<string, number>},
 *   files: {maxFileMb: number, maxTotalMb: number|null, match: string[], concurrency: number},
 *   schema: {dormantDays: number, usersTable: string},
 *   supabase: {url: string|null, key: string|null, bucket: string}}}
 */
export function loadConfig({ cwd, env = {}, flags = {} }) {
  const { file, shown } = readConfigFile(cwd, flags);
  refuseSecrets(file, shown);
  for (const section of SECTIONS) {
    if (file[section] !== undefined && file[section] !== null && !isObject(file[section])) {
      throw new UsageError(`"${section}" in ${shown} must be a group of settings, between { and }.`);
    }
  }

  // Each of these returns null, or the value with the words that name where it came from.
  const flag = (name, label) => {
    if (flags[name] === undefined) return null;
    if (isBlank(flags[name])) throw new UsageError(`${label} was given no value.`);
    return { value: trimmed(flags[name]), label };
  };
  const variable = (name) => (isBlank(env[name]) ? null : { value: env[name].trim(), label: name });
  const setting = (dotted) => {
    const value = dotted.split('.').reduce((at, key) => (isObject(at) ? at[key] : undefined), file);
    return isBlank(value) ? null : { value: trimmed(value), label: `"${dotted}" in ${shown}` };
  };
  const first = (...found) => found.find((one) => one !== null) ?? null;

  const text = (found, fallback) => {
    if (found === null) return fallback;
    if (typeof found.value !== 'string') throw new UsageError(`${found.label} must be text.`);
    return found.value;
  };
  const address = (found, fallback) => (found === null ? fallback : checkAddress(found.value, found.label).replace(/\/+$/, ''));
  const whole = (found, fallback, min, max) => {
    if (found === null) return fallback;
    const number = typeof found.value === 'number' ? found.value : /^\d+$/.test(String(found.value)) ? Number(found.value) : NaN;
    if (!Number.isInteger(number) || number < min || number > max) {
      const range = max === Infinity ? `${min} or more` : `from ${min} to ${max}`;
      throw new UsageError(`${found.label} must be a whole number, ${range}.`);
    }
    return number;
  };
  const amount = (found, fallback) => {
    if (found === null) return fallback;
    const number = typeof found.value === 'number' ? found.value : /^\d+(?:\.\d+)?$/.test(String(found.value)) ? Number(found.value) : NaN;
    if (!Number.isFinite(number) || number <= 0) throw new UsageError(`${found.label} must be a number above zero.`);
    return number;
  };

  const functionName = first(flag('function', '--function'), setting('door.function'));
  if (functionName !== null && (typeof functionName.value !== 'string' || !FUNCTION_NAME.test(functionName.value))) {
    throw new UsageError(`${functionName.label} must be a plain name: letters, digits, - and _, starting with a letter.`, {
      hint: 'For example: --function exportEntities',
    });
  }

  const usersTable = first(flag('usersTable', '--users-table'), setting('schema.usersTable'));
  if (usersTable !== null && (typeof usersTable.value !== 'string' || !TABLE_NAME.test(usersTable.value))) {
    throw new UsageError(`${usersTable.label} must be a table name in lower case: letters, digits and _, not starting with a digit.`);
  }

  // Days per entity: the config file first, then every --last-days Entity=N over it.
  const lastDays = {};
  const days = setting('pull.lastDays');
  if (days !== null) {
    if (!isObject(days.value)) throw new UsageError(`${days.label} must be a group of entity names with a number of days each.`);
    for (const [entity, count] of Object.entries(days.value)) {
      lastDays[entity] = whole({ value: count, label: `"pull.lastDays.${entity}" in ${shown}` }, null, 1, Infinity);
    }
  }
  for (const item of [flags.lastDays ?? []].flat()) {
    const at = String(item).indexOf('=');
    const entity = at === -1 ? '' : String(item).slice(0, at).trim();
    const count = at === -1 ? '' : String(item).slice(at + 1).trim();
    if (entity === '' || !/^\d+$/.test(count) || Number(count) < 1) {
      throw new UsageError('--last-days takes Entity=N, where N is a whole number of days, 1 or more.', {
        hint: 'For example: --last-days AuditLog=365',
      });
    }
    lastDays[entity] = Number(count);
  }

  // Extra file addresses: the patterns of the config file, then every --match.
  const match = [];
  const patterns = setting('files.match');
  if (patterns !== null && (!Array.isArray(patterns.value) || patterns.value.some((one) => typeof one !== 'string'))) {
    throw new UsageError(`${patterns.label} must be a list of patterns, between [ and ].`);
  }
  for (const [label, list] of [[patterns?.label, patterns?.value ?? []], ['--match', [flags.match ?? []].flat()]]) {
    for (const pattern of list) {
      try {
        new RegExp(pattern);
      } catch {
        throw new UsageError(`${label} holds a pattern that is not a valid regular expression: ${pattern}`);
      }
      match.push(pattern);
    }
  }

  const concurrency = flag('concurrency', '--concurrency');

  return {
    project: text(first(flag('project', '--project'), setting('project')), null),
    exportDir: text(first(flag('export', '--export'), setting('exportDir')), DEFAULT_CONFIG.exportDir),
    door: {
      url: address(first(flag('doorUrl', '--door-url'), variable(ENV.doorUrl), setting('door.url')), null),
      key: variable(ENV.doorKey)?.value ?? null,
      function: functionName?.value ?? DEFAULT_CONFIG.door.function,
    },
    api: {
      url: address(variable(ENV.apiUrl), DEFAULT_API_URL),
      token: variable(ENV.token)?.value ?? null,
      appId: text(first(flag('appId', '--app-id'), variable(ENV.appId), setting('app.id')), null),
    },
    pull: {
      pageSize: whole(first(flag('pageSize', '--page-size'), setting('pull.pageSize')), DEFAULT_CONFIG.pull.pageSize, 1, 5000),
      concurrency: whole(first(concurrency, setting('pull.concurrency')), DEFAULT_CONFIG.pull.concurrency, 1, MOST_AT_ONCE),
      lastDays,
    },
    files: {
      maxFileMb: amount(first(flag('maxFileMb', '--max-file-mb'), setting('files.maxFileMb')), DEFAULT_CONFIG.files.maxFileMb),
      maxTotalMb: amount(first(flag('maxTotalMb', '--max-total-mb'), setting('files.maxTotalMb')), null),
      match,
      concurrency: whole(concurrency, FILES_AT_ONCE, 1, MOST_AT_ONCE),
    },
    schema: {
      dormantDays: whole(first(flag('dormantDays', '--dormant-days'), setting('schema.dormantDays')), DEFAULT_CONFIG.schema.dormantDays, 1, Infinity),
      usersTable: usersTable?.value ?? DEFAULT_CONFIG.schema.usersTable,
    },
    supabase: {
      url: address(first(flag('supabaseUrl', '--supabase-url'), variable(ENV.supabaseUrl), setting('supabase.url')), null),
      key: (variable(ENV.supabaseKey) ?? variable(ENV.supabaseKeyOlderName))?.value ?? null,
      bucket: text(first(flag('bucket', '--bucket'), setting('supabase.bucket')), DEFAULT_CONFIG.supabase.bucket),
    },
  };
}

/** How each setting is called when it is missing. */
const SETTING_IN_WORDS = {
  project: 'the folder, or the .zip, of the code you exported from Base44',
  'door.url': "the address of your app's export function",
  'door.key': "the key of your app's export function",
  'api.token': 'a Base44 access token',
  'api.appId': 'the id of your Base44 app',
  'supabase.url': 'the address of your Supabase project',
  'supabase.key': 'the secret key of your Supabase project',
};

/**
 * The value of a setting that a command cannot work without.
 *
 * @param {object} config what `loadConfig` returned
 * @param {string} setting where the value is in it: `door.url`, `supabase.key`…
 * @param {string} howToSet one sentence on how to provide it; shown under the message
 * @returns {string}
 */
export function requireSetting(config, setting, howToSet) {
  const value = setting.split('.').reduce((at, key) => (isObject(at) ? at[key] : undefined), config);
  if (!isBlank(value)) return value;
  throw new UsageError(`base44-exit needs ${SETTING_IN_WORDS[setting] ?? setting}.`, { hint: howToSet });
}

/** The NAME=value lines of a .env text, in order. */
function parseDotEnv(text) {
  const found = [];
  for (const raw of text.split('\n')) {
    const line = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(raw.replace(/\r$/, ''));
    if (!line) continue;
    const rest = line[2].trim();
    const quoted = /^(["'])((?:\\.|(?!\1)[^\\])*)\1/.exec(rest);
    let value;
    if (quoted && quoted[1] === '"') {
      value = quoted[2].replace(/\\(.)/g, (_whole, ch) => (ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch));
    } else if (quoted) {
      value = quoted[2];
    } else {
      // Outside quotes, a # after a space starts a comment.
      value = rest.replace(/\s+#.*$/, '').replace(/^#.*$/, '');
    }
    found.push([line[1], value]);
  }
  return found;
}

/**
 * The environment with the settings of a .env file added. A variable that is already set is never
 * replaced; one that is set but empty is. The environment that was passed in is left as it is, and a
 * file that is not there changes nothing.
 *
 * @param {string} file
 * @param {Record<string, string|undefined>} [env]
 * @returns {Record<string, string|undefined>}
 */
export function loadDotEnv(file, env = {}) {
  const merged = { ...env };
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    // No file, or a folder by that name (Python projects keep one called .env): nothing to read.
    if (err?.code === 'ENOENT' || err?.code === 'EISDIR' || err?.code === 'ENOTDIR') return merged;
    throw new Failure(`${file} could not be read: ${err.message}`);
  }
  for (const [name, value] of parseDotEnv(text)) {
    if (isBlank(env[name])) merged[name] = value;
  }
  return merged;
}

/**
 * Put NAME=value into a .env file: on its empty `NAME=` line when it has one (a copy of .env.example
 * does), otherwise on a new last line. The file is made if it is missing, and afterwards only its
 * owner can read it.
 *
 * @param {string} file
 * @param {string} name
 * @param {string} value
 */
export async function saveToDotEnv(file, name, value) {
  let before = '';
  try {
    before = await readFile(file, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const emptyLine = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=[ \\t]*(?:""|'')?[ \\t]*(\\r?)$`, 'm');
  const line = `${name}=${value}`;
  const after = emptyLine.test(before)
    ? before.replace(emptyLine, (_whole, lineEnd) => `${line}${lineEnd}`)
    : `${before}${before === '' || before.endsWith('\n') ? '' : '\n'}${line}\n`;
  // The text goes to a new file that replaces the old one, so the mode holds for a .env that was there too.
  await writeFileAtomic(file, after, { mode: 0o600 });
}
