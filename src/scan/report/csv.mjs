import { readRule, yesNo } from './words.mjs';

/** A spreadsheet runs a cell that starts with one of these as a formula. */
const RUNS_AS_FORMULA = /^[=+\-@\t\r]/;

function cell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (RUNS_AS_FORMULA.test(text)) text = `'${text}`;
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const sheet = (head, rows) => `${[head, ...rows].map((row) => row.map(cell).join(',')).join('\n')}\n`;

/** Several names in one cell, with a space between them: no separator a spreadsheet could split on. */
const names = (values) => values.join(' ');

/**
 * The three tables of a scan as CSV text, for a spreadsheet.
 *
 * @param {object} result the ScanResult
 * @returns {{entities: string, functions: string, pages: string}}
 */
export function renderCsv(result) {
  return {
    entities: sheet(
      ['entity', 'fields', 'access', 'read_rule', 'used_in_frontend', 'used_in_functions', 'referenced'],
      result.entities.map((entity) => [
        entity.name,
        entity.fields,
        entity.access,
        readRule(entity),
        entity.used_in.frontend.length,
        entity.used_in.functions.length,
        yesNo(entity.referenced),
      ]),
    ),
    functions: sheet(
      ['function', 'lines', 'service_role', 'entities', 'secrets', 'outside_hosts', 'called_by', 'note'],
      result.functions.map((fn) => [
        fn.name,
        fn.lines,
        yesNo(fn.service_role),
        names(fn.entities),
        names(fn.secrets),
        names(fn.hosts),
        names([
          ...fn.called_by.frontend,
          ...fn.called_by.functions.map((name) => `function:${name}`),
          ...fn.called_by.automations.map((name) => `automation:${name}`),
        ]),
        fn.note,
      ]),
    ),
    pages: sheet(
      ['page', 'lines', 'admin', 'entities'],
      result.frontend.pages.map((page) => [page.name, page.lines, yesNo(page.admin), names(page.entities)]),
    ),
  };
}
