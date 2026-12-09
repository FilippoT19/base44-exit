import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translateRules } from '../src/schema/rules.mjs';

const columns = [
  { field: 'customer_email', column: 'customer_email', pgType: 'text', cast: 'text' },
  { field: 'status', column: 'status', pgType: 'text', cast: 'text' },
  { field: 'rating', column: 'rating', pgType: 'bigint', cast: 'int' },
  { field: 'total', column: 'total', pgType: 'numeric', cast: 'num' },
  { field: 'paid', column: 'paid', pgType: 'boolean', cast: 'bool' },
  { field: 'extras', column: 'extras', pgType: 'jsonb', cast: 'json' },
  { field: 'Team Id', column: 'team_id', pgType: 'text', cast: 'text' },
  { field: 'due', column: 'due', pgType: 'date', cast: 'date' },
];
const translate = (rls, extra = {}) => translateRules('Rental', rls, { table: 'rental', columns, ...extra });

/** The policy written for one operation, without its comment marker; null when there is none. */
function policy(result, operation) {
  const line = result.sql.find((one) => one.startsWith(`-- create policy "base44_${operation}"`));
  return line === undefined ? null : line.slice(3);
}
/** The condition of the read policy for this rule. */
function reading(rule) {
  const line = policy(translate({ read: rule }), 'read');
  assert.ok(line !== null, 'a read policy');
  const start = 'create policy "base44_read" on public."rental" for select to authenticated using (';
  assert.ok(line.startsWith(start) && line.endsWith(');'), line);
  return line.slice(start.length, -2);
}

const EMAIL = "(select auth.jwt() ->> 'email')";
const ROLE = '(select private.base44_user_role())';

test('true, false and a condition each become what Postgres needs', () => {
  const got = translate({ create: true, read: { created_by: '{{user.email}}' }, update: false, delete: { user_condition: { role: 'admin' } } });
  assert.equal(policy(got, 'create'), 'create policy "base44_create" on public."rental" for insert to authenticated with check (true);');
  assert.equal(policy(got, 'read'), `create policy "base44_read" on public."rental" for select to authenticated using ("created_by" = ${EMAIL});`);
  assert.equal(policy(got, 'update'), null, 'false needs no policy: with none, nobody passes');
  assert.equal(policy(got, 'delete'), `create policy "base44_delete" on public."rental" for delete to authenticated using (${ROLE} = 'admin');`);
  assert.deepEqual(got.untranslated, []);
  assert.deepEqual(got.english, [
    'Create: every signed-in user.',
    "Read: rows where created_by is the user's email.",
    'Update: nobody but the service role. With no policy that is already so.',
    "Delete: when the user's role is admin.",
  ]);
});

test('an update policy checks the row before and after', () => {
  const got = translate({ update: { created_by: '{{user.email}}' } });
  assert.equal(policy(got, 'update'),
    `create policy "base44_update" on public."rental" for update to authenticated using ("created_by" = ${EMAIL}) with check ("created_by" = ${EMAIL});`);
});

test('every line is a comment, and each policy comes with its grant', () => {
  const got = translate({ create: true, read: true, update: true, delete: true });
  assert.ok(got.sql.length > 0);
  for (const line of got.sql) assert.match(line, /^--( |$)/, line);
  assert.deepEqual(got.sql.filter((line) => /^-- (grant|drop|create) /.test(line)), [
    '-- grant insert on public."rental" to authenticated;',
    '-- drop policy if exists "base44_create" on public."rental";',
    '-- create policy "base44_create" on public."rental" for insert to authenticated with check (true);',
    '-- grant select on public."rental" to authenticated;',
    '-- drop policy if exists "base44_read" on public."rental";',
    '-- create policy "base44_read" on public."rental" for select to authenticated using (true);',
    '-- grant update on public."rental" to authenticated;',
    '-- drop policy if exists "base44_update" on public."rental";',
    '-- create policy "base44_update" on public."rental" for update to authenticated using (true) with check (true);',
    '-- grant delete on public."rental" to authenticated;',
    '-- drop policy if exists "base44_delete" on public."rental";',
    '-- create policy "base44_delete" on public."rental" for delete to authenticated using (true);',
  ]);
  // the plain-English line stands right above what it explains
  const at = got.sql.indexOf('-- grant select on public."rental" to authenticated;');
  assert.equal(got.sql[at - 1], '-- Read: every signed-in user.');
  assert.match(got.sql[0], /^-- Rental → public\."rental"$/);
});

