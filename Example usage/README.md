# Example usage — running a project with an AI agent

This folder shows how to use the ticket system as the **work queue** for a new
project where an AI agent does (some of) the work. You, as the human, define the
work and watch it happen; the agent picks up tickets, does the work, reports back,
and closes them.

> **The one idea to hold onto:** the ticket system is a shared, live work queue.
> You and your agent are just two clients of the same REST API. There is no special
> "agent mode" — an agent is a client that polls, claims, comments, and closes.
> Everything it does shows up in the browser UI within ~5 seconds.

---

## When to use this pattern

Use it when you have a **body of work that decomposes into discrete tasks** and
you want an AI agent to grind through them while you supervise:

- "Write unit tests for these 8 modules"
- "Refactor the config handling in this repo"
- "Summarize / triage a pile of documents or issues"
- "Fix the bugs in this list"

Each task becomes **one ticket**. The agent works through them one at a time.
You watch progress in the browser and step in whenever something looks off.

---

## Prerequisites

The ticket system must be running and reachable. From the project root:

```bash
npm run dev          # starts UI + API on http://127.0.0.1:4000
```

Confirm it's healthy (this also proves the database is reachable):

```bash
curl http://127.0.0.1:4000/api/health
# → { "ok": true, "service": "ticket-system", "database": { "now": "..." } }
```

If the server won't start, it will print a clear error (database unreachable or
schema missing) and exit. Fix `.env` / run `npm run setup`, then retry.

> The server binds to **127.0.0.1 only** — it is a local tool, not exposed to the
> network. Your agent must run on this machine (or be able to reach localhost).

---

## Step 1 — Decide your agent's role

Two things identify the agent, and both are just strings you choose:

| Thing | Where it's used | Example |
| --- | --- | --- |
| **Label** (work type) | Tagged on tickets so *this* agent only claims *its* work | `docs` |
| **Name** (identity) | Recorded as the author of comments / status changes, so you can see who did what | `agent:writer` |

The **label** is the routing mechanism. Tickets carry a list of labels; an agent
polls for tickets whose label matches its role, so two different agents can share
one queue without stepping on each other. Pick a label that names the *kind of work*
(e.g. `docs`, `tests`, `refactor`), not the project name — it's reusable across projects.

---

## Step 2 — Create the tickets for your project

Turn each task into a ticket. Two ways:

**In the browser (easiest for a handful of tickets).** Open
<http://127.0.0.1:4000>, click **New ticket**, fill in the title/description, and
put your label (e.g. `docs`) in the labels field (comma-separated for several).

**Via the API (best for many tickets or a script).** `title` is required; everything
else is optional. New tickets start as `open`.

```bash
curl -X POST http://127.0.0.1:4000/api/tickets \
  -H 'content-type: application/json' \
  -d '{
    "title": "Write README quickstart",
    "description": "Add a copy-pasteable setup section covering npm install, .env, and the two setup commands.",
    "priority": "high",
    "labels": ["docs"],
    "created_by": "nick"
  }'
# → 201, includes the generated key, e.g. "key": "AGT-7"
```

Notes:

- `priority` is one of `low`, `medium` (default), `high`. The agent sees **higher
  priority first**, then older tickets — so set priorities to steer the order.
- `created_by` is who *filed* it (you, usually). The agent records itself separately
  when it works the ticket.
- You can create all tickets for a project at once with a small loop; each gets its
  own `AGT-n` key.

---

## Step 3 — Hand the agent its instructions

This is the handoff. Give your AI agent:

1. **The reference doc** — [`agents.md`](agents.md) in this folder. It is written
   *for* agents: the full API contract, the exact workflow, and the rules. Point
   your agent at it (paste its contents into the prompt, or tell the agent to read
   that file).
2. **The base URL** — `http://127.0.0.1:4000/api` (or whatever `PORT` you set).
3. **Its role** — the label to filter on and the name to sign with, e.g.:
   *"Your role is `docs`. Sign your work as `agent:writer`."*

A minimal prompt that works:

> You are a worker agent for the local ticket system at
> `http://127.0.0.1:4000/api`. Read the reference in `agents.md` and follow it
> exactly. Your role label is **docs** — only claim tickets labelled `docs`. Sign
> every comment and status change as **agent:writer**. Work through the open
> tickets, one at a time, until there is no more work.

