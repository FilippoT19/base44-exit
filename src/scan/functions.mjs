/** `functions/…` at the top of the project, or inside a `base44` folder. Not `src/functions` or `supabase/functions`. */
const FUNCTIONS_ROOT = /^(?:(?:.*\/)?base44\/)?functions\/(.+)$/i;
const ENTRY = /^(.+)\/(entry|index)\.[^./]+$/i;
const FLAT = /^([^/]+)\.[^./]+$/;

/**
 * Where a new function belongs in a project: next to the functions it already has, laid out the way
 * most of them are. With no function to go by, it is today's layout, `base44/functions/<name>/entry.ts`.
 *
 * @param {string} name
 * @param {{file: string, style: 'folder'|'flat'}[]} [existing] the functions found in the project
 * @returns {string} a path relative to the project, with forward slashes
 */
export function functionFileFor(name, existing = []) {
  const votes = new Map();
  for (const fn of existing) {
    const root = FUNCTIONS_ROOT.exec(fn.file);
    if (!root) continue;
    const folder = fn.file.slice(0, fn.file.length - root[1].length);
    const file = fn.style === 'flat' ? `${folder}${name}${fn.file.slice(fn.file.lastIndexOf('.'))}` : `${folder}${name}/entry.ts`;
    votes.set(file, (votes.get(file) ?? 0) + 1);
  }
  let best = null;
  for (const [file, count] of votes) {
    if (best === null || count > best.count) best = { file, count };
  }
  return best === null ? `base44/functions/${name}/entry.ts` : best.file;
}

/**
 * Find the backend functions among a project's code files.
 *
 * A function is `functions/<name>/entry.ts` (the current layout; `index.ts` is accepted as well, and
 * `<name>` may be several folders deep) or the flat file `functions/<name>.ts` of older exports. Other
 * code files inside a function's folder belong to that function.
 *
 * @param {string[]} codeFiles paths of the project's code files
 * @returns {{name: string, file: string, style: 'folder'|'flat', files: string[]}[]} sorted by name
 */
export function findFunctions(codeFiles) {
  const folders = new Map();
  const flat = new Map();
  const inside = [];

  for (const rel of codeFiles) {
    const root = FUNCTIONS_ROOT.exec(rel);
    if (!root) continue;
    const inner = root[1];
    const single = FLAT.exec(inner);
    if (single) {
      if (!flat.has(single[1])) flat.set(single[1], { name: single[1], file: rel, style: 'flat', files: [rel] });
      continue;
    }
    inside.push({ rel, inner });
    const entry = ENTRY.exec(inner);
    if (!entry) continue;
    const known = folders.get(entry[1]);
    // entry.ts is what Base44 runs; index.ts only stands in when there is no entry file.
    if (!known || (entry[2].toLowerCase() === 'entry' && !/\/entry\.[^./]+$/i.test(known.file))) {
      folders.set(entry[1], { name: entry[1], file: rel, style: 'folder', files: [] });
    }
  }

  // Every file in a function's folder is part of that function; the deepest matching folder wins.
  const names = [...folders.keys()].sort((a, b) => b.length - a.length);
  for (const { rel, inner } of inside) {
    const owner = names.find((name) => inner.startsWith(`${name}/`));
    if (owner) folders.get(owner).files.push(rel);
  }

  const found = new Map(flat);
  for (const [name, fn] of folders) found.set(name, fn);
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
