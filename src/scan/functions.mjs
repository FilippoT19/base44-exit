/** `functions/…` at the top of the project, or inside a `base44` folder. Not `src/functions` or `supabase/functions`. */
const FUNCTIONS_ROOT = /^(?:(?:.*\/)?base44\/)?functions\/(.+)$/i;
const ENTRY = /^(.+)\/(entry|index)\.[^./]+$/i;
const FLAT = /^([^/]+)\.[^./]+$/;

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