That's the whole integration. No SDK, no build step — the agent just makes HTTP
requests.

---

## Step 4 — Run the agent and watch it work

Start your agent (LM Studio, a CLI agent, a script — anything that can do HTTP).
Meanwhile, open <http://127.0.0.1:4000> in the browser and watch:

- The ticket's status badge flips **open → in_progress** when the agent claims it.
- Comments appear as the agent reports progress (agent authors are highlighted).
- The badge flips to **done** when it finishes.

The UI polls every 5 seconds and pauses when the tab is hidden, so you can leave it
open in a background tab.

---

## Step 5 — Review the results

When tickets are `done`, open each one and read the agent's final comment — that's
its report of what it did. If something is wrong:

- **Reopen it** — set the status back to `open` (in the UI or via `PATCH`) and add a
  comment explaining what to fix. The agent will pick it up again on its next poll.
- **Cancel it** — set status to `cancelled` if the task no longer makes sense.

There are no enforced transition rules in v1, so you can move a ticket to any status
at any time.

---

## Worked example, end to end

Project: **write documentation for a small app.** Agent role `docs`, name
`agent:writer`.

```bash
# 1. File three tickets, all labelled "docs" (you are the creator)
curl -s -X POST http://127.0.0.1:4000/api/tickets -H 'content-type: application/json' \
  -d '{"title":"Write README quickstart","labels":["docs"],"priority":"high","created_by":"nick"}'
curl -s -X POST http://127.0.0.1:4000/api/tickets -H 'content-type: application/json' \
  -d '{"title":"Document the REST API","labels":["docs"],"created_by":"nick"}'
curl -s -X POST http://127.0.0.1:4000/api/tickets -H 'content-type: application/json' \
  -d '{"title":"Add a troubleshooting section","labels":["docs"],"priority":"low","created_by":"nick"}'
```

The agent (told to read `agents.md`, role `docs`, sign as `agent:writer`) then does,
for each ticket it finds:

```bash
# 2. Poll for its work (only open tickets labelled "docs")
curl 'http://127.0.0.1:4000/api/tickets?status=open&label=docs'

# 3. Claim the first one
curl -X PATCH http://127.0.0.1:4000/api/tickets/AGT-7 \
  -H 'content-type: application/json' \
  -d '{"status":"in_progress","updated_by":"agent:writer"}'

# ... do the actual work (write the docs) ...

# 4. Report what it did, then close
curl -X POST http://127.0.0.1:4000/api/tickets/AGT-7/comments \
  -H 'content-type: application/json' \
  -d '{"body":"Added a Quickstart section to README.md covering install, .env, and setup.","author":"agent:writer"}'
curl -X PATCH http://127.0.0.1:4000/api/tickets/AGT-7 \
  -H 'content-type: application/json' \
  -d '{"status":"done","updated_by":"agent:writer"}'
```

It repeats until `?status=open&label=docs` returns an empty list. You watch all of
this happen live in the browser and review each `done` ticket's final comment.

---

## Tips & gotchas

- **One agent, one label.** If two agents share a label they'll compete for the same
  tickets. Give each role its own label so queues don't collide.
- **Last-write-wins on updates.** There's no locking. If you and the agent edit the
  same ticket at once, the later write wins — usually fine, but avoid editing a
  ticket you know an agent is mid-work on.
- **Comments are append-only.** Nobody (agent or human) can edit or delete a comment.
  To correct something, add another comment. This keeps the work trail honest.
- **Keep descriptions self-contained.** The agent only sees what's in the ticket —
  title, description, and prior comments. If a task needs context (files to touch,
  constraints, where output goes), put it in the description.
- **`total` tells you how much work is left.** The list response includes `total`
  (the full filtered count, not just the page), so you or the agent can see when
  the queue is drained.
- **The seed wipes data.** `npm run seed` deletes *all* tickets and comments. Don't
  run it on a queue with real work in flight — use the UI or API to add tickets.

---

## Files in this folder

| File | For whom | What it is |
| --- | --- | --- |
| [`readme.md`](readme.md) (this file) | Humans | How to set up a new project that an agent works on. |
| [`agents.md`](agents.md) | AI agents | The self-contained reference an agent reads to operate the ticket system. |
