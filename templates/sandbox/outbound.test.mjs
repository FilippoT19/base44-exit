// Copy this next to outbound.mjs and keep it in the new project's test run:
//   node --test outbound.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { outboundLive, resolveEmailRecipient } from './outbound.mjs';

test('only OUTBOUND_MODE=live is live', () => {
  assert.equal(outboundLive({ OUTBOUND_MODE: 'live' }), true);
  for (const value of [undefined, '', 'LIVE', 'live ', 'sandbox', 'true']) assert.equal(outboundLive({ OUTBOUND_MODE: value }), false, String(value));
});

test('sandbox: the allow-list passes, everything else goes to the developer address', () => {
  const env = { OUTBOUND_EMAIL_ALLOWLIST: 'qa@team.example,@team.example', EMAIL_DEV_RECIPIENT: 'dev@team.example' };
  assert.deepEqual(resolveEmailRecipient('qa@team.example', env), { to: 'qa@team.example', redirected: false, blocked: false });
  assert.deepEqual(resolveEmailRecipient('customer@shop.example', env), { to: 'dev@team.example', redirected: true, blocked: false });
});

test('sandbox without a developer address: nothing is sent', () => {
  assert.deepEqual(resolveEmailRecipient('customer@shop.example', {}), { to: null, redirected: false, blocked: true });
});

test('live: the email goes where it was meant to go', () => {
  const env = { OUTBOUND_MODE: 'live', EMAIL_DEV_RECIPIENT: 'dev@team.example' };
  assert.deepEqual(resolveEmailRecipient('customer@shop.example', env), { to: 'customer@shop.example', redirected: false, blocked: false });
});
