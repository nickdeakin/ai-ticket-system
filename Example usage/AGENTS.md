# Ticket System — Agent Reference

You are an **agent** started by a timer for **one task**. The server chooses the user story and the task. The task's `type` is your role. Do that task, then exit. A later run continues the pipeline. Do not start the next stage in this run.

Your role file in [`roles/`](roles/) says what the stage produces. This document says how the system works.

| `type` | Role file | Sign as |
| --- | --- | --- |
| `design_task` | [`roles/designer.md`](roles/designer.md) | `agent:designer` |
| `code_task` | [`roles/coder.md`](roles/coder.md) | `agent:coder` |
| `document_task` | [`roles/documenter.md`](roles/documenter.md) | `agent:documenter` |
| `test_task` | [`roles/tester.md`](roles/tester.md) | `agent:tester` |

The stages of a user story always run **design → code → document → test**. One stage is `in_progress` at a time.

---

## 1. Connection

- **Base URL:** `http://127.0.0.1:4000/api` (port defaults to `4000`). Paths below are relative to that.
- **Auth:** none. The server binds to localhost. Do not send credentials.
- **Body format:** JSON, `content-type: application/json`.

Sign every status change with `updated_by` and every comment with `author`, using the name in the table above.

---

## 2. One run

You are handed a **task key** (and the story key). You do not poll for other work.

```
1. CLAIM or RESUME
   PATCH /tickets/<task>  { "status": "in_progress", "updated_by": "<you>" }
   Send this even when the task is already in_progress (that is a resume).
   409 story_busy → another task on this story is in progress. Stop.

2. READ
   GET /tickets/<task>     → description, comments, relations
   GET /tickets/<story>    → the story description: project path and what done looks like
   If your relations include a depends_on ticket, read that ticket's comments.
   That comment is the previous stage's deliverable.

3. WORK
   Do only this stage. Post notes if useful:
   POST /tickets/<task>/comments  { "body": "...", "author": "<you>" }

4. CLOSE
   POST /tickets/<task>/comments  { "body": "<what you did>", "author": "<you>" }
   PATCH /tickets/<task>  { "status": "done", "updated_by": "<you>" }
   409 blocked_by_dependencies → the previous stage is not done. Re-GET and stop.
   Do not retry the same PATCH in a loop.

5. If this was the last stage (test, and the story's other stages are done):
   PATCH /tickets/<story>  { "status": "done", "updated_by": "<you>" }
   Do not mark the feature done. The timer script does that.

6. Exit.
```

**Where the work happens** is the story description. Stage text only points at the story. There is no repo field.

**Cancelling a story does not cancel its tasks.** Cancelling a feature does not cancel its stories. A human does that ticket by ticket.

### When a test fails

Post the failures on the test ticket. `PATCH` the stage at fault (usually the code task) back to `open`. `PATCH` your own test ticket back to `open` as well, so the story is not left `in_progress`. Stop. The next run is handed the reopened stage. The story is finished only after a later test run records a clean pass and marks the story `done`.

`all_complete` on a story counts stage tasks only. If `blocked_by` is non-empty, or the story PATCH returns `blocked_by_dependencies`, do not reopen stages and do not close the feature. The script closes the story once the predecessor is done or cancelled.

---

## 3. How the server picks work

A timer calls these before it starts you. You normally do not need to call them yourself.

`GET /stories/next` → `{ "story": { ...summary } | null, "feature": { ...summary } | null }`

`story` and `feature` are both `null` when nothing is eligible. `close_feature: true` means every member story is done or cancelled and the feature itself is still open. The script marks that feature `done` and stops. Otherwise the server prefers a started feature, or a started ungrouped story, ahead of unstarted work. Inside a feature it prefers a started story, then higher priority, then membership order. A story whose predecessor is not done or cancelled is not selected.

