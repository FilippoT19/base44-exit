#!/usr/bin/env node
// Writes the part of docs/commands.md between the two marks from the table of commands, so the
// page cannot say something else than --help. With --check it only says whether the page is stale.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMMANDS } from '../src/cli/commands.mjs';
import { GLOBAL_OPTIONS } from '../src/core/args.mjs';

const START = '<!-- commands:start -->';
const END = '<!-- commands:end -->';

const cell = (text) => String(text).replaceAll('|', '\\|');

function optionRows(options) {
  return Object.entries(options).map(([name, spec]) => {
    const flag = `--${name}${spec.type === 'string' ? ` <${spec.value ?? 'value'}>` : ''}`;
    const short = spec.short ? `, \`-${spec.short}\`` : '';
    const notes = [spec.multiple ? 'Can be given more than once.' : '', spec.default !== undefined ? `Default: \`${spec.default}\`.` : ''].filter(Boolean).join(' ');
    return `| \`${flag}\`${short} | ${cell(spec.help)}${notes ? `. ${notes}` : ''} |`;
  });
}

/** The generated part of the page: every command in the order of --help, then the options all share. */
export function renderCommands(commands) {
  const out = [];
  for (const spec of Object.values(commands)) {
    out.push(`## base44-exit ${spec.usage}`, '', `${spec.summary}.`, '');
    if (spec.details?.length) out.push(spec.details.join('\n'), '');
    const rows = optionRows(spec.options ?? {});
    if (rows.length > 0) out.push('| Option | What it does |', '|---|---|', ...rows, '');
    if (spec.examples?.length) out.push('```bash', ...spec.examples, '```', '');
  }
  out.push('## Options every command takes', '', '| Option | What it does |', '|---|---|', ...optionRows(GLOBAL_OPTIONS), '');
  return out.join('\n');
}

/** The page with its generated part replaced. */
export function withCommands(page, generated) {
  const from = page.indexOf(START);
  const to = page.indexOf(END);
  if (from === -1 || to === -1 || to < from) throw new Error(`docs/commands.md needs the marks ${START} and ${END}`);
  return `${page.slice(0, from + START.length)}\n\n${generated}\n${page.slice(to)}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = fileURLToPath(new URL('../docs/commands.md', import.meta.url));
  const page = await readFile(file, 'utf8');
  const next = withCommands(page, renderCommands(COMMANDS));
  if (process.argv.includes('--check')) {
    if (next !== page) {
      console.error('docs/commands.md is not in line with the commands. Run "node scripts/gen-command-docs.mjs".');
      process.exit(1);
    }
    console.log('docs/commands.md is in line with the commands.');
  } else {
    if (next !== page) await writeFile(file, next);
    console.log(next === page ? 'docs/commands.md was already in line.' : 'Wrote docs/commands.md.');
  }
}
