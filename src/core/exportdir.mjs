import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';

import { VERSION } from '../version.mjs';
import { Failure } from './errors.mjs';
import { writeFileAtomic } from './fsx.mjs';
import { gitignoreEntry, listedInGitignore } from './gitignore.mjs';

/** The layout of an export folder. A folder written in another format is not touched. */
export const EXPORT_FORMAT = 'base44-exit/export@1';

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The same value without NUL characters, in texts and in field names at any depth. Postgres cannot
 * store that character, and it is the one change made to a record on its way to the export folder.
 * A value that holds none is handed back as it is, not copied.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
export function stripNul(value) {
  if (typeof value === 'string') return value.includes('\u0000') ? value.replaceAll('\u0000', '') : value;
  if (Array.isArray(value)) {
    let changed = false;
    const copy = value.map((item) => {
      const clean = stripNul(item);
      if (clean !== item) changed = true;
      return clean;
    });
    return changed ? copy : value;
  }
  if (isObject(value)) {
    let changed = false;
    const copy = {};
    for (const [key, item] of Object.entries(value)) {
      const cleanKey = stripNul(key);
      const clean = stripNul(item);
      if (cleanKey !== key || clean !== item) changed = true;
      copy[cleanKey] = clean;
    }
    return changed ? copy : value;
  }
  return value;
}

/** A path the way a message shows it: from the working folder when it lies inside it. */
function shownPath(dir, cwd) {
  const rel = path.relative(cwd, dir);
  if (rel === '') return '.';
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return dir;
  return rel.split(path.sep).join('/');
}

/** The folder of the git repository that `dir` lies in, or null. `dir` need not exist yet. */
function gitRootOf(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, '.git'))) return at;
    if (path.dirname(at) === at) return null;
  }
}

/** Ask git whether it ignores a path: true, false, or null when git cannot say (it is not installed). */
function askGit(root, rel) {
  const { status } = spawnSync('git', ['-C', root, 'check-ignore', '-q', rel], { stdio: 'ignore' });
  return status === 0 ? true : status === 1 ? false : null;
}

/**
 * An export holds personal data. Inside a git repository it is accepted only where git ignores it,
 * so that a commit cannot pick it up by accident.
 *
 * @param {string} dir the export folder, absolute; it need not exist yet
 * @param {{force?: boolean, cwd?: string, git?: (root: string, rel: string) => boolean|null}} [options]
 *   `git` answers whether a path of the repository is ignored, or null when it cannot say
 */
export async function ensureSafeLocation(dir, { force = false, cwd = process.cwd(), git = askGit } = {}) {
  const root = gitRootOf(dir);
  if (root === null || force) return;
  const rel = path.relative(root, path.join(dir, 'manifest.json')).split(path.sep).join('/');
  if (git(root, rel) ?? (await listedInGitignore(root, rel))) return;

  const entry = gitignoreEntry(root, dir, { folder: true });
  throw new Failure(`${shownPath(dir, cwd)} is inside a git repository that does not ignore it.`, {
    hint: 'An export holds personal data and must not be committed. ' +
      (entry === null
        ? 'Pass a folder of its own with --export'
        : `Add the line ${entry} to the .gitignore of the repository ("base44-exit init" does it)`) +
      ', or pass --force to use the folder as it is.',
  });
}

const PLAIN_STEM = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
/** Names Windows keeps for itself, whatever follows the dot. */
const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** A file name for an entity whose own name cannot be one: what is plain in it, and a mark of its own. */
function markedStem(entity) {
  const plain = entity.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^-+/, '').slice(0, 60);
  return `${plain === '' ? 'entity' : plain}~${createHash('sha256').update(entity).digest('hex').slice(0, 10)}`;
}

function readManifest(text, shown) {
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw new Failure(`${shown}/manifest.json cannot be read as JSON.`, {
      hint: 'The file may have been cut short or edited by hand. Move the folder away and run "base44-exit pull" again.',
    });
  }
  if (!isObject(manifest) || typeof manifest.format !== 'string' || !manifest.format.startsWith('base44-exit/export@')) {
    throw new Failure(`${shown}/manifest.json is not the manifest of an export folder.`, {
      hint: 'Pass the export folder with --export.',
    });
  }
  if (manifest.format !== EXPORT_FORMAT) {
    throw new Failure(`${shown} was written in the format ${manifest.format}; this version of base44-exit reads ${EXPORT_FORMAT}.`, {
      hint: 'The folder comes from a newer version of base44-exit. Use that version, or pull into a new folder with --export.',
    });
  }
  if (!isObject(manifest.entities) || !isObject(manifest.source) || !Array.isArray(manifest.runs)) {
    throw new Failure(`${shown}/manifest.json lacks parts that every export folder has.`, {
      hint: 'The file was probably edited by hand. Move the folder away and run "base44-exit pull" again.',
    });
  }
  return manifest;
}

/**
 * Open an export folder: the manifest, the path of every file in it, and the lock that keeps two
 * runs from writing to it at once. Opening writes nothing.
 *
 * @param {string} dir absolute path
 * @param {object} [options]
 * @param {boolean} [options.create] accept a folder that is new or empty, and check where it lies
 * @param {boolean} [options.force] the user's word that the folder may be used as it is
 * @param {string} [options.cwd] the working folder, for the paths in messages
 * @param {() => Date} [options.now]
 * @param {(root: string, rel: string) => boolean|null} [options.git] see `ensureSafeLocation`
 */
