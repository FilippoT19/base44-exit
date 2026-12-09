// What the copied data really holds: how many records, when they last changed, and for every field
// how often it is filled, which types appear, and what its values point to. Counts only: no value
// of a record leaves this module.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { readJsonl } from '../core/fsx.mjs';
import { parseB44Time } from '../core/time.mjs';
import { classifyUrl, extractUrls } from '../sources/fileurls.mjs';

/** The fields Base44 puts on every record. They become columns of their own and are not profiled. */
export const BUILT_IN_FIELDS = Object.freeze(['id', 'created_date', 'updated_date', 'created_by', 'created_by_id', 'is_sample']);
const BUILT_IN = new Set(BUILT_IN_FIELDS);

const DAY_MS = 86_400_000;
const DATETIME = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?$/i;
const DATE = /^\d{4}-\d\d-\d\d$/;
const EMAIL = /^[^\s@,;:<>]+@[^\s@,;:<>]+\.[^\s@,;:<>.]+$/;
const URL_WHOLE = /^https?:\/\/\S+$/i;
const HTML_ENTITY = /&(?:amp|lt|gt|quot|apos|nbsp|copy|reg|euro|hellip|mdash|ndash|[lr]squo|[lr]dquo|#\d{1,7}|#x[0-9a-f]{1,6});/i;
const PLACEHOLDERS = new Set(['n/a', '-', '--', 'none', 'null', 'undefined', 'tbd']);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isEmpty = (value) => value === null
  || (typeof value === 'string' && value.trim() === '')
  || (Array.isArray(value) && value.length === 0)
  || (isObject(value) && Object.keys(value).length === 0);

/** A short stand-in for a value, to tell values apart without keeping long texts in memory. */
function fingerprint(value) {
  const text = String(value);
  return `${typeof value}:${text.length > 64 ? createHash('sha1').update(text).digest('hex') : text}`;
}

function newField(declared) {
  return {
    declared,
    present: 0,
    nonEmpty: 0,
    types: { string: 0, number: 0, integer: 0, boolean: 0, array: 0, object: 0, null: 0 },
    maxLength: null,
    looks: { datetime: 0, date: 0, email: 0, url: 0, file_url: 0, html_entities: 0, placeholder: 0 },
    seen: new Set(),
    scalars: 0,
    idOf: 0,
    idHits: new Map(),
    emailOf: 0,
    emailHits: new Map(),
  };
}

/**
 * The candidate with the most hits, when it has at least `share` of `of`, and `of` is at least
 * five. Between candidates with the same hits, the larger one (by `sizeOf`) wins.
 */
function best(hits, of, share, sizeOf = () => 0) {
  let top = null;
  for (const [key, matched] of hits) {
    if (top === null || matched > top.matched || (matched === top.matched && sizeOf(key) > sizeOf(top.key))) top = { key, matched };
  }
  return top !== null && of >= 5 && top.matched >= of * share ? top : null;
}

/** The fields an entity declares, in the order of its schema; none when there is no schema to read. */
async function declaredFields(file) {
  try {
    const schema = JSON.parse(await readFile(file, 'utf8'));
    return isObject(schema?.properties) ? Object.keys(schema.properties).filter((name) => !BUILT_IN.has(name)) : [];
  } catch {
    return [];
  }
}

/**
 * Profile the records of an export folder. Reads the folder twice (first ids and emails, then the
 * fields) and writes nothing.
 *
 * @param {object} exp the export folder, from `openExport`
 * @param {{now: Date, dormantDays: number}} options an entity without a change for `dormantDays` is dormant
 * @returns {Promise<{generated_at: string, entities: Record<string, {rows: number, first_created: string|null,
 *   last_updated: string|null, status: 'active'|'dormant'|'empty', sample_rows: number, fields: Record<string, object>}>}>}
 *   every field: `{declared, present, non_empty, types, max_length, looks, distinct, duplicates, ref?, email_ref?}`
 */
export async function profileExport(exp, { now, dormantDays }) {
  const names = Object.keys(exp.manifest.entities).sort();

  // 1. Whose id is whose, and which fields hold emails.
  const idOwner = new Map();
  const emailFields = new Map();
  for (const entity of names) {
    for await (const { value: record } of readJsonl(exp.dataPath(entity))) {
      if (!isObject(record)) continue;
      idOwner.set(record.id, entity);
      for (const [name, value] of Object.entries(record)) {
        if (BUILT_IN.has(name) || typeof value !== 'string' || !EMAIL.test(value.trim())) continue;
        const key = JSON.stringify([entity, name]);
        let held = emailFields.get(key);
        if (held === undefined) emailFields.set(key, held = { entity, field: name, count: 0, emails: new Set() });
        held.count += 1;
        held.emails.add(value.trim().toLowerCase());
      }
    }
  }
  // Others point to a field that holds each email once, or nearly: a key, not a mention.
  const emailKeys = [...emailFields].filter(([, held]) => held.emails.size >= held.count * 0.95);

  // 2. The fields.
  const cutoff = now.getTime() - dormantDays * DAY_MS;
  const entities = {};
  for (const entity of names) {
    const fields = new Map();
    for (const name of await declaredFields(exp.schemaPath(entity))) fields.set(name, newField(true));
    let rows = 0;
    let first = null;
    let last = null;
    let sampleRows = 0;

    for await (const { value: record } of readJsonl(exp.dataPath(entity))) {
      rows += 1;
      if (!isObject(record)) continue;
      const created = parseB44Time(record.created_date)?.getTime() ?? null;
      const updated = parseB44Time(record.updated_date)?.getTime() ?? null;
      if (created !== null && (first === null || created < first)) first = created;
      if (updated !== null && (last === null || updated > last)) last = updated;
      if (record.is_sample === true) sampleRows += 1;

      for (const [name, value] of Object.entries(record)) {
        if (BUILT_IN.has(name)) continue;
        let field = fields.get(name);
        if (field === undefined) fields.set(name, field = newField(false));
        field.present += 1;
        const empty = isEmpty(value);
        if (!empty) field.nonEmpty += 1;

        if (value === null) field.types.null += 1;
        else if (Array.isArray(value)) field.types.array += 1;
        else if (typeof value === 'object') field.types.object += 1;
        else if (typeof value === 'number') {
          field.types.number += 1;
          if (Number.isInteger(value)) field.types.integer += 1;
        } else if (typeof value === 'boolean') field.types.boolean += 1;
        else if (typeof value === 'string') field.types.string += 1;
        if (empty) continue;

        if (typeof value !== 'object') {
          field.scalars += 1;
          field.seen.add(fingerprint(value));
        }
        if (extractUrls(value).some((url) => classifyUrl(url).kind === 'base44-file')) field.looks.file_url += 1;

        for (const id of Array.isArray(value) ? value : [value]) {
          if (typeof id !== 'string') continue;
          field.idOf += 1;
          const owner = idOwner.get(id);
          if (owner !== undefined) field.idHits.set(owner, (field.idHits.get(owner) ?? 0) + 1);
        }

        if (typeof value !== 'string') continue;
        const text = value.trim();
        if (field.maxLength === null || value.length > field.maxLength) field.maxLength = value.length;
        if (DATETIME.test(text) && parseB44Time(text) !== null) field.looks.datetime += 1;
        if (DATE.test(text) && parseB44Time(text) !== null) field.looks.date += 1;
        if (URL_WHOLE.test(text)) field.looks.url += 1;
        if (HTML_ENTITY.test(text)) field.looks.html_entities += 1;
        if (PLACEHOLDERS.has(text.toLowerCase())) field.looks.placeholder += 1;
        field.emailOf += 1;
        if (EMAIL.test(text)) {
          field.looks.email += 1;
          const email = text.toLowerCase();
          for (const [key, held] of emailKeys) {
            if ((held.entity !== entity || held.field !== name) && held.emails.has(email)) field.emailHits.set(key, (field.emailHits.get(key) ?? 0) + 1);
          }
        }
      }
    }

    const profiled = {};
    for (const [name, field] of fields) {
      const distinct = field.seen.size;
      const ref = best(field.idHits, field.idOf, 0.9);
      const emailRef = best(field.emailHits, field.emailOf, 0.8, (key) => emailFields.get(key).emails.size);
      profiled[name] = {
        declared: field.declared,
        present: field.present,
        non_empty: field.nonEmpty,
        types: field.types,
        max_length: field.maxLength,
        looks: field.looks,
        distinct,
        // Nearly every value its own: the few that repeat stand in the way of a unique key.
        duplicates: distinct < field.scalars && distinct >= field.scalars * 0.95 ? field.scalars - distinct : null,
        ...(ref === null ? {} : { ref: { entity: ref.key, matched: ref.matched, of: field.idOf } }),
        ...(emailRef === null ? {} : { email_ref: { entity: emailFields.get(emailRef.key).entity, field: emailFields.get(emailRef.key).field, matched: emailRef.matched, of: field.emailOf } }),
      };
    }
    entities[entity] = {
      rows,
      first_created: first === null ? null : new Date(first).toISOString(),
      last_updated: last === null ? null : new Date(last).toISOString(),
      status: rows === 0 ? 'empty' : last === null || last < cutoff ? 'dormant' : 'active',
      sample_rows: sampleRows,
      fields: profiled,
    };
  }
  return { generated_at: now.toISOString(), entities };
}
