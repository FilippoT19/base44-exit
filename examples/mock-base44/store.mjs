// The records of the stand-in, held in memory. Part of the local stand-in for Base44 that the tests
// and `base44-exit demo` run against. It is not Base44: it only does what base44-exit needs to read.

import { randomBytes } from 'node:crypto';

/** A time the way Base44 writes it: no zone, six decimals, meant as UTC. */
export function toB44Time(date) {
  return date.toISOString().replace('Z', '000');
}

/**
 * @param {Record<string, object[]>} records  entity name → its records
 */
export function createStore(records = {}) {
  const tables = new Map(Object.entries(records).map(([entity, rows]) => [entity, [...rows]]));

  function table(entity) {
    const rows = tables.get(entity);
    if (!rows) throw new Error(`This app has no entity called ${entity}.`);
    return rows;
  }

  function indexOf(entity, id) {
    const index = table(entity).findIndex((row) => row.id === id);
    if (index === -1) throw new Error(`There is no ${entity} record with the id "${id}".`);
    return index;
  }

  return {
    /** The entity names, in the order they were given. */
    entities: () => [...tables.keys()],

    has: (entity) => tables.has(entity),

    /** The live list. Callers must not change it: use insert, update and remove. */
    list: (entity) => table(entity),

    insert(entity, record, now = new Date()) {
      const stamp = toB44Time(now);
      const row = {
        ...record,
        id: record.id ?? randomBytes(12).toString('hex'),
        created_date: record.created_date ?? stamp,
        updated_date: record.updated_date ?? stamp,
      };
      table(entity).push(row);
      return row;
    },

    update(entity, id, patch, now = new Date()) {
      const rows = table(entity);
      const index = indexOf(entity, id);
      rows[index] = { ...rows[index], ...patch, id, updated_date: toB44Time(now) };
      return rows[index];
    },

    remove(entity, id) {
      const rows = table(entity);
      const [removed] = rows.splice(indexOf(entity, id), 1);
      return removed;
    },
  };
}
