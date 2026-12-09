# base44-exit

Move a Base44 app, its data and its files to a stack you own, and prove by count that nothing was
left behind.

[![npm](https://img.shields.io/npm/v/base44-exit.svg)](https://www.npmjs.com/package/base44-exit)
[![CI](https://github.com/FilippoT19/base44-exit/actions/workflows/ci.yml/badge.svg)](https://github.com/FilippoT19/base44-exit/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
![Node 20 or later](https://img.shields.io/badge/node-20%2B-brightgreen.svg)
![No runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg)

![npx base44-exit demo running every step against a made-up sample app](docs/assets/demo.gif)

A command-line tool, a skill for AI coding agents, and a playbook. They come from the migration of
a production multi-tenant B2B app from Base44 to Vercel, Supabase and GitHub.

`base44-exit` is an independent project, not affiliated with Base44.

## Why

Base44 lets you export your code. The rest of the app stays behind:

- **The records.** The code export holds no data, and `base44 eject` starts from an empty database.
- **The users.** Passwords cannot be exported at all.
- **The files.** Records hold addresses on Base44's hosts, not the files.
- **The truth about counts.** Base44's API returns what your user may read, so a copy of a
  protected table comes out short and nothing says so.

[What Base44's exports leave behind](docs/what-base44-exports-leave-behind.md) has the full table,
with the date it was checked.

## Try it in 60 seconds

No account, no network, nothing installed for good. This runs every step against a made-up sample
app on your own machine and shows the real output:

```bash
npx base44-exit demo
```

Then point it at your own exported code. It only reads files on your computer:

```bash
npx base44-exit scan ./my-app
```

You get a report of what your app is made of, what still depends on Base44, and what replaces each
part.

![What base44-exit scan prints for the sample app](docs/assets/scan.svg)

## The four steps

**1. Scan.** Know what you have before you decide anything.

```bash
base44-exit scan ./my-app
```

**2. Copy out.** Add one read-only function (the "door") to your own Base44 app, then copy every
record, every user and every file. Run it again whenever you like: it fetches only what changed.

```bash
base44-exit init
base44-exit door ./my-app
base44-exit pull
base44-exit files
```

**3. Rebuild.** Generate Postgres tables with typed columns, loaders that can be run again, and a
draft of the access rules. Load it all into Supabase, with a sign-in account for every user.

```bash
base44-exit schema
base44-exit push --users --files
```

**4. Verify, then cut over.** The same count on Base44, in the folder, in the landing zone and in
the tables, or an error that says where they differ.

```bash
base44-exit verify
```

![What base44-exit verify prints when every side holds the same](docs/assets/verify.svg)

Rewriting the pages and the backend functions is the part no tool does for you.
[The method](docs/method.md) is the order of work that kept the real app running while it was
rebuilt, and [the cutover page](docs/cutover.md) is the day itself, step by step, with the way back.

## I don't write code

Then use it through an AI coding agent. Install the skill, and ask:

> Scan my Base44 app in this folder and explain the report to me in plain words.

Nothing is changed and nothing is sent anywhere. [For non-developers](docs/for-non-developers.md)
says what to expect, what an agent can do, and which decisions stay with you.

## The numbers from the real app

| | |
|---|---|
| Tables | 214 |
| Backend functions | 204 |
| Pages | 272 |
| Records in the first copy | 79,925 |
| Files copied | 6,169 of 6,170 (the last one was over the size limit) |
| Tables that had no access rule at all | about 165 |
| From the first full copy to the cutover | about three weeks |

No names, by choice. What went wrong is in the [case study](docs/case-study.md), because that is
the useful part.

## What it does, and what it does not

| It does | It does not |
|---|---|
| Report what an exported app depends on | Rewrite your pages or functions |
| Copy every record and user, whatever the read rules | Write to Base44, ever |
| Notice records deleted on Base44 between copies | Export passwords: nobody can |
| Download every file and rewrite its address | Fetch private files (it tells you which fields hold them) |
| Generate tables, loaders and draft policies | Switch any policy on for you |
| Create accounts with no password and no email sent | Send anything to anyone |
| Compare counts on every side | Compare every value of every record |

## How it compares

| | Your code | Your data | Your users | Your files | Proof by count |
|---|---|---|---|---|---|
| Base44's own export | yes | no | no | no | no |
| An SDK shim (keep the code, swap the backend) | runs as it is | you copy it | you copy them | you copy them | no |
| A written guide | by hand | by hand | by hand | by hand | no |
| A paid migration service | done for you | done for you | done for you | done for you | ask them |
| `base44-exit` | a report of what to replace | yes | yes | yes | yes |

A shim gets you off the platform quickest and keeps every weakness of the old app. This project is
for the other route: take the data with certainty, and rebuild the app on foundations you chose.

## Install

It needs Node 20 or later, and nothing else.

Run it without installing:

```bash
npx base44-exit demo
```

Or install it once, to have the short command the docs use:

```bash
npm install -g base44-exit
```

The docs write commands as `base44-exit …`, which is what you have after that install. With `npx`,
put `npx` in front.

To run the latest code straight from this repository instead of the published package:

```bash
npx --allow-git=all github:FilippoT19/base44-exit demo
```

npm 12 and later refuse a package fetched from git unless the command allows it, which is what
`--allow-git=all` does. Older versions of npm do not need the flag.

Without npm at all, since there is nothing to install:

```bash
git clone https://github.com/FilippoT19/base44-exit.git
node base44-exit/bin/base44-exit.mjs demo
```

**As a skill for Claude Code:**

```text
/plugin marketplace add FilippoT19/base44-exit
/plugin install base44-exit@base44-exit
```

**For other agents** that read skills:

```bash
npx skills add FilippoT19/base44-exit
```

## Safety and privacy

- It reads from Base44 and never writes to it.
- No telemetry. It contacts your Base44 app, the hosts your files are stored on, and your Supabase project, and nothing else.
- Secrets come from the environment or `.env`, and never appear in the config file, a report, a
  log or an error message.
- The export folder holds personal data. The tool refuses to put it inside a git repository that
  does not ignore it.
- No dependencies at run time, so the code that touches your data is the code in this repository.

[Safety and privacy](docs/safety-and-privacy.md) lists every network call, command by command.

## What is proven, and what is not

| Part | Basis |
|---|---|
| The door, reading page by page, incremental and full copies, deletion marking, the landing table, loaders that can be run again, file copy with address rewriting, accounts without passwords, the sandbox switch, the cutover list | Ran in production in the original migration. Rewritten here in general form and tested against a stand-in |
| The scanner | New. Checked against the real app's export |
| Count checks, the check that joins each page to the one before while records change, data profiling, generated typed tables, batched loaders, draft policies | New. Tested in a real Postgres engine (PGlite) and against the stand-in |
| Reading with a personal access token instead of the door | New. Built from Base44's documentation; not yet run against Base44 |
| Cursor paging and counting through the door | New. Present in the SDK's type definitions; not yet run against Base44 |
| Loading into a hosted Supabase project | Tested against a stand-in for Supabase's API, not against a hosted project |

If you run it against a real app, an issue saying what worked and what did not is the most useful
contribution there is.

## Docs

- [The playbook](docs/README.md): the method, data, files, access rules, sign-in, sandbox mode,
  cutover.
- [Commands](docs/commands.md): every command and option.
- [The replacement map](docs/replacement-map.md): each Base44 feature and what takes its place.
- [Gotchas](docs/gotchas.md): what cost us time.
- [Templates](templates/README.md): the sandbox switch, the cutover checklist, the area card, the
  decisions log, rules for agents.

## FAQ

**Is this made by Base44?** No.

**Will my app run on the new stack afterwards?** No. Your data, users and files will be there, in
a database built for them. The code still has to be rewritten, and the scan tells you how much.

**Does it only work with Supabase?** Scanning, copying and verifying the copy do not care where
you are going. The generated SQL is for Postgres; loading uses Supabase's API.

**Can it break my live app?** It never writes to Base44. The door is one extra function that can
only read.

More in the [FAQ](docs/faq.md).

## Roadmap

- Publish to npm.
- Load into any Postgres over a direct connection.
- A helper for private files.
- Reports from real apps: which export layouts and SDK versions it has met.

## Contributing

Bug reports, export layouts the scanner does not recognise, and corrections to the playbook are
all welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Never attach real data to an issue. Security
problems: [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE). Use it, change it, sell work done with it.
