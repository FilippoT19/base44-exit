import path from 'node:path';

import { loadConfig } from '../core/config.mjs';
import { Failure } from '../core/errors.mjs';
import { openExport } from '../core/exportdir.mjs';
import { readJsonl } from '../core/fsx.mjs';
import { safe } from '../core/ui.mjs';
import { formatSize, runFiles } from '../sources/filecopy.mjs';

const number = (n) => n.toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
/** How many addresses a warning lists before it points to the list in the folder. */
const SHOWN = 10;
const GROUPS = [['base44-file', 'Files on Base44'], ['base44-other', 'Other Base44 addresses'], ['external', 'Outside hosts']];

/**
 * `base44-exit files`: download every file the copied records point to on Base44 into the export
 * folder. Files that are there already are not downloaded again.
 *
 * @returns {Promise<object>} the export folder and what `runFiles` found and did
 */
export async function run(ctx) {
  const { flags } = ctx.args;
  const { ui } = ctx;
  const config = loadConfig({ cwd: ctx.cwd, env: ctx.env, flags });
  const exp = await openExport(path.resolve(ctx.cwd, config.exportDir), { cwd: ctx.cwd, now: ctx.now });
  const into = `${config.exportDir}/files`;

  let line = null;
  const onEvent = (event) => {
    if (event.type === 'found' && event.todo > 0) line = ui.progress('Downloading');
    else if (event.type === 'file') line.update(`${number(event.done)} of ${number(event.todo)}`);
  };
  const copied = await runFiles({
    exp,
    maxFileMb: config.files.maxFileMb,
    maxTotalMb: config.files.maxTotalMb,
    match: config.files.match,
    retryErrors: flags.retryErrors === true,
    concurrency: config.files.concurrency,
    fetch: ctx.fetch,
    now: ctx.now,
    onEvent,
  });
  line?.done(plural(copied.downloaded, 'file'));
  const result = { export: exp.dir, ...copied };

  // Where the addresses in the records lead, host by host.
  const rows = [];
  for (const [kind, label] of GROUPS) {
    const hosts = copied.census.filter((row) => row.kind === kind);
    hosts.slice(0, SHOWN).forEach((row, i) => rows.push([i === 0 ? label : '', row.host, number(row.count)]));
    if (hosts.length > SHOWN) rows.push(['', `and ${plural(hosts.length - SHOWN, 'more host')}`, '']);
  }
  ui.line();
  if (rows.length === 0) ui.info('The records hold no web address.');
  else ui.table(rows, { align: ['left', 'left', 'right'] });
  ui.line();

  const there = `${number(copied.ok)} of ${plural(copied.found, 'file')}`;
  if (copied.found === 0) ui.ok('The records point to no file on Base44.');
  else if (copied.downloaded === 0) ui.ok(`Nothing new to copy: ${there} are in ${into}`);
  else ui.ok(`Copied ${there} into ${into} (${formatSize(copied.bytes)})`);

  // What needs a look.
  const failed = [];
  const skipped = [];
  if (copied.error + copied.skipped > 0) {
    for await (const { value: entry } of readJsonl(path.join(exp.dir, 'files.jsonl'))) {
      if (entry.refs > 0 && entry.status === 'error') failed.push(entry);
      else if (entry.refs > 0 && entry.status === 'skipped') skipped.push(entry);
    }
  }
  const listing = (entries, lineOf) => {
    const lines = entries.slice(0, SHOWN).flatMap(lineOf).map((text) => `\n    ${safe(text)}`);
    if (entries.length > SHOWN) lines.push(`\n    and ${number(entries.length - SHOWN)} more, listed in ${config.exportDir}/files.jsonl`);
    return lines.join('');
  };
  const withReason = (entry) => [entry.source_url, `  ${entry.error}`];
  if (failed.length > 0) {
    ui.warn(`${plural(failed.length, 'file')} could not be copied:${listing(failed, withReason)}`);
    ui.hint('Run "base44-exit files --retry-errors" to try them again.');
  }
  if (skipped.length > 0) {
    ui.warn(`${plural(skipped.length, 'file was', 'files were')} skipped:${listing(skipped, withReason)}`);
    ui.hint('Raise the limit with --max-file-mb to copy them.');
  }
  if (copied.unrecognised.length > 0) {
    const count = copied.unrecognised.length;
    ui.warn(`${plural(count, 'address', 'addresses')} on a Base44 host ${count === 1 ? 'is' : 'are'} not a file this tool knows:${listing(copied.unrecognised, (url) => [url])}`);
    ui.hint('Look at them. If they are files, run again with --match and a pattern that fits them.');
  }
  for (const hint of copied.privateHints) {
    ui.warn(`${safe(hint.entity)}.${safe(hint.field)} (${plural(hint.count, 'value')}) may point to private files.`);
  }
  if (copied.privateHints.length > 0) {
    ui.hint('Private files have no public address, so they are not copied. Fetch them inside Base44 with a signed address before you leave.');
  }

  if (copied.stopped) {
    const err = new Failure(`Stopped at the limit of ${config.files.maxTotalMb} MB for one run: ${plural(copied.pending, 'file is', 'files are')} still to copy.`, {
      hint: 'Run "base44-exit files" again to continue, or raise --max-total-mb.',
    });
    err.result = result;
    throw err;
  }
  ui.info('Next: base44-exit schema');
  return result;
}
