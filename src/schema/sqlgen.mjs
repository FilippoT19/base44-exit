// The SQL that builds the new database from an export folder: a landing zone that keeps every
// record as Base44 sent it, one typed table per entity, loaders that fill the tables in batches,
// and the access rules and suggestions, both written as comments for a person to decide on.
// Everything here only makes text. Nothing talks to a database.
import { readFile } from 'node:fs/promises';

import { pgIdent, pgLiteral, uniqueNames } from '../core/names.mjs';
import { OWN_OR_ADMIN, ROLE_CAUTION, translateRules } from './rules.mjs';
import { decideColumns, FIXED_COLUMNS } from './types.mjs';

export const TABLES_FORMAT = 'base44-exit/tables@1';
/** Names the landing zone uses. No entity's table may take them. */
export const RESERVED_TABLES = Object.freeze(['base44_records', 'base44_files', 'base44_file_refs']);
/** A loader is called `base44_load_<table>`, and Postgres keeps 63 bytes of a name. */
export const MAX_TABLE_NAME = 63 - 'base44_load_'.length;

/** The keys of a record that have a fixed column of their own. */
const RECORD_KEYS = ['id', 'created_date', 'updated_date', 'created_by', 'created_by_id'];
const CAST_HELPER = { text: 'b44_text', num: 'b44_num', int: 'b44_int', bool: 'b44_bool', ts: 'b44_ts', date: 'b44_date' };
/** A function takes at most 100 arguments: 40 pairs a call leaves room. */
const PAIRS_PER_CALL = 40;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = (value) => value.toLocaleString('en-US');
const comment = (text) => String(text).replace(/\s+/g, ' ');
const fileOf = (lines) => `${lines.join('\n').replace(/\n+$/, '')}\n`;

/**
 * The schema of every entity that has one in the export folder.
 *
 * @param {object} exp the export folder, from `openExport`
 * @returns {Promise<Record<string, object>>} entity name → schema
 */
export async function readSchemas(exp) {
  const schemas = {};
  for (const entity of Object.keys(exp.manifest.entities)) {
    try {
      schemas[entity] = JSON.parse(await readFile(exp.schemaPath(entity), 'utf8'));
    } catch {
      // No schema was saved for this entity: its columns come from the data.
    }
  }
  return schemas;
}

/** `jsonb_build_object` over any number of pairs. */
function jsonObject(pairs, indent) {
  if (pairs.length === 0) return "'{}'::jsonb";
  const calls = [];
  for (let i = 0; i < pairs.length; i += PAIRS_PER_CALL) {
    calls.push(`jsonb_build_object(${pairs.slice(i, i + PAIRS_PER_CALL).map(([key, value]) => `${pgLiteral(key)}, ${value}`).join(', ')})`);
  }
  return calls.join(`\n${indent}|| `);
}

const ONLY_SERVICE_ROLE = (signature) => [
  `revoke all on function ${signature} from public, anon, authenticated;`,
  `grant execute on function ${signature} to service_role;`,
];

// ---------------------------------------------------------------- 00_landing.sql

