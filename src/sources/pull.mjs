import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { finished } from 'node:stream/promises';

import { Failure, UsageError } from '../core/errors.mjs';
import { stripNul } from '../core/exportdir.mjs';
import { readJsonl, writeFileAtomic } from '../core/fsx.mjs';
import { placeOf } from '../core/http.mjs';
import { parseB44Time, shiftB44Time, toIsoUtc } from '../core/time.mjs';
import { classifyRules, readEntityFiles, readJsonFile } from '../scan/entities.mjs';
import { VERSION } from '../version.mjs';
import { walkJoined } from './paging.mjs';

/** A later pull asks for what changed since a little before the newest change it holds. */
const LOOK_BACK_MS = 120_000;
/** How many runs the manifest remembers. */
const RUNS_KEPT = 50;
const DAY_MS = 86_400_000;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value) => (typeof value === 'string' && value !== '') || (typeof value === 'number' && Number.isFinite(value));

/** `A`, `A and B`, `A, B and C`. */
export const inWords = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
/** The same, cut short when the list is long. */
const firstFew = (names, most = 20) => (names.length <= most ? inWords(names) : `${names.slice(0, most).join(', ')} and ${names.length - most} more`);

/** A moment the way Base44 writes it: UTC, microseconds, no zone. */
const b44Time = (date) => `${date.toISOString().slice(0, -1)}000`;
/** Whether the time `a` is after the time `b`, both as Base44 wrote them. */
const isLater = (a, b) => parseB44Time(a).getTime() > parseB44Time(b).getTime();

/** Thrown inside the copy of an entity when another one has met a fault and the run must end. */
const STOPPED = new Error('stopped');

/** Append text to a file without holding it in memory, waiting whenever the disk is behind. */
function lineWriter(file, flags = 'w') {
  const stream = createWriteStream(file, { flags });
  const done = finished(stream);
  done.catch(() => {}); // reported by write or close, whichever comes first
  return {
    async write(text) {
      if (!stream.write(text)) await Promise.race([once(stream, 'drain'), done]);
    },
    async close() {
      stream.end();
      await done;
    },
  };
}

/**
 * Copy the records of a Base44 app into an export folder. Nothing is ever written to Base44.
 *
 * An entity is read to a file of its own next to its data file, and takes the data file's place
 * only once it was read to the end: a run that stops halfway leaves the previous copy as it was.
 *
 * @param {object} options
 * @param {object} options.source a door client or an Apps API client
 * @param {object} options.exp the export folder, from `openExport(dir, {create: true})`
 * @param {string[]} [options.entities] copy only these
 * @param {boolean} [options.full] read everything again, and find what was deleted on Base44
 * @param {number} [options.pageSize]
 * @param {'skip'|'cursor'} [options.paging] how to page through the door
 * @param {number} [options.concurrency] entities read at the same time
 * @param {Record<string, number>} [options.lastDays] entity → only what changed in the last N days
 * @param {object} [options.project] the exported code, to save each entity's schema (door mode)
 * @param {{door_url?: string, app_id?: string}} [options.origin] where the source reads from
 * @param {() => Date} [options.now]
 * @param {(event: object) => void} [options.onEvent]
 * @returns {Promise<{run: object, entities: Record<string, object>, warnings: string[]}>}
 */
