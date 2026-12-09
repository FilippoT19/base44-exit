# FAQ

What is said about Base44 was read in its documentation on 8 December 2026.

## Is this made by Base44?

No. It is an independent open-source project, not affiliated with Base44.

## Is this against Base44, or its terms?

It is your data. The tool reads it with a function you add to your own app, or with Base44's own
API and your own token. It does nothing a customer cannot do by hand. Read the terms of your plan
yourself; this is not legal advice.

## Does Base44 not already let me export?

The code, yes. Not the records, the users, the files or the secret values in one piece.
[What Base44's exports leave behind](what-base44-exports-leave-behind.md) has the table.

## Will my app run on the new stack after this?

No. The tool moves the data and files, builds the database, and tells you what the code depends
on. Replacing those dependencies is work: see [the method](method.md) and
[for non-developers](for-non-developers.md).

## Can it break my live app?

It never writes to Base44. The door is one extra read-only function. Reading uses your plan's
request allowance like any other use of the app.

## Why add a function to my app? Is the API not enough?

The API returns what your user may read. On any entity with a read rule the copy comes out short,
silently. The door reads as the service role and sees everything. See [data](data.md).

## I have no read rules. Can I skip the door?

Yes: `base44-exit pull --app-id <id>` with a personal access token. `verify` will mark the counts
"as visible to this token".

## Does it only work with Supabase?

`scan`, `door`, `pull`, `files` and `verify --offline` do not care where you are going. The export
is plain JSON lines and plain files. `schema` writes SQL for Postgres with Supabase's roles in mind,
and `push` talks to Supabase's API. For another Postgres, use the SQL as a base and load the files
yourself.

## How big an app can it handle?

It was built for one with 214 tables, 79,925 records and 6,170 files. Records are streamed, not
held in memory. Very large apps are limited mostly by Base44's five-minute function limit and
request allowance, which the tool works within by reading in pages.

## Can I run it more than once?

Yes, and you should. `pull` fetches only what changed; `files` skips what it has; `push` upserts.
Run it nightly until the cutover.

## What about passwords?

They cannot be exported. Accounts are created without one and people set a new one. See
[users and sign-in](users-and-sign-in.md).

## What does it cost?

Nothing. MIT licence. You pay for your own hosting and database.

## Does it send my data anywhere?

Only to the Supabase project you name. No telemetry.
[Safety and privacy](safety-and-privacy.md) lists every network call.

## Something on Base44 changed and it no longer works

Open an issue with the command, the output with `--json`, and the date. Never attach a data file.

## Do I need an AI agent?

No. Every command works on its own. The skill is for those who want an agent to run the whole
migration with them.