test('missing rules mean what they meant on Base44', () => {
  for (const none of [undefined, null, {}]) {
    const got = translate(none);
    assert.deepEqual(got.english, [
      'Create: Base44 allowed every user, because the entity has no rule for it.',
      'Read: Base44 allowed every user, because the entity has no rule for it.',
      'Update: Base44 allowed every user, because the entity has no rule for it.',
      'Delete: Base44 allowed every user, because the entity has no rule for it.',
    ]);
    assert.equal(policy(got, 'create'), 'create policy "base44_create" on public."rental" for insert to authenticated with check (true);');
    assert.equal(policy(got, 'read'), 'create policy "base44_read" on public."rental" for select to authenticated using (true);');
    assert.match(policy(got, 'update'), /using \(true\) with check \(true\);$/);
    assert.match(policy(got, 'delete'), /using \(true\);$/);
  }

  // update and delete with no rule follow read
  const followed = translate({ read: { created_by: '{{user.email}}' } });
  assert.match(policy(followed, 'create'), /with check \(true\);$/);
  assert.equal(policy(followed, 'update'), `create policy "base44_update" on public."rental" for update to authenticated using ("created_by" = ${EMAIL}) with check ("created_by" = ${EMAIL});`);
  assert.equal(policy(followed, 'delete'), `create policy "base44_delete" on public."rental" for delete to authenticated using ("created_by" = ${EMAIL});`);
  assert.deepEqual(followed.english.slice(2), [
    "Update: as for reading, because the entity has no rule for it: rows where created_by is the user's email.",
    "Delete: as for reading, because the entity has no rule for it: rows where created_by is the user's email.",
  ]);
  const closed = translate({ read: false });
  assert.equal(policy(closed, 'update'), null);
  assert.equal(policy(closed, 'delete'), null);
  assert.match(policy(closed, 'create'), /with check \(true\);$/);
});

test('a legacy write rule stands for create, update and delete', () => {
  const got = translate({ read: true, write: { user_condition: { role: 'admin' } } });
  assert.equal(policy(got, 'read'), 'create policy "base44_read" on public."rental" for select to authenticated using (true);');
  assert.equal(policy(got, 'create'), `create policy "base44_create" on public."rental" for insert to authenticated with check (${ROLE} = 'admin');`);
  assert.equal(policy(got, 'update'), `create policy "base44_update" on public."rental" for update to authenticated using (${ROLE} = 'admin') with check (${ROLE} = 'admin');`);
  assert.equal(policy(got, 'delete'), `create policy "base44_delete" on public."rental" for delete to authenticated using (${ROLE} = 'admin');`);
  assert.equal(got.english[0], "Create: as the older write rule says: when the user's role is admin.");
  // a rule of its own wins over write, and write wins over read
  const own = translate({ read: false, write: true, delete: false });
  assert.match(policy(own, 'update'), /using \(true\)/);
  assert.equal(policy(own, 'delete'), null);
});

test('fields map to columns, and to base44_extra when there is no column', () => {
  assert.equal(reading({ 'data.customer_email': '{{user.email}}' }), `"customer_email" = ${EMAIL}`);
  assert.equal(reading({ 'data.Team Id': 'a' }), '"team_id" = \'a\'');
  assert.equal(reading({ 'data.legacy_code': 'R-1' }), '("base44_extra" ->> \'legacy_code\') = \'R-1\'');
  assert.equal(reading({ "data.it's": "o'k" }), '("base44_extra" ->> \'it\'\'s\') = \'o\'\'k\'');
  assert.equal(reading({ created_by: 'a@b.example' }), '"created_by" = \'a@b.example\'');
  assert.equal(reading({ created_by_id: '{{user.id}}' }), '"created_by_id" = (select private.base44_user_id())');
  assert.equal(reading({ id: 'abc' }), '"base44_id" = \'abc\'');
});

test('the user templates become fast sub-selects', () => {
  assert.equal(reading({ 'data.status': '{{user.role}}' }), `"status" = ${ROLE}`);
  assert.equal(reading({ 'data.status': '{{ user.data.team }}' }), '"status" = (select private.base44_user_field(\'team\'))');
  assert.equal(reading({ 'data.status': '{{user.full_name}}' }), '"status" = (select private.base44_user_field(\'full_name\'))');
  assert.equal(reading({ 'data.status': 'about {{user.email}}' }), '"status" = \'about {{user.email}}\'', 'only a whole template is one');
});

