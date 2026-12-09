// Base44's access rules, turned into Postgres row-level-security policies. Every policy is written
// as a comment, under a line that says in plain words what it does: nothing is opened until a
// person has read it and taken the comment marker off.
import { pgIdent, pgLiteral } from '../core/names.mjs';

const OPERATIONS = [
  { name: 'create', label: 'Create', grant: 'insert', check: true, using: false },
  { name: 'read', label: 'Read', grant: 'select', check: false, using: true },
  { name: 'update', label: 'Update', grant: 'update', check: true, using: true },
  { name: 'delete', label: 'Delete', grant: 'delete', check: false, using: true },
];

const TEMPLATE = /^\{\{\s*user\.([\w.]+)\s*\}\}$/;
// A value with a line break in it could end the comment its policy is written in.
// eslint-disable-next-line no-control-regex
const UNSAFE = new RegExp(`[\\x00-\\x1f\\x7f${String.fromCharCode(0x2028, 0x2029)}]`);
const NUMERIC = new Set(['numeric', 'bigint']);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// eslint-disable-next-line no-control-regex
const oneLine = (text) => String(text).replace(new RegExp(`${UNSAFE.source}+`, 'g'), ' ');

/** Thrown for the part of a rule that has no translation. The whole operation then stays closed. */
class Untranslated extends Error {
  constructor(part) {
    super('This part of the rule has no translation.');
    this.part = part;
  }
}

/** Something about the signed-in user, in the form Postgres evaluates once per query, not once per row. */
function userSide(name) {
  if (name === 'email') return { sql: "(select auth.jwt() ->> 'email')", type: 'text', words: "the user's email" };
  if (name === 'id') return { sql: '(select private.base44_user_id())', type: 'text', words: "the user's id" };
  if (name === 'role') return { sql: '(select private.base44_user_role())', type: 'text', words: "the user's role" };
  const field = name.startsWith('data.') ? name.slice('data.'.length) : name;
  if (field === '' || UNSAFE.test(field)) throw new Untranslated({ user: name });
  return { sql: `(select private.base44_user_field(${pgLiteral(field)}))`, type: 'text', words: `the user's ${field}` };
}

/** A value from a rule: a user template, or a plain text, number, yes/no or null. */
function operand(value) {
  if (typeof value === 'string') {
    const template = TEMPLATE.exec(value);
    if (template) return { ...userSide(template[1]), kind: 'user' };
    if (UNSAFE.test(value)) throw new Untranslated(value);
    return { kind: 'string', text: pgLiteral(value), json: value, words: value };
  }
  if (typeof value === 'number') return { kind: 'number', raw: String(value), text: pgLiteral(String(value)), json: value, words: String(value) };
  if (typeof value === 'boolean') return { kind: 'boolean', raw: String(value), text: pgLiteral(String(value)), json: value, words: value ? 'yes' : 'no' };
  if (value === null) return { kind: 'null', words: 'empty' };
  throw new Untranslated(value);
}

/** Whether these values can be compared with the column as it is, without turning both into text. */
function native(left, values) {
  if (NUMERIC.has(left.type)) return values.every((value) => value.kind === 'number');
  if (left.type === 'boolean') return values.every((value) => value.kind === 'boolean');
  return false;
}

/** Both sides of a comparison, in a type they share. */
function sides(left, values) {
  if (native(left, values)) return { lhs: left.sql, rhs: values.map((value) => value.raw) };
  const rhs = values.map((value) => (value.kind === 'user' ? value.sql : value.text));
  return { lhs: left.type === 'text' ? left.sql : `${left.sql}::text`, rhs };
}

function equals(left, value) {
  if (value.kind === 'null') return { sql: `${left.sql} is null`, words: `${left.words} is empty` };
  if (left.type === 'jsonb') {
    // A field that holds a list matches when the list holds the value, as on Base44.
    const wanted = value.kind === 'user' ? `to_jsonb(${value.sql})` : `${pgLiteral(JSON.stringify(value.json))}::jsonb`;
    return { sql: `${left.sql} @> ${wanted}`, words: `${left.words} holds ${value.words}` };
  }
  const { lhs, rhs } = sides(left, [value]);
  return { sql: `${lhs} = ${rhs[0]}`, words: `${left.words} is ${value.words}` };
}