const LANDING = String.raw`-- base44-exit: the landing zone.
--
-- Every record is kept here exactly as Base44 sent it, so the typed tables can be rebuilt from it
-- at any time. Safe to run again: nothing here removes or empties anything.
--
-- Written for a Supabase project (it expects the roles anon, authenticated and service_role).

create schema if not exists private;
grant usage on schema private to service_role;

create table if not exists public.base44_records (
  entity text not null,
  base44_id text not null,
  data jsonb not null,
  base44_created_at timestamptz,
  base44_updated_at timestamptz,
  copied_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (entity, base44_id)
);
alter table public.base44_records enable row level security;

create table if not exists public.base44_files (
  source_url text primary key,
  path text,
  public_url text,
  content_type text,
  bytes bigint,
  status text,
  error text,
  copied_at timestamptz not null default now()
);
alter table public.base44_files enable row level security;

create table if not exists public.base44_file_refs (
  entity text not null,
  base44_id text not null,
  source_url text not null,
  primary key (entity, base44_id, source_url)
);
alter table public.base44_file_refs enable row level security;

grant all on public.base44_records, public.base44_files, public.base44_file_refs to service_role;

-- Conversions that return nothing instead of failing. A value that does not convert is kept in
-- base44_extra by the loaders, so one odd record never stops a load and never loses its value.

create or replace function private.b44_text(v jsonb) returns text
language sql immutable set search_path = '' as $fn$
  select case when jsonb_typeof(v) in ('string', 'number', 'boolean') then v #>> '{}' end
$fn$;

create or replace function private.b44_num(v jsonb) returns numeric
language sql immutable set search_path = '' as $fn$
  select case jsonb_typeof(v)
    when 'number' then (v #>> '{}')::numeric
    when 'string' then case when btrim(v #>> '{}') ~ '^[+-]?(\d{1,60}(\.\d{0,60})?|\.\d{1,60})$' then btrim(v #>> '{}')::numeric end
  end
$fn$;

create or replace function private.b44_int(v jsonb) returns bigint
language sql immutable set search_path = '' as $fn$
  select case jsonb_typeof(v)
    when 'number' then case
      when (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric)
       and (v #>> '{}')::numeric between -9223372036854775808 and 9223372036854775807
      then (v #>> '{}')::numeric::bigint end
    when 'string' then case when btrim(v #>> '{}') ~ '^[+-]?\d{1,18}$' then btrim(v #>> '{}')::bigint end
  end
$fn$;

create or replace function private.b44_bool(v jsonb) returns boolean
language sql immutable set search_path = '' as $fn$
  select case jsonb_typeof(v)
    when 'boolean' then (v #>> '{}')::boolean
    when 'string' then case lower(btrim(v #>> '{}')) when 'true' then true when 'false' then false end
  end
$fn$;

-- Base44 writes times without a zone, and means UTC.
create or replace function private.b44_ts(v jsonb) returns timestamptz
language plpgsql immutable set search_path = '' as $fn$
declare
  s text;
begin
  if v is null or jsonb_typeof(v) <> 'string' then return null; end if;
  s := btrim(v #>> '{}');
  if s !~ '^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d(\.\d+)?)?([Zz]|[+-]\d\d(:?\d\d)?)?)?$' then return null; end if;
  if s ~ '[T ]\d\d:.*([Zz]|[+-]\d\d(:?\d\d)?)$' then return s::timestamptz; end if;
  return s::timestamp at time zone 'UTC';
exception when others then
  return null;
end
$fn$;

create or replace function private.b44_date(v jsonb) returns date
language plpgsql immutable set search_path = '' as $fn$
declare
  s text;
begin
  if v is null or jsonb_typeof(v) <> 'string' then return null; end if;
  s := btrim(v #>> '{}');
  if s !~ '^\d{4}-\d\d-\d\d$' then return null; end if;
  return s::date;
exception when others then
  return null;
end
$fn$;

-- True when a value was there and its conversion gave nothing: the value then goes to base44_extra.
create or replace function private.b44_kept(v jsonb, failed boolean) returns boolean
language sql immutable set search_path = '' as $fn$
  select coalesce(failed and jsonb_typeof(v) <> 'null' and not (jsonb_typeof(v) = 'string' and btrim(v #>> '{}') = ''), false)
$fn$;

-- A text as it stands inside JSON, without the quotes around it.
create or replace function private.b44_json_inner(t text) returns text
language sql immutable set search_path = '' as $fn$
  select substr(to_jsonb(t)::text, 2, length(to_jsonb(t)::text) - 2)
$fn$;

-- A record with the old addresses of its files swapped for the new ones, wherever they sit in it.
-- Only files that were uploaded (base44_files.public_url) are swapped; the landing zone is not changed.
create or replace function public.base44_rewrite_files(p_entity text, p_id text, p_data jsonb) returns jsonb
language plpgsql stable set search_path = '' as $fn$
declare
  v_text text;
  r record;
begin
  for r in
    select f.source_url, f.public_url
    from public.base44_file_refs x
    join public.base44_files f on f.source_url = x.source_url
    where x.entity = p_entity and x.base44_id = p_id and f.public_url is not null
    order by length(f.source_url) desc, f.source_url
  loop
    if v_text is null then v_text := p_data::text; end if;
    -- The address must end where it ends: one that only starts the same way is another file.
    v_text := regexp_replace(
      v_text,
      regexp_replace(private.b44_json_inner(r.source_url), '([][\\.^$*+?(){}|-])', '\\\1', 'g') || '(?=$|[\s"''<>\\)]|[.,;:]+($|[\s"''<>\\)]))',
      replace(private.b44_json_inner(r.public_url), '\', '\\'),
      'g');
  end loop;
  if v_text is null then return p_data; end if;
  return v_text::jsonb;
end
$fn$;
revoke all on function public.base44_rewrite_files(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.base44_rewrite_files(text, text, jsonb) to service_role;

-- Mark records that are gone from Base44. They stay here; the loaders take them out of the typed tables.
create or replace function public.base44_mark_deleted(p_entity text, p_ids text[]) returns integer
language plpgsql set search_path = '' as $fn$
declare
  v_marked integer;
begin
  update public.base44_records set deleted_at = now()
  where entity = p_entity and base44_id = any(p_ids) and deleted_at is null;
  get diagnostics v_marked = row_count;
  return v_marked;
end
$fn$;
revoke all on function public.base44_mark_deleted(text, text[]) from public, anon, authenticated;
grant execute on function public.base44_mark_deleted(text, text[]) to service_role;
`;

