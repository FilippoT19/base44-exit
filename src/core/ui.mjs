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
  const out = (text = '') => { if (!silent) stdout.write(`${text}\n`); };
  const err = (text = '') => { stderr.write(`${text}\n`); };
  const padTo = (text, size) => text + ' '.repeat(Math.max(0, size - width(text)));

  return {
    paint,
    json,
    /** How wide a line may be: the terminal's width, never under 60 or over 120, and 100 when it is unknown. */
    columns: Math.max(60, Math.min(Number(stdout.columns) || 100, 120)),
    /** A plain line. */
    line: out,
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
      let shown = false;
      const clear = () => { if (live && shown) stdout.write('\r\u001b[2K'); shown = false; };
      return {
        update(text) {
          if (!live) return;
          stdout.write(`\r\u001b[2K${paint.dim('…')} ${label}  ${paint.dim(text)}`);
          shown = true;
        },
        done(text) { clear(); out(`${paint.green('✓')} ${label}  ${text}`); },
        fail(text) { clear(); err(`${paint.red('✗')} ${label}  ${text}`); },
      };
    },

    /** The command's result: printed as JSON with `json`, not printed otherwise. */
    result(value) {
      if (json) stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    },
  };
}