function compare(left, expected) {
  if (!isObject(expected)) return [equals(left, operand(expected))];
  const entries = Object.entries(expected);
  if (entries.length === 0) throw new Untranslated(expected);
  return entries.map(([operator, argument]) => {
    const part = { [operator]: argument };
    const scalarOnly = () => {
      if (left.type === 'jsonb') throw new Untranslated(part);
    };
    const list = () => {
      if (!Array.isArray(argument)) throw new Untranslated(part);
      const values = argument.map(operand);
      if (values.some((value) => value.kind === 'null')) throw new Untranslated(part);
      return values;
    };
    switch (operator) {
      case '$eq':
        return equals(left, operand(argument));
      case '$ne': {
        scalarOnly();
        const value = operand(argument);
        if (value.kind === 'null') return { sql: `${left.sql} is not null`, words: `${left.words} is not empty` };
        const { lhs, rhs } = sides(left, [value]);
        return { sql: `${lhs} is distinct from ${rhs[0]}`, words: `${left.words} is not ${value.words}` };
      }
      case '$in': {
        scalarOnly();
        const values = list();
        if (values.length === 0) return { sql: 'false', words: `${left.words} is one of nothing` };
        const { lhs, rhs } = sides(left, values);
        return { sql: `${lhs} in (${rhs.join(', ')})`, words: `${left.words} is one of ${values.map((value) => value.words).join(', ')}` };
      }
      case '$nin': {
        scalarOnly();
        const values = list();
        if (values.length === 0) return { sql: 'true', words: `${left.words} is anything` };
        const { lhs, rhs } = sides(left, values);
        return { sql: `(${left.sql} is null or ${lhs} not in (${rhs.join(', ')}))`, words: `${left.words} is none of ${values.map((value) => value.words).join(', ')}` };
      }
      case '$all': {
        const values = left.type === 'jsonb' ? list() : null;
        if (values === null || values.some((value) => value.kind === 'user')) throw new Untranslated(part);
        return { sql: `${left.sql} @> ${pgLiteral(JSON.stringify(values.map((value) => value.json)))}::jsonb`, words: `${left.words} holds all of ${values.map((value) => value.words).join(', ')}` };
      }
      default:
        throw new Untranslated(part);
    }
  });
}

/** One translator per table: it knows which field has which column. */
function translator(columns) {
  const byField = new Map(columns.map((column) => [column.field, column]));
  let usesRow = false;

  const rowSide = (key) => {
    usesRow = true;
    if (key === 'created_by' || key === 'created_by_id') return { sql: pgIdent(key), type: 'text', words: key };
    if (key === 'id') return { sql: pgIdent('base44_id'), type: 'text', words: 'id' };
    const field = key.slice('data.'.length);
    const column = byField.get(field);
    if (column) return { sql: pgIdent(column.column), type: column.pgType, words: field };
    if (field === '' || UNSAFE.test(field)) throw new Untranslated({ field: key });
    return { sql: `("base44_extra" ->> ${pgLiteral(field)})`, type: 'text', words: field };
  };

  const group = (argument, part) => {
    if (!Array.isArray(argument) || argument.length === 0) throw new Untranslated(part);
    return argument.map((one) => condition(one, true));
  };

  /** @returns {{sql: string, words: string}} */
  function condition(rule, nested) {
    if (!isObject(rule)) throw new Untranslated(rule);
    const parts = [];
    for (const [key, expected] of Object.entries(rule)) {
      const part = { [key]: expected };
      if (key === '$or' || key === '$and' || key === '$nor') {
        const inner = group(expected, part);
        const joined = inner.map((one) => one.sql).join(key === '$and' ? ' and ' : ' or ');
        const [first, then] = { $or: ['either', 'or'], $and: ['both', 'and'], $nor: ['neither', 'nor'] }[key];
        parts.push({ sql: `${key === '$nor' ? 'not ' : ''}(${joined})`, words: `${first} ${inner.map((one) => one.words).join(`, ${then} `)}` });
      } else if (key === 'user_condition') {
        if (!isObject(expected) || Object.keys(expected).length === 0) throw new Untranslated(part);
        for (const [name, wanted] of Object.entries(expected)) parts.push(...compare(userSide(name), wanted));
      } else if (key === 'created_by' || key === 'created_by_id' || key === 'id' || key.startsWith('data.')) {
        parts.push(...compare(rowSide(key), expected));
      } else {
        throw new Untranslated(part);
      }
    }
    if (parts.length === 0) return { sql: 'true', words: 'always' };
    const sql = parts.map((one) => one.sql).join(' and ');
    return { sql: nested && parts.length > 1 ? `(${sql})` : sql, words: parts.map((one) => one.words).join(', and ') };
  }

  /** What one rule value means: open, closed, a condition, or something that cannot be translated. */
  return (rule) => {
    if (rule === true || (isObject(rule) && Object.keys(rule).length === 0)) return { kind: 'open', sql: 'true', words: 'every signed-in user.' };
    if (rule === false) return { kind: 'closed', words: 'nobody but the service role. With no policy that is already so.' };
    try {
      usesRow = false;
      const made = condition(rule, false);
      return { kind: 'rule', sql: made.sql, words: `${usesRow ? 'rows where' : 'when'} ${made.words}.` };
    } catch (err) {
      if (!(err instanceof Untranslated)) throw err;
      return { kind: 'untranslated', part: err.part, words: 'this rule could not be translated. Until you write the policy, nobody but the service role passes.' };
    }
  };
}

