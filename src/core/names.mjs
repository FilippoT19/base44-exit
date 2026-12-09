/**
 * Turn any name into a plain lower-case one: `OrderItem` → `order_item`, `Bad"Name` → `bad_name`.
 * Letters and digits of any alphabet are kept; everything else becomes one underscore.
 * The result is empty when the name holds no letter or digit.
 *
 * @param {string} value
 * @returns {string}
 */
export function snakeCase(value) {
  return String(value)
    .normalize('NFC')
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1_$2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1_$2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
}

/** Cut a string to at most `max` bytes of UTF-8 without cutting a character in half. */
function cutBytes(text, max) {
  if (Buffer.byteLength(text) <= max) return text;
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > max) break;
    out += ch;
    bytes += size;
  }
  return out;
}

/**
 * Give every name a database-safe name of its own: snake case, at most `max` bytes (Postgres keeps
 * 63), and different from every name already in `taken`. `taken` grows with the names handed out,
 * so several calls can share one namespace.
 *
 * @param {string[]} names
 * @param {Set<string>} taken
 * @param {number} [max]
 * @returns {Map<string, string>} original name → unique name, in the order given
 */
export function uniqueNames(names, taken, max = 63) {
  const result = new Map();
  for (const original of names) {
    const base = cutBytes(snakeCase(original), max).replace(/_+$/, '') || 'unnamed';
    let name = base;
    for (let k = 2; taken.has(name); k++) {
      const suffix = `_${k}`;
      name = cutBytes(base, max - suffix.length).replace(/_+$/, '') + suffix;
    }
    taken.add(name);
    result.set(original, name);
  }
  return result;
}

/** Quote a Postgres identifier. Any name is safe once quoted. */
export function pgIdent(name) {
  return quoted(name, '"');
}

/** Quote a Postgres string literal. */
export function pgLiteral(value) {
  return quoted(value, "'");
}

/**
 * A dollar sign is written as its code point, in Postgres's U& form. Generated function bodies sit
 * between dollar-quote tags, and a name taken from the data must never be able to close one.
 */
function quoted(value, mark) {
  const text = String(value).replaceAll('\u0000', '').replaceAll(mark, mark + mark);
  if (!text.includes('$')) return `${mark}${text}${mark}`;
  return `U&${mark}${text.replaceAll('\\', '\\\\').replaceAll('$', '\\0024')}${mark}`;
}
