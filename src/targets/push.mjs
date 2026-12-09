// Load an export folder into a Supabase project: the records into the landing zone, the files into
// a bucket, the typed tables through their loaders, and one account per user. Every step can be
// run again: records are matched by entity and Base44 id, files by their address, accounts by email.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { Failure, UsageError } from '../core/errors.mjs';
import { readJsonl, writeFileAtomic } from '../core/fsx.mjs';
import { toIsoUtc } from '../core/time.mjs';

/** Rows in one request, at most. */
export const MAX_ROWS = 500;
/** Bytes in one request, at most. A record larger than this travels alone. */
export const MAX_BYTES = 4 * 1024 * 1024;
/** Rows a loader moves in one call. Each call must end within the function's time limit. */
export const LOADER_ROWS = 1000;
/** Files uploaded at the same time. */
const UPLOADS_AT_ONCE = 4;

const EMAIL = /^[^\s@,;:<>]+@[^\s@,;:<>]+\.[^\s@,;:<>.]+$/;
const noop = () => {};

async function readLines(file) {
  const found = [];
  if (!existsSync(file)) return found;
  for await (const { value } of readJsonl(file)) found.push(value);
  return found;
}

/** Send rows in requests that stay under both limits. */
async function inBatches(rows, send) {
  let batch = [];
  let bytes = 2;
  for await (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (batch.length > 0 && (batch.length >= MAX_ROWS || bytes + size > MAX_BYTES)) {
      await send(batch);
      batch = [];
      bytes = 2;
    }
    batch.push(row);
    bytes += size;
  }
  if (batch.length > 0) await send(batch);
}

const time = (value) => (typeof value === 'string' ? toIsoUtc(value) ?? null : null);

/**
 * @param {object} options
 * @param {object} options.exp the export folder, from `openExport`
 * @param {object} options.supabase from `createSupabase`
 * @param {string[]} [options.entities] load only these; all of them when left out
 * @param {boolean} [options.users] also create an account for every user and link the profiles
 * @param {boolean} [options.files] also upload the downloaded files
 * @param {string} options.bucket
 * @param {boolean} [options.privateBucket] make the bucket private and leave the addresses in the data alone
 * @param {boolean} [options.dryRun] read and count, change nothing
 * @param {boolean} [options.skipLoaders] fill the landing zone only
 * @param {(event: object) => void} [options.onEvent]
 * @returns {Promise<{dry_run: boolean, records: number, deleted_marked: number, loaders: Record<string, number>,
 *   users?: {created: number, existing: number, invalid: number, would_create: number, linked: number},
 *   files?: {uploaded: number, skipped: number}}>}
 */
