# The method

Five rules, five phases, and a check at the end of each phase. It is written for an app that people
use every day and that must keep working while it is being moved.

## Five rules

1. **Base44 is read-only.** The old app is read through one door and never written to.
2. **The new system is separate from anything live.** Its own database, its own host project, no
   production domain until the cutover.
3. **Nothing leaves the new system until you switch it on.** No email, no payment, no message to a
   real person while it is in [sandbox mode](sandbox-mode.md).
4. **Real data is treated as real data.** The copy holds your users' personal data from the first
   minute. It stays out of git, out of chats and out of logs.
5. **There is always a way back.** Base44 stays on and untouched until the new system has been
   accepted, and the way back is written down before the day.

## What you decide, and what the tool does

The tool copies and counts. These stay with the owner of the app:

- what to keep, what to simplify, what to drop;
- every real key, the domains, DNS and the payment account;
- the date of the cutover, and the decision to go back.

Do not aim for a one-to-one copy. In the app this method comes from, 100 of 214 tables had not
changed in two months and 36 were empty; copying their pages would have been months of work for
nobody. `base44-exit schema` writes a usage report so that this decision rests on numbers.

## The phases

### 1. Prepare

Scan the exported code, open the door, take the first full copy, read the usage report, and write
down what is kept.

```bash
npx base44-exit scan ./my-app
npx base44-exit init
npx base44-exit door ./my-app
npx base44-exit pull
npx base44-exit files
npx base44-exit schema
```

Check: `base44-exit verify --offline` passes, and the decisions are written in a
[decisions log](../templates/decisions-log.md).

### 2. Foundations

The new repository, host and database. The landing zone and the generated tables, loaded. Sign-in.
Files in a bucket. The sandbox switch. Three environments: Base44 (read-only), a staging system in
sandbox mode, and production, which nothing touches until the cutover.

```bash
npx base44-exit push --dry-run
npx base44-exit push --users --files
npx base44-exit verify
```

Check: `verify` says "verified"; a test user signs in; a user of one tenant cannot read another
tenant's rows; an email in sandbox mode reaches only the allow-list.

### 3. Area by area

Split the app into areas that can be accepted one at a time, and order them by dependency. Each
area goes through the same eight steps:

1. **Area card.** What it does today: entities, functions, automations, pages, who uses it. There is
   a [template](../templates/area-card.md).
2. **Decisions.** Keep, simplify or drop, item by item, with the owner.
3. **Schema.** The final tables: real foreign keys, constraints, indexes, policies, and tests for
   the policies.
4. **Data.** A script from the landing zone into the final tables that can be run again. Source
   rows, migrated rows, and every gap explained.
5. **Logic.** Functions and automations, rewritten. What the browser computed and the backend
   trusted is computed on the server now.
6. **Pages.**
7. **Side-by-side test.** The same actions on the old app (reading only) and the new one.
8. **Acceptance.** The owner uses it and says yes.

Check: every area accepted, every row count explained.

### 4. Dress rehearsal

The whole [cutover](cutover.md) on a copy, timed, until it runs without a surprise.

Check: a clean run from start to end, a known duration, the way back written down, a date.

### 5. Cutover

One day, one list, each step with its check. See [cutover](cutover.md).

Check: `verify` says "verified" on the final copy and every role was checked by a person, before
the users are told.

## Keeping the copy fresh

The first copy is never the last. `base44-exit pull` fetches only what changed since the newest
record it holds, so it can run every night. `base44-exit pull --full` reads everything again and
notices what was deleted on Base44. `push` loads again without making duplicates. A weekly look at
what changed in the Base44 code catches changes made there while the rebuild is under way.

## Working with an AI agent

The repository ships a skill that gives an agent this method and the commands. The agent does the
reading, the scripts and the first drafts; the decisions above stay with a person. See
[for non-developers](for-non-developers.md).
