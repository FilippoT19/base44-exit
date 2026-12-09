import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** `.env`, `/.env` and `out`, `out/`, `/out/` are read the same way by git, for what matters here. */
const plain = (line) => line.trim().replace(/^\//, '').replace(/\/$/, '');

/**
 * How a file or a folder is written in the .gitignore of `dir`: its path from there, with forward
 * slashes, and a slash at the end for a folder. `null` when it is `dir` itself or lies outside it,
 * because a .gitignore has no say there.
 *
 * @param {string} dir
 * @param {string} target an absolute path, or one relative to `dir`
 * @param {{folder?: boolean}} [options]
 * @returns {string|null}
 */
export function gitignoreEntry(dir, target, { folder = false } = {}) {
  const rel = path.relative(dir, path.resolve(dir, target));
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return `${rel.split(path.sep).join('/')}${folder ? '/' : ''}`;
}

/**
 * Whether the .gitignore of `dir` names a path, or one of the folders it lies in, line for line.
 * This reads no patterns: it is what is left to go by on a computer where git is not installed.
 *
 * @param {string} dir
 * @param {string} rel a path from `dir`, with forward slashes
 * @returns {Promise<boolean>}
 */
export async function listedInGitignore(dir, rel) {
  let text;
  try {
    text = await readFile(path.join(dir, '.gitignore'), 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    return false;
  }
  const listed = new Set(text.split('\n').map(plain));
  const parts = rel.split('/');
  return parts.some((_, i) => listed.has(parts.slice(0, i + 1).join('/')));
}

/**
 * Make sure the .gitignore of a folder lists these entries. Lines that are already there, in any
 * spelling git reads the same way, are left alone; so is everything else in the file.
 *
 * @param {string} dir
 * @param {string[]} entries for example `['.env', 'base44-export/']`
 * @returns {Promise<'created'|'updated'|'unchanged'>}
 */
export async function addToGitignore(dir, entries) {
  const file = path.join(dir, '.gitignore');
  let before = null;
  try {
    before = await readFile(file, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const listed = new Set((before ?? '').split('\n').map(plain));
  const missing = entries.filter((entry) => !listed.has(plain(entry)));
  if (missing.length === 0) return 'unchanged';

  const start = before === null || before === '' || before.endsWith('\n') ? before ?? '' : `${before}\n`;
  await writeFile(file, `${start}${missing.join('\n')}\n`);
  return before === null ? 'created' : 'updated';
}
