// A fake of the part of the Base44 SDK that base44-exit's export function uses: list, filter and
// count on entities, in the skip form and the cursor form, with and without the service role.
// Writes exist only so that a test can prove that nothing wrote.

import { parseB44Time } from '../../src/core/time.mjs';
import { evaluateRead } from './rules.mjs';

const MAX_LIMIT = 5000;
const DEFAULT_LIMIT = 100;
const DEFAULT_SORT = '-created_date';
const TIME_FIELDS = new Set(['created_date', 'updated_date']);

/** Times are compared as moments, everything else as it is. */
function comparable(field, value) {
  if (TIME_FIELDS.has(field) && typeof value === 'string') {
    const time = parseB44Time(value);
    if (time) return time.getTime();
  }
  return value;
}

function compareValues(a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const left = String(a);
  const right = String(b);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function parseSort(sort) {
  const text = typeof sort === 'string' && sort !== '' ? sort : DEFAULT_SORT;
  if (text.startsWith('-')) return { field: text.slice(1), direction: -1 };
  return { field: text.replace(/^\+/, ''), direction: 1 };
}

/** The named field decides; the id breaks ties, so the order is the same on every call. */
function compareRows(a, b, { field, direction }) {
  const byField = compareValues(comparable(field, a[field]), comparable(field, b[field]));
  return direction * (byField !== 0 ? byField : compareValues(a.id, b.id));
}

function matchesQuery(row, query) {
  if (query === null || query === undefined) return true;
  return Object.entries(query).every(([field, expected]) => {
    if (field === '$or') return expected.some((part) => matchesQuery(row, part));
    if (field === '$and') return expected.every((part) => matchesQuery(row, part));

    const actual = comparable(field, row[field]);
    const wanted = (value) => comparable(field, value);
    const equals = (value) => (Array.isArray(row[field]) ? row[field].includes(value) : compareValues(actual, wanted(value)) === 0);

    if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) return equals(expected);

    return Object.entries(expected).every(([operator, argument]) => {
      switch (operator) {
        case '$gt':
          return actual != null && compareValues(actual, wanted(argument)) > 0;
        case '$gte':
          return actual != null && compareValues(actual, wanted(argument)) >= 0;
        case '$lt':
          return actual != null && compareValues(actual, wanted(argument)) < 0;
        case '$lte':
          return actual != null && compareValues(actual, wanted(argument)) <= 0;
        case '$eq':
          return equals(argument);
        case '$ne':
          return !equals(argument);
        case '$in':
          return Array.isArray(argument) && argument.some(equals);
        case '$nin':
          return Array.isArray(argument) && !argument.some(equals);
        default:
          throw new Error(`The stand-in does not know the query operator ${operator}.`);
      }
    });
  });
}

function clampLimit(limit) {
  const number = Number(limit);
  if (limit === undefined || limit === null || !Number.isFinite(number)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(number)));
}

function encodeCursor(row, field) {
  return Buffer.from(JSON.stringify([row[field] ?? null, row.id])).toString('base64url');
}

function decodeCursor(cursor) {
  try {
    const [value, id] = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (typeof id !== 'string') throw new Error('no id');
    return { value, id };
  } catch {
    throw new Error('The cursor is not valid.');
  }
}

function project(row, fields) {
  const names = typeof fields === 'string' ? fields.split(',') : fields;
  if (!Array.isArray(names) || names.length === 0) return row;
  const wanted = new Set(['id', ...names.map((name) => String(name).trim())]);
  return Object.fromEntries(Object.entries(row).filter(([key]) => wanted.has(key)));
}

const isOptions = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {ReturnType<import('./store.mjs').createStore>} store
 * @param {object} [options]
 * @param {boolean} [options.applyRules]  apply read rules to reads that do not use the service role
 * @param {object|null} [options.user]    the signed-in user those rules are checked against
 * @param {Record<string, object>} [options.rules]  entity name → its access rules
 * @param {() => Date} [options.now]      the clock used for writes
 */
export function createFakeSdk(store, { applyRules = false, user = null, rules = {}, now = () => new Date() } = {}) {
  /** Every write that went through this SDK, in order: `{entity, method}`. */
  const writes = [];

  function entityHandle(entity, service) {
    function visible() {
      if (!store.has(entity)) throw new Error(`Entity ${entity} was not found in this app.`);
      const all = store.list(entity);
      if (service || !applyRules) return all;
      return all.filter((row) => evaluateRead(rules[entity], row, user));
    }

    const select = (query, order) => visible().filter((row) => matchesQuery(row, query)).sort((a, b) => compareRows(a, b, order));
    const copies = (rows, fields) => rows.map((row) => project(structuredClone(row), fields));

    function skipPage(query, sort, limit, skip, fields) {
      const start = Math.max(0, Math.floor(Number(skip) || 0));
      return copies(select(query, parseSort(sort)).slice(start, start + clampLimit(limit)), fields);
    }

    function cursorPage(query, { cursor = null, limit, sort, fields } = {}) {
      const order = parseSort(sort);
      const sorted = select(query, order);
      let start = 0;
      if (cursor !== null && cursor !== undefined) {
        const { value, id } = decodeCursor(cursor);
        const marker = { [order.field]: value, id };
        start = sorted.findIndex((row) => compareRows(row, marker, order) > 0);
        if (start === -1) start = sorted.length;
      }
      const size = clampLimit(limit);
      const items = sorted.slice(start, start + size);
      const hasMore = start + size < sorted.length;
      return {
        items: copies(items, fields),
        next_cursor: hasMore ? encodeCursor(items.at(-1), order.field) : null,
        has_more: hasMore,
      };
    }

    return {
      /** `list(sort, limit, skip, fields)` returns a list; `list({cursor, limit, sort, fields})` returns a page. */
      async list(sortOrOptions, limit, skip, fields) {
        return isOptions(sortOrOptions) ? cursorPage({}, sortOrOptions) : skipPage({}, sortOrOptions, limit, skip, fields);
      },
      /** `filter(query, sort, limit, skip, fields)` or `filter(query, {cursor, limit, sort, fields})`. */
      async filter(query, sortOrOptions, limit, skip, fields) {
        return isOptions(sortOrOptions) ? cursorPage(query, sortOrOptions) : skipPage(query, sortOrOptions, limit, skip, fields);
      },
      async count(query) {
        return visible().filter((row) => matchesQuery(row, query)).length;
      },
      async create(data) {
        writes.push({ entity, method: 'create' });
        return structuredClone(store.insert(entity, data, now()));
      },
      async update(id, data) {
        writes.push({ entity, method: 'update' });
        return structuredClone(store.update(entity, id, data, now()));
      },
      async delete(id) {
        writes.push({ entity, method: 'delete' });
        store.remove(entity, id);
        return { success: true };
      },
    };
  }

  const entities = (service) => new Proxy({}, {
    get: (_target, name) => (typeof name === 'string' ? entityHandle(name, service) : undefined),
  });

  /** What a backend function gets from `createClientFromRequest(req)`. */
  function createClientFromRequest(_req) {
    return {
      entities: entities(false),
      asServiceRole: { entities: entities(true) },
      auth: {
        async me() {
          if (!user) throw new Error('Nobody is signed in.');
          return structuredClone(user);
        },
      },
    };
  }

  return { createClientFromRequest, writes };
}