test('user_condition looks at the user, not at the row', () => {
  assert.equal(reading({ user_condition: { role: 'admin' } }), `${ROLE} = 'admin'`);
  assert.equal(reading({ user_condition: { email: 'boss@shop.example' } }), `${EMAIL} = 'boss@shop.example'`);
  assert.equal(reading({ user_condition: { id: 'u1' } }), "(select private.base44_user_id()) = 'u1'");
  assert.equal(reading({ user_condition: { 'data.team': 'north', plan: 'pro' } }),
    "(select private.base44_user_field('team')) = 'north' and (select private.base44_user_field('plan')) = 'pro'");
  assert.equal(reading({ user_condition: { role: { $in: ['admin', 'staff'] } } }), `${ROLE} in ('admin', 'staff')`);
  assert.equal(reading({ user_condition: { verified: true } }), "(select private.base44_user_field('verified')) = 'true'", 'a user field is read as text');
});

test('$or, $and and $nor compose', () => {
  const mine = { 'data.customer_email': '{{user.email}}' };
  const admin = { user_condition: { role: 'admin' } };
  assert.equal(reading({ $or: [mine, admin] }), `("customer_email" = ${EMAIL} or ${ROLE} = 'admin')`);
  assert.equal(reading({ $and: [mine, admin] }), `("customer_email" = ${EMAIL} and ${ROLE} = 'admin')`);
  assert.equal(reading({ $nor: [mine, admin] }), `not ("customer_email" = ${EMAIL} or ${ROLE} = 'admin')`);
  assert.equal(reading({ 'data.status': 'open', 'data.paid': true }), '"status" = \'open\' and "paid" = true');
  assert.equal(reading({ $or: [{ 'data.status': 'open', 'data.paid': true }, { $and: [mine, { $nor: [admin] }] }] }),
    `(("status" = 'open' and "paid" = true) or ("customer_email" = ${EMAIL} and not (${ROLE} = 'admin')))`);
  assert.equal(reading({ $or: [mine] }), `("customer_email" = ${EMAIL})`);
  assert.equal(translate({ read: { $or: [mine, admin] } }).english[1],
    "Read: rows where either customer_email is the user's email, or the user's role is admin.");
});

test('$in, $nin, $all, $eq and $ne compare', () => {
  assert.equal(reading({ 'data.status': { $in: ['open', 'paid'] } }), '"status" in (\'open\', \'paid\')');
  assert.equal(reading({ 'data.status': { $nin: ['void'] } }), '("status" is null or "status" not in (\'void\'))');
  assert.equal(reading({ 'data.extras': { $all: ['helmet', 'lock'] } }), '"extras" @> \'["helmet","lock"]\'::jsonb');
  assert.equal(reading({ 'data.status': { $eq: 'open' } }), '"status" = \'open\'');
  assert.equal(reading({ 'data.status': { $ne: 'void' } }), '"status" is distinct from \'void\'');
  assert.equal(reading({ 'data.status': { $in: ['open'], $ne: '{{user.role}}' } }), `"status" in ('open') and "status" is distinct from ${ROLE}`);
  assert.equal(reading({ 'data.status': { $in: ['{{user.role}}', 'any'] } }), `"status" in (${ROLE}, 'any')`);
});

test('values are compared in the type of the column', () => {
  assert.equal(reading({ 'data.rating': 5 }), '"rating" = 5');
  assert.equal(reading({ 'data.total': 12.5 }), '"total" = 12.5');
  assert.equal(reading({ 'data.rating': '5' }), '"rating"::text = \'5\'');
  assert.equal(reading({ 'data.rating': '{{user.data.level}}' }), '"rating"::text = (select private.base44_user_field(\'level\'))');
  assert.equal(reading({ 'data.paid': true }), '"paid" = true');
  assert.equal(reading({ 'data.paid': 'yes' }), '"paid"::text = \'yes\'');
  assert.equal(reading({ 'data.due': '2026-01-02' }), '"due"::text = \'2026-01-02\'');
  assert.equal(reading({ 'data.status': 5 }), '"status" = \'5\'');
  assert.equal(reading({ 'data.status': null }), '"status" is null');
  assert.equal(reading({ 'data.status': { $ne: null } }), '"status" is not null');
  assert.equal(reading({ 'data.rating': { $in: [1, 2] } }), '"rating" in (1, 2)');
  assert.equal(reading({ 'data.rating': { $in: [1, 'two'] } }), '"rating"::text in (\'1\', \'two\')');
  assert.equal(reading({ 'data.legacy': 7 }), '("base44_extra" ->> \'legacy\') = \'7\'');
  // a list field matches when the list holds the value, as on Base44
  assert.equal(reading({ 'data.extras': 'helmet' }), '"extras" @> \'"helmet"\'::jsonb');
  assert.equal(reading({ 'data.extras': '{{user.email}}' }), `"extras" @> to_jsonb(${EMAIL})`);
});

