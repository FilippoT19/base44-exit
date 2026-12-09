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
