<!-- Generated from docs/replacement-map.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->

# The replacement map

Each thing Base44 did for the app, and what does it on a stack you own. `base44-exit scan` counts
how often your code uses each one and links here.

The right-hand side is what the app this method comes from used: Next.js on Vercel, and Supabase for
the database, sign-in, storage, functions and scheduled jobs. Other choices work; the left-hand side
is the list you have to cover either way.

| Base44 | Replacement |
|---|---|
| Entities | Postgres tables with row-level security |
| Sign-in and users | Supabase Auth |
| Backend functions | Server actions, route handlers, edge functions |
| Automations | Database triggers, scheduled jobs, platform cron |
| `UploadFile` | Storage buckets |
| `SendEmail` | An email API |
| `InvokeLLM` | A model API called directly |
| Pages (React Router) | Pages of the new framework |
| Hosting and domains | Your host, your DNS |

<a id="database"></a>
## Database (entities)

Postgres tables. `base44-exit schema` generates a first version from the entity schemas and the
data; `push` loads it. Calls like `base44.entities.Thing.filter(...)` become queries. Two things
change in kind, not only in syntax: there are real constraints now (unique, not null, foreign keys),
and access is closed unless a policy opens it. See [data](data.md) and
[access rules](access-rules.md).

<a id="auth"></a>
## Sign-in and users

One account per user with the same email. Passwords cannot be exported, so everyone sets a new one
at first access. `base44.auth.me()` becomes a session lookup on the server. See
[users and sign-in](users-and-sign-in.md).

<a id="functions"></a>
## Backend functions

Base44 functions are Deno handlers, limited to five minutes. Supabase Edge Functions are Deno too,
so a function can move almost as it is once its SDK calls are replaced; many are better as a route
or a server action next to the page that calls them.

The scan lists which functions use the service role. Each of those bypasses every access rule, on
Base44 and on the new stack alike, so each needs its own check of who is calling. Also look for
values computed in the browser and trusted by the function. Prices and totals were, in our case.

<a id="automations"></a>
## Automations

Three kinds, three replacements:

- **On a schedule** → a scheduled job in the database (pg_cron) or cron on your host.
- **When a record changes** → a database trigger, or code in the action that makes the change.
- **Follow-up work** → work done after the response has been sent, or a queue.

Automations do not come out of Base44 as runnable code. List them from the dashboard and from the
scan, and decide for each whether it is still wanted. Switch the old ones off at the cutover: a
leftover sync job of ours produced 69 errors afterwards.

<a id="uploads"></a>
## File uploads

Storage buckets: a public one for what was public, a private one with signed addresses for what was
private. `base44-exit files` and `push --files` move the existing files and rewrite their addresses.
See [files](files.md).

<a id="email"></a>
## Email (SendEmail)

An email API called from a function with your own key, your own sending domain, and your own
templates. Every send goes through the [sandbox switch](sandbox-mode.md). Set up the sending domain
(SPF, DKIM) days before the cutover, since DNS takes time.

<a id="llm"></a>
## AI calls (InvokeLLM)

A model API called directly from a function with your own key. Structured output that Base44
requested with a JSON schema is requested the same way from the model. Costs are now on your bill:
add a limit.

<a id="image"></a>
## Image generation (GenerateImage)

An image model API, called from a function; store the result in your bucket, not as a provider
address that expires.

<a id="sms"></a>
## Text messages (SendSMS)

An SMS service called from a function with your own key, behind the sandbox switch like email.

<a id="extract"></a>
## Reading uploaded files (ExtractDataFromUploadedFile)

A parsing library for spreadsheets and CSV; a model API for documents and images. Validate what
comes out before it is written to a table.

<a id="live"></a>
## Live updates (subscriptions)

Realtime channels on the database, or polling where a few seconds of delay are fine. Most screens
that subscribed did not need to.

<a id="agents"></a>
## AI agents and conversations

Base44's agents keep their conversations on the platform. Rebuild the agent with a model API and
your own tables for the conversation history, and decide whether old conversations are worth
copying.

<a id="connectors"></a>
## Connectors and app integrations

Connections made in the Base44 dashboard (OAuth to other services) do not move. Register your own
OAuth app with each service, and have users connect again. Tokens stored on Base44 are not exported.

<a id="hosting"></a>
## Hosting, domains and secrets

Base44 serves a single-page app. On a host of your own you also get server rendering, per-page link
previews and wildcard domains, which were among our reasons to leave. Secret **values** exist only
in the Base44 dashboard: the scan lists the names, you copy the values by hand into the new host.
Domains move last, by changing DNS records ([cutover](cutover.md)).
