# For non-developers

You built an app on Base44 without writing code, and you want to own it: your code, your data,
your hosting. This page is the honest version of what that takes.

## What to expect

- **Your data and files can be copied out completely**, and proven complete by count. This tool
  does that part.
- **Your app will not run somewhere else as it is.** The exported code calls Base44 for everything.
  Those calls have to be replaced, and that is real work.
- **An AI coding agent can do most of that work**, with you deciding. That is how the app this
  method comes from was moved.
- **It takes weeks, not an afternoon**, for an app people rely on. A small app with a few screens
  is much quicker.

If your app is small and you are happy on Base44, staying is a fine choice. Run the first step
anyway: a full copy of your data in your own hands is worth having.

## Three steps with an AI agent

You need an AI coding agent that can run commands on your computer, such as Claude Code, and the
code of your app (export it from Base44 as a zip, or connect GitHub).

### 1. Give the agent the skill

In Claude Code:

```text
/plugin marketplace add FilippoT19/base44-exit
/plugin install base44-exit@base44-exit
```

The skill teaches the agent the method on these pages and the commands of the tool.

### 2. Ask for a report first

> Scan my Base44 app in this folder with base44-exit and explain the report to me in plain words.

Nothing is sent anywhere and nothing is changed. You get a page that says how big your app is,
what it depends on, and what moving it involves. Many people stop here for a while, and that is
fine.

### 3. Ask for a copy of your data

> Use base44-exit to make a full copy of my app's data and files, and verify it.

The agent will ask you to do three small things in Base44 yourself: add one read-only function,
add one secret, and publish. It tells you exactly where to click. It cannot do these for you, and
should not.

After that, moving the app itself is a project. The agent follows [the method](method.md): one
area at a time, each one shown to you before the next.

## What stays with you

An agent is fast and tireless, and it does not know your business. These are yours:

- **What to keep.** Half of what is in a grown app is no longer used. The agent brings numbers;
  you decide.
- **Who may see what.** On Base44 many tables are open to every signed-in user without anyone
  having chosen that. The agent will ask you, table by table.
- **Every password and key.** Never paste a real key into a chat. Put it where the agent tells you
  (a file called `.env`, or the settings of the hosting service).
- **Domains, payments and the date.**
- **"Yes, this works."** Use each finished area yourself before saying so.
- **Going back**, if the day goes badly.

## Costs

The tool is free. You will pay for hosting and a database (many small apps fit in the free or
lowest plans of Vercel and Supabase), for the AI agent, and for a developer's time if you bring one
in. Ours came to roughly 55 to 75 USD a month for the new stack, against 160 USD on Base44's top
plan; yours will differ.

## When to bring in a developer

- The app takes payments, or holds health, financial or children's data.
- More than one company uses it and they must not see each other's data.
- You cannot test a change yourself and tell whether it is right.

A developer with this playbook and an agent can do in days what used to take months. Show them
[the case study](case-study.md).

## Safety

The tool only reads from Base44. It never changes or deletes anything there, and it sends your data
nowhere except to the database you name. Details: [safety and privacy](safety-and-privacy.md).
