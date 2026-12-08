import { Failure } from '../core/errors.mjs';
import { parseJsonc } from '../core/jsonc.mjs';

export const JSON_FILE = /\.jsonc?$/i;
export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** `base44/entities/Bike.jsonc` → `Bike` */
export const baseName = (rel) => rel.slice(rel.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
/** Whether a file sits, at any depth, inside a folder with one of these names (compared without case). */
export const inFolder = (rel, names) => rel.split('/').slice(0, -1).some((part) => names.includes(part.toLowerCase()));

/**
 * Read a JSON or JSONC file of the project. A file that cannot be read as JSON is added to `problems`
 * and the scan goes on without it.
 *
 * @returns {{ok: true, value: any} | {ok: false}}
 */
export function readJsonFile(project, rel, problems) {
  try {
    return { ok: true, value: parseJsonc(project.read(rel), { file: rel }) };
  } catch (err) {
    if (!(err instanceof Failure)) throw err;
    const what = err.message.startsWith(`${rel}: `) ? err.message.slice(rel.length + 2) : err.message;
    problems.push({ file: rel, message: `This file is not valid JSON: ${what}` });
    return { ok: false };
  }
}

/**
 * Find the entity files of a project: `.json` and `.jsonc` files in any folder named `entities` that
 * describe an object with `properties`. Other JSON files in those folders are data files.
 *
 * @returns {{entities: object[], dataFiles: string[]}}
 */
export function readEntityFiles(project, problems) {
  const current = (rel) => rel.toLowerCase().startsWith('base44/');
  const candidates = project
    .list()
    .filter((rel) => JSON_FILE.test(rel) && inFolder(rel, ['entities']))
    // base44/entities is the current layout, so it wins over an older copy kept elsewhere.
    .sort((a, b) => Number(current(b)) - Number(current(a)) || (a < b ? -1 : a > b ? 1 : 0));

  const entities = new Map();
  const dataFiles = [];
  for (const rel of candidates) {
    const parsed = readJsonFile(project, rel, problems);
    if (!parsed.ok) continue;
    if (!isObject(parsed.value) || !isObject(parsed.value.properties)) {
      dataFiles.push(rel);
      continue;
    }
    const given = typeof parsed.value.name === 'string' ? parsed.value.name.trim() : '';
    const entity = describeEntity(given || baseName(rel), parsed.value, rel);
    if (entities.has(entity.name)) {
      problems.push({
        file: rel,
        message: `A second file describes the entity ${entity.name}. ${entities.get(entity.name).file} was used.`,
      });
      continue;
    }
    entities.set(entity.name, entity);
  }
  return { entities: [...entities.values()], dataFiles: dataFiles.sort() };
}

/**
 * Entities from the answer of Base44's Apps API (`GET /api/apps/{id}/entity-schemas`).
 *
 * @param {unknown} apiSchemas the `schemas` list, or the whole answer
 */
export function entitiesFromApi(apiSchemas) {
  const list = Array.isArray(apiSchemas) ? apiSchemas : isObject(apiSchemas) && Array.isArray(apiSchemas.schemas) ? apiSchemas.schemas : [];
  const entities = new Map();
  for (const item of list) {
    if (!isObject(item)) continue;
    const name = typeof item.entity_name === 'string' ? item.entity_name : typeof item.name === 'string' ? item.name : '';
    const schema = isObject(item.entity_schema) ? item.entity_schema : isObject(item.schema) ? item.schema : {};
    if (name !== '' && !entities.has(name)) entities.set(name, describeEntity(name, schema, null));
  }
  return [...entities.values()];
}

/** An entity known only by its name, because code refers to it. */
export function inferredEntity(name) {
  return { name, file: null, fields: null, required: null, rls: null, access: name === 'User' ? 'built-in' : 'unknown' };
}

/** Base44 keeps the User entity itself. An app that adds no fields to it has no file for it. */
export function builtInUser() {
  return { name: 'User', file: null, fields: 0, required: 0, rls: null, access: 'built-in' };
}

function describeEntity(name, schema, file) {
  const properties = isObject(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? new Set(schema.required.filter((key) => typeof key === 'string')).size : 0;
  const rls = classifyRules(schema.rls, properties);
  return { name, file, fields: Object.keys(properties).length, required, rls, access: accessOf(name, rls) };
}

/**
 * Sum up an entity's access rules as one word per operation: `open` (anyone signed in), `rule`
 * (a condition decides) or `closed` (nobody but the service role).
 *
 * On Base44 a missing create or read rule means allowed. A missing update or delete rule follows the
 * read rule when there is one. The older single `write` rule stands for create, update and delete.
 *
 * @returns {{create: string, read: string, update: string, delete: string, field_rules: string[]} | null}
 *   null when the entity has no rules at all
 */
export function classifyRules(rls, properties = {}) {
  const fieldRules = Object.keys(properties)
    .filter((key) => isObject(properties[key]) && properties[key].rls !== undefined && properties[key].rls !== null)
    .sort();
  if (!isObject(rls) && fieldRules.length === 0) return null;

  const rules = isObject(rls) ? rls : {};
  const kind = (value) => {
    if (value === true) return 'open';
    if (value === false) return 'closed';
    if (isObject(value)) return Object.keys(value).length === 0 ? 'open' : 'rule';
    return undefined;
  };
  const write = kind(rules.write);
  const read = kind(rules.read);
  const fallback = write ?? read ?? 'open';
  return {
    create: kind(rules.create) ?? write ?? 'open',
    read: read ?? 'open',
    update: kind(rules.update) ?? fallback,
    delete: kind(rules.delete) ?? fallback,
    field_rules: fieldRules,
  };
}

function accessOf(name, rls) {
  if (name === 'User') return 'built-in';
  if (rls === null) return 'none';
  const open = ['create', 'read', 'update', 'delete'].every((op) => rls[op] === 'open');
  // Rules that allow everything protect nothing: the entity is as open as one without rules.
  return open && rls.field_rules.length === 0 ? 'none' : 'rules';
}
