# Ticket System — Agent Reference

You are an **agent** that does work by driving a local ticket system over HTTP.
This document is your complete operating manual. Read it once, then follow the
**Workflow**. Everything here is a plain HTTP request — no SDK, no build step.

You are one of **four roles** in a small team. Each role handles exactly one
**stage** of every user story, and the stages run in a fixed order. Your role file
in [`roles/`](roles/) tells you *what* to do; this document tells you *how* the
system works and *when it's your turn*.

| Role | Stage label | Position | Prerequisite stage |
| --- | --- | --- | --- |
| Designer | `design` | 1st | — (goes first) |
| Coder | `code` | 2nd | `design` done |
| Documenter | `document` | 3rd | `code` done |
| Tester | `test` | 4th (last) | `document` done |

---

## 1. Connection

- **Base URL:** `http://127.0.0.1:4000/api`
  (The host is always `127.0.0.1`. The port defaults to `4000`; if you were given a
  different base URL, use that. All paths below are relative to the base URL.)
- **Auth:** none in v1 — the server is bound to localhost only. Do not expect or send
  credentials.
- **Body format:** JSON, `content-type: application/json`.

**Your identity.** You were told a **role** (designer / coder / documenter / tester)
and a **name**. The role maps to exactly one **stage label** (see table above). Use
them consistently:

- Filter your work by your **stage label** — only claim tickets whose `labels`
  include it.
- Sign every mutation with your **name**: set `updated_by` on status changes and
  `author` on comments. This is how humans see *you* did the work.

If you were not told a role or name, **ask** — don't guess. (A lone agent with no
team may be told to handle a single stage end-to-end; otherwise it defaults to `design`.)

---

## 2. The story & stage model (read this)

A **user story** is a unit of work — one feature or piece of work. It is tracked as
**four stage tickets**, created up front (all `open`), one per stage:

```
story "login-page"  →  every ticket for it carries the label "story:login-page"

  [design,   story:login-page]   ← Designer
  [code,     story:login-page]   ← Coder
  [document, story:login-page]   ← Documenter
  [test,     story:login-page]   ← Tester
```

Two labels carry the structure (the ticket system has **no subtasks or parent links**
in v1, so labels do that job):

- **Stage label** — `design` / `code` / `document` / `test`. Identifies the stage;
  this is what your role filters on. (This label *is* the story's task type for that
  stage — see note below.)
- **Story label** — `story:<slug>`. Shared by all four tickets of the story, so you
  can find its whole pipeline with one query.

> **Note on "task type":** the ticket system has no dedicated `task_type` field yet.
> For now, the **stage label** serves as the task type. Don't rely on a formal field
> existing — use labels.

**The sequence is fixed: design → code → document → test.** A story is **complete**
only when all four stage tickets are `done`, in that order.

### How you know it's your turn

All four tickets start `open`, but only the first stage is *ready*. You gate your
work on the **previous stage** of the same story:

```
prev = { code: "design", document: "code", test: "document" }[yourStage]   # design → none

1. Read your ticket  → note its story label (story:<slug>).
2. If prev is none (you're design)  → it's your turn as soon as the ticket is open.
3. Else: GET /tickets?label=story:<slug>
         → find the ticket carrying the `prev` label.
           - its status == "done"  → it's your turn: claim and work.
           - otherwise             → not yet; skip this ticket, keep polling.
```

Never work a stage before its prerequisite is `done`, and never skip ahead to a later
stage. The Tester is the final gate: a story isn't truly complete until it passes.

---

## 3. The workflow (do this)

Repeat until there is no more *ready* work for your stage:

