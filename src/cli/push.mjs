import path from 'node:path';

import { loadConfig, requireSetting } from '../core/config.mjs';
import { openExport } from '../core/exportdir.mjs';
import { safe } from '../core/ui.mjs';
import { runPush } from '../targets/push.mjs';
import { createSupabase } from '../targets/supabase.mjs';

const number = (n) => n.toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

/**
 * `base44-exit push`: load the export folder into a Supabase project. It writes to Supabase and
 * never to Base44, and it can be run again.
 *
 * @returns {Promise<object>} the export folder and what `runPush` did
 */
export async function run(ctx) {
  const { flags } = ctx.args;
  const { ui } = ctx;
  const config = loadConfig({ cwd: ctx.cwd, env: ctx.env, flags });
  const url = requireSetting(config, 'supabase.url', 'Set SUPABASE_URL in .env, or pass --supabase-url. It looks like https://abcdefgh.supabase.co');
  const key = requireSetting(config, 'supabase.key', 'Set SUPABASE_SECRET_KEY in .env. It is under Project Settings, API keys, and is never printed by this tool.');
  const exp = await openExport(path.resolve(ctx.cwd, config.exportDir), { cwd: ctx.cwd, now: ctx.now });
  const entities = typeof flags.entities === 'string' ? flags.entities.split(',').map((name) => name.trim()).filter(Boolean) : undefined;
  const dryRun = flags.dryRun === true;
  const privateBucket = flags.privateBucket === true;
  const { bucket } = config.supabase;

  let line = null;
  let label = '';
  const show = (text, detail) => {
    if (label !== text) {
      line?.done();
      line = ui.progress(text);
      label = text;
    }
    line.update(detail);
  };
  const onEvent = (event) => {
    if (dryRun) return;
    if (event.type === 'records') show('Sending records', `${safe(event.entity)} ${number(event.done)}`);
    else if (event.type === 'file') show('Uploading files', `${number(event.done)} of ${number(event.todo)}`);
    else if (event.type === 'loaded') show('Filling tables', `${safe(event.entity)} ${number(event.done)}`);
    else if (event.type === 'user') show('Creating accounts', number(event.done));
  };

  let pushed;
  try {
    pushed = await runPush({
      exp,
      supabase: createSupabase({ url, key, fetch: ctx.fetch }),
      entities,
      users: flags.users === true,
      files: flags.files === true,
      bucket,
      privateBucket,
      dryRun,
      skipLoaders: flags.skipLoaders === true,
      onEvent,
    });
  } catch (err) {
    line?.fail();
    throw err;
  }
  line?.done();

  const chosen = entities?.length ?? Object.keys(exp.manifest.entities).length;
  const inEntities = `${plural(pushed.records, 'record')} in ${plural(chosen, 'entity', 'entities')}`;
  if (dryRun) {
    ui.info('Dry run: nothing was changed');
    ui.info(`Would send ${inEntities}`);
    if (pushed.files) ui.info(`Would upload ${plural(pushed.files.would_upload, 'file')} to the bucket ${safe(bucket)}`);
    if (pushed.users) ui.info(`Would create ${plural(pushed.users.would_create, 'account')} (${number(pushed.users.existing)} are there already)`);
  } else {
    ui.ok(`Sent ${inEntities} to the landing zone`);
    if (pushed.deleted_marked > 0) ui.ok(`Marked ${plural(pushed.deleted_marked, 'record')} that ${pushed.deleted_marked === 1 ? 'is' : 'are'} gone from Base44`);
    if (pushed.files) {
      ui.ok(`Uploaded ${plural(pushed.files.uploaded, 'file')} to the bucket ${safe(bucket)} (${number(pushed.files.skipped)} were there already)`);
      if (privateBucket) ui.info('The bucket is private, so the addresses in the data were left as they were');
    }
    const loaded = Object.values(pushed.loaders);
    if (flags.skipLoaders === true) ui.info('The typed tables were left as they were (--skip-loaders)');
    else ui.ok(`Filled ${plural(loaded.length, 'table')} with ${plural(loaded.reduce((sum, n) => sum + n, 0), 'row')}`);
    if (pushed.users) {
      ui.ok(`Created ${plural(pushed.users.created, 'account')} (${number(pushed.users.existing)} were there already) and linked ${plural(pushed.users.linked, 'profile')}`);
    }
  }
  if (pushed.users?.invalid > 0) {
    const n = pushed.users.invalid;
    ui.warn(`${plural(n, 'user has', 'users have')} no usable email address and got no account`);
  }
  if (!dryRun) ui.info('Next: base44-exit verify');
  return { export: exp.dir, ...pushed };
}
