<!-- Generated from docs/cutover.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->

# Cutover

The day the users move. Everything on this page is rehearsed beforehand on a copy, with a clock
running, until it holds no surprise. A printable version is in
[`templates/cutover-checklist.md`](https://github.com/FilippoT19/base44-exit/blob/main/templates/cutover-checklist.md).

## Before the day

- Every area accepted by the owner.
- A full rehearsal done, and its duration known.
- DNS records' time-to-live lowered a few days ahead, so that changes and the way back are quick.
- The sending domain for email verified.
- Your own email provider connected to the sign-in service, and tested with twenty codes in a row.
- The way back written down, with the name of the person who decides.
- Users told when, and what will change for them.

## The day

| # | Step | Check before going on |
|---|---|---|
| 1 | Take the last copy while sign-ups are still open: `pull --full`, then `files` | `verify --offline` passes |
| 2 | Freeze Base44: make the app read-only for users, but leave it on. The door runs on the app's own address | A test user cannot save a change; `pull` still answers |
| 3 | Copy once more, for what changed in between: `pull`, `files` | The run reports few or no changes |
| 4 | Load: `push --users --files` | `verify` says "verified" |
| 5 | Run the area scripts from the landing zone into the final tables | Each area's row counts match its sheet |
| 6 | Remove test data from production | The counts of test accounts and their rows are zero |
| 7 | Remove sandbox payment ids from customers and products | A query for test-mode ids returns nothing |
| 8 | Switch the payment provider to live keys | A real payment of the smallest amount succeeds, and is refunded |
| 9 | Set `OUTBOUND_MODE=live` on the host **and** on the database platform | One real email arrives at an address outside the allow-list |
| 10 | Set the sign-in service's site address and redirect addresses to the real domain | A password-reset email links to the real domain |
| 11 | Add the domains to the host | The host shows them as waiting for DNS |
| 12 | Change the DNS records. Do not move the nameservers | The domain resolves to the new host from two networks |
| 13 | Update OAuth origins and redirect addresses (Google and others) | Sign-in with Google works on the real domain |
| 14 | Deploy production | The build is the one that was rehearsed |
| 15 | Check role by role, with a person, on the real domain | Each role signs in, sees its own data, completes its main task |
| 16 | Switch off Base44 automations that write or send | None is listed as active |
| 17 | Write to the users | Sent only after step 15 passed |

Steps 1 to 3 are in this order for a reason: our final copy missed three new users because
sign-ups had been blocked before it ran.

## The way back

Until step 12 nothing a user can see has changed: stop, and try another day.

After it:

1. Restore the DNS records to their old values.
2. Make Base44 writable again.
3. Take `OUTBOUND_MODE` off `live`, on both platforms.
4. List what was created on the new system in between (new accounts, new records, payments), and
   decide with the owner what to enter again on Base44.

The longer the new system has been live, the more step 4 costs. Decide beforehand until when going
back is still an option, and who makes the call.

## The first week

- Leave Base44 on, read-only. Data in an entity we had not mapped was needed later, and came over
  through the door with a script that could be run again and had a dry run.
- Watch the error tracker and the sign-in emails. Some of our accounts had to be relinked.
- Release through staging first from now on.
- When the week is quiet: remove the door function and its secret, cancel the plan, and keep the
  export folder somewhere safe and encrypted for as long as your data rules say.