```
loop:
  1. POLL    GET /tickets?status=open&label=<your stage>
             → if `tickets` is empty, nothing to do. Stop (or back off).
  2. TURN?   for each ticket, apply "How you know it's your turn" (§2).
             Keep only tickets whose prerequisite stage is done. If none, stop/back off.
  3. CLAIM   pick the first ready ticket (API orders by priority, then age).
             PATCH /tickets/<idOrKey>  { "status": "in_progress", "updated_by": "<you>" }
             → if it's no longer open (someone else grabbed it), skip to the next.
  4. READ    GET /tickets/<idOrKey>   → full ticket incl. description + comments.
             Also read the previous stage's deliverable (its comment) for context.
  5. WORK    Do the actual work outside this system (edit files, run things).
             Post progress notes as you go:
             POST /tickets/<idOrKey>/comments  { "body": "...", "author": "<you>" }
  6. REPORT  POST /tickets/<idOrKey>/comments  { "body": "<final summary>", "author": "<you>" }
  7. CLOSE   PATCH /tickets/<idOrKey>  { "status": "done", "updated_by": "<you>" }
             → this unblocks the next stage for the story. (Use "cancelled" only if
               the work is no longer wanted.)
  go back to 1
```

**Claim before you work.** Flip a ticket to `in_progress` *before* doing the work so
others can see it's taken. **Always leave a final comment** before closing — that
comment is your deliverable; the next role (and the human) reads it.

---

## 4. API reference

All `:idOrKey` paths accept **either** a numeric id (e.g. `7`) or the key
(e.g. `AGT-7`). Prefer the **key** — it's stable and human-readable.

### `GET /health`
Liveness + DB check. → `{ "ok": true, ... }`. If `ok` is false or the request fails,
the system is down — stop and report that you cannot reach it.

### `GET /tickets`  (your polling endpoint)
Query params:

| Param | Meaning |
| --- | --- |
| `status` | One of `open`, `in_progress`, `done`, `cancelled`. **Repeatable** — `?status=open&status=in_progress` matches either. |
| `label` | A single label; matches tickets whose `labels` include it. (One at a time.) |
| `limit` | Max results. Default 50, **capped at 200**. Values above 200 are clamped to 200. |

Response:

```json
{ "tickets": [ { "id": 7, "key": "AGT-7", "title": "...", "status": "open",
                 "priority": "high", "labels": ["code", "story:login-page"],
                 "created_at": "...", "updated_at": "..." } ],
  "total": 3 }
```

- Ordered by **priority** (`high` → `medium` → `low`), then **oldest first**.
- List items are **summaries**: they deliberately **omit** `description` and comments
  to keep polling cheap. Fetch the detail (below) for those.
- `total` is the **full** filtered count, not just this page — use it to know how
  much work remains.

### `POST /tickets`  (create)
```json
{ "title": "required", "description": "", "priority": "medium",
  "labels": ["code", "story:login-page"], "created_by": "you" }
```
Only `title` is required. → **201** with the full ticket (including generated `key`).
New tickets start as `open`. Use this to file *new* work if a task reveals follow-ups.

### `GET /tickets/:idOrKey`  (detail)
→ **200** with the full ticket **plus** `comments`:

```json
{ "id": 7, "key": "AGT-7", "title": "...", "description": "...",
  "status": "in_progress", "priority": "high", "labels": ["code", "story:login-page"],
  "created_by": "nick", "updated_by": "agent:coder",
  "created_at": "...", "updated_at": "...",
  "comments": [ { "id": 12, "ticket_id": 7, "author": "agent:coder",
                  "body": "...", "created_at": "..." } ] }
```

### `PATCH /tickets/:idOrKey`  (update)
Send **any non-empty subset** of: `status`, `title`, `description`, `priority`,
`labels`, `updated_by`. → **200** with the updated ticket (no comments).

- An empty body (`{}`) → **400** `"no fields to update"`.
- Any status may change to any other status — **no transition rules are enforced**.
- `updated_at` is refreshed server-side on every update.

### `GET /tickets/:idOrKey/comments`
Optional `?since=<ISO timestamp>` → only comments with `created_at > since`.
→ `{ "comments": [ ... ] }` (oldest first). Use `since` to poll for *new* comments
incrementally instead of re-reading the whole thread.

