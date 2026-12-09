import path from 'node:path';

import { loadConfig, requireSetting } from '../core/config.mjs';
import { Failure, UsageError } from '../core/errors.mjs';
import { writeFileAtomic } from '../core/fsx.mjs';
import { runScan } from '../scan/analyze.mjs';
import { openProject } from '../scan/project.mjs';
import { renderCsv } from '../scan/report/csv.mjs';
import { renderHtml } from '../scan/report/html.mjs';
import { renderMarkdown } from '../scan/report/markdown.mjs';
import { renderTerminal } from '../scan/report/terminal.mjs';
import { createApiClient } from '../sources/appsapi.mjs';

const DEFAULT_OUT = './base44-exit-report';

/** The six files of a report, by name. */
function reportFiles(result) {
  const csv = renderCsv(result);
  return {
    'report.html': renderHtml(result),
    'report.md': renderMarkdown(result),
    'scan.json': `${JSON.stringify(result, null, 2)}\n`,
    'entities.csv': csv.entities,
    'functions.csv': csv.functions,
    'pages.csv': csv.pages,
  };
}

/**
 * `base44-exit scan [path]`: read an exported project, print the summary and write the report.
 * It reads files on this computer and nothing else, unless --app-id asks for the entity list.
 *
 * @returns the ScanResult
 */
export async function run(ctx) {
  const { positionals, flags } = ctx.args;
  // With no path, the project named in the config file. A path that was typed never needs that file.
  const target = positionals[0] ?? loadConfig({ cwd: ctx.cwd, env: ctx.env, flags }).project;
  if (!target) {
    throw new UsageError('Pass the folder or the .zip file that holds the code you exported from Base44.', {
      hint: 'For example: base44-exit scan ./my-app    To try it on a made-up app first: base44-exit demo',
    });
  }
  if (positionals.length > 1) {
    throw new UsageError('scan reads one project at a time.', {
      hint: `It was given ${positionals.length} paths. A path with spaces in it needs quotes around it.`,
    });
  }

  // The report folder as it was typed, without the slashes at its end. A lone "/" stays what it is.
  const typed = (flags.out ?? DEFAULT_OUT).replace(/(?<=.)[\\/]+$/, '');
  if (typed === '') {
    throw new UsageError('--out needs the name of a folder for the report.', { hint: `For example: --out ${DEFAULT_OUT}` });
  }

  const project = await openProject(path.resolve(ctx.cwd, target));
  const now = ctx.now();
  let result = runScan(project, { now, cwd: ctx.cwd });

  // The one case in which scan asks Base44 for something: the export has no entity files, and
  // --app-id was typed. An app id in the environment or in the config file is not a request to do so.
  if (flags.appId !== undefined && result.summary.entity_source === 'code') {
    const config = loadConfig({ cwd: ctx.cwd, env: ctx.env, flags });
    const token = requireSetting(config, 'api.token', 'Put BASE44_ACCESS_TOKEN=… in the .env file of this folder, or leave out --app-id.');
    const api = createApiClient({ baseUrl: config.api.url, token, appId: config.api.appId, fetch: ctx.fetch });
    const { schemas } = await api.describe();
    const apiSchemas = Object.entries(schemas).map(([entity_name, entity_schema]) => ({ entity_name, entity_schema }));
    result = runScan(project, { apiSchemas, now, cwd: ctx.cwd });
  }

  let report = null;
  if (!flags.noReport) {
    const dir = path.resolve(ctx.cwd, typed);
    try {
      for (const [file, text] of Object.entries(reportFiles(result))) await writeFileAtomic(path.join(dir, file), text);
    } catch (err) {
      throw new Failure(`The report could not be written to ${dir}: ${err.message}`, {
        hint: 'Pass another folder with --out, or --no-report to print the summary only.',
        cause: err,
      });
    }
    report = { dir: typed };
  }

  renderTerminal(result, ctx.ui, { report });
  return result;
}