export async function runPush({ exp, supabase, entities, users = false, files = false, bucket, privateBucket = false, dryRun = false, skipLoaders = false, onEvent = noop }) {
  const sqlDir = `${exp.shown}/sql`;
  let tables;
  try {
    tables = JSON.parse(await readFile(path.join(exp.dir, 'sql', 'tables.json'), 'utf8'));
  } catch {
    throw new Failure(`${sqlDir}/tables.json is missing or cannot be read.`, { hint: 'Run "base44-exit schema" first: it writes the SQL and that file.' });
  }

  const known = Object.keys(exp.manifest.entities).filter((entity) => tables.entities[entity]).sort();
  const unknown = (entities ?? []).filter((entity) => !known.includes(entity));
  if (unknown.length > 0) {
    throw new UsageError(`The export has no entity called ${unknown.join(', ')}.`, { hint: `It has: ${known.join(', ')}` });
  }
  const chosen = entities ? known.filter((entity) => entities.includes(entity)) : known;
  if (users && !known.includes('User')) throw new Failure('This export has no User entity, so there is nobody to create an account for.');
  const fileList = path.join(exp.dir, 'files.jsonl');
  if (files && !existsSync(fileList)) {
    throw new Failure(`${exp.shown} holds no list of files.`, { hint: 'Run "base44-exit files" first: it downloads the files that --files uploads.' });
  }

  if (!await supabase.tableExists('base44_records')) {
    throw new Failure('The landing zone is not in this database yet: there is no table public.base44_records.', {
      hint: `Run ${sqlDir}/00_landing.sql, 10_tables.sql and 20_loaders.sql first: paste them into the SQL editor of the dashboard, `
        + 'or run "base44-exit schema --migrations supabase/migrations" and then "supabase db push", or use psql. '
        + `${sqlDir}/README.md has the steps.`,
    });
  }

  const release = dryRun ? noop : await exp.lock('push');
  try {
    const result = { dry_run: dryRun, records: 0, deleted_marked: 0, loaders: {} };

    // ---- the records, as Base44 sent them
    for (const entity of chosen) {
      const seen = new Set();
      let done = 0;
      async function* rows() {
        for await (const { value } of readJsonl(exp.dataPath(entity))) {
          // The export holds no NUL character, which Postgres could not store: pull took them out.
          const record = value;
          if (record === null || typeof record !== 'object' || record.id === undefined || record.id === null) continue;
          seen.add(String(record.id));
          yield {
            entity,
            base44_id: String(record.id),
            data: record,
            base44_created_at: time(record.created_date),
            base44_updated_at: time(record.updated_date),
            deleted_at: null,
          };
        }
      }
      await inBatches(rows(), async (batch) => {
        if (!dryRun) await supabase.upsert('base44_records', batch, 'entity,base44_id', `sending the records of ${entity}`);
        done += batch.length;
        onEvent({ type: 'records', entity, done });
      });
      result.records += done;

      // ---- what a full pull found gone from Base44
      const gone = [...new Set((await readLines(exp.deletedPath(entity))).map((line) => String(line?.id)))].filter((id) => !seen.has(id));
      for (let i = 0; i < gone.length && !dryRun; i += MAX_ROWS) {
        result.deleted_marked += await supabase.rpc('base44_mark_deleted', { p_entity: entity, p_ids: gone.slice(i, i + MAX_ROWS) }) ?? 0;
      }
    }

    // ---- the files, before the loaders: the loaders write the new addresses into the tables
    if (files) {
      const list = await readLines(fileList);
      const ready = list.filter((file) => file.status === 'ok' && typeof file.path === 'string');
      const todo = ready.filter((file) => file.uploaded?.bucket !== bucket || (file.uploaded.public_url === null) !== privateBucket);
      result.files = { uploaded: dryRun ? 0 : todo.length, skipped: ready.length - todo.length, ...(dryRun ? { would_upload: todo.length } : {}) };
      if (!dryRun) {
        await supabase.ensureBucket(bucket, { public: !privateBucket });
        let next = 0;
        let uploaded = 0;
        const worker = async () => {
          while (next < todo.length) {
            const file = todo[next];
            next += 1;
            const name = file.path.replace(/^files\//, '');
            await supabase.uploadObject(bucket, name, await readFile(path.join(exp.dir, file.path)), file.content_type);
            file.uploaded = { bucket, path: name, public_url: privateBucket ? null : supabase.publicUrl(bucket, name) };
            uploaded += 1;
            onEvent({ type: 'file', done: uploaded, todo: todo.length });
          }
        };
        try {
          await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, worker));
        } finally {
          // What was uploaded is written down even when a later file fails, so it is not sent again.
          if (uploaded > 0) await writeFileAtomic(fileList, list.map((file) => `${JSON.stringify(file)}\n`).join(''));
        }
        await inBatches(list.map((file) => ({
          source_url: file.source_url,
          path: file.uploaded?.bucket === bucket ? file.uploaded.path : null,
          public_url: file.uploaded?.bucket === bucket ? file.uploaded.public_url : null,
          content_type: file.content_type ?? null,
          bytes: file.bytes ?? null,
          status: file.status ?? null,
          error: file.error ?? null,
        })), (batch) => supabase.upsert('base44_files', batch, 'source_url', 'recording the files'));
        const refs = (await readLines(path.join(exp.dir, 'file-refs.jsonl')))
          .map((ref) => ({ entity: ref.entity, base44_id: String(ref.id), source_url: ref.source_url }));
        await inBatches(refs, (batch) => supabase.upsert('base44_file_refs', batch, 'entity,base44_id,source_url', 'recording where the files are used'));
      }
    }

    // ---- the typed tables
    if (!dryRun && !skipLoaders) {
      for (const entity of chosen) {
        const { loader } = tables.entities[entity];
        let after = null;
        let total = 0;
        for (;;) {
          let answer;
          try {
            answer = await supabase.rpc(loader, { p_after: after, p_limit: LOADER_ROWS });
          } catch (err) {
            if (err?.code === 'no_function') err.hint = `Run ${sqlDir}/20_loaders.sql again: the SQL changes when the entities do. Then run push again.`;
            throw err;
          }
          total += answer?.rows ?? 0;
          onEvent({ type: 'loaded', entity, done: total });
          if (answer?.done !== false || answer.last === null || answer.last === after) break;
          after = answer.last;
        }
        result.loaders[entity] = total;
      }
    }

    // ---- one account per user
    if (users) {
      const counts = { created: 0, existing: 0, invalid: 0, would_create: 0, linked: 0 };
      const taken = new Set((await supabase.listAuthUsers()).map((user) => String(user.email ?? '').toLowerCase()));
      for await (const { value } of readJsonl(exp.dataPath('User'))) {
        const email = typeof value?.email === 'string' ? value.email.trim() : '';
        if (!EMAIL.test(email)) counts.invalid += 1;
        else if (taken.has(email.toLowerCase())) counts.existing += 1;
        else {
          taken.add(email.toLowerCase());
          if (dryRun) counts.would_create += 1;
          else {
            const metadata = { base44_id: String(value.id), ...(typeof value.full_name === 'string' ? { full_name: value.full_name } : {}) };
            const made = await supabase.createAuthUser({ email, metadata });
            counts[made.created ? 'created' : 'existing'] += 1;
          }
          onEvent({ type: 'user', done: counts.created + counts.would_create });
        }
      }
      if (!dryRun) counts.linked = await supabase.rpc('base44_link_profiles') ?? 0;
      result.users = counts;
    }
    return result;
  } finally {
    await release();
  }
}