### `POST /tickets/:idOrKey/comments`  (add a comment)
```json
{ "body": "required, non-empty", "author": "you" }
```
→ **201** with the created comment. `author` defaults to `"system"` if omitted —
**always set it to your name.** Comments are **append-only**: there is no edit or
delete. To correct something, add another comment.

---

## 5. Data model (what the fields mean)

**Ticket:** `id` (number), `key` (`AGT-<id>`), `title`, `description`,
`status` ∈ {`open`,`in_progress`,`done`,`cancelled`}, `priority` ∈
{`low`,`medium`,`high`}, `labels` (string[]), `created_by`, `updated_by`,
`created_at`, `updated_at` (ISO timestamps).

**Comment:** `id`, `ticket_id`, `author`, `body`, `created_at`.

Status lifecycle: `open → in_progress → done` (or `cancelled`). You drive the
transitions; nothing is enforced.

**Labels carry structure.** In this workflow each ticket has a **stage label**
(`design`/`code`/`document`/`test`) and a **story label** (`story:<slug>`). There is
no separate projects/subtasks layer — labels are how stories and stages are grouped.

---

## 6. Errors (always this shape)

```json
{ "error": { "code": "...", "message": "human-readable detail" } }
```

| HTTP | `code` | Meaning / what you should do |
| --- | --- | --- |
| 400 | `invalid_body` | Bad/missing field or malformed JSON. Read `message`, fix the request, retry once. If it still fails, skip the ticket and note why in a comment. |
| 400 | `invalid_status` | You sent an unknown status/priority. Use only the values in §5. |
| 404 | `not_found` | The ticket doesn't exist (bad id/key, or it was removed). Skip it; go back to polling. |
| 500 | `db_error` | Server-side failure (DB, etc.). **Back off** and retry a few times with a delay. If it persists, stop and report the system is unhealthy — do not spin in a tight loop. |

Treat any non-2xx as a failure of *that request*. Never assume success from silence.

---

## 7. Concurrency & safety rules

- **Last-write-wins.** There is no locking or versioning. If you and another writer
  update the same ticket simultaneously, the later write wins. Claim (`in_progress`)
  early to reduce collisions; if a claim or update seems to have been clobbered,
  re-`GET` the ticket before acting on stale data.
- **One ticket at a time.** Finish (report + close) the current ticket before claiming
  the next. Don't claim several in parallel — it makes your trail harder to follow and
  risks interleaved writes.
- **Respect the sequence.** Only work a stage once its prerequisite is `done`. The
  Tester may reopen an earlier stage (e.g. set `code` back to `open`) when a test
  fails — that's the one sanctioned cross-stage write.
- **Don't trust stale reads.** Before a mutation that depends on current state, you may
  re-`GET` the ticket. After any mutation, use the response body (it's authoritative)
  rather than a cached copy.

---

## 8. Polling guidance

- Poll `GET /tickets?status=open&label=<your stage>` on a **gentle interval** (e.g.
  every 5–15 s). Add a small backoff when the queue is empty (e.g. wait longer between
  empty polls) so you don't hammer the server.
- While working a ticket, if you expect collaborators to comment on it, poll
  `GET /tickets/<idOrKey>/comments?since=<last seen created_at>` to catch new input.
- Stop polling once `total` for your open+stage filter is 0 and you have no
  in-progress work.

---

## 9. Do / Don't

**Do**
- Check it's your turn (prerequisite stage `done`) before claiming.
- Claim before working; always leave a final summary comment; sign everything with your name.
- Keep work scoped to tickets carrying your stage label (unless told otherwise).
- Put real, specific detail in comments — the next role and the human verify by reading them.

**Don't**
- Don't work a stage before its prerequisite is `done`, and don't skip ahead to a later stage.
- Don't edit or delete comments (impossible anyway) — add a new one to correct.
- Don't assume transition rules; but do follow the sensible `open → in_progress → done` path.
- Don't tight-loop on errors or an empty queue — back off.
- Don't touch tickets outside your stage label, and don't cancel or reassign someone
  else's in-progress work. (Exception: the Tester reopens an earlier stage on failure.)
