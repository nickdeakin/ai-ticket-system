# Example usage — a timer, one task, the next role

The ticket system is the work queue. A **feature** groups user stories. You file a **user story** under a feature, or on its own. The server creates four tasks — design, code, document, test — and keeps them in that order. A timer starts a fresh agent for **one** of those tasks. The task's type is the role the agent takes. The agent does the work, marks the task done, and exits. The next firing continues the same story. When the last task is done, the story is closed. When every story in a feature is done or cancelled, the script closes the feature. A later firing starts the next story.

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

## 2. Let the timer pick the next task

`npm run next` asks for the next story, then the next task, and prints JSON. It does not launch a model. Every object includes `feature` (a key, or null) and `feature_title`. A human can pin one feature or one user story with `PUT /api/queue`. When that pin is the unit being run, the printed object also has `"pinned": true`. The product filter on the board does not change this choice.

```bash
npm run next
```

```json
{
  "feature": "AGT-7",
  "feature_title": "Add administration section",
  "story": "AGT-8",
  "task": "AGT-10",
  "type": "code_task",
  "role_file": "Example usage/roles/coder.md",
  "agent": "agent:coder",
  "resume": true
}
```

| Output | Meaning |
| --- | --- |
| `"story": null` and `"feature": null` | Nothing to run. The timer can stop. |
| `"feature_closed": true` | The script marked that feature `done`. Stop this firing. |
| `"closed": true` | That story had no tasks left. The script marked it `done`. |
| `"blocked": true` | The story is waiting on `waiting_on`. Do not retry. |
| `"busy": true` | Some other task on the story is `in_progress`. Skip this firing. |
| `task` + `role_file` | One task to do. `resume: true` means it was already claimed. |
| `"pinned": true` | A human set this feature or story as next. |

Point your timer at a command you choose. One invocation, one task. A typical firing:

1. `npm run next`
2. If there is no `task`, stop.
3. Start your local agent with [`AGENTS.md`](AGENTS.md), the role file, the story key, the task key, and the `agent` name. Tell it to do that task and exit.

The repo does not pick the agent binary. The agent marks the story `done`. The script marks the feature `done`.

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

Read the last comment on each stage. If the test failed, the tester reopens the stage at fault and sets its own ticket back to `open`. The next firing is handed that stage again. If the story is waiting on another story, leave the stages as they are. The script closes the story once that predecessor is done or cancelled.

You can move a status from the dropdown. Closing a story or a feature while something it depends on is still open shows an error naming that ticket. Cancelling a story does **not** cancel its four tasks. Cancelling a feature does **not** cancel its stories.

---

## Worked example

The seeded feature **AGT-7 Add administration section** holds **AGT-8 Add administration page**. Design is done. Code (**AGT-10**) is in progress. The user-table story waits on AGT-8. An ungrouped Login page story has higher priority and has not started, so the timer stays on the administration page.

```bash
npm run next
# feature AGT-7, story AGT-8, task AGT-10, type code_task, resume true

# The coder agent then:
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

The next firing prints the document task. After document and test, the test run marks **AGT-8** `done`. The user-table story can start on a later firing. The script marks **AGT-7** `done` once every story in that feature is done or cancelled.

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
| [`AGENTS.md`](AGENTS.md) | The agent | How to claim, work, and close the one task it was given. |
| [`roles/`](roles/) | The agent | Designer, coder, documenter, and tester. The timer picks the file from the task type. |
