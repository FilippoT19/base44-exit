import { Failure } from './errors.mjs';

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const MAX_DEPTH = 512;

/**
 * Parse JSON that may carry comments, trailing commas and a byte-order mark, the way Base44 writes
 * its `.jsonc` files. A mistake in the text raises a `Failure` that names the file and the line.
 *
 * @param {string} text
 * @param {{file?: string}} [options] `file` is only used in error messages
 * @returns {any}
 */
export function parseJsonc(text, { file } = {}) {
  const src = typeof text === 'string' ? text : String(text);
  const n = src.length;
  let i = src.charCodeAt(0) === 0xfeff ? 1 : 0;

  const fail = (what, at = i) => {
    let line = 1;
    for (let k = 0; k < at && k < n; k++) if (src.charCodeAt(k) === 10) line++;
    throw new Failure(`${file ?? 'JSON text'}: ${what} on line ${line}.`);
  };
  const failHere = (what) => fail(i >= n ? 'the text ends too early' : what);

  const skip = () => {
    for (;;) {
      const c = src.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) {
        i++;
      } else if (c === 47 && src.charCodeAt(i + 1) === 47) {
        const end = src.indexOf('\n', i);
        i = end === -1 ? n : end;
      } else if (c === 47 && src.charCodeAt(i + 1) === 42) {
        const end = src.indexOf('*/', i + 2);
        if (end === -1) fail('a comment is never closed');
        i = end + 2;
      } else {
        return;
      }
    }
  };

  const readString = () => {
    const start = i;
    i++;
    for (;;) {
      if (i >= n) fail('a string is never closed', start);
      const c = src.charCodeAt(i);
      if (c === 10) fail('a string is never closed', start);
      if (c === 34) break;
      i += c === 92 ? 2 : 1;
    }
    i++;
    const raw = src.slice(start, i);
    try {
      return JSON.parse(raw);
    } catch {
      // Tolerate raw tabs and other control characters inside a string, as editors do.
      const escaped = raw.replace(/[\u0000-\u001f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
      try {
        return JSON.parse(escaped);
      } catch {
        return fail('a string contains a broken escape', start);
      }
    }
  };

  const readValue = (depth) => {
    if (depth > MAX_DEPTH) fail('the data is nested too deeply to read');
    skip();
    if (i >= n) fail('the text ends too early');
    const c = src.charCodeAt(i);

    if (c === 123) {
      i++;
      const object = {};
      for (;;) {
        skip();
        if (src.charCodeAt(i) === 125) { i++; return object; }
        if (src.charCodeAt(i) !== 34) failHere('a property name in double quotes was expected');
        const key = readString();
        skip();
        if (src.charCodeAt(i) !== 58) failHere('a colon was expected after a property name');
        i++;
        const value = readValue(depth + 1);
        if (key === '__proto__') {
          Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
        } else {
          object[key] = value;
        }
        skip();
        const next = src.charCodeAt(i);
        if (next === 44) { i++; continue; }
        if (next === 125) { i++; return object; }
        failHere('a comma or a closing brace was expected');
      }
    }

    if (c === 91) {
      i++;
      const list = [];
      for (;;) {
        skip();
        if (src.charCodeAt(i) === 93) { i++; return list; }
        list.push(readValue(depth + 1));
        skip();
        const next = src.charCodeAt(i);
        if (next === 44) { i++; continue; }
        if (next === 93) { i++; return list; }
        failHere('a comma or a closing bracket was expected');
      }
    }

    if (c === 34) return readString();
    if (src.startsWith('true', i)) { i += 4; return true; }
    if (src.startsWith('false', i)) { i += 5; return false; }
    if (src.startsWith('null', i)) { i += 4; return null; }

    NUMBER.lastIndex = i;
    const number = NUMBER.exec(src);
    if (number) { i += number[0].length; return Number(number[0]); }
    return fail('something that is not valid JSON was found');
  };

  const value = readValue(0);
  skip();
  if (i < n) fail('there is extra text after the end of the data');
  return value;
}