// ---------------------------------------------------------------- 10_tables.sql

function tableSql({ entity, table, columns, isUsers }) {
  const target = `public.${pgIdent(table)}`;
  const notMine = `${target.replaceAll('"', '')} is already there and was not made by base44-exit. Rename or remove it first${isUsers ? ', or choose another name for the users table with --users-table' : ''}.`;
  const lines = [
    `-- ${comment(entity)} → ${target}`,
    'do $guard$ begin',
    `  if to_regclass(${pgLiteral(target)}) is not null and not exists (`,
    `    select 1 from pg_attribute where attrelid = to_regclass(${pgLiteral(target)}) and attname = 'base44_extra' and not attisdropped`,
    '  ) then',
    `    raise exception '%', ${pgLiteral(notMine)};`,
    '  end if;',
    'end $guard$;',
    `create table if not exists ${target} (`,
    '  "id" uuid primary key default gen_random_uuid(),',
    '  "base44_id" text not null unique,',
    '  "created_at" timestamptz,',
    '  "updated_at" timestamptz,',
    '  "created_by" text,',
    '  "created_by_id" text,',
    ...(isUsers ? ['  "user_id" uuid unique references auth.users (id) on delete set null,'] : []),
    ...columns.map((column) => `  ${pgIdent(column.column)} ${column.pgType},${column.note ? ` -- ${comment(column.note)}` : ''}`),
    '  "base44_extra" jsonb not null default \'{}\'::jsonb',
    ');',
    // A field that was added to the entity after the table was made.
    ...columns.map((column) => `alter table ${target} add column if not exists ${pgIdent(column.column)} ${column.pgType};`),
    `alter table ${target} enable row level security;`,
    `grant all on ${target} to service_role;`,
  ];
  return lines.join('\n');
}

// ---------------------------------------------------------------- 20_loaders.sql

