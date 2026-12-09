// A real Postgres for the tests, in memory, dressed like a Supabase project: the three roles, the
// `auth` schema with `users`, `uid()` and `jwt()`, and the default grants Supabase gives.
import { PGlite } from '@electric-sql/pglite';

import { openExport } from '../../src/core/exportdir.mjs';
import { readJsonl } from '../../src/core/fsx.mjs';
import { toIsoUtc } from '../../src/core/time.mjs';

const SUPABASE_LIKE = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  raw_user_meta_data jsonb not null default '{}',
  email_confirmed_at timestamptz,
  created_at timestamptz not null default now()
);
create function auth.jwt() returns jsonb language sql stable
  as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;

grant usage on schema public, auth to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;

/** The generated files in the order they are meant to be run. */
export const SQL_ORDER = ['00_landing.sql', '10_tables.sql', '20_loaders.sql', '30_policies.sql', '40_suggestions.sql'];

/**
 * A new, empty database that looks like a Supabase project. Give the test context to have it
 * closed when the test ends; otherwise close it yourself.
 *
 * @param {{after: Function}} [t]
 * @returns {Promise<PGlite>}
 */
export async function newDb(t) {
  const db = new PGlite();
  await db.exec(SUPABASE_LIKE);
  t?.after(() => db.close());
  return db;
}

/** Run generated files, in order. */
export async function applySql(db, files, names = SQL_ORDER) {
  for (const name of names) {
    try {
      await db.exec(files[name]);
    } catch (err) {
      throw new Error(`${name} does not apply: ${err.message}`, { cause: err });
    }
  }
}

/**
 * Take the comment marker off the statements a generated file suggests, leaving its explanations
 * as comments: what a person does when they accept them.
 */
export function uncomment(sql) {
  return sql.split('\n').map((line) => (/^-- (grant|drop policy|create policy|create index|alter table|update) /.test(line) ? line.slice(3) : line)).join('\n');
}

const withoutNul = (record) => JSON.parse(JSON.stringify(record), (key, value) => (typeof value === 'string' ? value.replaceAll('\u0000', '') : value));

/**
 * Put the records of an export folder into the landing table, the way `push` does.
 *
 * @returns {Promise<number>} records written
 */
export async function loadLanding(db, dir) {
  const exp = await openExport(dir);
  let written = 0;
  for (const entity of Object.keys(exp.manifest.entities).sort()) {
    let batch = [];
    const flush = async () => {
      if (batch.length === 0) return;
      await db.query(`
        insert into public.base44_records (entity, base44_id, data, base44_created_at, base44_updated_at)
        select $1, x ->> 'id', x -> 'data', (x ->> 'created')::timestamptz, (x ->> 'updated')::timestamptz
        from jsonb_array_elements($2::jsonb) x
        on conflict (entity, base44_id) do update
          set data = excluded.data, base44_created_at = excluded.base44_created_at,
              base44_updated_at = excluded.base44_updated_at, copied_at = now(), deleted_at = null`,
      [entity, JSON.stringify(batch)]);
      written += batch.length;
      batch = [];
    };
    for await (const { value } of readJsonl(exp.dataPath(entity))) {
      const data = withoutNul(value);
      batch.push({ id: data.id, data, created: toIsoUtc(data.created_date), updated: toIsoUtc(data.updated_date) });
      if (batch.length === 500) await flush();
    }
    await flush();
  }
  return written;
}

/**
 * Run one loader to the end, a batch at a time.
 *
 * @returns {Promise<{rows: number, calls: object[]}>} every answer the loader gave, in order
 */
export async function runLoader(db, loader, limit = 500) {
  const calls = [];
  let after = null;
  for (;;) {
    const { rows } = await db.query(`select public."${loader.replaceAll('"', '""')}"($1, $2) as answer`, [after, limit]);
    const { answer } = rows[0];
    calls.push(answer);
    if (answer.done) break;
    if (calls.length > 10_000) throw new Error(`${loader} never says it is done`);
    after = answer.last;
  }
  return { rows: calls.reduce((sum, one) => sum + one.rows, 0), calls };
}

/** Run every loader named in `tables.json`. */
export async function runLoaders(db, tables, limit = 500) {
  const done = {};
  for (const [entity, { loader }] of Object.entries(tables.entities)) done[entity] = await runLoader(db, loader, limit);
  return done;
}

/**
 * Do something as a visitor would through the data API: as `anon` or `authenticated`, with these
 * JWT claims. Whatever is done is undone afterwards.
 */
export async function asRole(db, role, claims, fn) {
  let result;
  let failure = null;
  await db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims ?? {})]);
    await tx.exec(`set local role ${role}`);
    try {
      result = await fn(tx);
    } catch (err) {
      failure = err;
    }
    await tx.rollback();
  });
  if (failure) throw failure;
  return result;
}

/** One value from one row. */
export async function one(db, sql, params = []) {
  const { rows } = await db.query(sql, params);
  return Object.values(rows[0])[0];
}
