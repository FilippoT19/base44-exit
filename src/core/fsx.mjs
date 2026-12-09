import { randomBytes } from 'node:crypto';
import { createReadStream, readdirSync } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { Failure } from './errors.mjs';

/**
 * List every file under a folder, as sorted paths relative to it, with forward slashes.
 * Folders named in `skipDirs` are not entered. Symbolic links are not followed.
 *
 * @param {string} dir
 * @param {{skipDirs?: string[]}} [options]
 * @returns {string[]}
 */
export function walk(dir, { skipDirs = [] } = {}) {
  const skip = new Set(skipDirs);
  const found = [];
  const visit = (abs, rel) => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) visit(path.join(abs, entry.name), childRel);
      } else if (entry.isFile()) {
        found.push(childRel);
      }
    }
  };
  visit(dir, '');
  return found.sort();
}

const isBlank = (text) => text.length === 0 || !/\S/.test(text);

function parseLine(text, file, line) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Failure(`${file}: line ${line} is not valid JSON.`, {
      hint: 'The file may have been cut short or edited by hand. Running "base44-exit pull --full" writes it again.',
    });
  }
}

/**
 * Read a JSON Lines file one record at a time. Blank lines are skipped; a missing file yields nothing.
 * Lines are split on the newline character only, so a record may contain any other character.
 *
 * @param {string} file
 * @returns {AsyncGenerator<{line: number, value: any}>}
 */
export async function* readJsonl(file) {
  if (!(await exists(file))) return;
  let rest = '';
  let line = 0;
  for await (const chunk of createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 })) {
    const text = rest === '' ? chunk : rest + chunk;
    let from = 0;
    for (;;) {
      const newline = text.indexOf('\n', from);
      if (newline === -1) break;
      line++;
      const one = text.slice(from, newline);
      from = newline + 1;
      if (!isBlank(one)) yield { line, value: parseLine(one, file, line) };
    }
    rest = text.slice(from);
  }
  if (!isBlank(rest)) yield { line: line + 1, value: parseLine(rest, file, line + 1) };
}

/**
 * Count the records of a JSON Lines file (its non-blank lines). A missing file has none.
 *
 * @param {string} file
 * @returns {Promise<number>}
 */
export async function countLines(file) {
  if (!(await exists(file))) return 0;
  let count = 0;
  let pending = false;
  for await (const chunk of createReadStream(file)) {
    for (let k = 0; k < chunk.length; k++) {
      const byte = chunk[k];
      if (byte === 10) {
        if (pending) count++;
        pending = false;
      } else if (byte !== 32 && byte !== 9 && byte !== 13) {
        pending = true;
      }
    }
  }
  return pending ? count + 1 : count;
}

/**
 * Write a file so that a reader never sees it half-written: the data goes to a temporary file in
 * the same folder, which is then renamed over the target.
 *
 * @param {string} file
 * @param {string|Buffer} data
 * @param {{mode?: number}} [options] `mode` sets who may read the file, from the moment it exists
 */
export async function writeFileAtomic(file, data, { mode } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(temp, data, mode === undefined ? undefined : { mode });
    await rename(temp, file);
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}
