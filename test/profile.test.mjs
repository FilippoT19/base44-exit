import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { SAMPLE } from '../examples/mock-base44/seed.mjs';
import { openExport } from '../src/core/exportdir.mjs';
import { profileExport } from '../src/schema/profile.mjs';
import { renderUsage } from '../src/schema/usage.mjs';
import { tempDir } from './support/io.mjs';
import { makeSampleExport, makeSmallExport, SAMPLE_NOW as NOW } from './support/sample-export.mjs';

const { facts } = SAMPLE;
let made;
let exp;
let profile;
before(async () => {
  made = await makeSampleExport();
  exp = await openExport(made.dir);
  profile = await profileExport(exp, { now: NOW, dormantDays: 60 });
});
after(() => made.cleanup());

const field = (entity, name) => profile.entities[entity].fields[name];
const NO_TYPES = { string: 0, number: 0, integer: 0, boolean: 0, array: 0, object: 0, null: 0 };
const NO_LOOKS = { datetime: 0, date: 0, email: 0, url: 0, file_url: 0, html_entities: 0, placeholder: 0 };

/** The profile of a small export made of these records. */
async function profileOf(t, tables, { schemas, now = NOW, dormantDays = 60 } = {}) {
  const small = await makeSmallExport(await tempDir(t), tables, { schemas });
  return profileExport(small, { now, dormantDays });
}

// ---------------------------------------------------------------- the sample

test('entities are active, dormant or empty', () => {
  assert.equal(profile.generated_at, NOW.toISOString());
  assert.deepEqual(Object.keys(profile.entities), Object.keys(SAMPLE.counts).sort());
  const byStatus = (status) => Object.keys(profile.entities).filter((name) => profile.entities[name].status === status);
  assert.deepEqual(byStatus('dormant'), ['MaintenanceLog']);
  assert.deepEqual(byStatus('empty'), ['Coupon']);
  assert.equal(byStatus('active').length, 7);
  for (const [name, count] of Object.entries(SAMPLE.counts)) assert.equal(profile.entities[name].rows, count, name);

  const { Rental, Coupon, MaintenanceLog } = profile.entities;
  assert.deepEqual(Object.keys(Rental), ['rows', 'first_created', 'last_updated', 'status', 'sample_rows', 'fields']);
  assert.equal(Rental.first_created, exp.manifest.entities.Rental.first_created);
  assert.equal(Rental.last_updated, exp.manifest.entities.Rental.last_updated);
  assert.deepEqual([Coupon.first_created, Coupon.last_updated, Coupon.sample_rows], [null, null, 0]);
  const idleDays = (NOW - new Date(MaintenanceLog.last_updated)) / 86_400_000;
  assert.ok(idleDays >= facts.maintenanceDormantForDays, String(idleDays));
});

test('records marked as sample data are counted', () => {
  assert.equal(profile.entities.Bike.sample_rows, facts.sampleBikes);
  assert.equal(profile.entities.Bike.sample_rows, 2);
  assert.equal(profile.entities.Rental.sample_rows, 0);
});

