---
name: base44-exit
description: Use when someone wants to move an app off Base44 onto a stack they own (for example Supabase, Vercel and GitHub), to get their Base44 data, users or files out, to find out what an exported Base44 project still depends on, or to plan and carry out the switch without losing data. Covers scanning the exported code, copying every record and file out through a read-only export function, building the Postgres tables and access rules, loading them, checking by count that nothing was lost, and the cutover with its way back.
---

# Moving an app off Base44

This skill runs a migration from Base44 to a stack the owner controls, with the `base44-exit`
command-line tool and a method that was used on a production app. The tool copies the data and the
files and builds the database. The app itself (pages, logic, sign-in) is rebuilt area by area: that
part is your work with the owner, and this skill tells you in what order and with which checks.

Run the tool with `npx --allow-git=all github:FilippoT19/base44-exit <command>` (npm 12 and later
refuse a package fetched from git without that flag), or `npx base44-exit <command>` once it is
installed in the project. It needs Node 20 or newer and nothing else.

## When to use this

- The owner has a Base44 app and wants it on their own database, host and repository.
- The owner wants a full copy of their Base44 data, users or files, even if they are not leaving yet.
- You are handed an exported Base44 project and asked what it would take to run it elsewhere.

## When not to use it

- The app is small and has no data worth keeping: rebuild it and skip the copy.
- The owner wants to keep running on Base44 and only wants the code on GitHub: Base44's own GitHub
  sync does that.
- The target is not Postgres. `scan`, `door`, `pull` and `files` still apply; `schema`, `push` and
  `verify` are written for Supabase.

## Five rules that are never broken

1. **Base44 is read-only.** Read it through the export function ("the door") or the Apps API. Never
   write to it, never run Base44's local development command against the live app, and never sync
   code to it during the migration except to add the door.
2. **The new system is separate from anything live.** A new database project, a new host project, no
   production domain until the cutover.
3. **Nothing leaves the new system until the owner switches it on.** No email, no payment, no message
   to a real person. Build the sandbox switch first ([sandbox mode](references/sandbox-mode.md)) and
   make every outgoing integration check it.
4. **Real data is treated as real data.** The export folder holds personal data: it stays out of git,
   out of chats and out of logs. Never print a key or a token.
5. **There is always a way back.** Base44 stays switched on and untouched until the owner has
   accepted the new system. Write the way back before the cutover, not during it.

If a request would break one of these, stop and tell the owner which rule and why.

## What belongs to the human

Ask; do not decide these yourself.

- What to keep, what to simplify and what to drop. A one-to-one copy of every page is rarely wanted.
- Every real key and secret. The owner copies them from the Base44 dashboard into the new stack;
  their values cannot be exported and must not pass through the conversation.
- Adding the door to the Base44 app and publishing it.
- DNS, domains, payment accounts and OAuth settings.
- The cutover date, the message to the users, and the decision to go back.
- Acceptance of each area.

## The phases

