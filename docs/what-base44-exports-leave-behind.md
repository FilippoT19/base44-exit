# What Base44's exports leave behind

Base44 lets you take your code with you. What it does not hand over in one piece is everything
else an app is made of: the records, the users, the files, the secrets and the scheduled jobs. This
page lists each way out and what it returns.

Everything here about Base44 was read in its documentation and in the published SDK package on
8 December 2026. Base44 changes; check the date against today. base44-exit is an independent
project, not affiliated with Base44.

## The routes, side by side

| Route | Code | Records | Users | Files | Secret values | Automations |
|---|---|---|---|---|---|---|
| Code as a zip | yes | no | no | no | no | their definitions only |
| GitHub sync | yes | no | no | no | no | their definitions only |
| `base44 eject` | yes | no: the new project starts with an empty database | no | no | no | their definitions only |
| CSV | no | one entity at a time, by hand | by hand | no | no | no |
| Apps API | no | what the token's user may read | yes | no | no | no |
| The door | no | all of them | all of them | their addresses, which `files` then downloads | no | no |

"The door" is the route this tool adds: a small read-only function that you put in your own app.
[Data](data.md) explains it.

## What that means in practice

- **The code export contains no data.** A zip or a synced repository runs only against Base44's
  servers until every call to the SDK has been replaced.
- **`base44 eject` gives a new project with an empty database.** It is a way to fork the code, not
  to move an app that people use.
- **Two-way GitHub sync needs the Builder plan.**
- **The Apps API respects row-level security.** A personal access token reads what its user may
  read. On an entity with a read rule, lists and counts come back short, and nothing says so. One
  request returns at most 5,000 records. Account API keys were switched off on 15 October 2026;
  personal access tokens took their place.
- **Passwords cannot be exported** by any route. People set a new one on the new system
  ([users and sign-in](users-and-sign-in.md)).
- **Secret values exist only in the dashboard.** The code shows their names; you copy the values
  by hand.
- **Files stay on Base44's hosts.** Records hold addresses, not the files. Private files have no
  public address at all ([files](files.md)).
- **Automations are settings, not code you can run elsewhere.** Their schedules and triggers have
  to be rebuilt ([replacement map](replacement-map.md#automations)).

## What base44-exit adds

| Gap | Command |
|---|---|
| Knowing what the code still depends on | `base44-exit scan` |
| Every record and user, whatever the read rules | `base44-exit door`, then `base44-exit pull` |
| Every file | `base44-exit files` |
| Tables, typed columns and access rules for Postgres | `base44-exit schema` |
| Loading it all, with accounts for the users | `base44-exit push` |
| Proof by count that nothing was lost | `base44-exit verify` |

It does not rewrite your pages or your backend functions. That part is work, and
[the method](method.md) is about doing it in an order that keeps the app running.
