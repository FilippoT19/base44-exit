import { HEADLINE, levelOf, number, sourceSentence, summaryRows } from './words.mjs';

/** A list of names longer than this is cut to its first few in the terminal. The reports have them all. */
const NAMES_IN_FULL = 10;
const NAMES_WHEN_CUT = 8;

/** Text from the scanned code may hold anything. Control characters must not reach the terminal. */
const safe = (value) => String(value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');

/** Break text into lines no longer than `width`, at spaces. A word longer than a line stays whole. */
function wrap(text, width) {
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

/** A label followed by its detail. The label stays in one piece; the detail wraps under it. */
function labelled(label, detail, width) {
  const lines = [];
  let line = label;
  let gap = '  ';
  for (const word of detail.split(' ').filter(Boolean)) {
    if (line.length + gap.length + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = `${line}${gap}${word}`;
    }
    gap = ' ';
  }
  lines.push(line);
  return lines;
}

function shortList(names) {
  if (names.length <= NAMES_IN_FULL) return names.join(', ');
  return `${names.slice(0, NAMES_WHEN_CUT).join(', ')} and ${number(names.length - NAMES_WHEN_CUT)} more`;
}

/**
 * Print the summary of a scan: the counts, what still runs on Base44 and what replaces it, what to
 * watch, where the report is and what to run next. Nothing in it depends on the date.
 *
 * @param {object} result the ScanResult
 * @param {ReturnType<import('../../core/ui.mjs').createUi>} ui
 * @param {{report?: {dir: string}|null}} [options] `report.dir` is the report folder as it was typed
 */
export function renderTerminal(result, ui, { report = null } = {}) {
  const { paint, columns } = ui;
  const heading = (text) => {
    ui.line();
    for (const line of wrap(text, columns)) ui.line(paint.bold(line));
  };
  const put = (indent, text, style = (line) => line) => {
    for (const line of wrap(text, columns - indent)) ui.line(`${' '.repeat(indent)}${style(line)}`);
  };

  heading(`${safe(result.project.name)}: ${HEADLINE}`);
  ui.line();
  const rows = summaryRows(result).map((row) => [row.many, number(row.count), row.note]);
  if (result.summary.sdk_version) rows.push(['Base44 SDK', safe(result.summary.sdk_version), '']);
  ui.table(rows, { indent: 2, align: ['left', 'right', 'left'] });
  put(2, sourceSentence(result.summary), paint.dim);
  for (const problem of result.problems) ui.warn(`${safe(problem.file)}: ${safe(problem.message)}`);

  heading('What still runs on Base44, and what replaces it');
  for (const dependency of result.dependencies) {
    const label = safe(dependency.label);
    const [first, ...rest] = labelled(label, safe(dependency.detail), columns - 4);
    ui.line(`  ${paint.bold(label)}${paint.dim(first.slice(label.length))}`);
    for (const line of rest) ui.line(`    ${paint.dim(line)}`);
    wrap(safe(dependency.replacement), columns - 6).forEach((line, index) => {
      ui.line(`    ${index === 0 ? paint.green('→') : ' '} ${line}`);
    });
  }

  if (result.watch.length > 0) {
    heading('What to watch');
    for (const item of result.watch) {
      const mark = levelOf(item) === 'warn' ? paint.yellow('!') : paint.dim('·');
      wrap(safe(item.message), columns - 4).forEach((line, index) => ui.line(`  ${index === 0 ? mark : ' '} ${line}`));
      put(6, shortList(item.items.map(safe)), paint.dim);
    }
  }

  if (report) {
    heading('Report');
    ui.line(`  ${paint.bold(`${report.dir}/report.html`)}`);
    put(4, 'Open it in a browser. The same folder holds report.md, scan.json and three CSV files (entities, functions, pages).', paint.dim);
  }

  heading('Next');
  result.next.forEach((step, index) => {
    ui.line(`  ${index + 1}. ${paint.bold(safe(step.command))}`);
    put(5, safe(step.why), paint.dim);
  });
}