test('fields are profiled by what the data holds', () => {
  // the fields every record has are not profiled: they become columns of their own
  for (const builtIn of ['id', 'created_date', 'updated_date', 'created_by', 'created_by_id', 'is_sample']) {
    assert.equal(field('Rental', builtIn), undefined, builtIn);
  }
  assert.deepEqual(Object.keys(profile.entities.Rental.fields),
    ['bike_id', 'customer_email', 'start_date', 'end_date', 'total', 'status', 'contract_file', 'extras', 'paid', 'legacy_code'],
    'the fields of the schema in its order, then what else the data holds');
  assert.deepEqual(Object.keys(field('Rental', 'total')),
    ['declared', 'present', 'non_empty', 'types', 'max_length', 'looks', 'distinct', 'duplicates']);

  // in the data, not in the schema
  const legacy = field('Rental', 'legacy_code');
  assert.equal(legacy.declared, false);
  assert.equal(legacy.present, 40);
  assert.equal(legacy.present, facts.rentalsWithLegacyCode);
  assert.equal(legacy.non_empty, 40);
  assert.deepEqual(legacy.types, { ...NO_TYPES, string: 40 });
  assert.equal(legacy.max_length, 6);
  assert.equal(legacy.distinct, 40);
  assert.equal(legacy.duplicates, null);

  // the types that really appear
  const total = field('Rental', 'total');
  assert.equal(total.declared, true);
  assert.deepEqual([total.types.number, total.types.string], [1347, 3]);
  assert.equal(total.types.string, facts.rentalsWithTextTotal);
  assert.equal(total.types.integer, 0, 'every total has pence');
  assert.deepEqual(field('Bike', 'daily_rate').types, { ...NO_TYPES, number: 24, integer: 14 }, 'whole numbers are counted among the numbers');
  assert.deepEqual([total.types.boolean, total.types.array, total.types.object, total.types.null], [0, 0, 0, 0]);
  assert.deepEqual(field('Rental', 'paid').types, { ...NO_TYPES, boolean: 1350 });
  assert.equal(field('Rental', 'paid').distinct, 2);
  assert.equal(field('Rental', 'paid').max_length, null);
  assert.equal(field('Rental', 'extras').types.array, 1350);
  assert.equal(field('Rental', 'start_date').looks.date, 1350 - facts.rentalsWithImpossibleDate, 'a day that cannot exist is not a date');
  assert.equal(field('Rental', 'end_date').looks.date, 1350);
  assert.equal(field('Rental', 'start_date').looks.datetime, 0);
  assert.equal(field('MaintenanceLog', 'performed_at').looks.datetime, 45);
  assert.equal(field('Customer', 'email').looks.email, 180);

  // a declared field of an entity without records
  const coupon = Object.values(profile.entities.Coupon.fields);
  assert.ok(coupon.length > 0);
  for (const one of coupon) {
    assert.deepEqual(one, { declared: true, present: 0, non_empty: 0, types: NO_TYPES, max_length: null, looks: NO_LOOKS, distinct: 0, duplicates: null });
  }
});

test('fields that hold the ids or the emails of another entity are found', () => {
  assert.deepEqual(field('Rental', 'bike_id').ref, { entity: 'Bike', matched: 1345, of: 1350 });
  assert.equal(1350 - field('Rental', 'bike_id').ref.matched, facts.rentalsWithMissingBike);
  assert.deepEqual(field('Rental', 'customer_email').email_ref, { entity: 'Customer', field: 'email', matched: 1346, of: 1350 });
  assert.equal(1350 - field('Rental', 'customer_email').email_ref.matched, facts.rentalsWithUnknownEmail);
  assert.equal(field('Rental', 'customer_email').ref, undefined);
  assert.equal(field('Rental', 'bike_id').email_ref, undefined);
  assert.equal(field('Review', 'rental_id').ref.entity, 'Rental');
  assert.equal(field('MaintenanceLog', 'bike_id').ref.entity, 'Bike');
  // a field that is a key in its own entity points nowhere just because others repeat it
  assert.equal(field('Customer', 'email').email_ref, undefined);
  assert.equal(field('Rental', 'status').ref, undefined);
  assert.equal(field('Rental', 'legacy_code').ref, undefined);
});

test('text with HTML entities, placeholders and near-duplicates is counted', () => {
  assert.equal(field('Review', 'comment').looks.html_entities, 17);
  assert.equal(field('Review', 'comment').looks.html_entities, facts.reviewsWithHtmlEntities);
  assert.equal(field('Customer', 'phone').looks.placeholder, 9);
  assert.equal(field('Customer', 'phone').looks.placeholder, facts.customersWithPlaceholderPhone);
  assert.equal(field('Customer', 'email').duplicates, 2);
  assert.equal(field('Customer', 'email').duplicates, facts.customerEmailsUsedTwice);
  assert.equal(field('Customer', 'email').distinct, 178);
  assert.equal(field('Rental', 'customer_email').duplicates, null, 'a field that repeats by nature has no duplicates to report');
});