test('what cannot be translated closes the operation and is shown', () => {
  const cases = [
    { 'data.total': { $gt: 5 } },
    { 'data.status': { $regex: '^a' } },
    { $where: 'x' },
    { status: 'open' },
    { 'data.status': { $in: 'open' } },
    { 'data.status': { $all: ['a'] } },
    { 'data.status': ['a', 'b'] },
    { 'data.status': { nested: 1 } },
    { $or: 'x' },
    { $or: [{ 'data.status': 'a' }, 'b'] },
    { user_condition: 'admin' },
    { user_condition: { role: { $gt: 1 } } },
    { 'data.extras': { $in: ['a'] } },
    'everyone',
    7,
    [true],
  ];
  for (const rule of cases) {
    const got = translate({ read: rule, delete: true });
    assert.equal(policy(got, 'read'), null, JSON.stringify(rule));
    assert.equal(policy(got, 'update'), null, 'what follows read is closed with it');
    assert.match(policy(got, 'delete'), /using \(true\)/);
    assert.deepEqual(got.untranslated.map((one) => one.operation), ['read', 'update']);
    assert.deepEqual(got.untranslated[0].rule, rule);
    assert.equal(got.english[1], 'Read: this rule could not be translated. Until you write the policy, nobody but the service role passes.');
    assert.ok(got.sql.includes(`--   ${JSON.stringify(rule)}`), 'the rule is printed as it was');
  }
  // one part that cannot be translated never loosens the rest
  const partly = translate({ read: { $nor: [{ 'data.total': { $gt: 5 } }] } });
  assert.equal(policy(partly, 'read'), null);
  assert.deepEqual(partly.untranslated[0].part, { $gt: 5 });
});

test('a rule printed as a comment cannot break out of its line', () => {
  const got = translate({ read: { 'data.status': { $bad: 'line one\nselect 1; -- */' } } });
  for (const line of got.sql) {
    assert.match(line, /^--( |$)/);
    assert.doesNotMatch(line, /[\r\n]/);
  }
});

test('rules on single fields become a note', () => {
  const got = translate({ read: true }, { fieldRules: { api_token: { read: { user_condition: { role: 'admin' } } }, 'odd\nname': { write: false } } });
  const notes = got.sql.filter((line) => line.includes('has its own rule'));
  assert.equal(notes.length, 2);
  assert.equal(notes[0], '-- The field api_token has its own rule on Base44: {"read":{"user_condition":{"role":"admin"}}}');
  assert.match(notes[1], /^-- The field odd name has its own rule on Base44: \{"write":false\}$/);
  assert.ok(got.sql.includes('-- Policies decide on whole rows. To hide a field, move it to a table of its own or read it through a view.'));
  assert.equal(translate({ read: true }).sql.some((line) => line.includes('whole rows')), false);
});

test('the older write rule says nothing about reading, and a rule set to null is a missing rule', () => {
  const legacy = translate({ write: { user_condition: { role: 'admin' } } });
  assert.equal(legacy.english[1], 'Read: Base44 allowed every user, because the entity has no rule for it.');
  const nulled = translate({ read: null, create: null });
  assert.equal(nulled.english[0], 'Create: Base44 allowed every user, because the entity has no rule for it.');
  assert.equal(nulled.english[1], 'Read: Base44 allowed every user, because the entity has no rule for it.');
  assert.deepEqual(nulled.untranslated, []);
});

