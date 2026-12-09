<!-- Generated from docs/users-and-sign-in.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->

# Users and sign-in

Users are the one thing that cannot simply be copied: Base44 does not export passwords, by any
route. Everything on this page follows from that.

## Accounts

```bash
npx base44-exit push --users --dry-run
npx base44-exit push --users
```

For every Base44 user with a usable email address this creates one Supabase account:

- the same email, marked as confirmed;
- **no password**;
- **no email is sent**: it is the admin call, not an invitation;
- the Base44 id stored in the account's metadata.

It then links each row of the users table (`profiles` unless you chose another name) to its account,
by Base44 id first and by email second. Running it again creates only the accounts that are
missing. Users without a usable address are counted and reported, and get no account.

Nobody can sign in yet, and nobody has been told anything. That is the point: accounts can be
created weeks before the cutover.

## First access

Since there is no password, every user's first sign-in is a "prove this address is yours" step.
The design that held, after two that did not:

1. The person enters their email.
2. They receive a one-time code, used only to prove the address is theirs.
3. They choose a password. From then on they sign in with it.

The same code step serves forgotten passwords, invitations and new registrations. Sign-in with
Google was offered beside it. Whatever you choose, decide it early: this was redesigned three
times, and each time touched every page behind the sign-in.

Two things that went wrong on the first day, both avoidable:

- The emails carried an eight-digit code where the page expected six. Check the length setting of
  the provider against the form.
- The built-in email service allowed two emails an hour. Connect your own email provider before
  the day, and send yourself twenty codes in a row to prove it.

## Things Base44 did for you

- **One account per email, shared across the whole platform.** If your business needs separate
  accounts per tenant, or the same person in two tenants, design it now.
- **The `User` entity** held your own fields next to Base44's. They are in the users table; the
  built-in ones (`role`, `full_name`, `email`) are there too.
- **Roles.** Keep them where the user cannot write ([access rules](access-rules.md)).

## On the cutover day

- Run `push --users` once more after the last copy: people sign up until the last minute. In our
  final copy three new users were missed, because sign-ups had been blocked before it ran. Take the
  last copy first, then freeze.
- Set the site address and the allowed redirect addresses of the sign-in service to the real
  domain, and update the OAuth origins.
- Write to the users only after every role has been checked by a person. Tell them one thing: "the
  first time, use *forgot password*".