export async function openExport(dir, { create = false, force = false, cwd = process.cwd(), now = () => new Date(), git } = {}) {
  const shown = shownPath(dir, cwd);
  const manifestFile = path.join(dir, 'manifest.json');

  let text = null;
  try {
    text = await readFile(manifestFile, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err;
  }

  let manifest;
  if (text !== null) {
    manifest = readManifest(text, shown);
  } else {
    if (!create) {
      throw new Failure(`There is no export in ${shown}.`, {
        hint: 'Run "base44-exit pull" first, or pass the export folder with --export.',
      });
    }
    let inside = [];
    try {
      inside = await readdir(dir);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    // Hidden files that a computer leaves around do not make a folder somebody's.
    if (inside.some((name) => !name.startsWith('.'))) {
      throw new Failure(`${shown} is not empty and is not an export folder.`, {
        hint: 'Pass a new or an empty folder with --export.',
      });
    }
    const at = now().toISOString();
    manifest = {
      format: EXPORT_FORMAT,
      tool_version: VERSION,
      created_at: at,
      updated_at: at,
      source: { kind: null, door_url: null, app_id: null },
      entities: {},
      runs: [],
    };
  }
  if (create) await ensureSafeLocation(dir, { force, cwd, ...(git ? { git } : {}) });

  /** entity → file name without extension, for the entities that have no manifest entry yet */
  const chosen = new Map();
  const stemOf = (entity) => {
    const kept = manifest.entities[entity]?.file;
    if (typeof kept === 'string' && kept !== '') return kept;
    if (chosen.has(entity)) return chosen.get(entity);
    const taken = new Set([...chosen.values(), ...Object.values(manifest.entities).map((entry) => entry?.file)]
      .filter((stem) => typeof stem === 'string').map((stem) => stem.toLowerCase()));
    const fits = PLAIN_STEM.test(entity) && entity.length <= 80 && !RESERVED.test(entity) && !taken.has(entity.toLowerCase());
    const stem = fits ? entity : markedStem(entity);
    chosen.set(entity, stem);
    return stem;
  };

  let saving = Promise.resolve();
  const lockFile = path.join(dir, '.lock');

  return {
    dir,
    shown,
    manifest,
    /** Whether the user said the folder may be used as it is (--force). */
    forced: force,

    /** Write the manifest. Calls made at the same time are written one after the other. */
    save() {
      const write = () => {
        manifest.updated_at = now().toISOString();
        return writeFileAtomic(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
      };
      saving = saving.then(write, write);
      return saving;
    },

    /**
     * The file name of an entity, without extension: its own name when that is a plain one, a
     * marked one otherwise. It is kept in the manifest (`file`), so it never changes.
     */
    stem: stemOf,
    dataPath: (entity) => path.join(dir, 'data', `${stemOf(entity)}.jsonl`),
    deletedPath: (entity) => path.join(dir, 'data', `${stemOf(entity)}.deleted.jsonl`),
    schemaPath: (entity) => path.join(dir, 'schemas', `${stemOf(entity)}.json`),

    /**
     * Take the folder for one run. A lock left by a process of this computer that has ended is
     * taken over; any other lock is somebody's.
     *
     * @param {string} [command]
     * @returns {Promise<() => Promise<void>>} call it to give the folder back
     */
    async lock(command = 'pull') {
      await mkdir(dir, { recursive: true });
      const mine = JSON.stringify({ pid: process.pid, host: hostname(), started_at: now().toISOString(), command });
      for (let attempt = 0; ; attempt += 1) {
        try {
          await writeFile(lockFile, mine, { flag: 'wx' });
          break;
        } catch (err) {
          if (err?.code !== 'EEXIST') throw err;
        }
        let held = null;
        try {
          held = JSON.parse(await readFile(lockFile, 'utf8'));
        } catch {
          // gone in the meantime, or not something this tool wrote
        }
        const judged = isObject(held) && Number.isInteger(held.pid) && held.pid > 0 && held.host === hostname();
        if (judged && attempt === 0 && !isRunning(held.pid)) {
          await rm(lockFile, { force: true });
          continue;
        }
        const ifNone = `If no other run is active, delete ${shown}/.lock and run the command again.`;
        if (judged) {
          throw new Failure(`Another base44-exit is working in this export folder (process ${held.pid}${typeof held.started_at === 'string' ? `, since ${held.started_at}` : ''}).`, {
            hint: `Wait for it to end. ${ifNone}`,
          });
        }
        throw new Failure('Another base44-exit may be working in this export folder: it holds a lock that this computer cannot check.', {
          hint: ifNone,
        });
      }
      return async () => {
        let current = null;
        try {
          current = await readFile(lockFile, 'utf8');
        } catch {
          // already gone
        }
        if (current === mine) await rm(lockFile, { force: true });
      };
    },
  };
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // No such process. Anything else (not allowed to signal it) means it is there.
    return err?.code !== 'ESRCH';
  }
}