export async function runPull({
  source,
  exp,
  entities,
  full = false,
  pageSize = 1000,
  paging = 'skip',
  concurrency = 3,
  lastDays = {},
  project,
  origin = {},
  now = () => new Date(),
  onEvent = () => {},
}) {
  const release = await exp.lock('pull');
  try {
    const { manifest } = exp;
    const viaDoor = source.kind === 'door';

    // One folder holds one app.
    const place = { door_url: origin.door_url ? placeOf(origin.door_url) : null, app_id: origin.app_id ?? null };
    const before = manifest.source;
    const moved = ['door_url', 'app_id'].some((key) => before[key] && place[key] && before[key] !== place[key]);
    if (moved && !exp.forced) {
      const from = (at) => at.door_url ?? `app ${at.app_id}`;
      throw new Failure(`${exp.shown} holds the copy of another app: it was read from ${from(before)}, and this run would read ${from(place)}.`, {
        hint: 'Copy each app into a folder of its own, with --export. If it is the same app at a new address, pass --force.',
      });
    }

    const described = await source.describe();
    const served = described.entities;
    const capabilities = described.capabilities ?? {};
    const notServed = (list) => list.filter((name) => !served.includes(name));
    const asked = entities === undefined ? served : [...new Set(entities)];
    if (notServed(asked).length > 0) {
      const unknown = notServed(asked);
      throw viaDoor
        ? new UsageError(`The door does not serve ${inWords(unknown)}.`, {
          hint: `It serves ${firstFew(served)}. To add an entity, write the door again with "base44-exit door" and replace the function in the app.`,
        })
        : new UsageError(`The app has no ${unknown.length === 1 ? 'entity' : 'entities'} called ${inWords(unknown)}.`, {
          hint: `It has ${firstFew(served)}.`,
        });
    }
    if (notServed(Object.keys(lastDays)).length > 0) {
      throw new UsageError(`--last-days names ${inWords(notServed(Object.keys(lastDays)))}, which ${viaDoor ? 'the door does not serve' : 'the app does not have'}.`, {
        hint: 'Check the spelling, on the command line and under "pull.lastDays" in base44-exit.config.json.',
      });
    }
    const names = served.filter((name) => asked.includes(name));
    // File names are given out in a fixed order, so that they do not depend on which entity ends first.
    for (const name of [...names].sort()) exp.stem(name);

    // Schemas: from the answer of the Apps API, or from the exported code.
    const restricted = new Set();
    const schemas = new Map();
    if (isObject(described.schemas)) {
      for (const name of names) if (isObject(described.schemas[name])) schemas.set(name, described.schemas[name]);
      for (const [name, schema] of schemas) {
        const rules = classifyRules(schema.rls, isObject(schema.properties) ? schema.properties : {});
        if (rules !== null && (rules.read !== 'open' || rules.field_rules.length > 0)) restricted.add(name);
      }
    } else if (project) {
      const problems = [];
      for (const entity of readEntityFiles(project, problems).entities) {
        if (!names.includes(entity.name) || !entity.file) continue;
        const parsed = readJsonFile(project, entity.file, problems);
        if (parsed.ok) schemas.set(entity.name, parsed.value);
      }
    }
    for (const [name, schema] of schemas) await writeFileAtomic(exp.schemaPath(name), `${JSON.stringify(schema, null, 2)}\n`);

    const startedAt = now();
    manifest.tool_version = VERSION;
    manifest.source = { kind: source.kind, ...place };
    await exp.save();
    onEvent({ type: 'start', source: source.kind, entities: names });

    const errors = [];
    const modes = new Set();
    const miscounted = new Map();
    const unreadable = [];
    let done = 0;
    let records = 0;
    let fault = null;
    const checkStop = () => {
      if (fault !== null) throw STOPPED;
    };

    async function copyEntity(name) {
      const prior = manifest.entities[name];
      const held = prior?.complete === true;
      const sameSource = held && prior.source === source.kind;
      const days = lastDays[name] ?? null;
      const incremental = !full && sameSource && (prior.last_days ?? null) === days;
      const mode = incremental ? 'incremental' : 'full';
      modes.add(mode);

      let since;
      if (days !== null) since = b44Time(new Date(now().getTime() - days * DAY_MS));
      if (incremental && parseB44Time(prior.watermark) !== null) {
        const from = shiftB44Time(prior.watermark, -LOOK_BACK_MS);
        if (since === undefined || isLater(from, since)) since = from;
      }
      /** Every record of the entity is read: only then can a count be compared, and a deletion be seen. */
      const whole = !incremental && since === undefined;

      const dataFile = exp.dataPath(name);
      const part = `${dataFile}.part`;
      const fresh = `${dataFile}.new`;
      onEvent({ type: 'entity-start', entity: name, mode });

      try {
        await mkdir(path.dirname(dataFile), { recursive: true });

        /** id → the last line of the part file that holds the record */
        const lastLine = new Map();
        const redacted = new Set();
        let lines = 0;
        let rereads = 0;
        let newest = null;
        let oldest = null;

        const out = lineWriter(part);
        const take = async (items, hidden = []) => {
          checkStop();
          for (const field of hidden) redacted.add(field);
          let text = '';
          for (const raw of items) {
            const record = stripNul(raw);
            if (!isObject(record) || !isId(record.id)) {
              throw new Failure(`${name}: a record came without an id.`, {
                hint: 'Every Base44 record has one. Without it, a record cannot be told from another, so this entity was not copied.',
              });
            }
            lastLine.set(record.id, lines);
            lines += 1;
            text += `${JSON.stringify(record)}\n`;
            if (parseB44Time(record.updated_date) !== null && (newest === null || isLater(record.updated_date, newest))) newest = record.updated_date;
            const created = toIsoUtc(record.created_date);
            if (created !== null && (oldest === null || created < oldest)) oldest = created;
          }
          await out.write(text);
          onEvent({ type: 'records', entity: name, records: lines });
        };

        const byPosition = async () => {
          const pages = walkJoined(async ({ skip, limit }) => {
            checkStop();
            const answer = await source.page(name, { skip, limit, updatedSince: since });
            for (const field of answer.redacted ?? []) redacted.add(field);
            return answer.items;
          }, {
            pageSize,
            onEvent: (event) => {
              rereads += 1;
              onEvent({ ...event, entity: name });
            },
          });
          for await (const items of pages) await take(items);
        };
        /** @returns {Promise<boolean>} false when the door failed at the very first cursor request */
        const byCursor = async () => {
          const seen = new Set();
          for (let cursor = null; ;) {
            checkStop();
            let answer;
            try {
              answer = await source.cursorPage(name, { cursor, limit: pageSize, updatedSince: since });
            } catch (err) {
              if (viaDoor && cursor === null && err?.code === 'door_error') return false;
              throw err;
            }
            await take(answer.items, answer.redacted);
            // Both clients give a cursor only when there is more to read.
            if (answer.next_cursor === null) return true;
            if (seen.has(answer.next_cursor)) {
              throw new Failure(`${name}: the same cursor came back twice, so the pages would go round for ever.`, {
                hint: 'Run the command again. If it stays that way, read through the door and by position: base44-exit door, and no --paging cursor.',
              });
            }
            seen.add(answer.next_cursor);
            cursor = answer.next_cursor;
          }
        };

        try {
          // The Apps API pages by cursor, except for users. The door pages by position unless asked.
          const cursorWanted = viaDoor ? paging === 'cursor' : name !== 'User';
          if (!cursorWanted) {
            await byPosition();
          } else if ((viaDoor && capabilities.cursor !== true) || !(await byCursor())) {
            onEvent({ type: 'cursor-fallback', entity: name });
            await byPosition();
          }
        } finally {
          await out.close();
        }

        // What takes the place of the data file: the records held before that were not read again
        // (unless everything was read, and what is missing is gone), then each record read, once.
        const final = lineWriter(fresh);
        const detectedAt = now().toISOString();
        let count = 0;
        let deleted = 0;
        let gone = null;
        try {
          if (held) {
            const detect = whole && sameSource;
            try {
              for await (const { value } of readJsonl(dataFile)) {
                if (lastLine.has(value?.id)) continue;
                if (!detect) {
                  await final.write(`${JSON.stringify(value)}\n`);
                  count += 1;
                } else {
                  gone ??= lineWriter(exp.deletedPath(name), 'a');
                  await gone.write(`${JSON.stringify({ id: value?.id, detected_at: detectedAt, record: value })}\n`);
                  deleted += 1;
                }
              }
            } catch (err) {
              // A damaged copy must not stand in the way of the full read that replaces it.
              if (!detect || !(err instanceof Failure)) throw err;
              unreadable.push(name);
            }
          }
          let line = 0;
          for await (const { value } of readJsonl(part)) {
            if (lastLine.get(value.id) === line) {
              await final.write(`${JSON.stringify(value)}\n`);
              count += 1;
            }
            line += 1;
          }
        } finally {
          await final.close();
          if (gone !== null) await gone.close();
        }
        checkStop();

        // A count that cannot be had leaves the question open; it does not undo the copy.
        let sourceCount = null;
        if (whole && capabilities.count === true) {
          try {
            sourceCount = await source.count(name);
          } catch (err) {
            if (!(err instanceof Failure)) throw err;
          }
        }

        await rename(fresh, dataFile);
        await rm(part, { force: true });

        const kept = held && !(whole && sameSource);
        const watermark = kept && parseB44Time(prior.watermark) !== null && (newest === null || isLater(prior.watermark, newest)) ? prior.watermark : newest;
        const firstCreated = kept && prior.first_created && (oldest === null || prior.first_created < oldest) ? prior.first_created : oldest;
        const entry = {
          count,
          watermark,
          first_created: firstCreated,
          last_updated: toIsoUtc(watermark),
          pulled_at: now().toISOString(),
          mode,
          complete: true,
          source: source.kind,
          may_be_incomplete: restricted.has(name),
          redacted_fields: [...new Set([...(kept ? prior.redacted_fields ?? [] : []), ...redacted])].sort(),
          source_count: sourceCount,
          count_match: sourceCount === null ? null : sourceCount === count,
          deleted_detected: (held ? prior.deleted_detected ?? 0 : 0) + deleted,
          rereads,
          last_days: days,
          // From which change on the folder holds the entity: null means all of it. `verify` counts with it.
          held_since: incremental ? prior.held_since ?? null : since ?? null,
          file: exp.stem(name),
        };
        manifest.entities[name] = entry;
        if (entry.count_match === false) miscounted.set(name, entry);
        done += 1;
        records += lines;
        await exp.save();
        onEvent({ type: 'entity-done', entity: name, fetched: lines, entry });
      } catch (err) {
        await rm(part, { force: true });
        await rm(fresh, { force: true });
        if (!(err instanceof Failure)) throw err;
        errors.push({ entity: name, message: err.message, ...(err.hint ? { hint: err.hint } : {}) });
        if (prior === undefined) {
          manifest.entities[name] = {
            count: 0, watermark: null, first_created: null, last_updated: null, pulled_at: null, mode, complete: false,
            source: source.kind, may_be_incomplete: restricted.has(name), redacted_fields: [], source_count: null,
            count_match: null, deleted_detected: 0, rereads: 0, last_days: days, file: exp.stem(name),
          };
        }
        onEvent({ type: 'entity-failed', entity: name, message: err.message });
      }
    }

    const queue = [...names];
    const worker = async () => {
      // After a fault, what is left of the queue ends at its first step (`checkStop`).
      while (queue.length > 0) {
        try {
          await copyEntity(queue.shift());
        } catch (err) {
          if (err !== STOPPED) fault ??= err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
    if (fault !== null) throw fault;

    const run = {
      id: `${startedAt.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`,
      command: 'pull',
      mode: modes.size === 2 ? 'mixed' : modes.has('incremental') ? 'incremental' : 'full',
      started_at: startedAt.toISOString(),
      finished_at: now().toISOString(),
      entities: done,
      records,
      errors: names.flatMap((name) => errors.filter((error) => error.entity === name)),
    };
    manifest.runs = [...manifest.runs, run].slice(-RUNS_KEPT);
    await exp.save();

    const warnings = [];
    const incomplete = names.filter((name) => restricted.has(name));
    if (incomplete.length > 0) {
      warnings.push(`${inWords(incomplete)} may be incomplete: the access rules of the app decide which records this token can read. ` +
        'The door reads every record: base44-exit door');
    }
    for (const name of names) {
      const entry = miscounted.get(name);
      if (entry) {
        warnings.push(`${name}: Base44 counts ${entry.source_count} records and the copy holds ${entry.count}. Records were probably added or ` +
          'deleted while they were read: run the pull again in a quiet moment.');
      }
      if (unreadable.includes(name)) {
        warnings.push(`${name}: the copy held before could not be read, so it was replaced without looking for records deleted on Base44.`);
      }
    }
    return { run, entities: manifest.entities, warnings };
  } finally {
    await release();
  }
}
