# The playbook

How to move an app off Base44 without losing data, in the order that worked on a production
multi-tenant B2B app. The tool in this repository does the copying and builds the database; these
pages say what to do around it.

base44-exit is an independent project, not affiliated with Base44.

Commands are written as `base44-exit …`: that works after `npm install -g base44-exit`. Without
installing, put `npx` in front. The [README](../README.md#install) has the details.

## Start here

| If you | Read |
|---|---|
| do not write code | [For non-developers](for-non-developers.md) |
| want to know what Base44's own exports give you | [What Base44's exports leave behind](what-base44-exports-leave-behind.md) |
| want the whole method on one page | [The method](method.md) |
| want to know how it went for a real app | [Case study](case-study.md) |

## The steps

1. [Data](data.md): copying every record out, and keeping the copy fresh.
2. [Files](files.md): copying every file the records point to.
3. [Access rules](access-rules.md): from Base44's rules to row-level security.
4. [Users and sign-in](users-and-sign-in.md): accounts without passwords, and first access.
5. [The replacement map](replacement-map.md): each Base44 feature and what takes its place.
6. [Sandbox mode](sandbox-mode.md): keeping the new system quiet until the day.
7. [Cutover](cutover.md): the day itself, step by step, and the way back.

## Reference

- [Commands](commands.md): every command and option.
- [Gotchas](gotchas.md): what went wrong for us, so it need not for you.
- [Safety and privacy](safety-and-privacy.md): what the tool reads, writes and sends.
- [FAQ](faq.md)

Templates to copy into your own project are in [`templates/`](../templates/README.md).
