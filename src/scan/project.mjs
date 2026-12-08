import { readFileSync, statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { Failure } from '../core/errors.mjs';
import { walk } from '../core/fsx.mjs';
import { readZip } from '../core/zip.mjs';

/** Folders that are never the app's own code, wherever they sit. */
const SKIP_ANYWHERE = ['node_modules', '.git', '__MACOSX'];
/** Build output. Skipped only at the top of the project, because a component folder may be called "build". */
const SKIP_AT_TOP = new Set(['dist', 'build']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db']);
const MAX_BYTES = 2 * 1024 * 1024;
/** A lone top-level folder with one of these names is part of the app, not a wrapper around it. */
const APP_FOLDERS = new Set([
  'base44', 'src', 'functions', 'entities', 'agents', 'workflows', 'automations', 'pages', 'components', 'public',
]);
const HINT = 'Pass the folder or the .zip file that holds the code you exported from Base44.';

/**
 * Open an exported project for reading, from a folder or from a zip file.
 *
 * Paths are relative to the project, with forward slashes. `node_modules`, `.git`, top-level `dist` and
 * `build`, and files over 2 MB are left out. When everything sits inside one wrapping folder (as in a
 * zip downloaded from GitHub), that folder is stepped into.
 *
 * @param {string} target a folder or a .zip file
 * @returns {Promise<{root: string, kind: 'dir'|'zip', list(): string[], read(rel: string): string, size(rel: string): number}>}
 */
export async function openProject(target) {
  const root = path.resolve(target);
  let info;
  try {
    info = await stat(root);
  } catch (cause) {
    if (cause?.code === 'ENOENT' || cause?.code === 'ENOTDIR') {
      throw new Failure(`There is nothing at ${root}.`, { hint: HINT });
    }
    throw cause;
  }
  if (info.isDirectory()) return openFolder(root);
  if (info.isFile()) return openZip(root);
  throw new Failure(`${root} is neither a folder nor a zip file.`, { hint: HINT });
}

function openFolder(root) {
  const found = walk(root, { skipDirs: SKIP_ANYWHERE }).filter(wanted);
  const { prefix, paths } = unwrap(found);
  const base = prefix === '' ? root : path.join(root, ...prefix.split('/'));
  const locate = (rel) => path.join(base, ...rel.split('/'));

  const sizes = new Map();
  for (const rel of paths) {
    let size;
    try {
      size = statSync(locate(rel)).size;
    } catch {
      continue;
    }
    if (size <= MAX_BYTES) sizes.set(rel, size);
  }
  return makeProject(base, 'dir', sizes, (rel) => readFileSync(locate(rel)));
}

async function openZip(file) {
  const buf = await readFile(file);
  // Every zip file starts with the letters "PK".
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Failure(`${file} is neither a folder nor a zip file.`, { hint: HINT });
  }
  const entries = readZip(buf);
  const found = [...entries.keys()]
    .filter((rel) => wanted(rel) && !rel.split('/').some((part) => SKIP_ANYWHERE.includes(part)))
    .sort();
  const { prefix, paths } = unwrap(found);
  const locate = (rel) => (prefix === '' ? rel : `${prefix}/${rel}`);

  const sizes = new Map();
  for (const rel of paths) {
    const { size } = entries.get(locate(rel));
    if (size <= MAX_BYTES) sizes.set(rel, size);
  }
  return makeProject(file, 'zip', sizes, (rel) => entries.get(locate(rel)).read());
}

const wanted = (rel) => !SKIP_FILES.has(rel.slice(rel.lastIndexOf('/') + 1));

/** Step into a wrapping folder (a few levels at most), then drop the build output at the top. */
function unwrap(found) {
  let prefix = '';
  let paths = found;
  for (let level = 0; level < 5 && paths.length > 0; level++) {
    const first = paths[0].split('/')[0];
    if (APP_FOLDERS.has(first.toLowerCase())) break;
    if (!paths.every((rel) => rel.startsWith(`${first}/`))) break;
    prefix = prefix === '' ? first : `${prefix}/${first}`;
    paths = paths.map((rel) => rel.slice(first.length + 1));
  }
  return { prefix, paths: paths.filter((rel) => !(rel.includes('/') && SKIP_AT_TOP.has(rel.split('/')[0]))) };
}

function makeProject(root, kind, sizes, readBytes) {
  const paths = [...sizes.keys()].sort();
  const known = (rel) => {
    if (!sizes.has(rel)) throw new Error(`The project has no file called ${rel}.`);
  };
  return {
    root,
    kind,
    list: () => [...paths],
    size: (rel) => {
      known(rel);
      return sizes.get(rel);
    },
    read: (rel) => {
      known(rel);
      const text = readBytes(rel).toString('utf8');
      // Editors on Windows put a byte-order mark at the start of a file. It is not part of the text.
      return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    },
  };
}
