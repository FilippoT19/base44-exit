import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Failure } from '../src/core/errors.mjs';
import { walkJoined } from '../src/sources/paging.mjs';

/** A walk that asks more often than this is a walk that would never end. */
const MOST_REQUESTS = 3000;

const stamp = (n) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();

/**
 * A table in memory, served in pages the way Base44 serves them: sorted by `updated_date`, then by
 * id. `afterRequest(table, n)` runs once the n-th request has been answered, so a test can change
 * the table between two requests.
 */
function makeTable(size, { cap = Infinity, afterRequest = () => {} } = {}) {
  let clock = 0;
  let made = 0;
  const table = {
    rows: [],
    requests: [],
    touched: new Set(),
    insert() {
      made += 1;
      const row = { id: `r${String(made).padStart(5, '0')}`, updated_date: stamp((clock += 1)), n: made };
      table.rows.push(row);
      return row;
    },
    update(row) {
      row.updated_date = stamp((clock += 1));
      table.touched.add(row.id);
    },
    remove(row) {
      table.rows.splice(table.rows.indexOf(row), 1);
      table.touched.add(row.id);
    },
    sorted() {
      return [...table.rows].sort((a, b) => (a.updated_date === b.updated_date ? (a.id < b.id ? -1 : 1) : a.updated_date < b.updated_date ? -1 : 1));
    },
    fetchPage: async ({ skip, limit }) => {
      assert.ok(table.requests.length < MOST_REQUESTS, 'the walk comes to an end');
      assert.ok(Number.isInteger(skip) && skip >= 0, `skip is a position: ${skip}`);
      assert.ok(Number.isInteger(limit) && limit >= 1, `limit is a size: ${limit}`);
      table.requests.push({ skip, limit });
      const page = table.sorted().slice(skip, skip + Math.min(limit, cap)).map((row) => ({ ...row }));
      afterRequest(table, table.requests.length);
      return page;
    },
  };
  for (let i = 0; i < size; i += 1) table.insert();
  return table;
}

/** Walk to the end and keep everything that was yielded. */
async function walk(table, options = {}) {
  const events = [];
  const pages = [];
  for await (const page of walkJoined(table.fetchPage, { pageSize: 100, onEvent: (event) => events.push(event), ...options })) {
    assert.ok(page.length > 0, 'an empty page is never yielded');
    pages.push(page);
  }
  const yielded = pages.flat();
  /** id → the last version that was yielded for it */
  const last = new Map(yielded.map((row) => [row.id, row.updated_date]));
  return { pages, yielded, last, events };
}

/** Every record now in the table was yielded in the version it has now. */
function assertCurrent(table, last, note = '') {
  for (const row of table.rows) assert.equal(last.get(row.id), row.updated_date, `${note}${row.id} in its last version`);
}

