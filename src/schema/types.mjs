// Which column each field gets: its name and its Postgres type.
import { uniqueNames } from '../core/names.mjs';
import { BUILT_IN_FIELDS } from './profile.mjs';

/** The columns every typed table has, whatever the entity. */
export const FIXED_COLUMNS = Object.freeze(['id', 'base44_id', 'created_at', 'updated_at', 'created_by', 'created_by_id', 'base44_extra']);
/** The fields Base44 keeps on every user, whether the app's User entity declares them or not. */
export const USER_FIELDS = Object.freeze(['email', 'full_name', 'role']);

const BUILT_IN = new Set(BUILT_IN_FIELDS);
const CAST = { text: 'text', numeric: 'num', bigint: 'int', boolean: 'bool', timestamptz: 'ts', date: 'date', jsonb: 'json' };
const NO_TYPE = 'the schema gives no type this tool knows: kept as JSON, which holds anything';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The type a declared field asks for. */
function declaredType(property) {
  const type = isObject(property) ? property.type : undefined;
  if (type === 'string') {
    if (property.format === 'date-time') return { pgType: 'timestamptz' };
    if (property.format === 'date') return { pgType: 'date' };
    return { pgType: 'text' };
  }
  if (type === 'number') return { pgType: 'numeric' };
  if (type === 'integer') return { pgType: 'bigint' };
  if (type === 'boolean') return { pgType: 'boolean' };
  if (type === 'array' || type === 'object') return { pgType: 'jsonb' };
  return { pgType: 'jsonb', note: NO_TYPE };
}

/** The type the values of an undeclared field fit, all of them: otherwise text. */
function inferredType(field) {
  const types = field?.types ?? {};
  const filled = field?.non_empty ?? 0;
  if (filled === 0) return 'text';
  if ((types.array ?? 0) + (types.object ?? 0) > 0) return 'jsonb';
  const values = (types.string ?? 0) + (types.number ?? 0) + (types.boolean ?? 0);
  if (types.boolean === values) return 'boolean';
  if (types.number === values) return 'numeric';
  if (types.string === values && (field.looks?.datetime ?? 0) >= filled * 0.99) return 'timestamptz';
  return 'text';
}

/**
 * The columns of one entity's table, beside the fixed ones.
 *
 * Declared types decide. An entity whose schema declares no field gets its columns from the data:
 * all yes/no, all numbers, at least 99% date-times, lists and objects, otherwise text. Fields that
 * a schema with fields does not declare get no column: the loader keeps them in `base44_extra`.
 *
 * @param {string} entity
 * @param {{properties?: Record<string, object>}|null|undefined} schema
 * @param {{fields?: Record<string, object>}|null|undefined} entityProfile from `profileExport`
 * @returns {{field: string, column: string, pgType: 'text'|'numeric'|'bigint'|'boolean'|'timestamptz'|'date'|'jsonb',
 *   cast: 'text'|'num'|'int'|'bool'|'ts'|'date'|'json', note?: string}[]}
 */
export function decideColumns(entity, schema, entityProfile) {
  const properties = isObject(schema?.properties) ? schema.properties : {};
  const declared = Object.keys(properties).filter((name) => !BUILT_IN.has(name));
  const fields = new Map();
  if (entity === 'User') {
    for (const name of USER_FIELDS) fields.set(name, declared.includes(name) ? declaredType(properties[name]) : { pgType: 'text' });
  }
  if (declared.length > 0) {
    for (const name of declared) if (!fields.has(name)) fields.set(name, declaredType(properties[name]));
  } else {
    for (const [name, field] of Object.entries(entityProfile?.fields ?? {})) {
      if (!fields.has(name)) fields.set(name, { pgType: inferredType(field) });
    }
  }
  const taken = new Set(FIXED_COLUMNS);
  if (entity === 'User') taken.add('user_id');
  const names = uniqueNames([...fields.keys()], taken);
  return [...fields].map(([field, { pgType, note }]) => ({
    field,
    column: names.get(field),
    pgType,
    cast: CAST[pgType],
    ...(note === undefined ? {} : { note }),
  }));
}