function loaderSql({ entity, table, loader, columns }) {
  const target = `public.${pgIdent(table)}`;
  const signature = `public.${pgIdent(loader)}(text, integer)`;
  const value = (column) => `b.d -> ${pgLiteral(column.field)}`;
  const cast = (column) => (column.cast === 'json' ? `nullif(${value(column)}, 'null'::jsonb)` : `private.${CAST_HELPER[column.cast]}(${value(column)})`);
  const fixed = ['base44_id', 'created_at', 'updated_at', 'created_by', 'created_by_id'];
  const names = [...fixed, ...columns.map((column) => column.column), 'base44_extra'].map(pgIdent);
  const known = [...RECORD_KEYS, ...columns.map((column) => column.field)].map(pgLiteral).join(', ');
  // What did not convert stays, under its own name, beside what never had a column.
  const kept = columns.filter((column) => column.cast !== 'json')
    .map((column) => `      || case when private.b44_kept(${value(column)}, ${cast(column)} is null) then jsonb_build_object(${pgLiteral(column.field)}, ${value(column)}) else '{}'::jsonb end`);
  const updated = names.filter((name) => name !== '"base44_id"').map((name) => `${name} = excluded.${name}`).join(', ');

  return [
    `-- ${comment(entity)} → ${target}`,
    `create or replace function public.${pgIdent(loader)}(p_after text default null, p_limit integer default 5000) returns jsonb`,
    "language plpgsql set search_path = '' set statement_timeout = '120s' as $fn$",
    'declare',
    '  v_limit integer := greatest(coalesce(p_limit, 5000), 1);',
    '  v_rows integer;',
    '  v_last text;',
    'begin',
    '  with batch as materialized (',
    '    select r.base44_id, r.base44_created_at, r.base44_updated_at, public.base44_rewrite_files(r.entity, r.base44_id, r.data) as d',
    '    from public.base44_records r',
    `    where r.entity = ${pgLiteral(entity)} and r.deleted_at is null and (p_after is null or r.base44_id > p_after)`,
    '    order by r.base44_id',
    '    limit v_limit',
    '  ), written as (',
    `    insert into ${target} (${names.join(', ')})`,
    '    select',
    '      b.base44_id,',
    '      b.base44_created_at,',
    '      b.base44_updated_at,',
    "      private.b44_text(b.d -> 'created_by'),",
    "      private.b44_text(b.d -> 'created_by_id'),",
    ...columns.map((column) => `      ${cast(column)},`),
    `      (b.d - array[${known}]::text[])`,
    ...kept,
    '    from batch b',
    `    on conflict ("base44_id") do update set ${updated}`,
    '    returning 1',
    '  )',
    '  select count(*), max(batch.base44_id) into v_rows, v_last from batch;',
    '',
    '  -- The last batch: rows that are gone from Base44 leave the table. The landing zone keeps them.',
    '  if v_rows < v_limit then',
    `    delete from ${target} t using public.base44_records r`,
    `    where r.entity = ${pgLiteral(entity)} and r.base44_id = t."base44_id" and r.deleted_at is not null;`,
    '  end if;',
    "  return jsonb_build_object('rows', v_rows, 'last', v_last, 'done', v_rows < v_limit);",
    'end',
    '$fn$;',
    ...ONLY_SERVICE_ROLE(signature),
  ].join('\n');
}

function countsSql(tables) {
  const zeros = jsonObject(tables.map(({ entity }) => [entity, '0']), '      ');
  const counted = jsonObject(tables.map(({ entity, table }) => [entity, `(select count(*) from public.${pgIdent(table)})`]), '      ');
  return [
    '-- How many records each entity has in the landing zone (not counting deleted ones) and in its table.',
    'create or replace function public.base44_counts() returns jsonb',
    "language sql stable set search_path = '' set statement_timeout = '120s' as $fn$",
    '  select jsonb_build_object(',
    `    'landing', ${zeros}`,
    "      || coalesce((select jsonb_object_agg(s.entity, s.n) from (select entity, count(*) as n from public.base44_records where deleted_at is null group by entity) s), '{}'::jsonb),",
    `    'tables', ${counted}`,
    '  )',
    '$fn$;',
    ...ONLY_SERVICE_ROLE('public.base44_counts()'),
  ].join('\n');
}

