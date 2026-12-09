import path from 'node:path';

import { ENV, loadConfig, requireSetting } from '../core/config.mjs';
import { Failure, UsageError } from '../core/errors.mjs';
import { openExport } from '../core/exportdir.mjs';
import { placeOf } from '../core/http.mjs';
import { safe } from '../core/ui.mjs';
import { openProject } from '../scan/project.mjs';
import { createApiClient } from '../sources/appsapi.mjs';
import { createDoorClient } from '../sources/door.mjs';
import { inWords, runPull } from '../sources/pull.mjs';

const number = (n) => n.toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

/** What one line says about an entity that was copied. */
function entityLine({ fetched, entry }) {
  let text = entry.count === 0 ? 'no records' : plural(entry.count, 'record');
  if (entry.mode === 'incremental') text += fetched === 0 ? ', nothing new' : ` (${number(fetched)} read again)`;
  if (entry.last_days !== null) text += `, changed in the last ${plural(entry.last_days, 'day')}`;
  return text;
}

/**
 * `base44-exit pull`: copy every record into the export folder, through the door or, without one,
 * through the Apps API. Later runs fetch only what changed.
 *
 * @returns {{export: string, source: object, run: object, entities: object, warnings: string[]}}
 */
export async function run(ctx) {
  const { flags } = ctx.args;
  const { ui } = ctx;
  const config = loadConfig({ cwd: ctx.cwd, env: ctx.env, flags });

  const paging = flags.paging ?? 'skip';
  if (paging !== 'skip' && paging !== 'cursor') {
    throw new UsageError('--paging takes skip or cursor.', { hint: 'Leave it out unless reading by position gives trouble.' });
  }
  let entities;
  if (flags.entities !== undefined) {
    entities = flags.entities.split(',').map((name) => name.trim()).filter((name) => name !== '');
    if (entities.length === 0) {
      throw new UsageError('--entities takes the names of the entities to copy, with commas between them.', {
        hint: 'For example: --entities Customer,Order',
      });
    }
  }

  // The door when there is one. --app-id typed without --door-url is a choice for the Apps API.
  const viaApi = config.door.url === null || (flags.appId !== undefined && flags.doorUrl === undefined);
  let key = null;
  let token = null;
  if (!viaApi) {
    key = requireSetting(config, 'door.key', `Put ${ENV.doorKey}=… in the .env file of this folder. "base44-exit door" writes the function and its key.`);
  } else if (config.api.appId === null) {
    throw new UsageError('pull needs a way into your app: the door, or the Apps API.', {
      hint: `The door reads every record: run "base44-exit door", then set ${ENV.doorUrl} and ${ENV.doorKey} in the .env file of this folder. ` +
        `The Apps API reads what your account may read: set ${ENV.appId} and ${ENV.token}.`,
    });
  } else {
    token = requireSetting(config, 'api.token', `Put ${ENV.token}=… in the .env file of this folder.`);
  }

  const project = config.project === null ? undefined : await openProject(path.resolve(ctx.cwd, config.project));
  const exp = await openExport(path.resolve(ctx.cwd, config.exportDir), { create: true, force: flags.force === true, cwd: ctx.cwd, now: ctx.now });

  const lines = new Map();
  let labelWidth = 0;
  const onEvent = (event) => {
    if (event.type === 'start') {
      labelWidth = Math.min(40, Math.max(0, ...event.entities.map((name) => safe(name).length)));
    } else if (event.type === 'entity-start') {
      lines.set(event.entity, ui.progress(safe(event.entity).padEnd(labelWidth)));
    } else if (event.type === 'records') {
      lines.get(event.entity).update(plural(event.records, 'record'));
    } else if (event.type === 'entity-done') {
      lines.get(event.entity).done(entityLine(event));
    } else if (event.type === 'entity-failed') {
      lines.get(event.entity).fail(safe(event.message));
    } else if (event.type === 'smaller-pages') {
      ui.info(`${safe(event.entity)}: Base44 could not answer that many records at once; asking for ${number(event.limit)} at a time.`);
    } else if (event.type === 'cursor-fallback') {
      ui.info(`${safe(event.entity)}: the door could not page by cursor; reading by position.`);
    }
  };

  const source = viaApi
    ? createApiClient({ baseUrl: config.api.url, token, appId: config.api.appId, fetch: ctx.fetch })
    : createDoorClient({ url: config.door.url, key, fetch: ctx.fetch, onEvent });
  ui.info(viaApi ? `Reading through the Apps API (app ${config.api.appId})` : `Reading through the door at ${placeOf(config.door.url)}`);

  const pulled = await runPull({
    source,
    exp,
    entities,
    full: flags.full === true,
    pageSize: config.pull.pageSize,
    paging,
    concurrency: config.pull.concurrency,
    lastDays: config.pull.lastDays,
    project,
    origin: viaApi ? { app_id: config.api.appId } : { door_url: config.door.url },
    now: ctx.now,
    onEvent,
  });

  const { run: summary } = pulled;
  const result = { export: exp.dir, source: exp.manifest.source, run: summary, entities: pulled.entities, warnings: pulled.warnings };
  const failed = summary.errors.map((error) => error.entity);
  const sum = (entries) => entries.reduce((total, entry) => total + entry.count, 0);
  const held = sum(Object.values(pulled.entities));

  ui.line();
  if (summary.mode === 'incremental') {
    ui.ok(`Checked ${plural(summary.entities, 'entity', 'entities')} for changes: ${plural(summary.records, 'record')} read. ${config.exportDir} holds ${plural(held, 'record')}.`);
  } else if (summary.entities > 0) {
    // What this run copied: the entities it brought to an end.
    const ofThisRun = sum(Object.values(pulled.entities).filter((entry) => entry.pulled_at >= summary.started_at));
    ui.ok(`Copied ${plural(ofThisRun, 'record')} of ${plural(summary.entities, 'entity', 'entities')} into ${config.exportDir}`);
  }
  for (const warning of pulled.warnings) ui.warn(safe(warning));

  if (failed.length > 0) {
    const attempted = summary.entities + failed.length;
    const err = new Failure(`${number(failed.length)} of ${plural(attempted, 'entity', 'entities')} could not be copied: ${safe(inWords(failed))}.`, {
      hint: 'What could be copied is in the export folder. Run "base44-exit pull" again to try the rest once more.',
    });
    err.result = result;
    throw err;
  }
  ui.info('Next: base44-exit files');
  return result;
}
