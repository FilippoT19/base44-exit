import { Failure } from '../core/errors.mjs';

/**
 * Read a whole table through "skip and limit" pages while other people keep changing it.
 *
 * Plain skip paging loses records on a live table: when a record that was already read is changed
 * or deleted, everything after it moves one place back, and the next page starts one record too
 * late. So every page here starts a little inside what was already read (the overlap), and it
 * counts only if its first record is one that was read before, in the same version. If it is not,
 * the records have moved further than the overlap, and the walk steps back (four overlaps, then
 * twice as far each time) until it finds a record it knows.
 *
 * The table must be sorted so that a changed or new record goes to the end: by `updated_date`,
 * oldest first. A short page never ends the walk; only an empty answer past the last record does.
 * One thing is left to the next run: a record changed in the instant between the last page and
 * that empty answer.
 *
 * @param {(page: {skip: number, limit: number}) => Promise<object[]>} fetchPage
 * @param {object} options
 * @param {number} options.pageSize how many records to ask for at a time
 * @param {number} [options.overlap] how many records each page shares with what was read (1 or more)
 * @param {number} [options.maxRereads] how often in a row a page may fail to join before the walk gives up
 * @param {(record: object) => unknown} [options.idOf]
 * @param {(record: object) => unknown} [options.versionOf]
 * @param {(event: {type: 'reread', skip: number, back: number}) => void} [options.onEvent]
 * @returns {AsyncGenerator<object[]>} pages of records that are new, or newer than the version yielded before
 */
export async function* walkJoined(fetchPage, {
  pageSize,
  overlap = 25,
  maxRereads = 50,
  idOf = (record) => record.id,
  versionOf = (record) => record.updated_date,
  onEvent = () => {},
} = {}) {
  /** id → the version that was yielded */
  const seen = new Map();
  const known = (record) => seen.has(idOf(record)) && seen.get(idOf(record)) === versionOf(record);

  const read = async (skip) => {
    const items = await fetchPage({ skip, limit: pageSize });
    if (!Array.isArray(items)) throw new Failure('The answer to a page request was not a list of records.');
    return items;
  };

  let pos = 0; // how many places of the table have been covered
  let high = 0; // the furthest place a page with new records has reached
  let back = 0; // how far behind the overlap the next page starts, after a page that did not join
  let lastSize = pageSize;
  let stuckAt = -1;
  let stalls = 0;
  const stall = (sameRecords) => {
    stalls += 1;
    if (stalls <= maxRereads) return;
    if (sameRecords) {
      throw new Failure(`The same records came back ${maxRereads} times in a row, whatever position was asked for.`, {
        hint: 'The other side does not seem to page by position. Nothing was skipped, but the copy cannot go on this way.',
      });
    }
    throw new Failure(`The records kept changing while they were read: ${maxRereads} times in a row the next page did not join what was read before.`, {
      hint: 'Run it again when the app is quieter, or ask for larger pages with --page-size.',
    });
  };

  for (;;) {
    const ov = Math.max(1, Math.min(overlap, Math.floor(lastSize / 2)));
    // The first page starts at the top, and so does a step back that would go beyond it.
    const skip = Math.max(0, pos - ov - back);
    let items = await read(skip);
    if (skip === 0 && items.length === 0) return;

    if (skip > 0 && !(items.length > 0 && known(items[0]))) {
      stall(false);
      back = back === 0 ? ov * 4 : back * 2;
      onEvent({ type: 'reread', skip, back });
      continue;
    }
    back = 0;

    let end = skip + items.length;
    let fresh = items.filter((record) => !known(record));
    if (fresh.length === 0) {
      const probe = await read(end);
      if (probe.length === 0) {
        // Nothing after the last place read. That is the end only if this page still stands where
        // it stood: a record that went in between moves the ones behind it up, into this page.
        const again = await read(skip);
        const stands = again.length > 0 && idOf(again[0]) === idOf(items[0]) && known(again[0]);
        if (again.length === 0 ? skip === 0 : stands && again.every(known)) return;
        if (!stands) {
          stall(false);
          back = ov * 4;
          onEvent({ type: 'reread', skip, back });
        }
        continue;
      }
      // A page of one record cannot overlap and bring something new. The first time, the walk asks
      // again from the same place: more may come now. If it is one record again, the other side
      // gives one at a time, and what follows a record that was read is taken as the next page.
      const oneAtATime = items.length === 1 && stuckAt === end;
      stuckAt = items.length === 1 && !oneAtATime ? end : -1;
      if (oneAtATime) {
        // Nothing inside such a page joins it to what was read, so the walk looks once more at the
        // place it stood on. Records only ever move towards the start, so the same record on the
        // same place means nothing slid into the gap between the two requests.
        const again = await read(skip);
        if (!(again.length > 0 && idOf(again[0]) === idOf(items[0]) && known(again[0]))) {
          stall(false);
          back = ov * 4;
          onEvent({ type: 'reread', skip, back });
          continue;
        }
        items = probe;
        end += probe.length;
        fresh = probe.filter((record) => !known(record));
      }
      if (fresh.length === 0) {
        // Records that were read do not move forward, so known records past the furthest place mean trouble.
        if (end > high) stall(true);
        pos = end;
        lastSize = items.length;
        continue;
      }
    }

    for (const record of fresh) seen.set(idOf(record), versionOf(record));
    yield fresh;
    if (end > high) {
      high = end;
      stalls = 0;
    }
    pos = end;
    // A side that gives fewer records than asked gets a smaller overlap, so each page still brings new ones.
    lastSize = items.length;
  }
}