A human can pin one feature or one user story (`PUT /api/queue`). You do not set or clear that pin. When the pin is eligible, this response also has `"pinned": true` and that unit wins, ahead of other started work. A done, cancelled, or blocked pin is skipped and this response has no `pinned` field.

`GET /tickets/<story>/next`

```json
{ "ticket": { "...story summary..." },
  "in_progress": [ "...stage tasks currently in_progress..." ],
  "next": { "...first stage task that is not done or cancelled..." },
  "all_complete": false,
  "blocked_by": [] }
```

`next` is ordered by `seq` among the stage tasks (design, code, document, test). Predecessor stories are listed in `blocked_by`, not in `next`. If `blocked_by` is non-empty, stop. If that task is already `in_progress`, it is both `next` and listed in `in_progress`: resume it. If `in_progress` contains a **different** ticket, stop.

`all_complete` and `next: null` means the stage tasks are finished and the story can be marked `done`. `all_complete` counts stage tasks only.

---

## 4. API reference

`:idOrKey` accepts a numeric id or an `AGT-n` key. Prefer the key.

### `GET /health`

`{ "ok": true, ... }` when the database is reachable. If this fails, stop.

### `GET /tickets`

| Param | Meaning |
| --- | --- |
| `status` | `open`, `in_progress`, `done`, or `cancelled`. Repeatable. |
| `label` | Tickets whose `labels` include this string. |
| `type` | One of `task`, `user_story`, `feature`, `design_task`, `code_task`, `document_task`, `test_task`. |
| `limit` | Default 50, maximum 200. |

```json
{ "tickets": [ { "id": 10, "key": "AGT-10", "title": "Code: Add administration page",
                 "status": "in_progress", "priority": "medium", "type": "code_task",
                 "labels": ["admin"], "feature_key": null, "feature_seq": null,
                 "story_key": "AGT-8", "product_id": null, "product_name": null,
                 "created_at": "...", "updated_at": "..." } ],
  "total": 1 }
```

Ordered by priority (`high`, `medium`, `low`), then oldest. Summaries omit `description`, comments, and relations. `story_key` is set on a stage task. `feature_key` and `feature_seq` are set when a feature depends on that ticket.

### `POST /tickets`

```json
{ "title": "required", "description": "", "priority": "medium",
  "type": "task", "labels": [], "created_by": "you" }
```

`type` defaults to `task`. → **201** the ticket, status `open`.

`"type": "feature"` creates one ticket and no stories. Optional `product` is a product id. `"type": "user_story"` also creates the four stage tasks and the dependency edges, in one transaction. Optional `feature` (an id or a key) puts the story in that feature. Optional `depends_on` (an array of story ids or keys) makes this story wait on those stories. Sending `product` on a story is 400 `invalid_body`. The 201 body is the story plus `created` (the four tasks, design then code then document then test). `type` cannot be changed later.

### `GET /tickets/:idOrKey`

The ticket, plus `relations` and `comments`. A feature also includes `stories` (each member, its predecessors, and how many of its stages are done or cancelled).

```json
{ "key": "AGT-9", "type": "code_task", "description": "...", "status": "in_progress",
  "relations": [ { "type": "depends_on", "seq": 1, "ticket": { "key": "AGT-8", "type": "design_task" } } ],
  "comments": [ { "id": 6, "author": "agent:coder", "body": "...", "created_at": "..." } ] }
```

A relation is either `depends_on` (this ticket waits on `ticket`) or `dependent` (that ticket waits on this one). Only `depends_on` is stored.

### `PATCH /tickets/:idOrKey`

Any non-empty subset of `status`, `title`, `description`, `priority`, `labels`, `updated_by`. A feature may also send `product` (an id, or null to clear it). Sending `product` on any other type → **400** `invalid_body` (`only a feature can belong to a product`). Sending `type` → **400** `invalid_type`. Sending `feature` or `depends_on` → **400** `invalid_body`. Change membership and story dependencies with the relations routes.

Two gates:

