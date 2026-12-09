<!-- Generated from docs/sandbox-mode.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->

# Sandbox mode

For weeks the new system holds real users' data and is not yet live. During that time it must not
email a customer, charge a card or call a partner. One switch makes sure of it.

## The switch

One setting: `OUTBOUND_MODE`.

- Only the exact value `live` lets anything out.
- Missing, empty, `LIVE`, `true`, a typo: all of these mean sandbox. A mistake is always safe.

The code is in [`templates/sandbox/`](https://github.com/FilippoT19/base44-exit/blob/main/templates/sandbox/README.md): one small file and its test,
to copy into the new project.

```js
import { outboundLive, resolveEmailRecipient } from './outbound.mjs';

const target = resolveEmailRecipient(user.email);
if (target.blocked) return;            // sandbox, and nowhere safe to send it
await sendEmail({ to: target.to, subject: target.redirected ? `[to ${user.email}] ${subject}` : subject });

if (!outboundLive()) return;           // payments, webhooks, text messages
```

## Email in sandbox mode

- An address on `OUTBOUND_EMAIL_ALLOWLIST` (addresses, or whole domains written `@team.example`)
  receives the email as normal. Put the team and the testers there.
- Every other email is redirected to `EMAIL_DEV_RECIPIENT`, so you can see what would have gone out.
- With no developer address set, it is not sent.

## Everything else

Every integration that reaches outside asks the switch first: payments (use the provider's test
mode and test ids), text messages, push notifications, webhooks to other companies, anything that
posts on someone's behalf. Scheduled jobs too: a nightly job that emails reminders will run in
staging the first night.

Put the check in the one function that talks to each service, not at each call site. Then a test
can prove it: with `OUTBOUND_MODE` unset, the function must not call the network.

## Where it is set

On every place code runs: the web host, and the database platform if functions or scheduled jobs
run there. They are separate settings, and forgetting the second is the usual mistake.

| Environment | `OUTBOUND_MODE` |
|---|---|
| Your machine | unset |
| Staging | unset |
| Production before the cutover | unset |
| Production from the cutover | `live` |

## After the cutover

Staging stays in sandbox mode for good, with a copy of real data. Give test accounts a rule of
their own as well: after our cutover, test orders made by a test account reached real customers,
and a rule in the database now confines test accounts to test data.
