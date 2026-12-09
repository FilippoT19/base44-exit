import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SAMPLE_APP_DIR, startMockBase44 } from '../../examples/mock-base44/server.mjs';
import { openExport } from '../../src/core/exportdir.mjs';
import { openProject } from '../../src/scan/project.mjs';
import { createDoorClient } from '../../src/sources/door.mjs';
import { renderDoor } from '../../src/sources/doorfile.mjs';
import { runFiles } from '../../src/sources/filecopy.mjs';
import { runPull } from '../../src/sources/pull.mjs';
import { VERSION } from '../../src/version.mjs';

/** The moment the sample data is made for, unless a test says otherwise. */
export const SAMPLE_NOW = new Date('2026-12-01T12:00:00.000Z');
/** The key of the stand-in's door. Not a real secret: it exists only in these tests. */
export const DOOR_KEY = 'door-key-for-tests-0123456789abcdef';

const noWait = async () => {};

/**
 * A small export folder that holds exactly these records, written by a pull like any other. A
 * record without `updated_date` gets one. The caller removes the folder.
 *
 * @param {string} dir an empty or missing folder
 * @param {Record<string, object[]>} tables entity name → records
 * @param {{now?: Date, schemas?: Record<string, object>}} [options] `schemas` are written as the entity files would be
 * @returns {Promise<object>} the export, opened
 */
export async function makeSmallExport(dir, tables, { now = SAMPLE_NOW, schemas = {} } = {}) {
  const held = Object.fromEntries(Object.entries(tables).map(([entity, list]) => [entity, list.map((record, i) => ({
    updated_date: `2026-06-01T10:00:${String(i % 60).padStart(2, '0')}.000000`,
    ...record,
  }))]));
  const source = {
    kind: 'door',
    describe: async () => ({ entities: Object.keys(held), capabilities: { count: false, cursor: false, skip: true }, schemas }),
    page: async (entity, { skip, limit }) => ({ items: held[entity].slice(skip, skip + limit), redacted: [] }),
  };
  const pulled = await runPull({ source, exp: await openExport(dir, { create: true, now: () => now }), now: () => now });
  if (pulled.run.errors.length > 0) throw new Error(`the small export could not be written: ${JSON.stringify(pulled.run.errors)}`);
  return openExport(dir, { now: () => now });
}

/**
 * The sample app, copied into a new export folder the way a user would: the stand-in for Base44 is
 * started, the door is installed in it, and a full pull runs through the door.
 *
 * @param {{now?: Date, withFiles?: boolean}} [options] `withFiles` also downloads the files the records point to
 * @returns {Promise<{dir: string, mock: object, source: object, pulled: object, files?: object, cleanup: () => Promise<void>}>}
 *   `source` is the door client, for more pulls; `files` is what `runFiles` returned; `cleanup` stops the
 *   stand-in and removes the folder
 */
export async function makeSampleExport({ now = SAMPLE_NOW, withFiles = false } = {}) {
  const mock = await startMockBase44({ now });
  mock.setDoor(renderDoor({ entities: mock.store.entities(), version: VERSION }), DOOR_KEY);
  const dir = await mkdtemp(path.join(tmpdir(), 'b44x-export-'));
  const cleanup = async () => {
    await mock.close();
    await rm(dir, { recursive: true, force: true });
  };
  try {
    const source = createDoorClient({ url: mock.doorUrl, key: DOOR_KEY, sleep: noWait });
    const exp = await openExport(dir, { create: true, now: () => now });
    const pulled = await runPull({
      source,
      exp,
      full: true,
      project: await openProject(SAMPLE_APP_DIR),
      origin: { door_url: mock.doorUrl },
      now: () => now,
    });
    const files = withFiles
      ? await runFiles({ exp: await openExport(dir), hostMap: mock.hostMap, sleep: noWait, now: () => now })
      : undefined;
    return { dir, mock, source, pulled, files, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