function linkSql(users) {
  const target = `public.${pgIdent(users.table)}`;
  const email = pgIdent(users.columns.find((column) => column.field === 'email').column);
  return [
    '-- Tie each profile to its Supabase account: by the Base44 id the account was created with, else by email.',
    'create or replace function public.base44_link_profiles() returns integer',
    "language plpgsql security definer set search_path = '' set statement_timeout = '120s' as $fn$",
    'declare',
    '  v_linked integer;',
    'begin',
    `  update ${target} p set "user_id" = m.user_id`,
    '  from (',
    '    select distinct on (u.id) u.id as user_id, c."base44_id"',
    '    from auth.users u',
    `    join ${target} c on u.raw_user_meta_data ->> 'base44_id' = c."base44_id" or lower(u.email) = lower(c.${email})`,
    `    where c."user_id" is null and not exists (select 1 from ${target} o where o."user_id" = u.id)`,
    `    order by u.id, (u.raw_user_meta_data ->> 'base44_id' = c."base44_id") desc nulls last, c."base44_id"`,
    '  ) m',
    '  where p."base44_id" = m."base44_id" and p."user_id" is null;',
    '  get diagnostics v_linked = row_count;',
    '  return v_linked;',
    'end',
    '$fn$;',
    ...ONLY_SERVICE_ROLE('public.base44_link_profiles()'),
  ].join('\n');
}

// ---------------------------------------------------------------- 30_policies.sql

function userHelpersSql(users) {
  const head = (name, args = '') => [
    `create or replace function private.${name}(${args}) returns text`,
    "language sql stable security definer set search_path = '' as $fn$",
  ];
  const grants = [
    'grant usage on schema private to authenticated;',
    'grant execute on function private.base44_user_id(), private.base44_user_role(), private.base44_user_field(text) to authenticated;',
  ];
  if (!users) {
    return [
      '-- This app has no User entity in the copy, so these know nobody.',
      ...head('base44_user_id'), '  select null::text', '$fn$;',
      ...head('base44_user_role'), '  select null::text', '$fn$;',
      ...head('base44_user_field', 'p_field text'), '  select null::text', '$fn$;',
      ...grants,
    ].join('\n');
  }
  const target = `public.${pgIdent(users.table)}`;
  const mine = `from ${target} p where p."user_id" = (select auth.uid())`;
  const role = pgIdent(users.columns.find((column) => column.field === 'role').column);
  const cases = users.columns.map((column) => `    when ${pgLiteral(column.field)} then to_jsonb(p) ->> ${pgLiteral(column.column)}`);
  return [
    ...head('base44_user_id'), `  select p."base44_id" ${mine}`, '$fn$;',
    ...head('base44_user_role'), `  select p.${role} ${mine}`, '$fn$;',
    ...head('base44_user_field', 'p_field text'),
    '  select coalesce(case p_field',
    ...cases,
    `  end, p."base44_extra" ->> p_field) ${mine}`,
    '$fn$;',
    ...grants,
  ].join('\n');
}

/** Base44 guards its User entity itself. An app's own rules on it, when it has any, are translated like the others. */
function usersPolicySql(users) {
  const target = `public.${pgIdent(users.table)}`;
  const own = OWN_OR_ADMIN;
  return [
    `-- User → ${target}`,
    '--',
    '-- Base44 guards its User entity itself: a user reads and changes their own record, an admin everyone\'s.',
    `-- grant select, update on ${target} to authenticated;`,
    `-- drop policy if exists "base44_read" on ${target};`,
    `-- create policy "base44_read" on ${target} for select to authenticated using (${own});`,
    `-- drop policy if exists "base44_update" on ${target};`,
    `-- create policy "base44_update" on ${target} for update to authenticated using (${own}) with check (${own});`,
    ...ROLE_CAUTION,
  ];
}

