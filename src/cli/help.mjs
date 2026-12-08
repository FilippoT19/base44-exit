import { GLOBAL_OPTIONS } from '../core/args.mjs';
import { VERSION } from '../version.mjs';

function flagLabel(name, spec) {
  const short = spec.short ? `-${spec.short}, ` : '    ';
  const value = spec.type === 'string' ? ` <${spec.value ?? 'value'}>` : '';
  return `${short}--${name}${value}`;
}

function optionRows(options) {
  return Object.entries(options).map(([name, spec]) => {
    const notes = [];
    if (spec.multiple) notes.push('repeatable');
    if (spec.default !== undefined) notes.push(`default ${spec.default}`);
    return [flagLabel(name, spec), notes.length ? `${spec.help} (${notes.join(', ')})` : spec.help];
  });
}

function columns(rows, size = Math.max(0, ...rows.map(([left]) => left.length))) {
  return rows.map(([left, right]) => `  ${left.padEnd(size)}  ${right}`.trimEnd());
}

/**
 * The help shown for `base44-exit --help`.
 * @param {Record<string, {summary: string, group?: string}>} commands
 * @param {{bold(text: string): string, dim(text: string): string}} paint
 */
export function globalHelp(commands, paint) {
  const groups = new Map();
  for (const [name, spec] of Object.entries(commands)) {
    const group = spec.group ?? 'Commands';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push([name, spec.summary]);
  }
  const size = Math.max(0, ...Object.keys(commands).map((name) => name.length));

  const lines = [
    `${paint.bold('base44-exit')} ${VERSION}`,
    'Move a Base44 app, its data and its files to a stack you own.',
    '',
    `${paint.bold('Usage')}  base44-exit <command> [options]`,
  ];
  for (const [group, rows] of groups) lines.push('', paint.bold(group), ...columns(rows, size));
  lines.push('', paint.bold('Options for every command'), ...columns(optionRows(GLOBAL_OPTIONS)));
  lines.push('', 'New here?  Run  base44-exit demo  to see the whole journey on a made-up app.');
  lines.push('One command in detail:  base44-exit <command> --help');
  return `${lines.join('\n')}\n`;
}

/**
 * The help shown for `base44-exit <command> --help`.
 * @param {string} name
 * @param {{summary: string, usage: string, options?: object, details?: string[], examples?: string[]}} spec
 * @param {{bold(text: string): string, dim(text: string): string}} paint
 */
export function commandHelp(name, spec, paint) {
  const own = optionRows(spec.options ?? {});
  const lines = [`${paint.bold('Usage')}  base44-exit ${spec.usage ?? name}${own.length ? ' [options]' : ''}`, '', `${spec.summary}.`];
  if (spec.details?.length) lines.push('', ...spec.details);
  if (own.length) lines.push('', paint.bold('Options'), ...columns(own));
  lines.push('', paint.bold('Options for every command'), ...columns(optionRows(GLOBAL_OPTIONS)));
  if (spec.examples?.length) lines.push('', paint.bold('Examples'), ...spec.examples.map((example) => `  ${example}`));
  return `${lines.join('\n')}\n`;
}
