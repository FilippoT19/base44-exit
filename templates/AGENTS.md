# Working rules for this repository

Copy this file to the root of the new project as `AGENTS.md` (or `CLAUDE.md`) and adjust it. It is
read by AI coding agents at the start of every session, and it is just as true for people.

This project replaces an app that runs on Base44. Until the cutover, both exist.

## Never

1. **Never write to Base44.** It is read through the export function and nothing else. No SDK call
   that creates, updates or deletes; no sync of code to it; no local development command pointed at
   its production data.
2. **Never touch production before the cutover.** Work goes to staging. Production changes only by
   a release that a person approved.
3. **Never let anything out in sandbox mode.** Every email, payment, text message and webhook goes
   through `outbound` and its `OUTBOUND_MODE` check. Do not call a provider's SDK directly.
4. **Never put real data or a secret in git, in a test, in a log or in a conversation.** The export
   folder and `.env` are ignored by git and stay that way. Tests use invented data.
5. **Never widen access to make something work.** No policy "for all", no secret key in code that
   runs for a user, no row-level security switched off. If a query is refused, the policy or the
   query is wrong: find out which.

## Always

- **One area at a time**, in the order of the plan: card, decisions, schema, data, logic, pages,
  side-by-side test, acceptance. Do not start the pages of an area whose data is not in.
- **A test first** for every policy, every data script and every function.
- **Data scripts can be run again.** Insert-or-update keyed on the Base44 id, from the landing zone
  `public.base44_records`. Never edit migrated data by hand.
- **Count.** After a data script: rows at the source, rows migrated, and every difference explained
  in the area's sheet.
- **Compute on the server** what matters: prices, totals, permissions. Never trust a value because
  the browser sent it.
- **Write down decisions** in the decisions log, with who made them.
- **Ask the owner** when the old behaviour looks wrong. Do not copy a bug faithfully, and do not
  fix it silently.

## Environments

| | Data | `OUTBOUND_MODE` | Who deploys |
|---|---|---|---|
| Base44 | live, read-only for us | — | nobody |
| Local | invented, or a copy on an encrypted disk | unset | you |
| Staging | a copy of real data | unset | every merge |
| Production | empty until the cutover | unset until the cutover, then `live` | a person |

## Commands

```bash
npx base44-exit pull              # refresh the copy from Base44
npx base44-exit push              # load it into the staging database
npx base44-exit verify            # the same counts everywhere
```

<Add the project's own: install, test, lint, database tests, migrations.>

## When unsure

Stop and ask. A question costs a minute; an email to every customer from staging cannot be taken
back.