// ---------------------------------------------------------------- 40_suggestions.sql

/** Whether every record's value will be in the column, so that the column can be made mandatory. */
function alwaysConverts(column, field, rows) {
  if (!field || rows === 0 || field.non_empty !== rows) return false;
  const { types, looks } = field;
  switch (column.pgType) {
    case 'text': return types.string + types.number + types.boolean === rows;
    case 'numeric': return types.number === rows;
    case 'bigint': return types.integer === rows;
    case 'boolean': return types.boolean === rows;
    case 'date': return looks.date === rows;
    case 'timestamptz': return looks.datetime === rows;
    default: return true;
  }
}

function suggestionsSql(tables, profile, schemas) {
  const byEntity = new Map(tables.map((one) => [one.entity, one]));
  const objectNames = new Set();
  const objectName = (text) => uniqueNames([text], objectNames).get(text);
  const col = (table, column) => `${pgIdent(table.table)}.${pgIdent(column.column)}`;
  const links = [];
  const emails = [];
  const required = [];
  const repeats = [];

  for (const table of tables) {
    const target = `public.${pgIdent(table.table)}`;
    const entity = profile.entities[table.entity];
    const taken = new Set([...FIXED_COLUMNS, 'user_id', ...table.columns.map((column) => column.column)]);
    const mandatory = new Set(Array.isArray(schemas[table.entity]?.required) ? schemas[table.entity].required : []);

    for (const column of table.columns) {
      const field = entity.fields[column.field];
      if (!field) continue;
      const to = field.ref ? byEntity.get(field.ref.entity) : undefined;
      // A foreign key needs a text column on this side: the ids on the other side are text.
      if (to && column.pgType === 'text') {
        const lost = field.ref.of - field.ref.matched;
        links.push(
          `-- ${col(table, column)} holds ids of ${pgIdent(to.table)}: ${number(field.ref.matched)} of ${number(field.ref.of)} values match.`,
          ...(lost > 0 ? [`-- ${number(lost)} lead nowhere. "not valid" guards new rows and leaves those alone; fix them, then run "validate constraint".`] : []),
          `-- alter table ${target} add constraint ${pgIdent(objectName(`${table.table}_${column.column}_fkey`))} foreign key (${pgIdent(column.column)}) references public.${pgIdent(to.table)} ("base44_id") not valid;`,
          `-- create index if not exists ${pgIdent(objectName(`${table.table}_${column.column}_idx`))} on ${target} (${pgIdent(column.column)});`,
          '--',
        );
      }
      const mail = field.email_ref ? byEntity.get(field.email_ref.entity) : undefined;
      const mailColumn = mail?.columns.find((one) => one.field === field.email_ref.field);
      if (mail && mailColumn && column.pgType === 'text' && mailColumn.pgType === 'text') {
        const base = column.column.replace(/_?e?mail$/, '') || mail.table;
        const link = uniqueNames([`${base}_id`], taken).get(`${base}_id`);
        emails.push(
          `-- ${col(table, column)} holds emails of ${col(mail, mailColumn)}: ${number(field.email_ref.matched)} of ${number(field.email_ref.of)} values match.`,
          '-- An email changes and an id does not. This adds a link by id beside the email and fills it:',
          `-- alter table ${target} add column if not exists ${pgIdent(link)} uuid references public.${pgIdent(mail.table)} ("id");`,
          `-- update ${target} r set ${pgIdent(link)} = (select c."id" from public.${pgIdent(mail.table)} c where lower(c.${pgIdent(mailColumn.column)}) = lower(r.${pgIdent(column.column)}) order by c."created_at", c."id" limit 1) where r.${pgIdent(column.column)} is not null;`,
          '--',
        );
      }
      if (mandatory.has(column.field) && alwaysConverts(column, field, entity.rows)) {
        required.push(
          `-- ${col(table, column)} is required on Base44 and filled in all ${number(entity.rows)} records.`,
          `-- alter table ${target} alter column ${pgIdent(column.column)} set not null;`,
        );
      }
      if (field.duplicates !== null) {
        repeats.push(`-- ${col(table, column)}: ${number(field.duplicates)} ${field.duplicates === 1 ? 'value repeats' : 'values repeat'} one that is already there.`);
      }
    }
  }

  const section = (title, intro, lines) => (lines.length === 0 ? [] : ['--', `-- ${title}`, ...intro.map((line) => `-- ${line}`), '--', ...lines]);
  return fileOf([
    '-- base44-exit: suggestions. Everything here is a comment.',
    '--',
    '-- These come from what the data holds, not from anything Base44 declared: read each one, and take',
    '-- the comment marker off the lines you agree with. Run this file after the tables are loaded.',
    ...section('Links between tables', ['Base44 has no foreign keys: fields just hold the id of another record.'], links),
    ...section('Links made by email', [], emails),
    ...section('Required fields', ['Safe to make mandatory today: every record has a value that fits the column.'], required),
    ...section('Repeated values', ['Base44 has no unique constraints. These fields are nearly unique: clean them before you add one.'], repeats),
    ...(links.length + emails.length + required.length + repeats.length === 0 ? ['--', '-- The data suggests nothing.'] : []),
  ]);
}