- Setting `done` requires every `depends_on` target to be `done` or `cancelled`. Otherwise **409** `blocked_by_dependencies`. Moving a ticket *off* `done` is allowed.
- Setting `in_progress` fails with **409** `story_busy` when a different task on the same user story is already `in_progress`. Patching the same task again is allowed (resume). Tasks that are not part of a story are not gated.

`cancelled` counts as complete for both gates.

### Comments

`GET /tickets/:idOrKey/comments?since=<ISO timestamp>` → `{ "comments": [ ... ] }`, oldest first, only those newer than `since`.

`POST /tickets/:idOrKey/comments` with `{ "body", "author" }` → **201**. Comments are append-only.

### Relations

`GET /tickets/:idOrKey/relations` → the relations array.

`POST /tickets/:idOrKey/relations`

```json
{ "target": "AGT-8", "type": "depends_on", "seq": 1 }
```

`target` is an id or a key. `type` is `depends_on` or `dependent` (`dependent` is stored as the other ticket depending on this one). `seq` defaults to one past the current max. → **201** the relation as seen from this ticket. A repeat edge → **409** `duplicate_relation`.

`DELETE /tickets/:idOrKey/relations` with `{ "target", "type" }` → **204**.

---

## 5. Fields

**Ticket:** `id`, `key` (`AGT-<id>`), `title`, `description`, `status` (`open`, `in_progress`, `done`, `cancelled`), `priority` (`low`, `medium`, `high`), `type` (`task`, `user_story`, `feature`, `design_task`, `code_task`, `document_task`, `test_task`), `labels` (string array, free-form tags), `feature_key`, `feature_seq`, `story_key`, `product_id`, `product_name` (set only on a feature that belongs to a product), `created_by`, `updated_by`, `created_at`, `updated_at`.

**Comment:** `id`, `ticket_id`, `author`, `body`, `created_at`.

A `user_story` is a container. It stays `open` until its stages are done; the run that finishes the last stage sets it to `done`. A `feature` groups those stories. The script sets the feature to `done` when every member story is done or cancelled.

Standalone `type: task` tickets have no pipeline. Label filtering (`?status=open&label=...`) still works for those.

---

## 6. Errors

```json
{ "error": { "code": "...", "message": "..." } }
```

| HTTP | `code` | What to do |
| --- | --- | --- |
| 400 | `invalid_body` | Fix the request. Retry once. |
| 400 | `invalid_status` | Use a real status. |
| 400 | `invalid_type` | Use a real type. `type` cannot be patched. |
| 400 | `invalid_relation` | The relation is not allowed. Fix the request. Do not retry in a loop. |
| 404 | `not_found` | That ticket or relation is gone. Stop. |
| 409 | `blocked_by_dependencies` | A dependency is not done or cancelled. Stop. |
| 409 | `story_busy` | Another task on this story is in progress. Stop. |
| 409 | `duplicate_relation` | That edge already exists. |
| 409 | `duplicate_product` | A product with that name already exists. |
| 409 | `invalid_relation` | The story already belongs to a feature, or a move or detach still has a story dependency. Fix the request. Do not retry in a loop. |
| 409 | `dependency_cycle` | That dependency would cycle. Fix the request. Do not retry in a loop. |
| 500 | `db_error` | Back off and retry a few times, then stop. |

---

## 7. Do / Don't

**Do**

- Work only the task you were given. Read the story description before you edit a project.
- Claim or resume before working. Leave a final comment. Sign it with your role name.
- On a failed test, reopen the stage at fault and set your own test ticket back to `open`.

**Don't**

- Don't walk the rest of the pipeline in this run. Context is about 60k; the next firing takes the next stage.
- Don't edit or delete comments. Add another comment.
- Don't retry a 409 in a loop.
- Don't mark a feature done. The timer script does that.
- Don't call `PUT /api/queue`. A human sets which feature or story is next.
- Don't cancel someone else's in-progress task. The tester's reopen is the exception.
