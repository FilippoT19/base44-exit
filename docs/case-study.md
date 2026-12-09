# Case study

The method and the tool in this repository come from one migration:
a production multi-tenant B2B app, built on Base44 and used daily, moved to a stack its owners run
themselves. The figures are real. Names are left out.

## The app

| | |
|---|---|
| Tables | 214 (plus 8 data files) |
| Backend functions | 204, about 35,000 lines; 177 used the service role |
| Automations | 28 |
| Pages | 272, about 133,000 lines; 126 of them admin pages |
| Component files | 541, about 110,000 lines |
| Tables without any access rule | about 165 |

## The data

The first full copy held 79,925 records, 102 MB. Of the tables, 78 were active, 100 had not
changed in two months and 36 were empty.

Files: 6,169 of 6,170 copied, about 2 GB. The one left out was a 73 MB image over the size limit.

## Why leave

- Hosting that serves only a single-page app: no per-tenant link previews, no per-tenant emails.
- No wildcard custom domains.
- One shared account per email, where the business needed separate accounts per tenant.
- A five-minute limit on backend functions.
- Cost, as estimated on 24 October (an estimate, not a bill): 160 USD a month on Base44's top plan
  against roughly 55 to 75 USD a month for the new stack.

## Timeline (2026)

| Date | |
|---|---|
| 24 October | First plan: a lift-and-shift behind a compatibility layer for the SDK |
| 30 October | Plan changed to rebuilding area by area. Door published, first full copy |
| 18 November | Final copy, live mode, domains |
| 19 November | Cutover |
| 23 November | First production release after it |

Database tests: 212 on 30 October, 1,118 on 17 November, 1,893 on 25 November.
Pull requests: 189 by 18 November, 319 by 25 November.

From the changed plan to the cutover: about three weeks.

## The new stack

Next.js (App Router) with TypeScript, Tailwind and shadcn/ui on Vercel. Supabase for the database,
sign-in, file storage, edge functions and scheduled jobs. An email API, a payments provider, error
tracking, product analytics and logs.

| Was | Became |
|---|---|
| Entities | Postgres tables with row-level security and database tests |
| Backend functions | Server actions, route handlers and edge functions |
| Automations | Database triggers, scheduled jobs in the database, work done after the response, platform cron |
| Base44 sign-in | Supabase Auth |
| `SendEmail` | An email API |
| `UploadFile` | Supabase Storage |
| `InvokeLLM` | A model API called directly |
| React Router pages | App Router pages |

Deliberately not done: a one-to-one copy of the 272 pages.

## How the data moved

A raw landing table, keyed by entity and Base44 id, held each record as JSON with its created,
updated, copied and deleted times. Pages of 1,000, upserts of 500, three entities at a time,
retries on server errors. Later runs fetched only what had changed; a full run marked what had
disappeared. One log table was limited to its last 12 months.

Then one transform per area, in dependency order, each an insert-or-update keyed on the Base44 id,
with fields that had no column going into an extra JSON column. One command redid everything in
about two minutes. Each area had a sheet: rows at the source, rows migrated, every gap explained.

`base44-exit` is that pipeline, made general.

## What went wrong

This is the useful part.

- **The first plan was dropped after six days.** Keeping the frontend behind a compatibility layer
  looked quicker and would have kept every weakness of the old app.
- **Counts taken through the API were wrong.** It respects the caller's permissions, so protected
  tables looked empty. Fixed by counting through the door.
- **One request returns at most 5,000 records.**
- **The data was messier than the app suggested.** Relations by email instead of id, dangling
  references, duplicates, placeholder values stored as data, HTML entities in text.
- **Prices and totals were computed in the browser** and trusted by the backend.
- **Sign-in was redesigned three times.** On the first day the emails carried an eight-digit code
  and were limited to two an hour; both had to be fixed.
- **The final copy missed three new users**, because sign-ups had been blocked before it ran.
- **The nightly import failed three times**: an eight-second limit on a cold database, an update
  without a condition that the database refused, a statement timeout.
- **Access rules evaluated row by row** made one count take 4.7 seconds; rewritten, 7 milliseconds.
- **After the cutover**: a leftover sync job produced 69 errors; test orders reached real customers
  (a rule in the database now confines test accounts); some accounts had to be relinked; data in an
  entity that had not been mapped was brought over later through the door. Releases have gone
  through staging first ever since.

One thing that went right and is cheap to copy: a weekly comparison of the Base44 code caught
changes made there while the rebuild was under way.

More of these, grouped by topic, are in [gotchas](gotchas.md). The order of work is in
[the method](method.md).
