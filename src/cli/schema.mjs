import path from 'node:path';

import { loadConfig } from '../core/config.mjs';
import { UsageError } from '../core/errors.mjs';
import { openExport } from '../core/exportdir.mjs';
import { writeFileAtomic } from '../core/fsx.mjs';
import { safe } from '../core/ui.mjs';
import { profileExport } from '../schema/profile.mjs';
import { generateSql, MAX_TABLE_NAME, readSchemas, RESERVED_TABLES } from '../schema/sqlgen.mjs';
import { renderUsage } from '../schema/usage.mjs';

const number = (n) => n.toLocaleString('en-US');
const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
/** The files a migration holds: the ones that open nothing and suggest nothing. */
const MIGRATION_FILES = ['00_landing.sql', '10_tables.sql', '20_loaders.sql'];

/** `20261201120000`: the form Supabase gives its migration files. */
const stamp = (date) => date.toISOString().replace(/\D/g, '').slice(0, 14);

/**
 * `base44-exit schema`: read the export folder and write the SQL for the new database, and a
 * report of what is in use. It reads only the export folder and changes no database.
 *
 * @returns {Promise<object>} what was read and which files were written
 */
export async function run(ctx) {
  const { flags } = ctx.args;
  const { ui } = ctx;
  const config = loadConfig({ cwd: ctx.cwd, env: ctx.env, flags });
  const { usersTable, dormantDays } = config.schema;
  if (Buffer.byteLength(usersTable) > MAX_TABLE_NAME) {
    throw new UsageError(`The name of the users table can be at most ${MAX_TABLE_NAME} characters long.`);
  }
  if (RESERVED_TABLES.includes(usersTable)) {
    throw new UsageError(`The users table cannot be called ${usersTable}: the landing zone uses that name.`, { hint: 'Choose another name with --users-table.' });
  }

  const exp = await openExport(path.resolve(ctx.cwd, config.exportDir), { cwd: ctx.cwd, now: ctx.now });
  const release = await exp.lock('schema');
  try {
    const profile = await profileExport(exp, { now: ctx.now(), dormantDays });
    const made = generateSql({ profile, schemas: await readSchemas(exp), manifest: exp.manifest, usersTable });

    const entities = Object.values(profile.entities);
    const count = (status) => entities.filter((entity) => entity.status === status).length;
    const records = entities.reduce((sum, entity) => sum + entity.rows, 0);
    const sqlFiles = Object.keys(made.files).filter((name) => name.endsWith('.sql'));

    const written = { 'report/usage.md': renderUsage(profile, exp.manifest) };
    for (const [name, text] of Object.entries(made.files)) written[`sql/${name}`] = text;
    written['sql/tables.json'] = `${JSON.stringify(made.tables, null, 2)}\n`;
    for (const [name, text] of Object.entries(written)) await writeFileAtomic(path.join(exp.dir, ...name.split('/')), text);

    const result = {
      export: exp.dir,
      records,
      entities: { active: count('active'), dormant: count('dormant'), empty: count('empty') },
      tables: entities.length,
      untranslated: made.untranslated,
      field_rules: made.fieldRules,
      files: Object.keys(written),
    };
    if (flags.migrations !== undefined) {
      result.migration = path.join(path.resolve(ctx.cwd, String(flags.migrations)), `${stamp(ctx.now())}_base44_exit.sql`);
      await writeFileAtomic(result.migration, MIGRATION_FILES.map((name) => made.files[name]).join('\n'));
    }

    const { active, dormant, empty } = result.entities;
    ui.ok(`Read ${plural(records, 'record')} in ${plural(entities.length, 'entity', 'entities')}: ${number(active)} active, ${number(dormant)} dormant, ${number(empty)} empty`);
    ui.ok(`Wrote ${exp.shown}/report/usage.md`);
    ui.ok(`Wrote ${number(sqlFiles.length)} SQL files for ${plural(entities.length, 'table')} into ${exp.shown}/sql`);
    if (result.migration) ui.ok(`Wrote the first three as one migration: ${safe(path.relative(ctx.cwd, result.migration) || result.migration)}`);

    if (made.untranslated.length > 0) {
      const byEntity = new Map();
      for (const { entity, operation } of made.untranslated) byEntity.set(entity, [...(byEntity.get(entity) ?? []), operation]);
      const listed = [...byEntity].map(([entity, operations]) => `${safe(entity)} (${operations.join(', ')})`).join(', ');
      const n = made.untranslated.length;
      ui.warn(`${plural(n, 'rule')} could not be translated into a policy, and ${n === 1 ? 'is' : 'are'} closed until you write ${n === 1 ? 'it' : 'them'}: ${listed}`);
      ui.hint(`${n === 1 ? 'It is' : 'They are'} printed as ${n === 1 ? 'it was' : 'they were'} in ${exp.shown}/sql/30_policies.sql`);
    }
    if (made.fieldRules.length > 0) {
      const n = made.fieldRules.length;
      ui.warn(`${plural(n, 'field has', 'fields have')} a rule of ${n === 1 ? 'its' : 'their'} own on Base44, which a row policy cannot express: ${made.fieldRules.map(safe).join(', ')}`);
    }
    ui.info(`Next: run the SQL as ${exp.shown}/sql/README.md explains, then base44-exit push`);
    return result;
  } finally {
    await release();
  }
}
