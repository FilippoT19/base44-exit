import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { ENV, loadConfig, saveToDotEnv } from '../core/config.mjs';
import { Failure, UsageError } from '../core/errors.mjs';
import { writeFileAtomic } from '../core/fsx.mjs';
import { addToGitignore, gitignoreEntry } from '../core/gitignore.mjs';
import { safe, wrap } from '../core/ui.mjs';
import { runScan } from '../scan/analyze.mjs';
import { functionFileFor } from '../scan/functions.mjs';
import { openProject } from '../scan/project.mjs';
import { DOOR_SECRET, SHORTEST_DOOR_KEY, renderDoor } from '../sources/doorfile.mjs';
import { VERSION } from '../version.mjs';

/** A path the way it is typed from the working folder; a path outside it stays whole. */
function shownFrom(cwd, file) {
  const rel = path.relative(cwd, file);
  return rel === '' || rel.startsWith('..') || path.isAbsolute(rel) ? file : rel.split(path.sep).join('/');
}

/** `Order, Customer,Order` → `['Order', 'Customer']` */
function namesFrom(text) {
  const names = [...new Set(String(text).split(',').map((name) => name.trim()).filter(Boolean))];
  if (names.length === 0) {
    throw new UsageError('--entities needs at least one entity name.', { hint: 'For example: --entities Customer,Order' });
  }
  return names;
}

/** What is left to do once the file is written. The same three sentences are printed and returned. */
function stepsFor({ file, name, keyIs }) {
  const add = file === null
    ? `Add the function to your Base44 app as a backend function called ${name}: save it as base44/functions/${name}/entry.ts`
      + ' in a project that syncs with GitHub or that you deploy with the Base44 CLI, or create the function in the Base44 editor'
      + ' and paste it in.'
    : `Add ${file} to your Base44 app as a backend function called ${name}: commit and push it if the app syncs with GitHub,`
      + " or deploy it with the Base44 CLI, or create the function in the Base44 editor and paste the file's content into it.";
  return [
    add,
    `In your Base44 app, add a secret named ${DOOR_SECRET}. Its value is ${keyIs}.`,
    `Publish the app. The door then answers at https://<your-app-address>/functions/${name}, where <your-app-address> is the`
      + ` address your published app opens at. Give that address to base44-exit as ${ENV.doorUrl} (in .env) or with --door-url.`,
  ];
}

/**
 * `base44-exit door [project]`: write the read-only export function for the user's Base44 app, make
 * its key, and say what is left to do. It touches nothing on Base44.
 *
 * @returns {Promise<{file: string|null, entities: string[], key_written_to: string|null, steps: string[], key?: string, source?: string}>}
 */