test('the fields that hold file addresses are the five of the sample', () => {
  const holders = [];
  for (const [entity, { fields }] of Object.entries(profile.entities)) {
    for (const [name, one] of Object.entries(fields)) if (one.looks.file_url > 0) holders.push(`${entity}.${name}`);
  }
  assert.deepEqual(holders.sort(), ['Bike.photo_url', 'Location.description', 'MaintenanceLog.attachment', 'Rental.contract_file', 'Review.photos']);
  assert.equal(field('Bike', 'photo_url').looks.file_url, 24);
  assert.equal(field('Bike', 'photo_url').looks.url, 24);
  assert.equal(field('Rental', 'contract_file').looks.file_url, 12);
  assert.equal(field('Review', 'photos').looks.file_url, 20, 'the records that point to a file, not the files');
  assert.equal(field('Location', 'description').looks.file_url, 3);
  assert.equal(field('Location', 'description').looks.url, 0, 'an address inside a text does not make the text an address');
  assert.equal(field('Bike', 'gallery').looks.file_url, 0, 'addresses on other hosts are not files to copy');
});

test('profiling reads the folder and changes nothing in it', async () => {
  const manifest = readFileSync(path.join(made.dir, 'manifest.json'), 'utf8');
  const again = await profileExport(await openExport(made.dir), { now: NOW, dormantDays: 60 });
  assert.deepEqual(again, profile);
  assert.equal(readFileSync(path.join(made.dir, 'manifest.json'), 'utf8'), manifest);
  assert.equal(existsSync(path.join(made.dir, 'report')), false);
  assert.equal(existsSync(path.join(made.dir, '.lock')), false);
});

// ---------------------------------------------------------------- the rules, one at a time

test('dormant is no change for the given number of days', async (t) => {
  const tables = {
    Old: [{ id: 'o1', created_date: '2026-01-01T00:00:00', updated_date: '2026-10-02T11:59:59.000000' }],
    Edge: [{ id: 'e1', created_date: '2026-01-01T00:00:00', updated_date: '2026-10-02T12:00:00.000000' }, { id: 'e2', created_date: '2025-05-05T05:05:05.500000', updated_date: '2026-02-02T00:00:00.000000' }],
    None: [],
  };
  // sixty days before the first of December, noon, is the second of October, noon
  const sixty = await profileOf(t, tables);
  assert.deepEqual(Object.fromEntries(Object.entries(sixty.entities).map(([name, one]) => [name, one.status])),
    { Edge: 'active', None: 'empty', Old: 'dormant' });
  assert.deepEqual([sixty.entities.Edge.first_created, sixty.entities.Edge.last_updated], ['2025-05-05T05:05:05.500Z', '2026-10-02T12:00:00.000Z']);
  const generous = await profileOf(t, tables, { dormantDays: 400 });
  assert.equal(generous.entities.Old.status, 'active');
  const later = await profileOf(t, tables, { now: new Date('2026-12-01T12:00:00.001Z') });
  assert.equal(later.entities.Edge.status, 'dormant');
});

test('present, filled, types and lengths are counted per field', async (t) => {
  const got = await profileOf(t, {
    Thing: [
      { id: '1', a: 'text', n: 1, list: [1, 2], obj: { x: 1 }, flag: true, gone: null, long: 'four' },
      { id: '2', a: '', n: 2.5, list: [], obj: {}, flag: false, long: ' sixteen letters ' },
      { id: '3', a: '   ', n: '3', list: null, long: 'été', is_sample: true },
      { id: '4', a: null, n: -4, extra: 'only here', long: 12345678901234567890 },
    ],
  }, { schemas: { Thing: { name: 'Thing', type: 'object', properties: { id: { type: 'string' }, n: { type: 'number' }, a: { type: 'string' }, never: { type: 'string' } } } } });
  const { fields, sample_rows: sampleRows } = got.entities.Thing;
  assert.equal(sampleRows, 1);
  assert.deepEqual(Object.keys(fields), ['n', 'a', 'never', 'list', 'obj', 'flag', 'gone', 'long', 'extra']);
  const counts = (name) => [fields[name].declared, fields[name].present, fields[name].non_empty];
  assert.deepEqual(counts('a'), [true, 4, 1], 'null, nothing and blanks are empty');
  assert.deepEqual(fields.a.types, { ...NO_TYPES, string: 3, null: 1 });
  assert.deepEqual(counts('n'), [true, 4, 4]);
  assert.deepEqual(fields.n.types, { ...NO_TYPES, number: 3, integer: 2, string: 1 });
  assert.deepEqual(counts('never'), [true, 0, 0]);
  assert.deepEqual(counts('list'), [false, 3, 1]);
  assert.deepEqual(fields.list.types, { ...NO_TYPES, array: 2, null: 1 });
  assert.deepEqual(counts('obj'), [false, 2, 1]);
  assert.deepEqual(fields.obj.types, { ...NO_TYPES, object: 2 });
  assert.deepEqual(counts('flag'), [false, 2, 2]);
  assert.deepEqual(counts('gone'), [false, 1, 0]);
  assert.deepEqual(counts('extra'), [false, 1, 1]);
  assert.deepEqual([fields.a.max_length, fields.long.max_length, fields.n.max_length, fields.flag.max_length], [4, 17, 1, null]);
  assert.deepEqual([fields.a.distinct, fields.n.distinct, fields.flag.distinct, fields.list.distinct, fields.long.distinct], [1, 4, 2, 0, 4]);
});

