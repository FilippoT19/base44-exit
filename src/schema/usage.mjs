// The usage report: which entities are in use, and what every field really holds. It is made of
// counts and of names (entities, fields) only, so it can be shared without sharing any record.

const DAY_MS = 86_400_000;
const number = (value) => value.toLocaleString('en-US');
const day = (iso) => (iso === null ? 'unknown' : iso.slice(0, 10));

/** A name as plain text inside Markdown: one line, and nothing in it read as markup. */
function plain(name) {
  return String(name)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\|`*[\]]/g, '\\$&');
}

const table = (head, rows) => [
  `| ${head.join(' | ')} |`,
  `| ${head.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
];

function typesOf(types) {
  const parts = [
    ['text', types.string],
    [types.number > 0 && types.integer === types.number ? 'whole number' : 'number', types.number],
    ['yes/no', types.boolean],
    ['list', types.array],
    ['object', types.object],
    ['empty', types.null],
  ];
  // the most common first
  return parts.filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]).map(([label, count]) => `${label} ${number(count)}`).join(', ');
}

function notesOf(field) {
  const notes = [];
  if (!field.declared) notes.push('not in the schema');
  if (field.ref) notes.push(`ids of ${plain(field.ref.entity)} (${number(field.ref.matched)} of ${number(field.ref.of)})`);
  if (field.email_ref) {
    notes.push(`emails of ${plain(field.email_ref.entity)}.${plain(field.email_ref.field)} (${number(field.email_ref.matched)} of ${number(field.email_ref.of)})`);
  }
  if (field.looks.file_url > 0) notes.push(`file addresses in ${number(field.looks.file_url)}`);
  if (field.looks.html_entities > 0) notes.push(`HTML entities in ${number(field.looks.html_entities)}`);
  if (field.looks.placeholder > 0) notes.push(`${number(field.looks.placeholder)} ${field.looks.placeholder === 1 ? 'placeholder' : 'placeholders'}`);
  if (field.duplicates !== null) notes.push(`${number(field.duplicates)} ${field.duplicates === 1 ? 'duplicate' : 'duplicates'}`);
  return notes.join('; ');
}

/**
 * The usage report as Markdown: the entities in three groups (active, dormant, empty), then one
 * table of fields per entity.
 *
 * @param {{generated_at: string, entities: Record<string, object>}} profile from `profileExport`
 * @param {{entities?: Record<string, object>}} manifest the export's manifest: says what the copy may lack
 * @returns {string}
 */
export function renderUsage(profile, manifest) {
  const all = Object.entries(profile.entities);
  const group = (status) => all.filter(([, entity]) => entity.status === status);
  const byRows = (a, b) => b[1].rows - a[1].rows;
  const active = group('active').sort(byRows);
  const dormant = group('dormant').sort(byRows);
  const empty = group('empty');
  const generated = new Date(profile.generated_at).getTime();

  const out = [
    '# What is in use',
    '',
    `Written on ${day(profile.generated_at)} from the copied records. It holds counts and the names of entities and fields, and no value of any record.`,
    '',
    `## Active (${active.length})`,
    '',
    ...(active.length === 0 ? ['None.'] : table(['Entity', 'Records', 'Last change'],
      active.map(([name, entity]) => [plain(name), number(entity.rows), day(entity.last_updated)]))),
    '',
    `## Dormant (${dormant.length})`,
    '',
    ...(dormant.length === 0 ? ['None.'] : [
      'These hold records, and none has changed for a long time. They may be features nobody uses any more.',
      '',
      ...table(['Entity', 'Records', 'Last change', 'How long ago'], dormant.map(([name, entity]) => [
        plain(name),
        number(entity.rows),
        day(entity.last_updated),
        entity.last_updated === null ? 'unknown' : `${number(Math.floor((generated - new Date(entity.last_updated).getTime()) / DAY_MS))} days ago`,
      ])),
    ]),
    '',
    `## Empty (${empty.length})`,
    '',
    ...(empty.length === 0 ? ['None.'] : empty.map(([name]) => `- ${plain(name)}`)),
    '',
    '## Entity by entity',
  ];

  for (const [name, entity] of all) {
    const shown = plain(name);
    const copied = manifest.entities?.[name] ?? {};
    out.push('', `### ${shown}`, '');
    out.push(entity.rows === 0 ? 'No records.' : `${number(entity.rows)} ${entity.rows === 1 ? 'record' : 'records'}, the first made on ${day(entity.first_created)}, the last change on ${day(entity.last_updated)}.`);
    if (entity.sample_rows > 0) out.push('', `${number(entity.sample_rows)} ${entity.sample_rows === 1 ? 'record is' : 'records are'} marked as sample data.`);
    if (copied.may_be_incomplete === true) out.push('', `${shown} was read with an account that may not see every record.`);
    for (const hidden of copied.redacted_fields ?? []) out.push('', `${shown}: the field ${plain(hidden)} was hidden from the copy.`);
    if (copied.count_match === false) out.push('', `${shown}: the count on Base44 did not match the number of records copied.`);
    const fields = Object.entries(entity.fields);
    if (fields.length > 0) {
      out.push('', ...table(['Field', 'In schema', 'Filled', 'Holds', 'Notes'], fields.map(([fieldName, field]) => [
        plain(fieldName),
        field.declared ? 'yes' : 'no',
        `${number(field.non_empty)} of ${number(entity.rows)}`,
        typesOf(field.types),
        notesOf(field),
      ])));
    }
  }
  return `${out.join('\n')}\n`;
}
