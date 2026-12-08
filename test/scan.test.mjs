import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Failure } from '../src/core/errors.mjs';
import { walk } from '../src/core/fsx.mjs';
import { openProject } from '../src/scan/project.mjs';
import { runScan } from '../src/scan/analyze.mjs';
import { REPLACEMENTS } from '../src/scan/replacements.mjs';
import { makeZip } from './support/makezip.mjs';

const SAMPLE = fileURLToPath(new URL('../examples/sample-app/', import.meta.url));
const NOW = new Date('2026-12-01T12:00:00.000Z');
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'b44x-scan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Every file of the sample app, as path → bytes. */
function sampleFiles() {
  const files = {};
  for (const rel of walk(SAMPLE)) files[rel] = readFileSync(path.join(SAMPLE, rel));
  return files;
}

async function writeTree(dir, files) {
  for (const [rel, data] of Object.entries(files)) {
    const file = path.join(dir, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
}

async function scanTree(t, files, options = {}) {
  const dir = await tempDir(t);
  await writeTree(dir, files);
  return runScan(await openProject(dir), { now: NOW, ...options });
}

const scanSample = async () => runScan(await openProject(SAMPLE), { now: NOW });

/** The part of a result that does not depend on where the project was read from. */
const portable = ({ scanned_at, project, next, ...rest }) => rest;

const lines = (...rows) => `${rows.join('\n')}\n`;
const entityFile = (name, properties = { title: { type: 'string' } }, extra = {}) =>
  JSON.stringify({ name, type: 'object', properties, ...extra }, null, 2);

// ---------------------------------------------------------------- the sample app

test('the sample matches its hand-written inventory', async () => {
  const result = await scanSample();
  const expected = JSON.parse(readFileSync(path.join(SAMPLE, 'EXPECTED.json'), 'utf8'));

  assert.deepEqual(result.summary, expected.summary);

  const entities = Object.fromEntries(result.entities.map((e) => [e.name, { fields: e.fields, access: e.access }]));
  assert.deepEqual(entities, expected.entities);

  const functions = Object.fromEntries(
    result.functions.map((f) => [
      f.name,
      {
        service_role: f.service_role,
        secrets: f.secrets,
        hosts: f.hosts,
        entities: f.entities,
        invokes: f.invokes,
        integrations: f.integrations,
        called_by: f.called_by,
      },
    ]),
  );
  assert.deepEqual(functions, expected.functions);

  const automations = result.automations.map((a) => ({
    name: a.name,
    trigger: a.trigger,
    schedule: a.schedule,
    entity: a.entity,
    events: a.events,
    function: a.function,
  }));
  assert.deepEqual(automations, expected.automations);

  assert.deepEqual(result.frontend.sdk, expected.frontend.sdk);
});

test('a result says which tool made it, when, and for which project', async () => {
  const result = await scanSample();
  assert.deepEqual(result.tool, { name: 'base44-exit', version: '0.1.0' });
  assert.equal(result.scanned_at, '2026-12-01T12:00:00.000Z');
  assert.equal(result.project.name, 'Pedal & Co.');
  assert.equal(result.project.kind, 'dir');
  assert.deepEqual(result.problems, []);
  assert.deepEqual(Object.keys(result), [
    'tool', 'scanned_at', 'project', 'summary', 'entities', 'functions', 'automations', 'agents', 'frontend',
    'dependencies', 'secrets', 'base44_addresses', 'watch', 'problems', 'next',
  ]);
});

test('a zip gives the same result as the folder', async (t) => {
  const dir = await tempDir(t);
  const zipped = {};
  for (const [rel, data] of Object.entries(sampleFiles())) zipped[`pedal-and-co-main/${rel}`] = data;
  const file = path.join(dir, 'export.zip');
  await writeFile(file, makeZip(zipped));

  const fromZip = runScan(await openProject(file), { now: NOW });
  const fromDir = await scanSample();

  assert.equal(fromZip.project.kind, 'zip');
  assert.equal(fromZip.summary.entities, 9);
  assert.deepEqual(portable(fromZip), portable(fromDir));
});

test('entities used only through the older import style are found', async (t) => {
  // In the sample, Review is reached by one page, and only through "import { Review } from '@/api/entities'".
  const sample = await scanSample();
  const review = sample.entities.find((e) => e.name === 'Review');
  assert.deepEqual(review.used_in.frontend, ['src/pages/BikeDetail.jsx']);
  assert.deepEqual(review.used_in.functions, ['onReviewCreated']);
  assert.deepEqual(review.methods, ['create', 'filter']);
  assert.equal(review.referenced, true);

  // The oldest exports give every entity its own module and treat the signed-in user as an entity.
  const result = await scanTree(t, {
    'base44/entities/Note.jsonc': entityFile('Note'),
    'base44/entities/Tag.jsonc': entityFile('Tag'),
    'src/pages/Notes.jsx': lines(
      `import React from 'react';`,
      `import { Note } from '@/entities/Note';`,
      `import { User } from "@/entities/User";`,
      `import { SendEmail as mail, UploadFile } from '@/integrations/Core';`,
      ``,
      `export default function Notes() {`,
      `  const load = async () => {`,
      `    const me = await User.me();`,
      `    const notes = await Note.filter({ created_by: me.email });`,
      `    const everyone = await User.list();`,
      `    const { file_url } = await UploadFile({ file: new Blob(['notes']) });`,
      `    await mail({ to: me.email, subject: 'Notes', body: String(notes.length + everyone.length) + file_url });`,
      `  };`,
      `  return <button onClick={load}>Load</button>;`,
      `}`,
    ),
  });

  const note = result.entities.find((e) => e.name === 'Note');
  assert.deepEqual(note.used_in.frontend, ['src/pages/Notes.jsx']);
  assert.deepEqual(note.methods, ['filter']);
  assert.equal(note.referenced, true);
  assert.equal(result.entities.find((e) => e.name === 'Tag').referenced, false);

  assert.deepEqual(result.frontend.sdk.entities, ['Note', 'User']);
  assert.deepEqual(result.frontend.sdk.methods, ['filter', 'list']);
  assert.deepEqual(result.frontend.sdk.auth, ['me']);
  assert.deepEqual(result.frontend.sdk.integrations, ['SendEmail', 'UploadFile']);
});

test('files that only hand entities on are not uses', async () => {
  // src/api/entities.js re-exports every entity, Coupon included. Nothing else touches Coupon.
  const result = await scanSample();
  const coupon = result.entities.find((e) => e.name === 'Coupon');
  assert.equal(coupon.referenced, false);
  assert.deepEqual(coupon.used_in, { frontend: [], functions: [], other: [], automations: [], agents: [] });
  assert.deepEqual(coupon.methods, []);

  // An entity that only an automation or an agent uses is still in use.
  const bike = result.entities.find((e) => e.name === 'Bike');
  assert.deepEqual(bike.used_in.agents, ['support']);
  assert.deepEqual(result.entities.find((e) => e.name === 'Review').used_in.automations, ['on-review-created']);
});

test('without entity files the list is inferred and labelled', async (t) => {
  const files = sampleFiles();
  for (const rel of Object.keys(files)) if (rel.startsWith('base44/entities/')) delete files[rel];
  const result = await scanTree(t, files);

  assert.equal(result.summary.entity_source, 'code');
  // Coupon is used by nothing, so nothing in the code can tell that it exists.
  assert.deepEqual(
    result.entities.map((e) => e.name),
    ['AppSetting', 'Bike', 'Customer', 'Location', 'MaintenanceLog', 'Rental', 'Review', 'User'],
  );
  assert.equal(result.summary.entities, 8);
  assert.equal(result.summary.fields, 0);

  const bike = result.entities.find((e) => e.name === 'Bike');
  assert.equal(bike.file, null);
  assert.equal(bike.fields, null);
  assert.equal(bike.rls, null);
  assert.equal(bike.access, 'unknown');
  assert.equal(result.entities.find((e) => e.name === 'User').access, 'built-in');

  const inferred = result.watch.find((w) => w.code === 'entity-list-inferred');
  assert.equal(inferred.level, 'warn');
  assert.match(inferred.message, /inferred from code/);
  assert.match(inferred.message, /an entity nobody references is missing from this list/);
  // Nothing is known about the rules, so nothing is claimed about them.
  assert.equal(result.watch.some((w) => w.code === 'open-entities'), false);
  assert.equal(result.watch.some((w) => w.code === 'unreferenced-entities'), false);
});

test('schemas from the Apps API stand in for missing entity files', async (t) => {
  const files = sampleFiles();
  for (const rel of Object.keys(files)) if (rel.startsWith('base44/entities/')) delete files[rel];
  const apiSchemas = [
    { entity_name: 'Bike', entity_schema: { type: 'object', properties: { name: { type: 'string' }, model: { type: 'string' } } } },
    {
      entity_name: 'Coupon',
      entity_schema: {
        type: 'object',
        properties: { code: { type: 'string' } },
        required: ['code'],
        rls: { read: { user_condition: { role: 'admin' } } },
      },
    },
  ];
  const result = await scanTree(t, files, { apiSchemas });

  assert.equal(result.summary.entity_source, 'apps-api');
  assert.deepEqual(result.entities.map((e) => e.name), ['Bike', 'Coupon', 'User']);
  const coupon = result.entities.find((e) => e.name === 'Coupon');
  assert.equal(coupon.file, null);
  assert.equal(coupon.fields, 1);
  assert.equal(coupon.required, 1);
  assert.equal(coupon.access, 'rules');
  assert.equal(coupon.referenced, false);
  assert.equal(result.entities.find((e) => e.name === 'Bike').access, 'none');
  assert.equal(result.watch.some((w) => w.code === 'entity-list-inferred'), false);

  // The whole answer of the Apps API is accepted as well as its list.
  const whole = await scanTree(t, files, { apiSchemas: { schemas: apiSchemas } });
  assert.deepEqual(whole.entities, result.entities);
});

test('open entities are named', async () => {
  const result = await scanSample();
  const open = result.watch.find((w) => w.code === 'open-entities');
  assert.deepEqual(open.items, ['Bike', 'Coupon', 'Review']);
  assert.equal(open.level, 'warn');
  assert.match(open.message, /every user of the app can read and change every record/);
});

test('an uncalled function is flagged', async () => {
  const result = await scanSample();
  const hook = result.functions.find((f) => f.name === 'stripeWebhook');
  assert.deepEqual(hook.called_by, { frontend: [], functions: [], automations: [] });
  assert.equal(hook.note, 'may be a webhook or scheduled job');
  for (const fn of result.functions) if (fn.name !== 'stripeWebhook') assert.equal(fn.note, null, fn.name);

  const uncalled = result.watch.find((w) => w.code === 'uncalled-functions');
  assert.deepEqual(uncalled.items, ['stripeWebhook']);
  assert.match(uncalled.message, /may be a webhook or scheduled job/);
});

test('the watch list covers rules, the service role, secrets and private files', async () => {
  const result = await scanSample();
  assert.deepEqual(
    result.watch.map((w) => [w.code, w.level]),
    [
      ['open-entities', 'warn'],
      ['read-rules', 'warn'],
      ['service-role', 'warn'],
      ['private-files', 'warn'],
      ['secrets', 'info'],
      ['uncalled-functions', 'info'],
      ['unreferenced-entities', 'info'],
    ],
  );
  const items = Object.fromEntries(result.watch.map((w) => [w.code, w.items]));
  assert.deepEqual(items['read-rules'], ['AppSetting', 'Customer', 'MaintenanceLog', 'Rental']);
  assert.deepEqual(items['service-role'], ['createCheckout', 'monthlyReport', 'sendReminder', 'stripeWebhook']);
  assert.deepEqual(items['private-files'], ['src/pages/AdminBikes.jsx']);
  assert.deepEqual(items.secrets, ['SLACK_WEBHOOK_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']);
  assert.deepEqual(items['unreferenced-entities'], ['Coupon']);
  for (const entry of result.watch) assert.ok(entry.message.length > 20, entry.code);

  // The message names the private-file calls the app really makes, not every one that exists.
  const privateFiles = result.watch.find((w) => w.code === 'private-files');
  assert.match(privateFiles.message, /UploadPrivateFile/);
  assert.doesNotMatch(privateFiles.message, /CreateFileSignedUrl/);
});

test('access rules are classified per operation', async (t) => {
  const sample = await scanSample();
  const rules = Object.fromEntries(sample.entities.map((e) => [e.name, e.rls]));
  assert.equal(rules.Bike, null);
  assert.deepEqual(rules.Location, { create: 'rule', read: 'open', update: 'rule', delete: 'rule', field_rules: [] });
  assert.deepEqual(rules.Customer, { create: 'open', read: 'rule', update: 'rule', delete: 'rule', field_rules: [] });
  assert.deepEqual(rules.AppSetting, { create: 'rule', read: 'rule', update: 'rule', delete: 'rule', field_rules: ['api_token'] });
  assert.equal(sample.entities.find((e) => e.name === 'Rental').required, 4);

  const admin = { user_condition: { role: 'admin' } };
  const result = await scanTree(t, {
    // read is refused; update and delete follow read when they are not given.
    'base44/entities/Ledger.jsonc': entityFile('Ledger', undefined, { rls: { read: false } }),
    'base44/entities/Memo.jsonc': entityFile('Memo', undefined, { rls: { read: { created_by: '{{user.email}}' } } }),
    // The older single "write" rule stands for create, update and delete.
    'base44/entities/Legacy.jsonc': entityFile('Legacy', undefined, { rls: { write: admin } }),
    // Only one field carries a rule.
    'base44/entities/Draft.jsonc': entityFile('Draft', { text: { type: 'string', rls: { read: false } }, title: { type: 'string' } }),
    'base44/entities/Free.jsonc': entityFile('Free', undefined, { rls: { create: true, read: true, update: true, delete: true } }),
  });
  const found = Object.fromEntries(result.entities.map((e) => [e.name, e]));
  assert.deepEqual(found.Ledger.rls, { create: 'open', read: 'closed', update: 'closed', delete: 'closed', field_rules: [] });
  assert.deepEqual(found.Memo.rls, { create: 'open', read: 'rule', update: 'rule', delete: 'rule', field_rules: [] });
  assert.deepEqual(found.Legacy.rls, { create: 'rule', read: 'open', update: 'rule', delete: 'rule', field_rules: [] });
  assert.deepEqual(found.Draft.rls, { create: 'open', read: 'open', update: 'open', delete: 'open', field_rules: ['text'] });
  assert.equal(found.Draft.access, 'rules');
  // Rules that allow everything protect nothing: the entity is as open as one without rules.
  assert.equal(found.Free.access, 'none');
  assert.deepEqual(result.watch.find((w) => w.code === 'open-entities').items, ['Free']);
  assert.deepEqual(result.watch.find((w) => w.code === 'read-rules').items, ['Draft', 'Ledger', 'Memo']);
});

test('what still runs on Base44 is listed with what replaces it', async () => {
  const result = await scanSample();
  assert.deepEqual(
    result.dependencies.map((d) => d.service),
    ['database', 'auth', 'functions', 'automations', 'uploads', 'email', 'llm', 'extract', 'live', 'agents', 'hosting'],
  );
  for (const row of result.dependencies) {
    assert.ok(row.uses > 0, row.service);
    assert.equal(row.label, REPLACEMENTS[row.service].label);
    assert.equal(row.replacement, REPLACEMENTS[row.service].replacement);
    assert.match(row.doc, /^docs\/replacement-map\.md#[a-z-]+$/);
    assert.ok(row.detail.length > 0, row.service);
  }
  // Counted by hand in the sample's code.
  const uses = Object.fromEntries(result.dependencies.map((d) => [d.service, d.uses]));
  assert.equal(uses.database, 33);
  assert.equal(uses.auth, 11);
  assert.equal(uses.functions, 6);
  assert.equal(uses.automations, 3);
  assert.equal(uses.uploads, 2);
  assert.equal(uses.email, 1);
  assert.equal(uses.llm, 1);
  assert.equal(uses.extract, 1);
  assert.equal(uses.live, 1);
  assert.equal(uses.hosting, 2);

  assert.deepEqual(Object.keys(REPLACEMENTS), [
    'database', 'auth', 'functions', 'automations', 'uploads', 'email', 'llm', 'image', 'sms', 'extract', 'live',
    'agents', 'connectors', 'hosting',
  ]);
  for (const [service, row] of Object.entries(REPLACEMENTS)) {
    assert.ok(row.label && row.replacement, service);
    assert.equal(row.doc, `docs/replacement-map.md#${service}`);
  }
});

test('secrets, Base44 addresses, agents and the next commands are reported', async () => {
  const result = await scanSample();
  assert.deepEqual(result.secrets, [
    { name: 'SLACK_WEBHOOK_URL', functions: ['monthlyReport'] },
    { name: 'STRIPE_SECRET_KEY', functions: ['createCheckout', 'stripeWebhook'] },
    { name: 'STRIPE_WEBHOOK_SECRET', functions: ['stripeWebhook'] },
  ]);
  assert.deepEqual(result.base44_addresses, [
    { host: 'base44.app', count: 1 },
    { host: 'pedal-and-co.base44.app', count: 1 },
  ]);
  assert.deepEqual(result.agents, [{ name: 'support', file: 'base44/agents/support.jsonc', entities: ['Bike', 'Location'] }]);
  assert.deepEqual(
    result.next.map((step) => step.command.split(' ').slice(0, 2).join(' ')),
    ['base44-exit init', 'base44-exit door', 'base44-exit pull'],
  );
  for (const step of result.next) assert.ok(step.why.length > 10);
});

test('the door command names the project the way it is typed from the working folder', async (t) => {
  const dir = await tempDir(t);
  await writeTree(path.join(dir, 'my app'), sampleFiles());
  const project = await openProject(path.join(dir, 'my app'));
  const door = (options) => runScan(project, { now: NOW, ...options }).next[1].command;

  assert.equal(door({ cwd: dir }), 'base44-exit door "./my app"');
  assert.equal(door({ cwd: path.join(dir, 'my app') }), 'base44-exit door .');
  // a project outside the working folder, or no working folder at all, is named in full
  assert.equal(door({ cwd: path.join(dir, 'elsewhere') }), `base44-exit door "${project.root}"`);
  assert.equal(door({}), `base44-exit door "${project.root}"`);

  const zip = path.join(dir, 'app.zip');
  await writeFile(zip, makeZip(sampleFiles()));
  assert.equal(runScan(await openProject(zip), { now: NOW, cwd: dir }).next[1].command, 'base44-exit door ./app.zip');
});

test('functions and pages carry their size and what they touch', async () => {
  const result = await scanSample();

  const checkout = result.functions.find((f) => f.name === 'createCheckout');
  assert.equal(checkout.file, 'base44/functions/createCheckout/entry.ts');
  assert.equal(checkout.lines, 49);
  assert.equal(checkout.style, 'folder');
  assert.deepEqual(checkout.packages, []);
  assert.deepEqual(result.functions.find((f) => f.name === 'stripeWebhook').packages, ['npm:stripe@14.21.0']);
  assert.deepEqual(result.functions.map((f) => f.name), [
    'createCheckout', 'importBikes', 'monthlyReport', 'onReviewCreated', 'sendReminder', 'stripeWebhook',
  ]);

  const pages = Object.fromEntries(result.frontend.pages.map((p) => [p.name, p]));
  assert.deepEqual(Object.keys(pages), [
    'AdminBikes', 'AdminOverview', 'BikeDetail', 'Bikes', 'Checkout', 'Home', 'Login', 'MyRentals',
  ]);
  assert.deepEqual(pages.BikeDetail, {
    name: 'BikeDetail',
    file: 'src/pages/BikeDetail.jsx',
    lines: 74,
    entities: ['Bike', 'Rental', 'Review'],
    admin: false,
  });
  assert.equal(pages.AdminOverview.admin, true);
  assert.equal(pages.AdminBikes.admin, true);
  assert.equal(pages.Login.admin, false);
  assert.deepEqual(pages.Login.entities, []);

  assert.equal(result.frontend.components.count, 5);
  assert.equal(result.frontend.components.lines, 102);
  assert.deepEqual(
    result.frontend.components.using_sdk.map((c) => c.file),
    ['src/components/PhotoUpload.jsx', 'src/components/SupportChat.jsx'],
  );
});

test('comments, other SDKs and plain arrays are not counted', async (t) => {
  const result = await scanTree(t, {
    'base44/entities/Order.jsonc': entityFile('Order', { total: { type: 'number' } }),
    'base44/functions/syncOrders/entry.ts': lines(
      `import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';`,
      `import { createClient } from 'npm:@supabase/supabase-js@2';`,
      `import { delay } from 'https://deno.land/std@0.224.0/async/delay.ts';`,
      `// const old = await base44.entities.Ghost.list();`,
      `/* base44.auth.me() and Deno.env.get('OLD_KEY') were used here once,`,
      `   with https://old.example.net/api */`,
      `Deno.serve(async (req) => {`,
      `  const base44 = createClientFromRequest(req);`,
      `  const supabase = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get("SUPABASE_KEY"));`,
      `  const { data: session } = await supabase.auth.getSession();`,
      `  await supabase.functions.invoke('notify', {});`,
      `  const page = await (await fetch('https://shop.example.net/orders.json')).json(); // see https://docs.example.net`,
      `  const big = page.entities.filter((order) => order.total > 100);`,
      `  const shop = Deno.env.get('SHOP');`,
      "  await fetch(`https://${shop}.example.org/admin/api/orders.json`);",
      `  await delay(10);`,
      `  const stored = await base44.entities.Order.list();`,
      `  return Response.json({ big: big.length, stored: stored.length, session });`,
      `});`,
    ),
    'src/pages/Orders.jsx': lines(
      `import { base44 } from '@/api/base44Client';`,
      `import { supabase } from '@/lib/supabase';`,
      ``,
      `export default function Orders() {`,
      `  const load = async () => {`,
      `    const { data } = await supabase.auth.getUser();`,
      `    await supabase.from('orders').select('*');`,
      `    return base44.entities.Order.filter({ created_by: data.user.email });`,
      `  };`,
      `  return <button onClick={load}>Don't wait</button>; // base44.auth.logout()`,
      `}`,
    ),
  });

  const fn = result.functions[0];
  assert.equal(fn.name, 'syncOrders');
  assert.deepEqual(fn.entities, ['Order']);
  assert.deepEqual(fn.secrets, ['SHOP', 'SUPABASE_KEY', 'SUPABASE_URL']);
  assert.deepEqual(fn.hosts, ['*.example.org', 'shop.example.net']);
  assert.deepEqual(fn.packages, ['https://deno.land/std@0.224.0/async/delay.ts', 'npm:@supabase/supabase-js@2']);
  assert.deepEqual(fn.invokes, []);
  assert.equal(fn.service_role, false);

  assert.deepEqual(result.entities.map((e) => e.name), ['Order', 'User']);
  assert.deepEqual(result.frontend.sdk.auth, []);
  assert.deepEqual(result.frontend.sdk.entities, ['Order']);
  assert.deepEqual(result.frontend.sdk.methods, ['filter']);
  assert.deepEqual(result.frontend.sdk.functions_invoked, []);
});

test('functions reached through the older import style and by name are found', async (t) => {
  const handler = lines(
    `import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';`,
    `Deno.serve(async (req) => Response.json({ ok: true }));`,
  );
  const result = await scanTree(t, {
    'base44/entities/Order.jsonc': entityFile('Order'),
    'base44/functions/sendInvoice/entry.ts': handler,
    'base44/functions/refundOrder/entry.ts': handler,
    'base44/functions/nightlyCleanup/entry.ts': lines(
      `import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';`,
      `Deno.serve(async (req) => {`,
      `  const base44 = createClientFromRequest(req);`,
      `  const service = base44.asServiceRole;`,
      `  const token = await service.connectors.getAccessToken('googlecalendar');`,
      `  await service.functions.refundOrder({ reason: 'cleanup' });`,
      `  await service.entities.Order.deleteMany({ status: 'stale' });`,
      `  return Response.json({ token: Boolean(token) });`,
      `});`,
    ),
    'src/api/functions.js': lines(
      `import { base44 } from './base44Client';`,
      `export const sendInvoice = base44.functions.sendInvoice;`,
      `export const refundOrder = base44.functions.refundOrder;`,
    ),
    'src/pages/Orders.jsx': lines(
      `import { sendInvoice } from '@/api/functions';`,
      `import { formatDate } from '@/utils/functions';`,
      `export default function Orders() {`,
      `  return <button onClick={() => sendInvoice({ day: formatDate(new Date()) })}>Send</button>;`,
      `}`,
    ),
  });

  const fns = Object.fromEntries(result.functions.map((f) => [f.name, f]));
  assert.deepEqual(fns.sendInvoice.called_by, { frontend: ['src/pages/Orders.jsx'], functions: [], automations: [] });
  assert.deepEqual(fns.refundOrder.called_by, { frontend: [], functions: ['nightlyCleanup'], automations: [] });
  assert.deepEqual(fns.nightlyCleanup.invokes, ['refundOrder']);
  assert.equal(fns.nightlyCleanup.service_role, true);
  assert.deepEqual(fns.nightlyCleanup.entities, ['Order']);
  assert.deepEqual(result.frontend.sdk.functions_invoked, ['sendInvoice']);
  assert.deepEqual(result.dependencies.find((d) => d.service === 'connectors').uses, 1);
  assert.deepEqual(result.watch.find((w) => w.code === 'uncalled-functions').items, ['nightlyCleanup']);
});

test('a function spread over several files is read as one', async (t) => {
  const result = await scanTree(t, {
    'base44/entities/Task.jsonc': entityFile('Task'),
    // index.ts stands in for entry.ts, and the work is done in a helper that receives the client as "sdk".
    'base44/functions/closeTasks/index.ts': lines(
      `import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';`,
      `import { closeAll } from './helper.ts';`,
      `Deno.serve(async (req) => Response.json({ closed: await closeAll(createClientFromRequest(req)) }));`,
    ),
    'base44/functions/closeTasks/helper.ts': lines(
      `export async function closeAll(sdk) {`,
      `  const open = await sdk.entities.Task.filter({ done: false });`,
      `  const limit = Number(process.env.BATCH_SIZE) + Number(secrets.get('BATCH_LIMIT'));`,
      `  await fetch('https://tasks.example.net/closed', { method: 'POST', body: String(Math.min(open.length, limit)) });`,
      `  return open.length;`,
      `}`,
    ),
  });

  assert.equal(result.functions.length, 1);
  const fn = result.functions[0];
  assert.equal(fn.name, 'closeTasks');
  assert.equal(fn.file, 'base44/functions/closeTasks/index.ts');
  assert.equal(fn.style, 'folder');
  assert.equal(fn.lines, 3);
  assert.deepEqual(fn.entities, ['Task']);
  assert.deepEqual(fn.secrets, ['BATCH_LIMIT', 'BATCH_SIZE']);
  assert.deepEqual(fn.hosts, ['tasks.example.net']);
  assert.deepEqual(result.entities.find((e) => e.name === 'Task').used_in.functions, ['closeTasks']);
});

test('an older copy of an entity file is reported and the current one wins', async (t) => {
  const result = await scanTree(t, {
    'base44/entities/Task.jsonc': entityFile('Task'),
    'entities/Task.json': entityFile('Task', { old: { type: 'string' }, older: { type: 'string' } }),
    'src/pages/Tasks.jsx': lines(`import { base44 } from '@/api/base44Client';`, `export const load = () => base44.entities.Task.list();`),
  });

  const task = result.entities.find((e) => e.name === 'Task');
  assert.equal(task.file, 'base44/entities/Task.jsonc');
  assert.equal(task.fields, 1);
  assert.equal(result.summary.entities, 2);
  assert.deepEqual(result.problems.map((p) => p.file), ['entities/Task.json']);
  assert.match(result.problems[0].message, /second file describes the entity Task/);
});

test('schedules written as an interval or a single date are read', async (t) => {
  const workflow = (name, config) =>
    JSON.stringify({ name, trigger: { config }, definition: { do: [{ run: { with: { function_name: 'tidy' } } }] } });
  const result = await scanTree(t, {
    'base44/entities/Task.jsonc': entityFile('Task'),
    'base44/functions/tidy/entry.ts': lines(`Deno.serve(() => new Response('ok'));`),
    'base44/workflows/every-two-hours.jsonc': workflow('every-two-hours', {
      trigger_type: 'scheduled', schedule_mode: 'recurring', cron_expression: null, interval_value: 2, interval_unit: 'hours',
    }),
    'base44/workflows/once.jsonc': workflow('once', { trigger_type: 'scheduled', one_time_date: '2027-01-15T09:00:00' }),
  });

  assert.deepEqual(result.automations.map((a) => [a.name, a.trigger, a.schedule]), [
    ['every-two-hours', 'scheduled', 'every 2 hours'],
    ['once', 'scheduled', 'once at 2027-01-15T09:00:00'],
  ]);
  assert.deepEqual(result.functions[0].called_by.automations, ['every-two-hours', 'once']);
});

test('Base44 addresses in the page shell are counted too', async (t) => {
  const result = await scanTree(t, {
    'base44/entities/Task.jsonc': entityFile('Task'),
    'index.html': lines(
      `<link rel="icon" href="https://base44.com/logo_v2.svg" />`,
      `<link rel="manifest" href="https://base44.com/manifest.json" />`,
      `<script src="https://cdn.example.net/widget.js"></script>`,
    ),
    'src/index.css': lines(`body { background: url("https://media.base44.com/images/public/abc/bg.png"); }`),
  });
  assert.deepEqual(result.base44_addresses, [
    { host: 'base44.com', count: 2 },
    { host: 'media.base44.com', count: 1 },
  ]);
  assert.equal(result.dependencies.find((d) => d.service === 'hosting').uses, 3);
});

test('files with Windows line endings read the same', async (t) => {
  const windows = (...rows) => `${rows.join('\r\n')}\r\n`;
  const result = await scanTree(t, {
    'base44/entities/Task.jsonc': entityFile('Task'),
    'base44/entities/Note.jsonc': entityFile('Note'),
    'src/api/entities.js': windows(
      `import { base44 } from './base44Client';`,
      `export const Task = base44.entities.Task;`,
      `export const Note = base44.entities.Note;`,
    ),
    'src/pages/Tasks.jsx': windows(
      `import { Task } from '@/api/entities';`,
      `// base44.entities.Note.list() was here`,
      `export const load = () => Task.list();`,
    ),
  });

  assert.equal(result.frontend.pages[0].lines, 3);
  const found = Object.fromEntries(result.entities.map((e) => [e.name, e]));
  assert.deepEqual(found.Task.used_in.frontend, ['src/pages/Tasks.jsx']);
  assert.deepEqual(found.Task.methods, ['list']);
  // Handing Note on is not a use, and the comment that mentions it is not code.
  assert.equal(found.Note.referenced, false);
});

test('a namespace import of the entities module and optional chaining are followed', async (t) => {
  const result = await scanTree(t, {
    'base44/entities/Task.jsonc': entityFile('Task'),
    'src/pages/Tasks.jsx': lines(
      `import { base44 } from '@/api/base44Client';`,
      `import * as entities from '@/api/entities';`,
      `export async function load() {`,
      `  const me = await base44?.auth?.me();`,
      `  const mine = await entities.Task.filter({ created_by: me.email });`,
      `  return base44?.entities?.Task?.list();`,
      `}`,
    ),
  });
  assert.deepEqual(result.frontend.sdk.entities, ['Task']);
  assert.deepEqual(result.frontend.sdk.methods, ['filter', 'list']);
  assert.deepEqual(result.frontend.sdk.auth, ['me']);
  assert.equal(result.dependencies.find((d) => d.service === 'database').uses, 2);
});

// ---------------------------------------------------------------- Review Focus 1

test('odd layouts do not crash', async (t) => {
  await t.test('flat function files and entities outside base44/ are found', async (t) => {
    const result = await scanTree(t, {
      'entities/Invoice.json': entityFile('Invoice', { number: { type: 'string' }, total: { type: 'number' } }),
      'functions/sendInvoice.ts': lines(
        `import { createClientFromRequest } from 'npm:@base44/sdk@0.7.1';`,
        `Deno.serve(async (req) => {`,
        `  const base44 = createClientFromRequest(req);`,
        `  const rows = await base44.asServiceRole.entities.Invoice.list();`,
        `  return Response.json(rows);`,
        `});`,
      ),
      'functions/ping.js': `export default async function ping() { return new Response('ok'); }`,
      'automations/weekly.json': JSON.stringify({ name: 'weekly', type: 'scheduled', cron: '0 9 * * 1', function_name: 'sendInvoice' }),
    });

    assert.deepEqual(result.functions.map((f) => [f.name, f.style, f.lines]), [['ping', 'flat', 1], ['sendInvoice', 'flat', 6]]);
    const send = result.functions.find((f) => f.name === 'sendInvoice');
    assert.deepEqual(send.entities, ['Invoice']);
    assert.equal(send.service_role, true);
    assert.deepEqual(send.called_by.automations, ['weekly']);
    assert.deepEqual(result.entities.map((e) => [e.name, e.file, e.fields]), [['Invoice', 'entities/Invoice.json', 2], ['User', null, 0]]);
    assert.deepEqual(result.automations.map((a) => [a.name, a.trigger, a.schedule, a.function]), [['weekly', 'scheduled', '0 9 * * 1', 'sendInvoice']]);
    assert.equal(result.summary.sdk_version, '0.7.1');
    assert.equal(result.summary.pages, 0);
    assert.equal(result.project.name, path.basename(result.project.root));
  });

  await t.test('a zip made on Windows reads the same', async (t) => {
    const dir = await tempDir(t);
    const zipped = {};
    for (const [rel, data] of Object.entries(sampleFiles())) {
      const text = /\.(jsonc?|jsx?|ts|md|html)$/.test(rel);
      zipped[`pedal-and-co/${rel}`] = text ? Buffer.concat([BOM, data]) : data;
    }
    zipped['__MACOSX/pedal-and-co/._package.json'] = Buffer.from('not part of the app');
    const file = path.join(dir, 'export.zip');
    await writeFile(file, makeZip(zipped, { backslashes: true }));

    const fromZip = runScan(await openProject(file), { now: NOW });
    assert.deepEqual(portable(fromZip), portable(await scanSample()));
  });

  await t.test('one broken entity file is reported and the rest is scanned', async (t) => {
    const files = sampleFiles();
    files['base44/entities/Broken.jsonc'] = '{\n  "name": "Broken",\n  "properties": { "a": { "type": "string" }\n';
    files['base44/workflows/broken.jsonc'] = '{ "name": ';
    files['base44/functions/empty/entry.ts'] = '';
    const result = await scanTree(t, files);

    assert.deepEqual(result.problems.map((p) => p.file), ['base44/entities/Broken.jsonc', 'base44/workflows/broken.jsonc']);
    assert.match(result.problems[0].message, /line 4/);
    assert.equal(result.summary.entities, 9);
    assert.equal(result.summary.data_files, 1);
    assert.equal(result.summary.automations, 3);
    assert.equal(result.summary.functions, 7);
    const empty = result.functions.find((f) => f.name === 'empty');
    assert.equal(empty.lines, 0);
    assert.deepEqual(empty.entities, []);
  });

  await t.test('a folder that is not a Base44 app is a plain failure', async (t) => {
    const empty = await tempDir(t);
    const failed = (err) => {
      assert.ok(err instanceof Failure);
      assert.match(err.message, /This does not look like a Base44 export/);
      assert.match(err.hint, /entities/);
      assert.match(err.hint, /functions/);
      assert.match(err.hint, /@base44\/sdk/);
      return true;
    };
    await assert.rejects(async () => runScan(await openProject(empty), { now: NOW }), failed);

    const other = await tempDir(t);
    await writeTree(other, {
      'package.json': JSON.stringify({ name: 'something-else', dependencies: { react: '^18.2.0' } }),
      'src/pages/Home.jsx': lines(`export default function Home() {`, `  return <p>Hello</p>;`, `}`),
    });
    await assert.rejects(async () => runScan(await openProject(other), { now: NOW }), failed);
  });

  await t.test('a frontend alone is enough to scan', async (t) => {
    const result = await scanTree(t, {
      'package.json': JSON.stringify({ name: 'tiny', dependencies: { '@base44/sdk': '0.8.3' } }),
      'src/api/base44Client.js': lines(`import { createClient } from '@base44/sdk';`, `export const base44 = createClient({ appId: 'abc' });`),
      'src/pages/index.jsx': lines(`import Home from './Home';`, `export default Home;`),
      'src/pages/Home.jsx': lines(
        `import { base44 } from '@/api/base44Client';`,
        `export default function Home() {`,
        `  base44.entities['Task'].list();`,
        `  return null;`,
        `}`,
      ),
    });
    assert.equal(result.summary.entity_source, 'code');
    assert.deepEqual(result.entities.map((e) => e.name), ['Task', 'User']);
    assert.equal(result.summary.sdk_version, '0.8.3');
    assert.equal(result.project.name, 'tiny');
    // The router file is not a page.
    assert.deepEqual(result.frontend.pages.map((p) => p.name), ['Home']);
  });
});

// ---------------------------------------------------------------- opening a project

test('openProject skips what is not the app and strips one wrapping folder', async (t) => {
  const home = 'export default function Home() { return null; }\n';
  const tree = {
    'my-app/package.json': '{}',
    'my-app/src/pages/Home.jsx': home,
    'my-app/src/components/build/Step.jsx': home,
    'my-app/node_modules/react/index.js': 'module.exports = {};\n',
    'my-app/.git/HEAD': 'ref: refs/heads/main\n',
    'my-app/dist/assets/app.js': 'console.log(1);\n',
    'my-app/build/index.html': '<html></html>\n',
    'my-app/public/big.bin': Buffer.alloc(2 * 1024 * 1024 + 1),
    'my-app/.DS_Store': 'x',
  };
  const kept = ['package.json', 'src/components/build/Step.jsx', 'src/pages/Home.jsx'];

  const dir = await tempDir(t);
  await writeTree(dir, tree);
  const project = await openProject(dir);
  assert.equal(project.kind, 'dir');
  assert.equal(project.root, path.join(dir, 'my-app'));
  assert.deepEqual(project.list(), kept);
  assert.equal(project.read('src/pages/Home.jsx'), home);
  assert.equal(project.size('package.json'), 2);

  // The same tree as a zip, with the folder macOS adds next to it.
  const file = path.join(await tempDir(t), 'my-app.zip');
  await writeFile(file, makeZip({ ...tree, '__MACOSX/my-app/._package.json': 'junk' }));
  const zipped = await openProject(file);
  assert.equal(zipped.kind, 'zip');
  assert.equal(zipped.root, file);
  assert.deepEqual(zipped.list(), kept);
  assert.equal(zipped.read('src/pages/Home.jsx'), home);
  assert.equal(zipped.size('package.json'), 2);

  // A folder that already is the app keeps its own top-level folders.
  const bare = await tempDir(t);
  await writeTree(bare, { 'base44/entities/Task.jsonc': entityFile('Task') });
  assert.deepEqual((await openProject(bare)).list(), ['base44/entities/Task.jsonc']);
});

test('a path that is not there, or a file that is not a zip, is a plain failure', async (t) => {
  const dir = await tempDir(t);
  await assert.rejects(
    () => openProject(path.join(dir, 'nope')),
    (err) => err instanceof Failure && /There is nothing at/.test(err.message),
  );

  const file = path.join(dir, 'notes.txt');
  await writeFile(file, 'hello');
  await assert.rejects(
    () => openProject(file),
    (err) => err instanceof Failure && /neither a folder nor a zip file/.test(err.message),
  );
});