/** A small random number generator with a seed, so a failing run can be repeated. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('returns every record on a quiet table', async () => {
  for (const size of [0, 1, 99, 100, 101, 350]) {
    const table = makeTable(size);
    const { yielded, pages } = await walk(table);
    assert.deepEqual(yielded.map((row) => row.id), table.sorted().map((row) => row.id), `${size} records, each once and in order`);
    assert.ok(pages.every((page) => page.length <= 100));
    assert.ok(table.requests.every((request) => request.limit === 100));
    assert.ok(table.requests.length <= Math.ceil(size / 75) + 3, `${size} records took ${table.requests.length} requests`);
  }
});

test('an empty table costs one request', async () => {
  const table = makeTable(0);
  await walk(table);
  assert.deepEqual(table.requests, [{ skip: 0, limit: 100 }]);
});

test('each page after the first starts inside what was already read', async () => {
  const table = makeTable(350);
  await walk(table);
  assert.deepEqual(table.requests.slice(0, 4).map((request) => request.skip), [0, 75, 150, 225]);

  // the overlap is never more than half of what the last page held
  const small = makeTable(40);
  await walk(small, { pageSize: 10 });
  assert.deepEqual(small.requests.slice(0, 3).map((request) => request.skip), [0, 5, 10]);

  const wide = makeTable(350);
  await walk(wide, { overlap: 10 });
  assert.deepEqual(wide.requests.slice(0, 3).map((request) => request.skip), [0, 90, 180]);

  // and never less than one record, or nothing would say that two pages join
  const none = makeTable(250);
  const { yielded } = await walk(none, { overlap: 0 });
  assert.deepEqual(none.requests.slice(0, 3).map((request) => request.skip), [0, 99, 198]);
  assert.equal(yielded.length, 250);
});

test('returns every record when three already-read records change after every request', async () => {
  const table = makeTable(350, {
    afterRequest(t, n) {
      if (n > 12) return;
      for (const row of t.sorted().slice(n, n + 3)) t.update(row);
    },
  });
  const { last } = await walk(table);
  assert.equal(last.size, 350);
  assertCurrent(table, last);
});

test('returns every record when records are deleted mid-walk', async () => {
  const table = makeTable(350, {
    afterRequest(t, n) {
      if (n > 6) return;
      // some that were read already, and some that were not
      const rows = t.sorted();
      for (const row of [...rows.slice(3, 8), ...rows.slice(-4)]) t.remove(row);
    },
  });
  const { last } = await walk(table);
  assert.equal(table.rows.length, 350 - 6 * 9);
  assertCurrent(table, last);
});

test('returns every record when 60 records shift between two requests', async () => {
  for (const change of ['remove', 'update']) {
    const table = makeTable(350, {
      afterRequest(t, n) {
        if (n === 2) for (const row of t.sorted().slice(0, 60)) t[change](row);
      },
    });
    const { last, events } = await walk(table);
    assertCurrent(table, last, `${change}: `);
    assert.ok(events.some((event) => event.type === 'reread'), `${change}: the walk stepped back`);

    // the step back is four overlaps the first time
    const at = table.requests.findIndex((request, i) => i > 0 && request.skip < table.requests[i - 1].skip);
    assert.equal(table.requests[at - 1].skip - table.requests[at].skip, 100, change);
  }
});

test('steps back twice as far each time until it finds its place', async () => {
  const table = makeTable(2000, {
    afterRequest(t, n) {
      if (n === 12) for (const row of t.sorted().slice(0, 300)) t.remove(row);
    },
  });
  const { last, events } = await walk(table);
  assertCurrent(table, last);
  const rereads = events.filter((event) => event.type === 'reread');
  assert.deepEqual(rereads.map((event) => event.back), [100, 200, 400]);
  assert.deepEqual(rereads.map((event) => event.skip), [900, 800, 700]);
});

test('a walk that had to step back is not out of patience for the pages it reads again', async () => {
  // Three steps back, then several pages of records that were all read before: that is the way
  // back to where the walk was, not a table that stands still.
  const table = makeTable(2000, {
    afterRequest(t, n) {
      if (n === 12) for (const row of t.sorted().slice(0, 300)) t.remove(row);
    },
  });
  const { last, events } = await walk(table, { maxRereads: 3 });
  assert.equal(events.length, 3);
  assertCurrent(table, last);
});

test('patience is counted between two steps forward, not over the whole walk', async () => {
  // Ten times the records move further than the overlap. Each time one step back is enough.
  const table = makeTable(2000, {
    afterRequest(t, n) {
      if (n % 4 === 0 && n <= 40) for (const row of t.sorted().slice(0, 30)) t.remove(row);
    },
  });
  const { last, events } = await walk(table, { maxRereads: 2 });
  assert.equal(events.length, 10);
  assert.equal(table.rows.length, 1700);
  assertCurrent(table, last);
});

test('a table that now ends before the next page is read again from further back', async () => {
  // 100 of 200 are read. Then 90 of those and 40 others go: the table ends at 70, before place 75.
  const table = makeTable(200, {
    afterRequest(t, n) {
      if (n !== 1) return;
      const rows = t.sorted();
      for (const row of [...rows.slice(0, 90), ...rows.slice(-40)]) t.remove(row);
    },
  });
  const { last, events } = await walk(table);
  assert.equal(table.rows.length, 70);
  assert.deepEqual(events, [{ type: 'reread', skip: 75, back: 100 }]);
  assertCurrent(table, last);
});

test('returns every record when the server caps every page at 37 rows', async () => {
  const table = makeTable(350, { cap: 37 });
  const { yielded } = await walk(table);
  assert.deepEqual(yielded.map((row) => row.id), table.sorted().map((row) => row.id));
  assert.ok(table.requests.every((request) => request.limit === 100), 'it keeps asking for full pages');
  // the overlap follows what a page really holds: half of 37, not the 25 of a full page
  assert.deepEqual(table.requests.slice(0, 4).map((request) => request.skip), [0, 19, 38, 57]);
});

test('a server that gives one, two or three rows at a time is still read to the end', async () => {
  for (const cap of [1, 2, 3]) {
    const table = makeTable(30, { cap });
    const { yielded } = await walk(table);
    assert.deepEqual(yielded.map((row) => row.id), table.sorted().map((row) => row.id), `pages of ${cap}`);
  }
  const one = makeTable(12);
  const { yielded } = await walk(one, { pageSize: 1 });
  assert.equal(yielded.length, 12);
});

test('one row at a time is no reason to take the next page on trust', async () => {
  // The last page holds one record. Before the next request a record that was read changes and
  // another is added: the changed one now sits where the walk has already been.
  const table = makeTable(101, {
    afterRequest(t, n) {
      if (n !== 3) return;
      t.update(t.sorted()[5]);
      t.insert();
    },
  });
  const { last } = await walk(table, { pageSize: 100, overlap: 1 });
  assert.equal(last.size, 102);
  assertCurrent(table, last);
});

test('one row at a time: a record deleted between any two requests costs no other record', async () => {
  // Whatever the moment of the deletion, the records behind it move up one place. With pages of one
  // record there is no overlap inside a page, so the walk has to look again at where it stood.
  for (let moment = 1; moment <= 45; moment += 1) {
    const table = makeTable(12, {
      afterRequest(t, n) {
        if (n === moment && t.rows.length === 12) t.remove(t.sorted()[0]);
      },
    });
    const { last } = await walk(table, { pageSize: 1 });
    assertCurrent(table, last, `deleted after request ${moment}: `);
  }
});

test('an empty answer after the last place is checked before the walk ends', async () => {
  // Three records, one per page. The last one goes, then the first: the second now sits on the
  // first place, and the place after it is empty. That is not the end of the table as it was read.
  const table = makeTable(3, {
    afterRequest(t, n) {
      if (n === 1) t.remove(t.sorted()[2]);
      if (n === 2) t.remove(t.sorted()[0]);
    },
  });
  const { last } = await walk(table, { pageSize: 1 });
  assertCurrent(table, last);
  assert.equal(last.has('r00002'), true);
});

test('a page that shrinks to less than the overlap does not send the walk backwards', async () => {
  let cap = 100;
  const table = makeTable(400, {
    afterRequest(t, n) {
      cap = n >= 2 ? 10 : 100;
    },
  });
  const fetchPage = async ({ skip, limit }) => (await table.fetchPage({ skip, limit })).slice(0, cap);
  const { yielded } = await walk({ fetchPage });
  assert.equal(new Set(yielded.map((row) => row.id)).size, 400);
});

test('records are told apart by id and version, whatever those are called', async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ key: `k${String(i).padStart(4, '0')}`, rev: 1 }));
  let requests = 0;
  const fetchPage = async ({ skip, limit }) => {
    requests += 1;
    assert.ok(requests < MOST_REQUESTS);
    const page = rows.slice(skip, skip + limit).map((row) => ({ ...row }));
    // after the second request, a record that was read gets a new version and moves to the end
    if (requests === 2) rows.push({ ...rows.splice(10, 1)[0], rev: 2 });
    return page;
  };
  const seen = [];
  for await (const page of walkJoined(fetchPage, { pageSize: 100, idOf: (row) => row.key, versionOf: (row) => row.rev })) seen.push(...page);
  assert.equal(new Set(seen.map((row) => row.key)).size, 250);
  assert.deepEqual(seen.filter((row) => row.key === 'k0010').map((row) => row.rev), [1, 2]);
});

test('records without a version are read once each', async () => {
  const rows = Array.from({ length: 230 }, (_, i) => ({ id: `u${String(i).padStart(4, '0')}` }));
  let requests = 0;
  const fetchPage = async ({ skip, limit }) => {
    requests += 1;
    assert.ok(requests < MOST_REQUESTS);
    return rows.slice(skip, skip + limit);
  };
  const seen = [];
  for await (const page of walkJoined(fetchPage, { pageSize: 100 })) seen.push(...page);
  assert.deepEqual(seen.map((row) => row.id), rows.map((row) => row.id));
});

test('a first row that was never read is not taken for a join, even with no version', async () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ id: `u${String(i).padStart(4, '0')}` }));
  let requests = 0;
  const fetchPage = async ({ skip, limit }) => {
    requests += 1;
    assert.ok(requests < MOST_REQUESTS);
    const page = rows.slice(skip, skip + limit);
    if (requests === 1) rows.splice(0, 60);
    return page;
  };
  const seen = new Set();
  for await (const page of walkJoined(fetchPage, { pageSize: 100 })) for (const row of page) seen.add(row.id);
  for (const row of rows) assert.ok(seen.has(row.id), row.id);
});

test('fails clearly when the table never settles', async () => {
  let made = 0;
  let requests = 0;
  // Whatever is asked, the answer is a page of records nobody has seen.
  const fetchPage = async ({ limit }) => {
    requests += 1;
    assert.ok(requests < MOST_REQUESTS, 'the walk gives up');
    return Array.from({ length: limit }, () => ({ id: `x${(made += 1)}`, updated_date: stamp(made) }));
  };
  const run = (options) => async () => {
    for await (const page of walkJoined(fetchPage, { pageSize: 100, ...options })) assert.ok(page.length > 0);
  };
  await assert.rejects(run(), (err) => {
    assert.ok(err instanceof Failure);
    assert.match(err.message, /kept changing/);
    assert.match(err.message, /50 times/);
    assert.match(err.hint, /quieter/);
    return true;
  });
  assert.ok(requests <= 120, `${requests} requests`);

  // the patience can be set
  requests = 0;
  await assert.rejects(run({ maxRereads: 3 }), /3 times/);
  assert.equal(requests, 8);
});

test('a server that ignores the position fails instead of going round for ever', async () => {
  for (const size of [10, 1]) {
    const same = Array.from({ length: size }, (_, i) => ({ id: `s${i}`, updated_date: stamp(i) }));
    let requests = 0;
    const fetchPage = async () => {
      requests += 1;
      assert.ok(requests < MOST_REQUESTS, 'the walk gives up');
      return same.map((row) => ({ ...row }));
    };
    const seen = [];
    const run = async () => {
      for await (const page of walkJoined(fetchPage, { pageSize: 10 })) seen.push(...page);
    };
    await assert.rejects(run, (err) => err instanceof Failure && /same records/.test(err.message) && typeof err.hint === 'string');
    assert.equal(seen.length, size, 'what it did read was handed over once');
  }
});

test('an answer that is not a list is a plain failure', async () => {
  const run = async () => {
    for await (const page of walkJoined(async () => ({ items: [] }), { pageSize: 10 })) assert.ok(page);
  };
  await assert.rejects(run, (err) => err instanceof Failure && /list of records/.test(err.message));
});

test('200 random walks: every record that was left alone is returned', async () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const rand = random(seed);
    const pick = (n) => Math.floor(rand() * n);
    const size = pick(400);
    const pageSize = [2, 3, 7, 10, 50, 100][pick(6)];
    const cap = rand() < 0.3 ? 2 + pick(pageSize) : Infinity;
    const busyFor = pick(40);
    const rate = pick(4);

    const table = makeTable(size, {
      cap,
      afterRequest(t, n) {
        if (n > busyFor) return;
        for (let i = 0; i < rate; i += 1) {
          const kind = pick(3);
          if (kind === 0 || t.rows.length === 0) t.touched.add(t.insert().id);
          else if (kind === 1) t.update(t.rows[pick(t.rows.length)]);
          else t.remove(t.rows[pick(t.rows.length)]);
        }
      },
    });

    const { last } = await walk(table, { pageSize });
    const note = `seed ${seed}: `;
    for (const row of table.rows) {
      if (!table.touched.has(row.id)) assert.equal(last.get(row.id), row.updated_date, `${note}${row.id}`);
    }
    // What changed while the table was busy is there in its last version too, when the table was
    // quiet for the last requests of the walk.
    if (busyFor < table.requests.length - 3) assertCurrent(table, last, note);
  }
});