// ---------------------------------------------------------------- README.md

const README = `# The SQL for your new database

Made by \`base44-exit schema\` from the records it copied. Nothing here has been run: read it, then
run it yourself. Running \`base44-exit schema\` again writes these files again.

| File | What it does | Run it |
| --- | --- | --- |
| \`00_landing.sql\` | The landing zone: every record as Base44 sent it, and the helpers | first |
| \`10_tables.sql\` | One table per entity, locked: row-level security is on and there is no policy | second |
| \`20_loaders.sql\` | Functions that fill the tables from the landing zone, a batch at a time | third |
| \`30_policies.sql\` | Your Base44 access rules as policies, **every policy commented out**, and three helper functions they need | when you have read them |
| \`40_suggestions.sql\` | Links, required fields and repeats the data points to, **all commented out** | after loading, if you agree |

\`tables.json\` says which table each entity went to. \`base44-exit push\` and \`verify\` read it.

## Three ways to run the first three files

1. **SQL editor.** In the Supabase dashboard, open the SQL editor, paste \`00_landing.sql\`, run it,
   then the next two in order.
2. **Supabase CLI.** \`base44-exit schema --migrations supabase/migrations\` writes the three as one
   migration file. Then \`supabase db push\`.
3. **psql.** \`psql "$DATABASE_URL" -f 00_landing.sql -f 10_tables.sql -f 20_loaders.sql\`

All three files can be run again without harm. They remove nothing.

Then load the data with \`base44-exit push\`, and check it with \`base44-exit verify\`.

## Before you open anything

Until you add a policy, only the service role can read these tables. That is on purpose. In
\`30_policies.sql\` each rule from Base44 has a line in plain words above the policy that would do the
same. Take the comment marker off the ones you want. A rule this tool could not translate stays
closed and is printed as it was, for you to write.
`;

// ---------------------------------------------------------------- everything

/**
 * Generate the SQL files and the table map for an export.
 *
 * @param {object} options
 * @param {{entities: Record<string, object>}} options.profile from `profileExport`
 * @param {Record<string, object>} options.schemas entity name → schema, from `readSchemas`
 * @param {object} options.manifest the export's manifest
 * @param {string} options.usersTable the table that receives the `User` entity
 * @returns {{files: Record<string, string>, tables: object, untranslated: {entity: string, operation: string}[], fieldRules: string[]}}
 *   `files` maps a file name to its text; `tables` is the content of `tables.json`
 */
