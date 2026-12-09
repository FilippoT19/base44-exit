import { cp, mkdir, mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SAMPLE_APP_DIR, startMockBase44 } from '../../examples/mock-base44/server.mjs';
import { parseCommandLine } from '../core/args.mjs';
import { ENV, loadDotEnv } from '../core/config.mjs';
import { UsageError } from '../core/errors.mjs';
import { addToGitignore } from '../core/gitignore.mjs';
import { COMMANDS } from './commands.mjs';

const number = (n) => n.toLocaleString('en-US');
const APP = 'sample-app';
const EXPORT = 'base44-export';

/** What a step did, in a few words, from the result its command returned. */
const SUMMARY = {
  scan: (result) => `${result.summary.entities} entities, ${result.summary.functions} backend functions and ${result.summary.pages} pages found`,
  door: (result) => `a read-only function for ${result.entities.length} entities, added to the stand-in`,
  pull: (result) => `${number(result.run.records)} records in ${result.run.entities} entities`,
  files: (result) => `${number(result.ok)} of ${number(result.found)} files`,
  schema: (result) => `${result.files.filter((name) => name.endsWith('.sql')).length} SQL files for ${result.tables} tables`,
  verify: (result) => result.verdict,
};

/**
 * `base44-exit demo`: the whole journey on a made-up app. The sample app is copied into a folder, a
 * stand-in for Base44 is started on this computer, and the real commands run against it one after
 * the other. Nothing is asked of any other computer, and no setting of the person's own is read.
 *
 * @returns {Promise<{dir: string, steps: Array<{name: string, ok: boolean, summary: string}>}>}
 */
export async function run(ctx) {
  const { ui } = ctx;
  const typed = ctx.args.flags.out;
  let dir;
  if (typed === undefined) {
    dir = await mkdtemp(path.join(tmpdir(), 'base44-exit-demo-'));
  } else {
    dir = path.resolve(ctx.cwd, typed);
    await mkdir(dir, { recursive: true });
    if ((await readdir(dir)).length > 0) {
      throw new UsageError(`${typed} is not empty.`, { hint: 'Pass a new or an empty folder with --out, or leave --out away.' });
    }
  }
  await cp(SAMPLE_APP_DIR, path.join(dir, APP), { recursive: true });
  // What `init` does in a real project: the copied data and the key stay out of git.
  await addToGitignore(dir, ['.env', `${EXPORT}/`]);

  const mock = await startMockBase44({ now: ctx.now() });
  /** Addresses on Base44 lead to the stand-in; any other address is refused. */
  const local = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const stand = mock.hostMap[url.origin];
    const target = stand === undefined ? url.href : `${stand}${url.pathname}${url.search}`;
    if (!target.startsWith(`${mock.url}/`)) throw new Error(`The demo asks nothing of other computers, and a request was about to go to ${url.host}.`);
    return ctx.fetch(target, init);
  };

  const envFile = path.join(dir, '.env');
  const steps = [];
  /** Run one command the way a person would in this folder, and note what it did. */
  async function step(argv) {
    const { command, positionals, flags } = parseCommandLine(argv, COMMANDS);
    ui.line();
    ui.line(ui.paint.bold(`$ base44-exit ${argv.join(' ')}`));
    const { run: runCommand } = await COMMANDS[command].load();
    try {
      const result = await runCommand({
        args: { positionals, flags },
        ui,
        // Only the door of the stand-in and what the commands save in this folder: nothing of the person's own.
        env: loadDotEnv(envFile, { [ENV.doorUrl]: mock.doorUrl }),
        envFile,
        cwd: dir,
        fetch: local,
        now: ctx.now,
      });
      steps.push({ name: command, ok: true, summary: SUMMARY[command](result) });
      return result;
    } catch (err) {
      steps.push({ name: command, ok: false, summary: err?.message ?? String(err) });
      err.result = { dir, steps };
      throw err;
    }
  }

  try {
    ui.info(`A made-up bike rental app, and a stand-in for Base44 on this computer. Everything happens in ${dir}`);
    await step(['scan', APP]);

    const door = await step(['door', APP]);
    mock.setDoor(await readFile(path.resolve(dir, door.file), 'utf8'), loadDotEnv(envFile)[ENV.doorKey]);
    ui.line();
    ui.info('Demo only: the function was added to the stand-in, which is what the three steps above do on Base44.');

    await step(['pull', '--project', APP]);
    await step(['files']);
    await step(['schema']);
    await step(['verify']);
    ui.info('The demo has no database, so verify stops at "partly verified". With your Supabase project, push loads it and verify counts it too.');
  } finally {
    await mock.close();
  }

  ui.line();
  ui.ok(`The demo ran all ${steps.length} steps. What it made is in ${dir}`);
  ui.kv([
    ['base44-exit-report/report.html', 'what the app still depends on Base44 for'],
    [`${EXPORT}/data/`, 'every record, one file per entity'],
    [`${EXPORT}/files/`, 'every file the records point to'],
    [`${EXPORT}/sql/`, 'the tables, the loaders and the access rules, to read and run'],
    [`${EXPORT}/report/`, 'what is used and what is not, and the counts'],
  ]);
  ui.info('With your own app, start with: base44-exit scan <the folder of your exported code>');
  return { dir, steps };
}
