# Rules for the Base44 AI builder

While the new system is being built, the Base44 app is still live and may still be edited with
Base44's AI builder. Paste the block below into the builder's instructions, or at the start of a
conversation with it, so that it does not break the migration.

Adjust the list of frozen entities to your own plan.

```text
This app is being migrated to another system. Until the migration is finished, follow these rules.

1. Do not modify, rename, move or delete the backend function "exportEntities". Do not change
   its code, its settings or the secret MIGRATION_API_KEY. If a change you are asked to make
   would affect it, stop and say so.

2. Do not rename or delete an entity, and do not rename or delete a field of an entity. Adding a
   new optional field is allowed. If I ask for a rename, tell me it has to wait for the migration.

3. Do not change the type of an existing field.

4. Do not change the access rules of an entity without telling me which entity and which rule
   you changed, in your answer.

5. When you add an entity, a backend function or an automation, list it at the end of your answer
   under the heading "New for the migration", so that it can be added to the new system too.

6. Do not delete records in bulk, and do not write scripts that do.

7. Keep changes small. Prefer fixing a bug to rebuilding a page.
```

## Why each rule

| Rule | What it protects |
|---|---|
| 1 | The door: the only way the copy sees every record |
| 2, 3 | The generated tables and loaders, which are built from the entity schemas |
| 4 | The policies written for the new database from the old rules |
| 5 | The new system's list of what to rebuild |
| 6 | The copy: a full run marks vanished records as deleted |
| 7 | The weekly comparison of the Base44 code, which a person reads |

## On your side

- After any change on Base44 that adds an entity, run `base44-exit door` again and publish the new
  function: the door serves only the entities listed in it.
- Run `base44-exit scan` weekly and compare the report with last week's.
- When the cutover is done, remove these instructions together with the function.
