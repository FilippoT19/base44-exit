const CODES = {
  bold: [1, 22],
  dim: [2, 22],
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  cyan: [36, 39],
};

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Width of a string on screen: colour codes take no room. */
export function width(text) {
  return [...String(text).replace(ANSI, '')].length;
}

/** Text that came from a file or from the network may hold anything. Control characters must not reach the terminal. */
export function safe(value) {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');
}

/**
 * Break text into lines no longer than `width`, at spaces. A word longer than a line stays whole.
 *
 * @param {string} text
 * @param {number} width
 * @returns {string[]}
 */
export function wrap(text, width) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(' ').filter(Boolean)) {
    if (line !== '' && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

/**
 * Everything a command prints goes through here.
 *
 * Good news (`ok`, `info`, headings, tables) goes to standard output; warnings and failures go to
 * standard error. With `json`, standard output carries only the value passed to `result`. With
 * `quiet`, only warnings and failures are printed.
 *
 * @param {{stdout: {write: Function, isTTY?: boolean}, stderr: {write: Function}, json?: boolean, color?: boolean, quiet?: boolean}} options
 */
export function createUi({ stdout, stderr, json = false, color = false, quiet = false }) {
  const paint = {};
  for (const [name, [open, close]] of Object.entries(CODES)) {
    paint[name] = (text) => (color ? `\u001b[${open}m${text}\u001b[${close}m` : String(text));
  }

  const silent = json || quiet;
  // A progress line stays on the terminal until something else is printed. Whatever prints next
  // wipes it first, whichever progress line it belongs to, so two lines never run into each other.
  let progressShown = false;
  const clearProgress = () => {
    if (progressShown) stdout.write('\r\u001b[2K');
    progressShown = false;
  };
  const out = (text = '') => { if (!silent) { clearProgress(); stdout.write(`${text}\n`); } };
  const err = (text = '') => { clearProgress(); stderr.write(`${text}\n`); };
  const padTo = (text, size) => text + ' '.repeat(Math.max(0, size - width(text)));
  /** How wide a line may be: the terminal's width, never under 60 or over 120, and 100 when it is unknown. */
  const columns = Math.max(60, Math.min(Number(stdout.columns) || 100, 120));

  return {
    paint,
    json,
    columns,
    /** A plain line. */
    line: out,
    /** Text wrapped to the width of the terminal, every line indented by `indent` spaces. */
    text(words, { indent = 0, style = (line) => line } = {}) {
      for (const line of wrap(words, columns - indent)) out(`${' '.repeat(indent)}${style(line)}`);
    },
    /**
     * The very thing a command was asked to print, exactly as it is, so that it can be piped into a
     * file. --quiet does not silence it; with --json it is left out, because the result carries it.
     */
    write(exact) { if (!json) stdout.write(exact); },
    heading(text) { out(); out(paint.bold(text)); },
    ok(text) { out(`${paint.green('✓')} ${text}`); },
    info(text) { out(`${paint.cyan('→')} ${text}`); },
    warn(text) { err(`${paint.yellow('!')} ${text}`); },
    fail(text) { err(`${paint.red('✗')} ${text}`); },
    /** A second line under a warning or a failure: what to check or do next. */
    hint(text) { err(`  ${paint.dim(text)}`); },

    /**
     * @param {Array<Array<string|number>>} rows
     * @param {{head?: string[], align?: Array<'left'|'right'>, indent?: number}} [options]
     */
    table(rows, { head, align = [], indent = 0 } = {}) {
      if (silent) return;
      const all = (head ? [head, ...rows] : rows).map((row) => row.map((cell) => String(cell ?? '')));
      const columns = Math.max(0, ...all.map((row) => row.length));
      const sizes = Array.from({ length: columns }, (_, c) => Math.max(0, ...all.map((row) => width(row[c] ?? ''))));
      const format = (row, style) => {
        const cells = sizes.map((size, c) => {
          const cell = row[c] ?? '';
          const gap = ' '.repeat(size - width(cell));
          const text = style ? style(cell) : cell;
          return align[c] === 'right' ? gap + text : text + gap;
        });
        return (' '.repeat(indent) + cells.join('  ')).trimEnd();
      };
      if (head) {
        out(format(all[0], paint.bold));
        out(' '.repeat(indent) + paint.dim(sizes.map((size) => '─'.repeat(size)).join('  ')));
      }
      for (const row of all.slice(head ? 1 : 0)) out(format(row));
    },

    /**
     * @param {Array<[string, string|number]>} pairs
     * @param {{indent?: number}} [options]
     */
    kv(pairs, { indent = 2 } = {}) {
      if (silent) return;
      const size = Math.max(0, ...pairs.map(([key]) => width(key)));
      for (const [key, value] of pairs) out(`${' '.repeat(indent)}${paint.dim(padTo(String(key), size))}  ${value}`);
    },

    /**
     * A line that updates in place on a terminal and prints once, at the end, anywhere else.
     * @param {string} label
     */
    progress(label) {
      const live = !silent && stdout.isTTY === true;
      return {
        update(text) {
          if (!live) return;
          stdout.write(`\r\u001b[2K${paint.dim('…')} ${label}  ${paint.dim(text)}`);
          progressShown = true;
        },
        done(text) { out(`${paint.green('✓')} ${label}  ${text}`); },
        fail(text) { err(`${paint.red('✗')} ${label}  ${text}`); },
      };
    },

    /** The command's result: printed as JSON with `json`, not printed otherwise. */
    result(value) {
      if (json) stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    },
  };
}
