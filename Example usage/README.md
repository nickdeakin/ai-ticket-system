# Example usage — a timer, one task, the next role

The ticket system is the work queue. A **feature** groups user stories. You file a **user story** under a feature, or on its own. The server creates four tasks — design, code, document, test — and keeps them in that order. A timer starts a fresh agent for **one** of those tasks. The task's type is the role the agent takes. The agent does the work, marks the task done, and exits. The next firing continues the same story. When the last task is done, the agent marks the story done. When every story in a feature is done or cancelled, the agent marks the feature done. A later firing starts the next story. After the server is up, a firing uses the API only.

There is no special agent mode. The agent is an HTTP client, the same as the browser.

---

## Prerequisites

From the project root, with Postgres running:

```bash
npm run dev          # UI + API on http://127.0.0.1:4000
```

```bash
curl http://127.0.0.1:4000/api/health
# → { "ok": true, "service": "ticket-system", "database": { "now": "..." } }
```

The server binds to **127.0.0.1** only. The agent has to run on this machine.

---

## 1. File a feature, then a user story

One story is one small change. A feature is the group those stories belong to. Put the project path and what "done" looks like in the story description. Agents have no other place to learn that.

**In the browser.** Open <http://127.0.0.1:4000>, create a **Feature**, open it, and add a story on that page. You can also choose type **User story** on the list and pick a feature. The server creates the four stage tasks. The story page shows them as a pipeline.

**From the API:**

A feature is one ticket and creates no stories. On the demo seed that feature is already **AGT-7**. This story joins it:

```bash
curl -X POST http://127.0.0.1:4000/api/tickets \
  -H 'content-type: application/json' \
  -d '{
    "title": "Add audit note",
    "type": "user_story",
    "feature": "AGT-7",
    "depends_on": ["AGT-8"],
    "description": "Project: ~/projects/admin\nDone looks like: a short audit note on the administration page.",
    "priority": "medium",
    "created_by": "nick"
  }'
```

The response is the story plus `created` (design, code, document, test). Priority and labels are copied onto the four tasks. `depends_on` makes this story wait until AGT-8 is done or cancelled. A story already in progress is finished before a new one starts, even when the new one has higher priority. A started feature is finished before an unstarted story, including an ungrouped story with higher priority.

---

## 2. Let the timer start one agent

Point the timer at your local agent. One firing, one task. The prompt is:

> Execute the next ticket as per AGENTS.md instructions.

The agent reads [`AGENTS.md`](AGENTS.md) and calls the API. It is not given a ticket key. The repo does not pick the agent binary.

`GET /api/stories/next` returns the feature and the story. `GET /api/tickets/<story.key>/next` returns the stage. On the demo seed that is feature AGT-7, story AGT-8, task AGT-10, type `code_task`, status `in_progress`. The type table in AGENTS.md maps `code_task` to `Example usage/roles/coder.md` and `agent:coder`. `in_progress` means resume.

| What the agent sees | What it does |
| --- | --- |
| `story` and `feature` are both null | Exit. Nothing is eligible. |
| `close_feature: true` | `PATCH` that feature to `done` as `system`, then exit. |
| `blocked_by` is non-empty | Exit. The story is waiting on `blocked_by[0].key`. |
| `all_complete` and `next` null | `PATCH` the story to `done`. If it has a feature and that feature's `/next` is `all_complete`, `PATCH` the feature to `done`. Exit. |
| `in_progress` contains some other key | Exit. Another stage on this story is claimed. |
| `next` is a stage | Claim it, do that stage, mark it `done`, exit. |

A human can pin one feature or one user story with `PUT /api/queue`. When that pin is the unit being run, `stories/next` includes `"pinned": true`. The product filter on the board does not change this choice. The agent does not set or clear the pin.

---

## 3. Watch

Open <http://127.0.0.1:4000>. The UI polls every 5 seconds.

- The list groups each feature's stories under the feature, then Ungrouped, then Tasks.
- The stage badge moves **open → in progress → done**.
- The story page shows **n of 4 stages complete**.
- The feature page lists its stories and how many of their stages are complete.
- Comments show up under the task. Authors named `agent:…` are highlighted.
- When the test stage closes the story, the story itself becomes **done**.

---

## 4. Review

Read the last comment on each stage. If the test failed, the tester reopens the stage at fault and sets its own ticket back to `open`. The next firing is handed that stage again. If the story is waiting on another story, leave the stages as they are. A later firing marks the story done once that predecessor is done or cancelled.

You can move a status from the dropdown. Closing a story or a feature while something it depends on is still open shows an error naming that ticket. Cancelling a story does **not** cancel its four tasks. Cancelling a feature does **not** cancel its stories.

---

## Worked example

The seeded feature **AGT-7 Add administration section** holds **AGT-8 Add administration page**. Design is done. Code (**AGT-10**) is in progress. The user-table story waits on AGT-8. An ungrouped Login page story has higher priority and has not started, so the next agent stays on the administration page.

```bash
curl http://127.0.0.1:4000/api/stories/next
# story AGT-8, feature AGT-7

curl http://127.0.0.1:4000/api/tickets/AGT-8/next
# next AGT-10, type code_task, status in_progress

curl -X PATCH http://127.0.0.1:4000/api/tickets/AGT-10 \
  -H 'content-type: application/json' \
  -d '{"status":"in_progress","updated_by":"agent:coder"}'

curl -X POST http://127.0.0.1:4000/api/tickets/AGT-10/comments \
  -H 'content-type: application/json' \
  -d '{"body":"The /admin route and the heading render. The empty main region is now in ~/projects/admin.","author":"agent:coder"}'

curl -X PATCH http://127.0.0.1:4000/api/tickets/AGT-10 \
  -H 'content-type: application/json' \
  -d '{"status":"done","updated_by":"agent:coder"}'
```

The next firing's `GET /api/tickets/AGT-8/next` returns the document task. After document and test, the test run marks **AGT-8** `done`. The user-table story can start on a later firing. The run that finds every story in **AGT-7** done or cancelled marks **AGT-7** `done` and exits.

---

## Tips

- **One task per run.** Each stage gets a fresh context. Don't ask one agent to design, code, document, and test.
- **One `in_progress` task per story.** A second claim on the same story gets `409 story_busy`. A task on a different story can be in progress at the same time. Claiming the same task again is how a crashed run resumes.
- **Comments are append-only.** Add another comment to correct one.
- **Generic tasks still exist.** Type `task` is a single ticket with no pipeline. Labels still filter those (`?label=docs`). They are not what the timer picks.
- **`npm run seed` wipes the database** and reloads the demo set (AGT-1 … AGT-22). Don't run it while real work is in flight.

---

## Files

| File | For whom | What it is |
| --- | --- | --- |
| [`README.md`](README.md) | Humans | This guide. |
| [`AGENTS.md`](AGENTS.md) | The agent | How to find the next task through the API, do it, and close it. |
| [`roles/`](roles/) | The agent | Designer, coder, documenter, and tester. `next.type` picks the file. |
