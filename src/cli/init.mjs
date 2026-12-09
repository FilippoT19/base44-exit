import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { CONFIG_FILE, DEFAULT_CONFIG, ENV, checkAddress } from '../core/config.mjs';
import { Failure, UsageError } from '../core/errors.mjs';
import { writeFileAtomic } from '../core/fsx.mjs';
import { addToGitignore, gitignoreEntry } from '../core/gitignore.mjs';
import { parseJsonc } from '../core/jsonc.mjs';

const ENV_EXAMPLE = '.env.example';

/** .env.example, part by part: a heading, then each name with a word on what it is. */
const ENV_PARTS = [
  {
    heading: 'Reading your data out of Base44 through the door (see: base44-exit door)',
    settings: [
      [ENV.doorUrl, ['The address of the export function, once your app is published:', 'https://<your-app-address>/functions/exportEntities']],
      [ENV.doorKey, ['The key the door asks for. "base44-exit door" makes one and writes it into .env for you.']],
    ],
  },
  {
    heading: 'Without a door: reading through the Base44 API (rows hidden by read rules are missed)',
    settings: [
      [ENV.token, ['A Base44 personal access token. A read-only one is enough.']],
      [ENV.appId, ['The id of your Base44 app.']],
      [ENV.apiUrl, ['Leave empty. It only serves to point the tool at another server while testing.']],
    ],
  },
  {
    heading: 'Loading the data into Supabase',
    settings: [
      [ENV.supabaseUrl, ['The address of your Supabase project: https://<project-ref>.supabase.co']],
      [
        ENV.supabaseKey,
        [
          "The project's secret key (older projects call it the service_role key). It can read and",
          'write everything, so it belongs here only: never in a browser, never in git.',
          `${ENV.supabaseKeyOlderName} is read as well.`,
        ],
      ],
    ],
  },
];

const settingLines = ([name, about]) => [...about.map((line) => `# ${line}`), `${name}=`];

function envExample() {
  const lines = [
    '# Settings for base44-exit. Copy this file to .env and fill in the lines you need.',
    '# base44-exit reads .env from the folder you run it in. Keep .env out of git: it holds keys.',
  ];
  for (const part of ENV_PARTS) lines.push('', `# --- ${part.heading} ---`, ...part.settings.flatMap(settingLines));
  return `${lines.join('\n')}\n`;
}

/** The names a text of .env.example does not mention yet, each with its comment. */
function missingFrom(text) {
  const mentioned = (name) => new RegExp(`^[ \\t]*#?[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=`, 'm').test(text);
  return ENV_PARTS.flatMap((part) => part.settings).filter(([name]) => !mentioned(name));
}

