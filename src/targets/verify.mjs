// Count every entity on each side of the move and compare: Base44 (asked live), the export folder,
// the landing zone and the typed table. Counting cannot show that every value arrived, but a
// missing or doubled record shows at once.
import { Failure } from '../core/errors.mjs';
import { countLines } from '../core/fsx.mjs';

const SIDES = [['base44', 'Base44'], ['landing', 'Landing zone'], ['table', 'Table']];
const noop = () => {};
const number = (n) => n.toLocaleString('en-US');

/**
 * @param {object} options
 * @param {object} options.exp the export folder, from `openExport`
 * @param {object} [options.source] a door or Apps API client; without it Base44 is not checked
 * @param {object} [options.supabase] from `createSupabase`; without it Supabase is not checked
 * @param {boolean} [options.offline] use neither, even when they are given
 * @param {(event: object) => void} [options.onEvent]
 * @returns {Promise<{rows: Array<{entity: string, base44: number|null, folder: number, recorded: number, landing: number|null,
 *   table: number|null, ok: boolean, note: string|null}>, verdict: 'verified'|'partly verified'|'differences',
 *   checked: {base44: boolean, landing: boolean, table: boolean}}>} a count that was not taken is null
 */
export async function runVerify({ exp, source, supabase, offline = false, onEvent = noop }) {
  const entities = Object.keys(exp.manifest.entities).sort();
  if (entities.length === 0) {
    throw new Failure(`${exp.shown} holds no entity yet.`, { hint: 'Run "base44-exit pull" first.' });
  }
  const askBase44 = !offline && source !== undefined;
  const askSupabase = !offline && supabase !== undefined;

  let counted = null;
  if (askSupabase) {
    try {
      counted = await supabase.rpc('base44_counts');
    } catch (err) {
      if (err?.code === 'no_function') {
        err.hint = `Run ${exp.shown}/sql/00_landing.sql, 10_tables.sql and 20_loaders.sql in this database, then "base44-exit push", then verify again.`;
      }
      throw err;
    }
  }

  const rows = [];
  for (const entity of entities) {
    const entry = exp.manifest.entities[entity];
    onEvent({ type: 'entity', entity, done: rows.length, todo: entities.length });
    const row = {
      entity,
      base44: null,
      folder: await countLines(exp.dataPath(entity)),
      recorded: entry.count ?? 0,
      landing: counted === null ? null : counted.landing?.[entity] ?? 0,
      table: counted === null ? null : counted.tables?.[entity] ?? 0,
      ok: true,
      note: null,
    };
    if (askBase44) row.base44 = await source.count(entity, { updatedSince: entry.held_since ?? undefined });

    const notes = [];
    if (entry.complete !== true) notes.push('the copy of this entity did not finish: run "base44-exit pull" again');
    else if (row.folder !== row.recorded) notes.push(`the pull recorded ${number(row.recorded)} records and the file holds ${number(row.folder)}`);
    const off = SIDES.filter(([side]) => row[side] !== null && row[side] !== row.folder)
      .map(([side, name]) => `${name} ${row[side] > row.folder ? '+' : '−'}${number(Math.abs(row[side] - row.folder))}`);
    if (off.length > 0) notes.push(`against the folder: ${off.join(', ')}`);
    row.ok = notes.length === 0;
    if (row.ok && (entry.last_days ?? null) !== null) notes.push(`only what changed in the ${entry.last_days} days before the pull`);
    row.note = notes.length > 0 ? notes.join('; ') : null;
    rows.push(row);
  }

  const checked = {
    base44: askBase44 && rows.every((row) => row.base44 !== null),
    landing: askSupabase,
    table: askSupabase,
  };
  const verdict = rows.some((row) => !row.ok) ? 'differences' : checked.base44 && checked.landing ? 'verified' : 'partly verified';
  return { rows, verdict, checked };
}