/** What Base44 does for its User entity when the app says nothing: one's own record, or all of them for an admin. */
export const OWN_OR_ADMIN = '"user_id" = (select auth.uid()) or (select private.base44_user_role()) = \'admin\'';
export const ROLE_CAUTION = [
  '-- As written, a user could also change their own role. Before you open updates, leave "role" out of the grant:',
  '-- name the columns a user may change, as in "grant update (full_name) on ...".',
];

/**
 * Translate one entity's access rules.
 *
 * On Base44 a missing create or read rule lets every user through; a missing update or delete rule
 * follows the read rule; the older single `write` rule stands for create, update and delete.
 *
 * @param {string} entity
 * @param {object|null|undefined} rls the entity's `rls`
 * @param {{table: string, columns: {field: string, column: string, pgType: string}[], fieldRules?: Record<string, unknown>}} target
 * @returns {{english: string[], sql: string[], untranslated: {operation: string, rule: unknown, part: unknown}[]}}
 *   `english` has one line per operation; `sql` is the block for `30_policies.sql`, every line a comment
 */
export function translateRules(entity, rls, { table, columns, fieldRules = {}, guarded = false }) {
  const rules = isObject(rls) ? rls : {};
  const has = (name) => rules[name] !== undefined && rules[name] !== null;
  const meaningOf = translator(columns);
  const target = `public.${pgIdent(table)}`;

  const english = [];
  const untranslated = [];
  const sql = [`-- ${oneLine(entity)} → ${target}`];

  for (const operation of OPERATIONS) {
    let rule;
    let why = '';
    if (has(operation.name)) rule = rules[operation.name];
    else if (operation.name !== 'read' && has('write')) [rule, why] = [rules.write, 'as the older write rule says: '];
    else if (!guarded && (operation.name === 'update' || operation.name === 'delete') && has('read')) [rule, why] = [rules.read, 'as for reading, because the entity has no rule for it: '];

    let meaning;
    if (rule !== undefined) meaning = meaningOf(rule);
    else if (!guarded) meaning = { kind: 'open', sql: 'true', words: 'Base44 allowed every user, because the entity has no rule for it.' };
    // Base44 guards its User entity itself. An operation the app wrote no rule for keeps that guard:
    // it is never read as "every user", and a rule for reading is never borrowed for changing.
    else if (operation.name === 'read' || operation.name === 'update') meaning = { kind: 'rule', sql: OWN_OR_ADMIN, words: 'their own record, or any record for an admin. The app has no rule for it, so this is what Base44 does for users by itself.' };
    else meaning = { kind: 'closed', words: 'nobody but the service role. The app has no rule for it, and Base44 does this for users by itself.' };
    const said = oneLine(`${operation.label}: ${why}${meaning.words}`);
    english.push(said);
    sql.push('--', `-- ${said}`);

    if (meaning.kind === 'untranslated') {
      untranslated.push({ operation: operation.name, rule, part: meaning.part });
      // JSON has no line break in it: a break inside a value is written as \n.
      sql.push(`--   ${JSON.stringify(rule)}`);
    } else if (meaning.kind !== 'closed') {
      const policy = `base44_${operation.name}`;
      const clauses = `${operation.using ? ` using (${meaning.sql})` : ''}${operation.check ? ` with check (${meaning.sql})` : ''}`;
      sql.push(
        `-- grant ${operation.grant} on ${target} to authenticated;`,
        `-- drop policy if exists ${pgIdent(policy)} on ${target};`,
        `-- create policy ${pgIdent(policy)} on ${target} for ${operation.grant} to authenticated${clauses};`,
      );
    }
  }

  if (guarded && sql.some((line) => line.startsWith('-- create policy "base44_update"'))) sql.push('--', ...ROLE_CAUTION);

  const fields = Object.entries(fieldRules);
  if (fields.length > 0) {
    sql.push('--');
    for (const [field, rule] of fields) sql.push(`-- The field ${oneLine(field)} has its own rule on Base44: ${oneLine(JSON.stringify(rule))}`);
    sql.push('-- Policies decide on whole rows. To hide a field, move it to a table of its own or read it through a view.');
  }
  return { english, sql, untranslated };
}
