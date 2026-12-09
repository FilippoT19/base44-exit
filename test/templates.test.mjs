import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { outboundLive, resolveEmailRecipient } from '../templates/sandbox/outbound.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (...parts) => readFileSync(path.join(ROOT, 'templates', ...parts), 'utf8');

test('the templates are all there', () => {
  assert.deepEqual(readdirSync(path.join(ROOT, 'templates')).sort(), ['AGENTS.md', 'README.md', 'area-card.md', 'base44-builder-rules.md', 'cutover-checklist.md', 'decisions-log.md', 'sandbox']);
  assert.deepEqual(readdirSync(path.join(ROOT, 'templates', 'sandbox')).sort(), ['README.md', 'outbound.mjs', 'outbound.test.mjs']);
  const index = read('README.md');
  for (const name of ['AGENTS.md', 'area-card.md', 'base44-builder-rules.md', 'cutover-checklist.md', 'decisions-log.md', 'sandbox/README.md']) assert.ok(index.includes(`](${name})`), name);
});

test('only the exact word "live" switches the outside world on', () => {
  for (const value of [undefined, '', 'LIVE', 'Live', 'live ', ' live', 'sandbox', 'true', '1', 'production']) {
    assert.equal(outboundLive({ OUTBOUND_MODE: value }), false, JSON.stringify(value));
  }
  assert.equal(outboundLive({}), false);
  assert.equal(outboundLive({ OUTBOUND_MODE: 'live' }), true);
});

test('in sandbox mode an email goes to the allow-list or to the developer address', () => {
  const env = { OUTBOUND_EMAIL_ALLOWLIST: 'qa@team.example, @ours.example ,Boss@Team.Example', EMAIL_DEV_RECIPIENT: 'dev@team.example' };
  assert.deepEqual(resolveEmailRecipient('qa@team.example', env), { to: 'qa@team.example', redirected: false, blocked: false });
  assert.deepEqual(resolveEmailRecipient('BOSS@team.example', env), { to: 'BOSS@team.example', redirected: false, blocked: false });
  assert.deepEqual(resolveEmailRecipient('anyone@Ours.Example', env), { to: 'anyone@Ours.Example', redirected: false, blocked: false });
  assert.deepEqual(resolveEmailRecipient('customer@shop.example', env), { to: 'dev@team.example', redirected: true, blocked: false });
  // a domain that only ends the same way, or holds the allowed one inside, is not the allowed domain
  assert.equal(resolveEmailRecipient('x@notours.example', env).redirected, true);
  assert.equal(resolveEmailRecipient('x@ours.example.evil.example', env).redirected, true);
  assert.equal(resolveEmailRecipient('qa@team.example.evil.example', env).redirected, true);
});

test('with nowhere to redirect to, the email is blocked', () => {
  assert.deepEqual(resolveEmailRecipient('customer@shop.example', {}), { to: null, redirected: false, blocked: true });
  assert.deepEqual(resolveEmailRecipient('customer@shop.example', { EMAIL_DEV_RECIPIENT: '  ' }), { to: null, redirected: false, blocked: true });
  assert.deepEqual(resolveEmailRecipient('customer@shop.example', { OUTBOUND_MODE: 'LIVE' }), { to: null, redirected: false, blocked: true });
  assert.deepEqual(resolveEmailRecipient('', { OUTBOUND_MODE: 'live' }), { to: null, redirected: false, blocked: true });
});

test('in live mode nothing is redirected', () => {
  const env = { OUTBOUND_MODE: 'live', OUTBOUND_EMAIL_ALLOWLIST: 'qa@team.example', EMAIL_DEV_RECIPIENT: 'dev@team.example' };
  assert.deepEqual(resolveEmailRecipient('customer@shop.example', env), { to: 'customer@shop.example', redirected: false, blocked: false });
});

test('the template comes with a test of its own that passes', () => {
  const ran = spawnSync(process.execPath, ['--test', path.join(ROOT, 'templates', 'sandbox', 'outbound.test.mjs')], {
    encoding: 'utf8',
    // without this, a test run started from inside a test run reports to its parent and prints nothing
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /pass 4\b/);
  assert.match(ran.stdout, /fail 0\b/);
});

test('the templates leave their blanks visible and name no real project', () => {
  for (const name of ['area-card.md', 'decisions-log.md', 'cutover-checklist.md', 'AGENTS.md', 'base44-builder-rules.md']) {
    const text = read(name);
    assert.match(text, /^# /, name);
    assert.ok(text.split('\n').length >= 15, name);
  }
  assert.match(read('cutover-checklist.md'), /- \[ \]/);
  assert.match(read('base44-builder-rules.md'), /exportEntities/);
  assert.match(read('AGENTS.md'), /OUTBOUND_MODE/);
});
