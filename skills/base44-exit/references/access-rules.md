<!-- Generated from docs/access-rules.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->

# Access rules: from Base44 to row-level security

This is the part of a migration where a quiet mistake costs the most. Read it before running any
generated policy. What is said here about Base44 was read in its documentation on 8 December 2026.

## How Base44 decides

Each entity can carry a rule for create, read, update and delete. A rule is `true`, `false` or a
condition on the record and the signed-in user.

- **A missing create or read rule means allowed, for every user of the app.**
- Update and delete follow the read rule when there is one; otherwise they are allowed.
- Older apps have one entity-level `write` rule instead.
- A single field can carry a rule of its own.
- Backend functions that use the service role bypass all of it.

In the app this method comes from, about 165 of 214 tables had no rule at all: every signed-in user
could read and change every row through the API. Nobody had noticed, because the pages only showed
people their own data.

## How Postgres decides

The other way round. A table with row-level security switched on and no policy is closed to
everyone except the service role. So the migration is also the moment each table gets a real answer
to "who may see this?".

## What `schema` generates

`sql/30_policies.sql`, entirely as comments. Nothing in it runs until you remove the comment marks.
For each entity it holds:

- the Base44 rule in plain English;
- the policy it translates to, for the `authenticated` role;
- or, where a rule cannot be translated faithfully, the rule as it was and no policy.

Row-level security itself is switched on by `10_tables.sql` for every generated table. Until you
enable policies, the tables are readable only with the secret key, which is the safe state.

What translates: `true` and `false`; conditions on `created_by`, `created_by_id` and
`data.<field>`; the user's email, id and role; `$and`, `$or`, `$nor`, `$in`, `$nin`, `$eq`, `$ne`.

What does not, and is reported when you run `schema`:

- rules that use `user_condition`, `{{user.data.*}}` or `$all`;
- rules on a single field: a row policy cannot hide one column. Use a view, a column grant or a
  separate table.

When any part of an operation's rule cannot be translated, that operation gets no policy and stays
closed. An open Base44 rule becomes a policy for signed-in users only, never for anonymous ones.

## Reading the file with the owner

Go through it entity by entity and decide:

1. **Was "everyone may read" intended?** Usually not. Write the rule the business needs.
2. **Who is "the user"?** The generated policies compare with the Base44 id and email kept on the
   profile. Once profiles are linked to accounts ([users and sign-in](users-and-sign-in.md)), move to
   `auth.uid()`.
3. **Where does the role live?** If the role is a column of the users table, a user who may update
   their own row may promote themselves. Keep roles where users cannot write.
4. **Tenants.** In a multi-tenant app nearly every table needs "and the row belongs to my tenant".
   Base44 rules rarely say so.

## Test them

Policies are code. For each table write a database test that signs in as each role and as a user of
another tenant, and asserts what they can and cannot read and change. The app this method comes
from had 212 such tests when the first copy was taken and 1,893 a week after the cutover.

## Make them fast

A policy runs for every row. One that calls a function or a sub-query per row turns a count into
seconds: one of ours took 4.7 seconds, and 7 milliseconds after a rewrite. Wrap the user lookup so
that it is evaluated once per statement, `(select auth.uid())`, and index the columns the policies
compare.

## The service role

Functions that used the service role on Base44 (the scan lists them) get the secret key on the new
stack, which also bypasses every policy. Each needs its own check of who is calling.