Finish each phase and pass its check before the next. Write down what was decided in a decisions log
as you go (there is a template in the repository's `templates/` folder).

### 1. Prepare

1. `base44-exit scan <exported project>` and read the report with the owner: entities, backend
   functions, automations, pages, and every Base44 feature the code calls. The
   [replacement map](references/replacement-map.md) says what each one becomes.
2. `base44-exit init`, then `base44-exit door <exported project>`. The owner adds the function to
   the Base44 app, sets its secret and publishes. Then `base44-exit pull`, and `base44-exit files`.
   Details and limits are in [data](references/data.md) and [files](references/files.md).
3. `base44-exit schema` writes `report/usage.md` (which entities are active, dormant or empty) and
   the SQL. Go through the usage report with the owner and record what is kept and what is dropped.

**Check before going on:** `base44-exit verify --offline` passes, the owner has seen the scan report
and the usage report, and the decisions are written down.

### 2. Foundations

1. Create the new repository, the host project and the Supabase project. Run the generated SQL
   (`sql/README.md` in the export folder says how), then `base44-exit push --dry-run`, then
   `base44-exit push`.
2. Access: read `30_policies.sql` rule by rule with the owner before switching any of it on. On
   Base44 a missing rule means allowed; in Postgres a table with row-level security and no policy is
   closed. See [access rules](references/access-rules.md).
3. Users: decide the sign-in design, then `base44-exit push --users --dry-run` and
   `base44-exit push --users`. Passwords cannot be exported. See
   [users and sign-in](references/users-and-sign-in.md).
4. Files: `base44-exit push --files`.
5. The sandbox switch, with its test, before any code that sends anything.

**Check before going on:** `base44-exit verify` reports "verified", a test user can sign in, a
user of one tenant cannot read another tenant's rows, and an email sent in sandbox mode reaches only
the allow-list.

### 3. Area by area

Split the app into areas that can be accepted one at a time (for example: catalogue, orders,
billing, admin). Order them so that an area comes after the ones it depends on. For each area:

1. **Area card.** What it does today, for whom, with which entities, functions, automations and
   pages. Facts from the scan and the code, not guesses.
2. **Decisions.** With the owner: keep, simplify or drop, for each item on the card.
3. **Schema.** The final tables for this area, built from the generated ones: real foreign keys in
   place of links by email or by text id, constraints, indexes, policies, and database tests for the
   policies.
4. **Data.** A script that fills the final tables from the landing zone and can be run again. Count
   source rows and migrated rows, and explain every gap.
5. **Logic.** The backend functions and automations of the area, rewritten for the new stack.
   Anything computed in the browser and trusted by the backend on Base44 (prices, totals,
   permissions) is computed on the server now.
6. **Pages.** The screens, against the new database.
7. **Side-by-side test.** The same actions on Base44 (reading only) and on the new system, compared.
8. **Acceptance.** The owner uses it and says yes. Until then the area is not done.

**Check before going on:** every area is accepted, and for each one the row counts are explained.

### 4. Dress rehearsal

Do the whole cutover on a copy: a fresh `base44-exit pull --full`, `files`, `push`, the area
scripts, `verify`, and the role-by-role checks, timed. Fix what the rehearsal shows and rehearse
again until it runs without a surprise. The steps are in the [cutover runbook](references/cutover.md).

**Check before going on:** the last rehearsal ran clean from start to end, its duration is known,
the way back is written down, and the owner has set the date.

### 5. Cutover

Follow the [cutover runbook](references/cutover.md) step by step, each with its check: freeze
Base44, last copy of data and then of files, remove test data, switch payments and `OUTBOUND_MODE` to
live, domains and DNS, deploy, check role by role. Keep Base44 on and unchanged.

**Check before going on:** `base44-exit verify` reports "verified" on the final copy and every role
was checked by a person, before the users are told. Read [gotchas](references/gotchas.md) once more
before the day: most of them were found on one.

## The commands

Every command has `--help`, and `--json` for a result you can read without parsing text. Exit code 0
means done, 1 means it failed, 2 means it was called wrongly. Secrets come from the environment or
from `.env`, never from the command line. The full list of options is in
[commands](references/commands.md).

| Command | What it does | Writes to |
|---|---|---|
| `base44-exit scan <project>` | Reads the exported code and reports what depends on Base44 | A report folder |
| `base44-exit demo` | Runs the whole journey on a made-up app, on this computer only | A temp folder |
| `base44-exit init` | Creates the config file and `.env.example` | This folder |
| `base44-exit door <project>` | Writes the read-only export function and its key | The project, `.env` |
| `base44-exit pull` | Copies every record and user into the export folder | The export folder |
| `base44-exit files` | Downloads every file the records point to | The export folder |
| `base44-exit schema` | Generates tables, loaders and access rules as SQL files | The export folder |
| `base44-exit push` | Loads records, and with `--users` and `--files` accounts and files, into Supabase | Supabase |
| `base44-exit verify` | Counts every entity on each side and fails on a difference | A report file |

None of them writes to Base44. `pull`, `files` and `push` can be run again at any time: they pick up
where they are and change only what differs. Use `--dry-run` on `push` first, and read what it says.

Treat `verify` as the gate: "partly verified" means a side was not checked, and is not a pass.

## Reference files

Open one when the task reaches it; they are not needed up front.

| File | Open it when |
|---|---|
| [replacement-map](references/replacement-map.md) | You meet a Base44 feature or SDK call and need its equivalent |
| [data](references/data.md) | Copying records: the door, the Apps API, limits, deletions, later copies |
| [files](references/files.md) | Copying files: hosts, private files, size limits, new addresses |
| [users-and-sign-in](references/users-and-sign-in.md) | Creating accounts and designing first access |
| [access-rules](references/access-rules.md) | Turning Base44's rules into row-level security |
| [sandbox-mode](references/sandbox-mode.md) | Building or checking the switch that keeps the new system quiet |
| [cutover](references/cutover.md) | Rehearsing or running the cutover, or going back |
| [gotchas](references/gotchas.md) | Something behaves oddly, and before the cutover |
| [commands](references/commands.md) | You need a flag or the exact shape of a command |
