import path from 'node:path';

import { ENV, loadConfig } from '../core/config.mjs';
import { Failure } from '../core/errors.mjs';
import { openExport } from '../core/exportdir.mjs';
import { writeFileAtomic } from '../core/fsx.mjs';
import { safe } from '../core/ui.mjs';
import { createApiClient } from '../sources/appsapi.mjs';
import { createDoorClient } from '../sources/door.mjs';
import { createSupabase } from '../targets/supabase.mjs';
import { runVerify } from '../targets/verify.mjs';
import { VERSION } from '../version.mjs';

const number = (n) => n.toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
const inWords = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const NOT_CHECKED = 'not checked';
/** How many entities a failure names before it says how many more there are. */
const NAMED = 10;

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return 'the address given';
  }
};

/** The report, as Markdown. It holds counts and host names, and no key. */
function renderReport({ rows, verdict, sentence, sides, base44Head, now }) {
  const cell = (value) => (value === null ? NOT_CHECKED : number(value));
  const when = `${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  return [
    '# Verification',
    '',
    `Checked on ${when} by base44-exit ${VERSION}.`,
    '',
    `Result: **${verdict}**`,
    '',
    sentence,
    '',
    ...sides.map(([name, how]) => `- ${name}: ${how}`),
    '',
    `| Entity | ${base44Head} | Folder | Landing zone | Table | |`,
    '|---|---:|---:|---:|---:|---|',
    ...rows.map((row) => `| ${safe(row.entity)} | ${cell(row.base44)} | ${number(row.folder)} | ${cell(row.landing)} | ${cell(row.table)} | ${[row.ok ? '✓' : '✗', row.note].filter(Boolean).join(' ')} |`),
    '',
    'Equal counts show that no record is missing and none is there twice. They do not show that every',
    'value arrived as it was: for that, open a few records on both sides and compare them.',
    '',
  ].join('\n');
}

/**
 * `base44-exit verify`: count every entity on Base44, in the export folder, in the landing zone and
 * in its table, and fail when two sides differ.
 *
 * @returns {Promise<object>} the export folder, the verdict, what was checked, the counts and the report file
 */
export async function run(ctx) {
  const { flags } = ctx.args;
  const { ui } = ctx;
  const config = loadConfig({ cwd: ctx.cwd, env: ctx.env, flags });
  const exp = await openExport(path.resolve(ctx.cwd, config.exportDir), { cwd: ctx.cwd, now: ctx.now });
  const offline = flags.offline === true;

  // Each side is asked when it was given everything it needs, and left out otherwise.
  const viaApi = config.door.url === null || (flags.appId !== undefined && flags.doorUrl === undefined);
  let source;
  let base44Is = NOT_CHECKED;
  if (!viaApi && config.door.key !== null) {
    source = createDoorClient({ url: config.door.url, key: config.door.key, fetch: ctx.fetch });
    base44Is = `counted now through the door at ${hostOf(config.door.url)}`;
  } else if (viaApi && config.api.appId !== null && config.api.token !== null) {
    source = createApiClient({ baseUrl: config.api.url, token: config.api.token, appId: config.api.appId, fetch: ctx.fetch });
    base44Is = 'counted now through the Apps API, as visible to this token: its read rules may hide records';
  }
  const supabase = config.supabase.url !== null && config.supabase.key !== null
    ? createSupabase({ url: config.supabase.url, key: config.supabase.key, fetch: ctx.fetch })
    : undefined;

  let line = null;
  const onEvent = (event) => {
    if (source === undefined || offline) return;
    line ??= ui.progress('Counting on Base44');
    line.update(`${number(event.done)} of ${number(event.todo)}`);
  };
  let found;
  try {
    found = await runVerify({ exp, source, supabase, offline, onEvent });
  } catch (err) {
    line?.fail('');
    throw err;
  }
  const { rows, verdict, checked } = found;
  line?.done(plural(rows.length, 'entity', 'entities'));

  const base44Head = source?.kind === 'api' ? 'Base44 (as visible to this token)' : 'Base44';
  const cell = (value) => (value === null ? NOT_CHECKED : number(value));
  ui.line();
  // The column of notes is there only when a row has something to say.
  const noted = rows.some((row) => row.note !== null);
  ui.table(
    rows.map((row) => [row.ok ? ui.paint.green('✓') : ui.paint.red('✗'), safe(row.entity), cell(row.base44), number(row.folder), cell(row.landing), cell(row.table), ...(noted ? [row.note ?? ''] : [])]),
    { head: ['', 'Entity', base44Head, 'Folder', 'Landing zone', 'Table', ...(noted ? ['Note'] : [])], align: ['left', 'left', 'right', 'right', 'right', 'right', 'left'] },
  );
  ui.line();

  // ---- what it adds up to, in one sentence
  const held = `${plural(rows.reduce((sum, row) => sum + row.folder, 0), 'record')} in ${plural(rows.length, 'entity', 'entities')}`;
  const same = [checked.base44 && 'on Base44', 'in the folder', checked.landing && 'in the landing zone', checked.table && 'in the tables'].filter(Boolean);
  const missing = [!checked.base44 && 'Base44', !checked.landing && 'Supabase'].filter(Boolean);
  const differing = rows.filter((row) => !row.ok).map((row) => safe(row.entity));
  let sentence;
  let advice = null;
  if (verdict === 'differences') {
    const named = differing.length > NAMED ? `${differing.slice(0, NAMED).join(', ')} and ${number(differing.length - NAMED)} more` : differing.join(', ');
    sentence = `${number(differing.length)} of ${plural(rows.length, 'entity', 'entities')} ${differing.length === 1 ? 'differs' : 'differ'}: ${named}.`;
  } else if (verdict === 'verified') {
    sentence = `${held} are the same ${inWords(same)}`;
  } else {
    const agreed = same.length === 1 ? `the folder holds the ${held} that the pull recorded` : `${held} are the same ${inWords(same)}`;
    sentence = `${agreed}. ${inWords(missing)} ${missing.length === 1 ? 'was' : 'were'} not checked${offline ? ' (--offline)' : ''}.`;
    const how = [];
    if (offline) how.push('Run it without --offline to ask them.');
    else {
      if (!checked.base44 && source === undefined) how.push(`To check Base44, set ${ENV.doorUrl} and ${ENV.doorKey} in .env (or ${ENV.appId} and ${ENV.token}).`);
      else if (!checked.base44) how.push('Base44 gave no count for at least one entity: write the door again with "base44-exit door" and add it to your app.');
      if (!checked.landing) how.push(`To check Supabase, set ${ENV.supabaseUrl} and ${ENV.supabaseKey} in .env.`);
    }
    advice = how.join(' ');
  }

  const report = path.join(exp.dir, 'report', 'verify.md');
  await writeFileAtomic(report, renderReport({
    rows,
    verdict,
    sentence: verdict === 'verified' ? `${sentence}.` : `${sentence[0].toUpperCase()}${sentence.slice(1)}`,
    base44Head,
    now: ctx.now(),
    sides: [
      ['Base44', checked.base44 ? base44Is : NOT_CHECKED],
      ['Export folder', safe(exp.shown)],
      ['Supabase', checked.landing ? `the project at ${hostOf(config.supabase.url)}` : NOT_CHECKED],
    ],
  }));
  const result = { export: exp.dir, verdict, checked, rows, report };
  const wrote = `Wrote ${exp.shown}/report/verify.md`;

  if (verdict === 'differences') {
    ui.ok(wrote);
    const err = new Failure(sentence, {
      hint: `The counts are in ${exp.shown}/report/verify.md. If Base44 changed since the last pull, run "base44-exit pull" and "base44-exit push" again, then verify.`,
    });
    err.result = result;
    throw err;
  }
  if (verdict === 'verified') {
    ui.ok(`Verified: ${sentence}`);
  } else {
    ui.warn(`Partly verified: ${sentence}`);
    ui.hint(advice);
  }
  ui.ok(wrote);
  if (verdict !== 'verified' && flags.strict === true) {
    const err = new Failure('Not every side was checked (--strict).', { hint: advice });
    err.result = result;
    throw err;
  }
  return result;
}