test('what a text looks like is counted', async (t) => {
  const values = {
    datetime: ['2026-01-02T03:04:05', '2026-01-02T03:04:05.123456', '2026-01-02T03:04:05Z', '2026-01-02 03:04:05+02:00'],
    date: ['2026-01-02', '1999-12-31'],
    not_dates: ['2026-13-01', '2026-02-30', '2026-1-2', '20260102', 'on 2026-01-02', '2026-01-02T25:00:00'],
    email: ['a@b.example', 'First.Last+tag@sub.domain.example', ' padded@b.example '],
    not_emails: ['a@b', '@b.example', 'a b@c.example', 'a@b.example, c@d.example', 'a@b.example,c@d.example', 'a,b@c.example','mailto:a@b.example'],
    url: ['https://x.example/a', 'HTTP://x.example', 'https://media.base44.com/images/public/app1/a.png'],
    not_urls: ['see https://x.example/a', 'x.example/a', 'ftp://x.example/a'],
    entities: ['Tom &amp; Jerry', 'it&#39;s', '&lt;b&gt;', '&#x27;', '&nbsp;', 'A&B; C', 'AT&T', '& amp;', '&;', 'R&amplifier', 'x&#39 y'],
    placeholders: ['N/A', 'n/a', '-', '--', 'none', 'NULL', 'undefined', 'TBD', ' tbd ', 'nothing', 'n.a.', '---', ''],
    files: ['https://media.base44.com/images/public/app1/a.png', '<img src="https://storage.base44.com/app1/m.png">', 'https://images.example.org/a.png',
      ['https://base44.app/api/apps/app1/files/public/app1/a.png', 'https://base44.app/api/apps/app1/files/public/app1/b.png'],
      { nested: { deep: 'https://media.base44.com/files/public/app1/doc.pdf' } }, 'https://pedal.base44.app/Page'],
  };
  const longest = Math.max(...Object.values(values).map((list) => list.length));
  const records = Array.from({ length: longest }, (_, i) => ({ id: `r${i}`, ...Object.fromEntries(Object.entries(values).filter(([, list]) => i < list.length).map(([name, list]) => [name, list[i]])) }));
  const { fields } = (await profileOf(t, { Thing: records })).entities.Thing;
  const looks = (name) => Object.fromEntries(Object.entries(fields[name].looks).filter(([, count]) => count > 0));
  assert.deepEqual(looks('datetime'), { datetime: 4 });
  assert.deepEqual(looks('date'), { date: 2 });
  assert.deepEqual(looks('not_dates'), {});
  assert.deepEqual(looks('email'), { email: 3 });
  assert.deepEqual(looks('not_emails'), {});
  assert.deepEqual(looks('url'), { url: 3, file_url: 1 });
  assert.deepEqual(looks('not_urls'), {});
  assert.deepEqual(looks('entities'), { html_entities: 5 });
  assert.deepEqual(looks('placeholders'), { placeholder: 9 });
  assert.equal(fields.placeholders.non_empty, 12, 'a placeholder is a value: it is counted, not hidden');
  assert.deepEqual(looks('files'), { url: 3, file_url: 4 });
});

