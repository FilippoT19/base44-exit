<!-- Generated from docs/gotchas.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->

# Gotchas

Things that cost us time, so they need not cost you any. Each one happened during the migration of
a production multi-tenant B2B app. What is said about Base44 was true on 8 December 2026.

## Reading from Base44

- **Counts through the API are wrong on protected entities.** The API respects the caller's
  permissions, so tables with a read rule looked empty or short. Count through the door.
  `base44-exit verify` labels a count taken with a token as "as visible to this token".
- **One request returns at most 5,000 records.** The tool reads 1,000 at a time.
- **About 70 requests a minute** on the base plan through the API, shared with counts.
- **Backend functions stop after five minutes.** The door answers one page per call for this reason.
- **Times have no zone.** They are UTC.
- **The door lives on the app's own address.** If you unpublish the app, the door goes too. Freeze,
  do not switch off.

## Working next to a live Base44 app

- **Syncing code to Base44 applies code, tables and functions; publishing is a separate step.**
  Secrets and domains exist only in the dashboard.
- **Do not use Base44's local development command with its remote option.** It writes to production
  data.
- **The app keeps changing while you rebuild it.** A weekly comparison of the Base44 code caught
  changes made there in the meantime. If Base44's AI builder is still used, give it
  [rules](https://github.com/FilippoT19/base44-exit/blob/main/templates/base44-builder-rules.md) so that it leaves the door alone.

## The data

- **Relations by email, not by id.** They break when someone changes address.
- **Dangling references and duplicates.** Nothing on Base44 enforces either.
- **Placeholder values stored as data**: "N/A", "-", "TBD" in fields that should be empty.
- **Numbers and dates stored as text.**
- **HTML entities in plain text.**
- **NUL characters**, which Postgres refuses. The tool removes them.
- **Dormant tables.** Of 214, 100 had not changed in two months and 36 were empty. Do not rebuild
  what nobody uses.

## Files

- **Files sit on Base44's hosts and on outside hosts.** Only the first kind disappears.
- **Private files have no public address.** Fetch them from inside Base44 before leaving.
- **One oversize file.** A 73 MB image was over the 50 MB limit and was left out on purpose.

## Logic

- **Prices and totals computed in the browser and trusted by the backend.** Compute them on the
  server in the new system.
- **177 of 204 functions used the service role.** Each bypassed every access rule, and each needs a
  check of its own after the move.
- **About 165 of 214 tables had no access rule.** See [access rules](access-rules.md).

## The new database

- **Policies evaluated row by row are slow.** One count took 4.7 seconds; rewritten, 7 milliseconds.
- **The nightly import failed three times**: an eight-second limit on a cold database, an update
  without a condition that the database refused, and a statement timeout. The generated loaders
  work in batches of 1,000 with a 120-second limit for this reason.
- **`set not null` too early.** A constraint added from today's data makes tomorrow's load fail on
  the first record without the value. Add such constraints after the cutover.
- **Roles in the users table.** A user who may update their own row may promote themselves.

## Sign-in

- **Eight-digit codes where the form expected six.**
- **Two emails an hour** from the built-in email service. Connect your own provider.
- **Redesigned three times.** Decide the first-access flow early
  ([users and sign-in](users-and-sign-in.md)).

## The cutover

- **The final copy missed three new users**, because sign-ups were blocked before it ran. Copy
  first, then freeze.
- **`OUTBOUND_MODE` lives in two places**, the host and the database platform.
- **A leftover sync job produced 69 errors** after the day. Switch off what you no longer need.
- **Test orders reached real customers.** A database rule now confines test accounts.
- **Some accounts had to be relinked**, and data in one entity that had not been mapped was brought
  over later. Keep Base44 on, read-only, for a while.

## The plan itself

- **The first plan was a lift-and-shift** behind a compatibility layer for the SDK. It was dropped
  after six days for a rebuild area by area: the layer would have kept every weakness of the old
  app, and it could not be tested piece by piece.