async function readText(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

const shownFrom = (cwd, file) => {
  const rel = path.relative(cwd, file);
  return rel.startsWith('..') || path.isAbsolute(rel) ? file : rel.split(path.sep).join('/');
};

/**
 * `base44-exit init`: write the config file, .env.example and the .gitignore lines in this folder.
 * Nothing that is already there is replaced, unless --force says so for the config file.
 *
 * @returns {Promise<{created: string[], updated: string[], unchanged: string[]}>} the files, by what happened to them
 */
export async function run(ctx) {
  const { positionals, flags } = ctx.args;
  const { ui, cwd } = ctx;

  if (positionals.length > 0) {
    throw new UsageError('init takes no path: it works in the folder you run it in.', {
      hint: 'To name your exported project, use --project: base44-exit init --project ./my-app',
    });
  }
  for (const [name, label] of [['project', '--project'], ['config', '--config']]) {
    if (flags[name] !== undefined && flags[name].trim() === '') throw new UsageError(`${label} was given no value.`);
  }

  // What was asked for, by the option that asked for it and by where it goes in the config file.
  const asked = [];
  if (flags.project !== undefined) asked.push({ label: '--project', at: ['project'], value: flags.project.trim() });
  if (flags.doorUrl !== undefined) asked.push({ label: '--door-url', at: ['door', 'url'], value: checkAddress(flags.doorUrl.trim(), '--door-url') });
  if (flags.supabaseUrl !== undefined) {
    asked.push({ label: '--supabase-url', at: ['supabase', 'url'], value: checkAddress(flags.supabaseUrl.trim(), '--supabase-url') });
  }

  const wanted = structuredClone(DEFAULT_CONFIG);
  for (const { at, value } of asked) at.slice(0, -1).reduce((group, key) => group[key], wanted)[at.at(-1)] = value;
  const wantedText = `${JSON.stringify(wanted, null, 2)}\n`;

  const configAbs = path.resolve(cwd, flags.config ?? CONFIG_FILE);
  const configFile = shownFrom(cwd, configAbs);
  const configText = await readText(configAbs);

  // The settings in force once this is done: the ones written now, or the ones of the file that stays.
  let settings = wanted;
  let configStatus = 'created';
  if (configText !== null && !flags.force) {
    configStatus = 'unchanged';
    let existing = null;
    try {
      existing = parseJsonc(configText, { file: configFile });
    } catch {
      // judged below: a file that cannot be read cannot be compared with what was asked for
    }
    const valueAt = (at) => at.reduce((group, key) => (group !== null && typeof group === 'object' ? group[key] : undefined), existing);
    const refused = asked.filter(({ at, value }) => valueAt(at) !== value).map(({ label }) => label);
    if (refused.length > 0) {
      const what = existing === null ? 'cannot be read as JSON' : `says something else for ${refused.join(' and ')}`;
      throw new Failure(`${configFile} is already there and ${what}, so ${refused.join(' and ')} could not be written into it.`, {
        hint: 'Change the file by hand, or add --force to replace it with a new one (its other settings go back to their defaults).',
      });
    }
    settings = existing !== null && typeof existing === 'object' ? existing : wanted;
  } else if (configText !== null) {
    configStatus = configText === wantedText ? 'unchanged' : 'updated';
  }
  if (configStatus !== 'unchanged') await writeFileAtomic(configAbs, wantedText);

  // .env.example: never replaced, because the app may have one of its own. The missing names are added.
  const exampleAbs = path.join(cwd, ENV_EXAMPLE);
  const exampleText = await readText(exampleAbs);
  let exampleStatus = 'unchanged';
  if (exampleText === null) {
    exampleStatus = 'created';
    await writeFileAtomic(exampleAbs, envExample());
  } else {
    const missing = missingFrom(exampleText);
    if (missing.length > 0) {
      exampleStatus = 'updated';
      const gap = exampleText === '' || exampleText.endsWith('\n') ? '' : '\n';
      const added = ['', '# --- Settings for base44-exit ---', ...missing.flatMap(settingLines)];
      await writeFileAtomic(exampleAbs, `${exampleText}${gap}${added.join('\n')}\n`);
    }
  }

  // .gitignore: the keys and the copy of the data, which holds personal data, stay out of git.
  const exportDir = typeof settings.exportDir === 'string' && settings.exportDir.trim() !== '' ? settings.exportDir : DEFAULT_CONFIG.exportDir;
  const ignore = ['.env', gitignoreEntry(cwd, exportDir, { folder: true })].filter((entry) => entry !== null);
  const ignoreStatus = await addToGitignore(cwd, ignore);

  const files = [
    [configFile, configStatus, 'the settings, with no secret in it'],
    [ENV_EXAMPLE, exampleStatus, 'the names of the keys to put in .env, with no values'],
    ['.gitignore', ignoreStatus, `keeps ${ignore.join(' and ')} out of git`],
  ];
  const result = { created: [], updated: [], unchanged: [] };
  for (const [file, status] of files) result[status].push(file);

  // What the person reads.
  const size = Math.max(...files.map(([file]) => file.length));
  for (const [file, status, about] of files) {
    const line = `${file.padEnd(size)}  ${status === 'unchanged' ? 'already there, left as it is' : `${status}: ${about}`}`;
    if (status === 'unchanged') ui.info(line);
    else ui.ok(line);
  }
  if (flags.project !== undefined && !existsSync(path.resolve(cwd, flags.project.trim()))) {
    ui.warn(`There is nothing at ${flags.project.trim()} yet.`);
    ui.hint(`${configFile} names it anyway. Put your exported project there, or change "project" in the file.`);
  }
  ui.heading('Next');
  ui.line(`  ${ui.paint.bold(typeof settings.project === 'string' && settings.project.trim() !== '' ? 'base44-exit door' : 'base44-exit door ./my-app')}`);
  ui.text('writes the read-only export function for your Base44 app, and puts its key in .env', { indent: 2, style: ui.paint.dim });

  return result;
}
