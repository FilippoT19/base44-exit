#!/usr/bin/env node
// The skill's reference files are copies of pages in docs/, so that the skill works when its folder
// is installed on its own. This script makes the copies; with --check it only says which are stale.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REFERENCES = ['replacement-map', 'data', 'files', 'users-and-sign-in', 'access-rules', 'sandbox-mode', 'cutover', 'gotchas', 'commands'];
const ON_GITHUB = 'https://github.com/FilippoT19/base44-exit/blob/main/';

/** The page as the skill carries it: a note on where it comes from, and links that still lead somewhere. */
function asReference(name, text) {
  const linked = text.replace(/\]\(([^)\s]+)\)/g, (whole, target) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target)) return whole;
    const [file, anchor] = target.split('#');
    const at = path.posix.normalize(path.posix.join('docs', file));
    const sibling = /^docs\/([a-z-]+)\.md$/.exec(at);
    if (sibling && REFERENCES.includes(sibling[1])) return `](${sibling[1]}.md${anchor === undefined ? '' : `#${anchor}`})`;
    return `](${ON_GITHUB}${at}${anchor === undefined ? '' : `#${anchor}`})`;
  });
  return `<!-- Generated from docs/${name}.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->\n\n${linked}`;
}

/**
 * @param {{root: string, check?: boolean}} options `check` changes nothing
 * @returns {Promise<string[]>} the reference files that were, or with `check` would be, written or removed
 */
export async function syncReferences({ root, check = false }) {
  const out = path.join(root, 'skills', 'base44-exit', 'references');
  const wanted = new Map();
  for (const name of REFERENCES) {
    let text;
    try {
      text = await readFile(path.join(root, 'docs', `${name}.md`), 'utf8');
    } catch {
      throw new Error(`docs/${name}.md is missing`);
    }
    wanted.set(`${name}.md`, asReference(name, text));
  }
  const there = await readdir(out).catch(() => []);
  const changed = [];
  for (const [file, text] of wanted) {
    const now = there.includes(file) ? await readFile(path.join(out, file), 'utf8') : null;
    if (now === text) continue;
    changed.push(file);
    if (!check) {
      await mkdir(out, { recursive: true });
      await writeFile(path.join(out, file), text);
    }
  }
  for (const file of there.filter((name) => !wanted.has(name))) {
    changed.push(file);
    if (!check) await rm(path.join(out, file), { recursive: true });
  }
  return changed.sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const changed = await syncReferences({ root: fileURLToPath(new URL('..', import.meta.url)), check });
  if (check && changed.length > 0) {
    console.error(`Not in line with docs/: ${changed.join(', ')}. Run "node scripts/sync-skill-references.mjs".`);
    process.exit(1);
  }
  console.log(check ? 'The skill references are in line with docs/.' : `Wrote ${changed.length} reference file${changed.length === 1 ? '' : 's'}.`);
}
