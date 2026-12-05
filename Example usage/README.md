# Example usage — a timer, one task, the next role

The ticket system is the work queue for a small feature. You file a **user story**. The server creates four tasks — design, code, document, test — and keeps them in that order. A timer starts a fresh agent for **one** of those tasks. The task's type is the role the agent takes. The agent does the work, marks the task done, and exits. The next firing continues the same story. When the last task is done, the story is closed and a later firing starts the next story.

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

## 1. File a user story

One story is one small feature. Put the project path and what "done" looks like in the description. Agents have no other place to learn that.

**In the browser.** Open <http://127.0.0.1:4000>, choose type **User story**, and create it. The server also creates the four stage tasks. The story page shows them as a pipeline.

**From the API:**

```bash
curl -X POST http://127.0.0.1:4000/api/tickets \
  -H 'content-type: application/json' \
  -d '{
    "title": "Login page",
    "type": "user_story",
    "description": "Project: ~/projects/login-page\nDone looks like: email and password fields, a short README, and tests for the happy path and a rejected password.",
    "priority": "high",
    "created_by": "nick"
  }'
```

The response is the story plus `created` (design, code, document, test). Priority and labels are copied onto the four tasks. A story already in progress is finished before a new one starts, even when the new one has higher priority.

---

## 2. Let the timer pick the next task

`npm run next` asks for the next story, then the next task, and prints JSON. It does not launch a model.

```bash
npm run next
```

```json
{
  "story": "AGT-7",
  "task": "AGT-9",
  "type": "code_task",
  "role_file": "Example usage/roles/coder.md",
  "agent": "agent:coder",
  "resume": true
}
```

| Output | Meaning |
| --- | --- |
| `"story": null` | No open user story. The timer can stop. |
| `"closed": true` | That story had no tasks left. The script marked it `done`. |
| `"busy": true` | Some other task on the story is `in_progress`. Skip this firing. |
| `task` + `role_file` | One task to do. `resume: true` means it was already claimed. |

Point your timer at a command you choose. One invocation, one task. A typical firing:

1. `npm run next`
2. If there is no `task`, stop.
3. Start your local agent with [`AGENTS.md`](AGENTS.md), the role file, the story key, the task key, and the `agent` name. Tell it to do that task and exit.

The repo does not pick the agent binary.

---

## 3. Watch

Open <http://127.0.0.1:4000>. The UI polls every 5 seconds.

- The stage badge moves **open → in progress → done**.
- The story page shows **n of 4 stages complete**.
- Comments show up under the task. Authors named `agent:…` are highlighted.
- When the test stage closes the story, the story itself becomes **done**.

---

## 4. Review

Read the last comment on each stage. If the test failed, the tester reopens the stage at fault and sets its own ticket back to `open`. The next firing is handed that stage again.

You can move a status from the dropdown. Closing a story (or any ticket) while something it depends on is still open shows an error naming that ticket. Cancelling a story does **not** cancel its four tasks.

---

## Worked example

The seeded story **AGT-7 Login page** is already mid-pipeline: design is done, code is in progress.

```bash
npm run next
# story AGT-7, task AGT-9, type code_task, resume true

# The coder agent then:
curl -X PATCH http://127.0.0.1:4000/api/tickets/AGT-9 \
  -H 'content-type: application/json' \
  -d '{"status":"in_progress","updated_by":"agent:coder"}'

curl -X POST http://127.0.0.1:4000/api/tickets/AGT-9/comments \
  -H 'content-type: application/json' \
  -d '{"body":"Submit handler and error states are in ~/projects/login-page.","author":"agent:coder"}'

curl -X PATCH http://127.0.0.1:4000/api/tickets/AGT-9 \
  -H 'content-type: application/json' \
  -d '{"status":"done","updated_by":"agent:coder"}'
```

The next firing prints the document task. After document and test, the test run marks **AGT-7** `done`. The firing after that moves on to the next story, or prints `{ "story": null }`.

---

## Tips

- **One task per run.** Each stage gets a fresh context. Don't ask one agent to design, code, document, and test.
- **One `in_progress` task per story.** A second claim gets `409 story_busy`. Claiming the same task again is how a crashed run resumes.
- **Comments are append-only.** Add another comment to correct one.
- **Generic tasks still exist.** Type `task` is a single ticket with no pipeline. Labels still filter those (`?label=docs`). They are not what the timer picks.
- **`npm run seed` wipes the database** and reloads the demo set (AGT-1 … AGT-11). Don't run it while real work is in flight.

---

## Files

| File | For whom | What it is |
| --- | --- | --- |
| [`README.md`](README.md) | Humans | This guide. |
| [`AGENTS.md`](AGENTS.md) | The agent | How to claim, work, and close the one task it was given. |
| [`roles/`](roles/) | The agent | Designer, coder, documenter, and tester. The timer picks the file from the task type. |
