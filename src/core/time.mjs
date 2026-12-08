// Base44 writes times like "2026-06-01T09:23:41.481000": microseconds, and no time zone.
// They are UTC. These helpers read that shape (and the usual ISO shapes) and can move a time
// by some milliseconds while writing it back exactly the way it came.

const SHAPE = /^(\d{4})-(\d{2})-(\d{2})(?:([T ])(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?(Z|z|[+-]\d{2}(?::?\d{2})?)?$/;

const pad = (number, width = 2) => String(number).padStart(width, '0');

/** @returns {null | {utcMs: number, offsetMs: number, sep: string|undefined, seconds: boolean, fraction: string|undefined, zone: string}} */
function read(raw) {
  if (typeof raw !== 'string') return null;
  const m = SHAPE.exec(raw.trim());
  if (!m) return null;
  const [, y, mo, d, sep, h = '00', mi = '00', s, fraction, zone = ''] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s ?? '0');
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null; // 30 February and friends
  const millis = Number(`${fraction ?? ''}000`.slice(0, 3));
  date.setUTCHours(hour, minute, second, millis);

  let offsetMs = 0;
  if (zone !== '' && zone !== 'Z' && zone !== 'z') {
    const digits = zone.slice(1).replace(':', '');
    const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || '0');
    offsetMs = (zone[0] === '-' ? -1 : 1) * minutes * 60000;
  }
  return { utcMs: date.getTime() - offsetMs, offsetMs, sep, seconds: s !== undefined, fraction, zone };
}

/**
 * Read a time written by Base44. A time without a zone is UTC.
 *
 * @param {unknown} raw
 * @returns {Date|null} null when the value is not a time, or names a date that cannot exist
 */
export function parseB44Time(raw) {
  const parts = read(raw);
  return parts ? new Date(parts.utcMs) : null;
}

/**
 * The same instant as an ISO string in UTC, or null.
 *
 * @param {unknown} raw
 * @returns {string|null}
 */
export function toIsoUtc(raw) {
  const date = parseB44Time(raw);
  return date ? date.toISOString() : null;
}

/**
 * Move a time by `deltaMs` and write it back in the shape it came in: same separator, same number
 * of fraction digits, same zone suffix (or none). A value that is not a time is returned unchanged.
 *
 * @param {string} raw
 * @param {number} deltaMs
 * @returns {string}
 */
export function shiftB44Time(raw, deltaMs) {
  const parts = read(raw);
  if (!parts) return raw;
  // Wall-clock time in the original zone, read through the UTC getters.
  const wall = new Date(parts.utcMs + deltaMs + parts.offsetMs);
  let out = `${pad(wall.getUTCFullYear(), 4)}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`;
  if (parts.sep !== undefined) {
    out += `${parts.sep}${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}`;
    if (parts.seconds) {
      out += `:${pad(wall.getUTCSeconds())}`;
      if (parts.fraction !== undefined) {
        const digits = pad(wall.getUTCMilliseconds(), 3) + parts.fraction.slice(3);
        out += `.${digits.slice(0, parts.fraction.length)}`;
      }
    }
  }
  return out + parts.zone;
}