export function generateSql({ profile, schemas, manifest, usersTable }) {
  const entities = Object.keys(profile.entities);
  const taken = new Set(RESERVED_TABLES);
  if (entities.includes('User')) taken.add(usersTable);
  const names = uniqueNames(entities.filter((entity) => entity !== 'User'), taken, MAX_TABLE_NAME);
  const tables = entities.map((entity) => {
    const table = entity === 'User' ? usersTable : names.get(entity);
    return { entity, table, loader: `base44_load_${table}`, columns: decideColumns(entity, schemas[entity], profile.entities[entity]), isUsers: entity === 'User' };
  });
  const users = tables.find((table) => table.isUsers) ?? null;

  const untranslated = [];
  const fieldRules = [];
  const policies = [];
  for (const table of tables) {
    const schema = schemas[table.entity];
    const rules = Object.fromEntries(Object.entries(isObject(schema?.properties) ? schema.properties : {})
      .filter(([, property]) => isObject(property) && property.rls !== undefined && property.rls !== null)
      .map(([field, property]) => [field, property.rls]));
    for (const field of Object.keys(rules)) fieldRules.push(`${table.entity}.${field}`);
    if (table.isUsers && !isObject(schema?.rls)) {
      policies.push('', ...usersPolicySql(table));
      continue;
    }
    const translated = translateRules(table.entity, schema?.rls, { table: table.table, columns: table.columns, fieldRules: rules, guarded: table.isUsers });
    for (const one of translated.untranslated) untranslated.push({ entity: table.entity, operation: one.operation });
    policies.push('', ...translated.sql);
  }

  const files = {
    '00_landing.sql': LANDING,
    '10_tables.sql': fileOf([
      '-- base44-exit: one table per entity.',
      '--',
      '-- Each has the id Base44 gave the record, when it was made and changed and by whom, one column per',
      '-- field, and base44_extra for every value that has no column or did not fit its type.',
      '-- Row-level security is on and there is no policy: nobody but the service role reads these tables',
      '-- until you add one. Safe to run again.',
      ...tables.flatMap((table) => ['', tableSql(table)]),
    ]),
    '20_loaders.sql': fileOf([
      '-- base44-exit: the loaders.',
      '--',
      '-- select public.base44_load_<table>(p_after, p_limit) moves one batch from the landing zone into',
      '-- the table and answers {"rows": n, "last": "<id>", "done": true|false}. Call it again with',
      '-- p_after set to "last" until "done" is true. Each call is short, so none runs into a time limit.',
      '-- A loader can be run again at any time: a row that is there is updated, never doubled.',
      ...tables.flatMap((table) => ['', loaderSql(table)]),
      '',
      countsSql(tables),
      ...(users ? ['', linkSql(users)] : []),
    ]),
    '30_policies.sql': fileOf([
      '-- base44-exit: your Base44 access rules, as Postgres policies.',
      '--',
      '-- Every policy below is a comment. What does run is three small helper functions the policies',
      '-- ask about the user through, and the grant that lets a signed-in user call them. They tell a',
      '-- user their own id, role and profile fields; on their own they open no table.',
      '--',
      '-- Above each policy is what it does, in plain words, and the grant it needs. Take the comment',
      '-- marker (the two dashes and the space) off the lines you want, and run the file. Until then',
      '-- nobody but the service role reads or writes these tables.',
      '--',
      '-- The helpers are written as (select ...) in the policies so that Postgres works the answer out',
      '-- once for the query and not once for every row.',
      '',
      userHelpersSql(users),
      ...policies,
    ]),
    '40_suggestions.sql': suggestionsSql(tables, profile, schemas),
    'README.md': README,
  };

  return {
    files,
    tables: {
      format: TABLES_FORMAT,
      usersTable,
      entities: Object.fromEntries(tables.map(({ entity, table, loader, columns }) => [entity, {
        table,
        loader,
        columns: columns.map((column) => ({ field: column.field, column: column.column, type: column.pgType })),
      }])),
    },
    untranslated,
    fieldRules,
  };
}