test('empty and half-empty rules are not guessed at', () => {
  const closed = (rule, part) => {
    const got = translate({ read: rule });
    assert.equal(policy(got, 'read'), null, JSON.stringify(rule));
    assert.deepEqual(got.untranslated[0].part, part);
  };
  closed({ $or: [] }, { $or: [] });
  closed({ $and: [] }, { $and: [] });
  closed({ user_condition: {} }, { user_condition: {} });
  closed({ 'data.status': {} }, {});
  closed({ 'data.status': { $in: ['a', null] } }, { $in: ['a', null] });
  closed({ 'data.status': { $nin: [null] } }, { $nin: [null] });
  closed({ 'data.extras': { $nin: ['a'] } }, { $nin: ['a'] });
  closed({ 'data.extras': { $ne: 'a' } }, { $ne: 'a' });
  closed({ 'data.extras': { $all: ['{{user.email}}'] } }, { $all: ['{{user.email}}'] });
  // a list with nothing in it has a plain meaning
  assert.equal(reading({ 'data.status': { $in: [] } }), 'false');
  assert.equal(reading({ 'data.status': { $nin: [] } }), 'true');
});

test('a value or a name with a line break in it closes the operation', () => {
  for (const rule of [
    { 'data.status': 'one\ntwo' },
    { 'data.status': { $in: ['fine', 'one\rtwo'] } },
    { 'data.no\nsuch': 'x' },
    { 'data.': 'x' },
    { user_condition: { 'te\nam': 'x' } },
    { user_condition: { 'data.': 'x' } },
  ]) {
    const got = translate({ read: rule });
    assert.equal(policy(got, 'read'), null, JSON.stringify(rule));
    assert.equal(got.untranslated.length, 3, 'update and delete follow read');
    for (const line of got.sql) assert.doesNotMatch(line, /[\r\n]/);
  }
  const named = translateRules('Two\nLines', { read: true }, { table: 'two_lines', columns: [] });
  assert.equal(named.sql[0], '-- Two Lines → public."two_lines"');
});

test('awkward table and column names are quoted', () => {
  const got = translateRules('Odd "One"', { read: { 'data.select': 'x' } }, { table: 'odd"one', columns: [{ field: 'select', column: 'se"lect', pgType: 'text', cast: 'text' }] });
  assert.equal(policy(got, 'read'), 'create policy "base44_read" on public."odd""one" for select to authenticated using ("se""lect" = \'x\');');
  assert.equal(got.sql[0], '-- Odd "One" → public."odd""one"');
});

test('the User entity is never opened by a rule it does not have', () => {
  const user = (rls) => translateRules('User', rls, { table: 'profiles', columns, guarded: true });
  const OWN = '"user_id" = (select auth.uid()) or (select private.base44_user_role()) = \'admin\'';

  // Only reading is ruled: the rest is what Base44 does for users by itself, not "every user".
  const partial = user({ read: true });
  assert.equal(policy(partial, 'read'), 'create policy "base44_read" on public."profiles" for select to authenticated using (true);');
  assert.equal(policy(partial, 'create'), null, 'nobody inserts a profile, and with it a role');
  assert.equal(policy(partial, 'update'), `create policy "base44_update" on public."profiles" for update to authenticated using (${OWN}) with check (${OWN});`);
  assert.equal(policy(partial, 'delete'), null);
  assert.doesNotMatch(partial.sql.join('\n'), /with check \(true\)/);
  assert.doesNotMatch(partial.english.join('\n'), /allowed every user/);

  // No rule at all, as an empty object.
  const none = user({});
  assert.equal(policy(none, 'read'), `create policy "base44_read" on public."profiles" for select to authenticated using (${OWN});`);
  assert.equal(policy(none, 'create'), null);
  assert.equal(policy(none, 'delete'), null);

  // Rules the app did write are kept as written.
  const own = user({ create: false, delete: { 'user_condition': { role: 'admin' } }, write: undefined });
  assert.equal(policy(own, 'create'), null);
  assert.match(policy(own, 'delete'), /for delete to authenticated using \(\(select private\.base44_user_role\(\)\) = 'admin'\);$/);

  // Whenever an update policy is written for users, the warning about the role column is there.
  for (const result of [partial, none, user({ update: true })]) {
    assert.match(result.sql.join('\n'), /^-- As written, a user could also change their own role\./m);
  }
  // Other entities keep Base44's rule: no rule means every user.
  assert.match(policy(translate({ read: true }), 'create'), /with check \(true\)/);
});