test('a field refers to an entity when nine in ten of at least five values are its ids', async (t) => {
  const ids = (prefix, count) => Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(3, '0')}`);
  const got = await profileOf(t, {
    Target: ids('t', 30).map((id) => ({ id })),
    Other: ids('o', 30).map((id) => ({ id })),
    Source: ids('s', 20).map((id, i) => ({
      id,
      nine_in_ten: i < 18 ? `t${String(i).padStart(3, '0')}` : 'elsewhere',
      under: i < 17 ? `t${String(i).padStart(3, '0')}` : 'elsewhere',
      four: i < 4 ? 't000' : null,
      five: i < 5 ? 't000' : '',
      split: i % 2 === 0 ? 't001' : 'o001',
      many: [`o${String(i).padStart(3, '0')}`, 'o001'],
      itself: id,
      number: i,
    })),
  });
  const { fields } = got.entities.Source;
  assert.deepEqual(fields.nine_in_ten.ref, { entity: 'Target', matched: 18, of: 20 });
  assert.equal(fields.under.ref, undefined);
  assert.equal(fields.four.ref, undefined);
  assert.deepEqual(fields.five.ref, { entity: 'Target', matched: 5, of: 5 });
  assert.equal(fields.split.ref, undefined, 'one entity, not two halves');
  assert.deepEqual(fields.many.ref, { entity: 'Other', matched: 40, of: 40 }, 'a list of ids counts id by id');
  assert.deepEqual(fields.itself.ref, { entity: 'Source', matched: 20, of: 20 }, 'a tree may point to its own entity');
  assert.equal(fields.number.ref, undefined);
  assert.deepEqual(Object.keys(fields.nine_in_ten).slice(-1), ['ref']);
});

test('a field refers to emails when eight in ten match the key-like email field of one entity', async (t) => {
  const mail = (i) => `person${i}@mail.example`;
  const got = await profileOf(t, {
    Person: Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, email: i === 19 ? mail(0) : mail(i), backup: mail(i % 3) })),
    // logins as people type them: one padded, one in capitals; each account made by its own owner
    Account: Array.from({ length: 10 }, (_, i) => ({
      id: `a${i}`,
      login: i === 0 ? ` ${mail(100)} ` : i === 1 ? mail(101).toUpperCase() : mail(i + 100),
      created_by: mail(i + 200),
    })),
    Note: Array.from({ length: 10 }, (_, i) => ({
      id: `n${i}`,
      eight: i < 8 ? mail(i).toUpperCase() : 'stranger@mail.example',
      seven: i < 7 ? mail(i) : 'stranger@mail.example',
      to_account: ` ${mail(100 + i)} `,
      few: i < 4 ? mail(i) : null,
      words: 'not an email',
      mixed: i < 7 ? mail(i) : 'no email given',
      to_creator: mail(200 + i),
    })),
  });
  const { fields } = got.entities.Note;
  assert.deepEqual(fields.eight.email_ref, { entity: 'Person', field: 'email', matched: 8, of: 10 });
  assert.equal(fields.seven.email_ref, undefined);
  assert.deepEqual(fields.to_account.email_ref, { entity: 'Account', field: 'login', matched: 10, of: 10 });
  assert.equal(fields.mixed.email_ref, undefined, 'seven of ten values, not seven of the seven emails');
  assert.equal(fields.to_creator.email_ref, undefined, 'who made a record is not a field to point to');
  assert.equal(fields.few.email_ref, undefined, 'four values prove nothing');
  assert.equal(fields.words.email_ref, undefined);
  assert.equal(got.entities.Person.fields.email.email_ref, undefined, 'a field does not point to itself');
  assert.deepEqual(got.entities.Person.fields.backup.email_ref, { entity: 'Person', field: 'email', matched: 20, of: 20 },
    'a field that repeats its emails points to the one that holds each once, never the other way');
  assert.deepEqual(Object.keys(fields.eight).slice(-1), ['email_ref']);
});

test('duplicates are reported for a field that is nearly a key', async (t) => {
  const rows = (dupes, total) => Array.from({ length: total }, (_, i) => ({ id: `r${i}`, code: `c${i < dupes ? 0 : i}` }));
  const got = await profileOf(t, {
    AllDistinct: rows(1, 100),
    Nearly: rows(6, 100),
    NotAKey: rows(7, 100),
    Mixed: [{ id: 'm1', code: 'A' }, { id: 'm2', code: 'a' }, { id: 'm3', code: 1 }, { id: 'm4', code: '1' }, { id: 'm5', code: true }],
  });
  const code = (entity) => [got.entities[entity].fields.code.distinct, got.entities[entity].fields.code.duplicates];
  assert.deepEqual(code('AllDistinct'), [100, null]);
  assert.deepEqual(code('Nearly'), [95, 5]);
  assert.deepEqual(code('NotAKey'), [94, null]);
  assert.deepEqual(code('Mixed'), [5, null], 'values differ by case and by type');
});

// ---------------------------------------------------------------- the report

test('usage.md names the three groups and contains no email address', () => {
  const md = renderUsage(profile, exp.manifest);
  assert.match(md, /^# What is in use\n/);
  const headings = [...md.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(headings, ['Active (7)', 'Dormant (1)', 'Empty (1)', 'Entity by entity']);
  assert.deepEqual([...md.matchAll(/^### (.+)$/gm)].map((match) => match[1]), Object.keys(profile.entities));
  const idle = Math.floor((NOW - new Date(profile.entities.MaintenanceLog.last_updated)) / 86_400_000);
  assert.ok(md.includes(`| MaintenanceLog | 45 | ${profile.entities.MaintenanceLog.last_updated.slice(0, 10)} | ${idle} days ago |`));
  assert.ok(md.indexOf('| Rental |') < md.indexOf('| Review |') && md.indexOf('| Review |') < md.indexOf('| Location |'), 'the largest first');
  assert.match(md, /^- Coupon$/m);
  assert.match(md, /\| Rental \| 1,350 \|/);

  // per field: counts and names, never a value
  assert.match(md, /\| bike_id \| yes \| 1,350 of 1,350 \| text 1,350 \| ids of Bike \(1,345 of 1,350\) \|/);
  assert.match(md, /\| customer_email \| yes \| 1,350 of 1,350 \| text 1,350 \| emails of Customer\.email \(1,346 of 1,350\) \|/);
  assert.match(md, /\| total \| yes \| 1,350 of 1,350 \| number 1,347, text 3 \|/);
  assert.match(md, /\| legacy_code \| no \| 40 of 1,350 \| text 40 \| not in the schema \|/);
  assert.match(md, /\| comment \| yes \| .*HTML entities in 17/);
  assert.match(md, /\| phone \| yes \| .*9 placeholders/);
  assert.match(md, /\| email \| yes \| 180 of 180 \| text 180 \| .*2 duplicates/);
  assert.match(md, /\| photo_url \| yes \| .*file addresses in 24/);
  assert.match(md, /2 records are marked as sample data/);
  assert.match(md, /\| daily_rate \| yes \| 24 of 24 \| number 24 \|/, 'some rates have pence');
  assert.match(md, /### Coupon\n\nNo records\.\n/);
  assert.ok(md.includes('| Field | In schema | Filled | Holds | Notes |\n| --- | --- | --- | --- | --- |\n'));
  assert.match(md, /2026-12-01/);
  assert.doesNotMatch(md, /[\w.+-]+@[\w-]+\.\w/, 'no email address');
  assert.doesNotMatch(md, /https?:\/\//, 'no address of a file or of the door');
  assert.doesNotMatch(md, /Harbour|Alder|R-20\d\d|\+44/, 'no value of a record');
  assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'));
  assert.equal(renderUsage(profile, exp.manifest), md);
});

test('the report says what the copy may lack, and keeps odd names inside their cells', async (t) => {
  const small = await makeSmallExport(await tempDir(t), {
    'Odd|Name': [{ id: '1', 'a|b': 'x', 'new\nline': 'y', '`tick`': 1, '<b>': true, ok: null, 'R&D': 2, '*bold*': 3, '[link](x)': 4, 'back\\slash': 5 }],
    Hidden: [{ id: '1', secret: '[redacted]' }],
  });
  small.manifest.entities.Hidden.may_be_incomplete = true;
  small.manifest.entities.Hidden.redacted_fields = ['secret'];
  small.manifest.entities['Odd|Name'].count_match = false;
  const md = renderUsage(await profileExport(small, { now: NOW, dormantDays: 60 }), small.manifest);
  assert.match(md, /^### Odd\\\|Name$/m);
  assert.match(md, /^\| a\\\|b \| no \|/m);
  assert.match(md, /^\| new line \| no \|/m);
  assert.match(md, /^\| \\`tick\\` \| no \| 1 of 1 \| whole number 1 \|/m);
  assert.match(md, /^\| &lt;b&gt; \| no \| 1 of 1 \| yes\/no 1 \|/m);
  assert.match(md, /^\| ok \| no \| 0 of 1 \| empty 1 \|/m);
  for (const cell of ['R&amp;D', '\\*bold\\*', '\\[link\\](x)', 'back\\\\slash']) assert.ok(md.includes(`\n| ${cell} | no |`), cell);
  assert.match(md, /^Hidden was read with an account that may not see every record\./m);
  assert.match(md, /^Hidden: the field secret was hidden from the copy\./m);
  assert.match(md, /^Odd\\\|Name: the count on Base44 did not match the number of records copied\./m);
  // every row of a field table has its five cells
  for (const line of md.split('\n').filter((one) => / \| (yes|no) \| /.test(one))) {
    assert.equal(line.replaceAll('\\|', '').split('|').length, 7, line);
  }
});

test('a line that is not a record is counted and changes nothing else', async (t) => {
  const small = await makeSmallExport(await tempDir(t), { Thing: [{ id: '1', a: 'x' }] });
  appendFileSync(small.dataPath('Thing'), '"a text"\n[1, 2]\n');
  const { Thing } = (await profileExport(small, { now: NOW, dormantDays: 60 })).entities;
  assert.equal(Thing.rows, 3);
  assert.deepEqual(Object.keys(Thing.fields), ['a']);
  assert.equal(Thing.fields.a.present, 1);
});

test('the report reads well with one of a thing, and with none', () => {
  const one = (over = {}) => ({
    declared: true, present: 1, non_empty: 1, types: { ...NO_TYPES, string: 1 }, max_length: 1, looks: NO_LOOKS, distinct: 1, duplicates: null, ...over,
  });
  const entity = (over = {}) => ({ rows: 1, first_created: '2026-01-01T00:00:00.000Z', last_updated: '2026-11-30T00:00:00.000Z', status: 'active', sample_rows: 0, fields: {}, ...over });
  const generated = NOW.toISOString();

  const single = renderUsage({ generated_at: generated, entities: {
    Solo: entity({ sample_rows: 1, fields: {
      both: one({ declared: false, looks: { ...NO_LOOKS, placeholder: 1 }, duplicates: 1, ref: { entity: 'Solo', matched: 5, of: 5 } }),
    } }),
    Bare: entity(),
  } }, { entities: { Solo: { may_be_incomplete: 'unknown', count_match: null, redacted_fields: ['a|b'] } } });
  assert.match(single, /^1 record, the first made on 2026-01-01, the last change on 2026-11-30\.$/m);
  assert.match(single, /^1 record is marked as sample data\.$/m);
  assert.match(single, /^\| both \| no \| 1 of 1 \| text 1 \| not in the schema; ids of Solo \(5 of 5\); 1 placeholder; 1 duplicate \|$/m);
  assert.match(single, /^Solo: the field a\\\|b was hidden from the copy\.$/m);
  assert.doesNotMatch(single, /may not see|did not match/);
  assert.match(single, /## Dormant \(0\)\n\nNone\.\n\n## Empty \(0\)\n\nNone\.\n\n## Entity by entity/);
  assert.match(single, /### Bare\n\n1 record, [^\n]+\n$/, 'an entity without fields gets no table');

  const idle = renderUsage({ generated_at: generated, entities: {
    Small: entity({ status: 'dormant', rows: 2, last_updated: '2026-01-01T12:00:00.000Z' }),
    Large: entity({ status: 'dormant', rows: 9, first_created: null, last_updated: null }),
  } }, {});
  assert.match(idle, /## Active \(0\)\n\nNone\.\n\n## Dormant \(2\)/);
  assert.ok(idle.indexOf('| Large | 9 | unknown | unknown |') < idle.indexOf('| Small | 2 | 2026-01-01 | 334 days ago |'), idle);
  assert.ok(idle.includes('| Large | 9 | unknown | unknown |'), idle);
  assert.match(idle, /^9 records, the first made on unknown, the last change on unknown\.$/m);
});