export async function run(ctx) {
  const { positionals, flags } = ctx.args;
  const { ui, cwd } = ctx;

  if (positionals.length > 1) {
    throw new UsageError('door writes the function for one project at a time.', {
      hint: `It was given ${positionals.length} paths. A path with spaces in it needs quotes around it.`,
    });
  }
  if (flags.print && flags.out !== undefined) {
    throw new UsageError('--print and --out do not go together: one prints the function, the other writes it to a file.');
  }
  if (flags.out !== undefined && flags.out.trim() === '') throw new UsageError('--out was given no value.');

  const config = loadConfig({ cwd, env: ctx.env, flags });
  const name = config.door.function;
  const listed = flags.entities === undefined ? null : namesFrom(flags.entities);
  const projectPath = positionals[0] ?? config.project;
  if (listed === null && !projectPath) {
    throw new UsageError('door needs your exported project, or the names of your entities.', {
      hint: 'For example: base44-exit door ./my-app    or: base44-exit door --entities Customer,Order',
    });
  }

  let project = null;
  let scan = null;
  if (projectPath) {
    project = await openProject(path.resolve(cwd, projectPath));
    scan = runScan(project, { now: ctx.now(), cwd });
  }
  const found = scan ? scan.entities.map((entity) => entity.name) : [];
  const entities = [...(listed ?? found)];
  // The users are records too, and every app has them.
  if (!entities.includes('User')) entities.push('User');

  // Two things a person should hear about the list, whatever is done with the function.
  const guessed = scan !== null && scan.summary.entity_source === 'code';
  const unknown = listed !== null && scan !== null && !guessed ? listed.filter((entity) => !found.includes(entity)) : [];
  const warnAboutTheList = () => {
    if (guessed && listed === null) {
      ui.warn('The export has no entity files, so the list was taken from the names the code uses.');
      ui.hint('An entity that no code mentions is missing from it. Check the list, or give all of them with --entities A,B,C.');
    }
    if (unknown.length > 0) {
      ui.warn(`The project has no entity called ${unknown.map(safe).join(' or ')}. The door lists ${unknown.length === 1 ? 'it' : 'them'} anyway.`);
      ui.hint('Check the spelling: capital letters count. Reading an entity that does not exist fails.');
    }
  };

  const source = renderDoor({ entities, redact: !flags.noRedact, functionName: name, version: VERSION });

  if (flags.print) {
    warnAboutTheList();
    ui.write(source);
    const keyIs = `a key of your own, ${SHORTEST_DOOR_KEY} characters or longer; base44-exit needs the same key as ${ENV.doorKey}`;
    return { file: null, entities, key_written_to: null, steps: stepsFor({ file: null, name, keyIs }), source };
  }

  if (config.door.key !== null && config.door.key.length < SHORTEST_DOOR_KEY) {
    throw new Failure(`${ENV.doorKey} is set, but it is shorter than ${SHORTEST_DOOR_KEY} characters, and the door refuses a key that short.`, {
      hint: 'Delete it (from .env, or from your environment) and run this again: a new key is made for you.',
    });
  }

  // Inside the project, next to its other functions. A .zip cannot be written into, so then it is the working folder.
  const fileAbs = flags.out !== undefined
    ? path.resolve(cwd, flags.out)
    : path.join(project?.kind === 'dir' ? project.root : cwd, ...functionFileFor(name, scan?.functions ?? []).split('/'));
  const file = shownFrom(cwd, fileAbs);

  let existing = null;
  try {
    existing = await readFile(fileAbs, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw new Failure(`${file} could not be read: ${err.message}`, { cause: err });
  }
  if (existing !== null && existing !== source && !flags.force) {
    throw new Failure(`${file} is already there, and it is not the file this command would write.`, {
      hint: 'Add --force to replace it, or --out <file> to write the function somewhere else.',
    });
  }
  if (existing !== source) {
    try {
      await writeFileAtomic(fileAbs, source);
    } catch (err) {
      throw new Failure(`${file} could not be written: ${err.message}`, { hint: 'Pass another place with --out, or --print to print the function.', cause: err });
    }
  }

  // The key: one that is already set is kept, because the app's secret may already hold it.
  const envFile = ctx.envFile ?? path.join(cwd, '.env');
  let key = null;
  let savedTo = null;
  let ignored = 'unchanged';
  let keyIs;
  if (config.door.key !== null) {
    keyIs = `the ${ENV.doorKey} you already have`;
  } else {
    key = randomBytes(32).toString('base64url');
    if (flags.noEnv) {
      keyIs = `the key shown here, which is saved nowhere; base44-exit needs the same key as ${ENV.doorKey}`;
    } else {
      savedTo = shownFrom(cwd, envFile);
      try {
        await saveToDotEnv(envFile, ENV.doorKey, key);
      } catch (err) {
        throw new Failure(`The door's key could not be saved in ${savedTo}: ${err.message}`, {
          hint: 'Run it again with --no-env to have the key printed instead, or with --env-file <file> to save it elsewhere.',
          cause: err,
        });
      }
      const entry = gitignoreEntry(cwd, envFile);
      if (entry !== null) ignored = await addToGitignore(cwd, [entry]);
      keyIs = `what follows ${ENV.doorKey}= in ${savedTo}`;
    }
  }
  const steps = stepsFor({ file, name, keyIs });

  // What the person reads.
  if (existing === source) ui.info(`${file} is already the file this command writes`);
  else ui.ok(`Wrote ${file}`);
  const count = `${entities.length} ${entities.length === 1 ? 'entity' : 'entities'}`;
  ui.text(`It reads ${count} and writes nothing: ${entities.map(safe).join(', ')}`, { indent: 2 });
  ui.text(
    flags.noRedact
      ? 'Fields that look like secrets are sent as they are (--no-redact).'
      : 'Values of fields that look like secrets (password, token, api key…) are sent as "[redacted]".',
    { indent: 2, style: ui.paint.dim },
  );

  if (savedTo !== null) {
    ui.ok(`Saved the door's key in ${savedTo} as ${ENV.doorKey}`);
    if (ignored !== 'unchanged') ui.text(`${savedTo} was added to .gitignore, so the key stays out of git.`, { indent: 2, style: ui.paint.dim });
  } else if (key !== null) {
    ui.info("The door's key, made just now and saved nowhere:");
    ui.line(`  ${key}`);
  } else {
    ui.info(`${ENV.doorKey} is already set, so it was kept`);
  }

  warnAboutTheList();

  ui.heading('Three steps switch the door on');
  steps.forEach((step, index) => {
    wrap(step, ui.columns - 5).forEach((line, at) => ui.line(at === 0 ? `  ${index + 1}. ${line}` : `     ${line}`));
  });
  ui.heading('Then');
  ui.line(`  ${ui.paint.bold('base44-exit pull')}`);
  ui.text('copies every record and user into the export folder, through the door', { indent: 2, style: ui.paint.dim });

  const result = { file, entities, key_written_to: savedTo, steps };
  if (key !== null && savedTo === null) result.key = key;
  return result;
}
