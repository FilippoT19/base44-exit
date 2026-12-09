# The sandbox switch

Two files to copy into the new project:

- `outbound.mjs`: the switch.
- `outbound.test.mjs`: its test. Run it with `node --test outbound.test.mjs`.

No dependencies. It is plain JavaScript; rename to `.ts` and add types if your project uses
TypeScript. Why it exists and where to set it: [sandbox mode](../../docs/sandbox-mode.md).

## Settings

| Variable | Meaning |
|---|---|
| `OUTBOUND_MODE` | Only the exact value `live` lets things out. Anything else, or nothing, is sandbox |
| `OUTBOUND_EMAIL_ALLOWLIST` | Comma-separated addresses, or whole domains written `@team.example`, that receive email in sandbox mode |
| `EMAIL_DEV_RECIPIENT` | Where every other email goes in sandbox mode. Unset: it is not sent |

## Use

```js
import { outboundLive, resolveEmailRecipient } from './outbound.mjs';

export async function sendEmail({ to, subject, html }) {
  const target = resolveEmailRecipient(to);
  if (target.blocked) return { sent: false, reason: 'sandbox' };
  return provider.send({
    to: target.to,
    subject: target.redirected ? `[sandbox, for ${to}] ${subject}` : subject,
    html,
  });
}

export async function charge(customer, amount) {
  if (!outboundLive()) return testCharge(customer, amount);
  return liveCharge(customer, amount);
}
```

## Rules

1. One function per outside service, and the check inside it. Not at the call sites.
2. A test per service: with `OUTBOUND_MODE` unset, it must not reach the network.
3. Set `OUTBOUND_MODE` to `live` in production only, on the cutover day, on every platform that
   runs code.
4. Never commit a file that sets it to `live`, not even an example.
