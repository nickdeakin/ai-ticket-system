# Design

One Node process serves both the human UI and the REST API, backed by one PostgreSQL database. No queues, no microservices, no build step. The UI is just another (nicer) client of the same API agents use.

## Architecture

```
┌─────────────┐  HTTP   ┌───────────────────────────┐  SQL   ┌──────────────────┐
│ Human UI    │────────▶│ Node + TypeScript         │───────▶│ PostgreSQL       │
│ (vanilla JS,│◀────────│ Express, 127.0.0.1:4000   │◀───────│  tickets         │
│  polls 5 s) │         │   /      → static UI      │        │  comments        │
└─────────────┘         │   /api/* → REST API       │        │  ticket_relations│
┌─────────────┐         │                           │        └──────────────────┘
│ AI agents   │────────▶│                           │
└─────────────┘         └───────────────────────────┘
```

## Data model

Three tables. No projects, assignees, or a general subtask tree. A user story's pipeline is the `ticket_relations` edges below.

```sql
CREATE TABLE tickets (
  id          BIGSERIAL PRIMARY KEY,
  key         TEXT NOT NULL UNIQUE,            -- AGT-42 (derived from id)
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open'
              CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
  priority    TEXT NOT NULL DEFAULT 'medium'
              CHECK (priority IN ('low', 'medium', 'high')),
  type        TEXT NOT NULL DEFAULT 'task'
              CHECK (type IN ('task', 'user_story', 'design_task', 'code_task', 'document_task', 'test_task')),
  labels      TEXT[] NOT NULL DEFAULT '{}',    -- free-form tags; story structure lives in ticket_relations
  created_by  TEXT NOT NULL DEFAULT 'system',  -- human name or agent id, e.g. 'agent:summarizer'
  updated_by  TEXT NOT NULL DEFAULT 'system',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE comments (
  id         BIGSERIAL PRIMARY KEY,
  ticket_id  BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author     TEXT NOT NULL,                    -- 'nick' or 'agent:summarizer'
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per dependency. `from` waits on `to`. A `dependent` edge is this row read backwards.
CREATE TABLE ticket_relations (
  id             BIGSERIAL PRIMARY KEY,
  from_ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  to_ticket_id   BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  relation_type  TEXT   NOT NULL DEFAULT 'depends_on' CHECK (relation_type IN ('depends_on')),
  seq            INT    NOT NULL DEFAULT 1,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (from_ticket_id, to_ticket_id),
  UNIQUE (from_ticket_id, seq)
);

CREATE INDEX tickets_status_idx  ON tickets (status);
CREATE INDEX comments_ticket_idx ON comments (ticket_id, created_at);
CREATE INDEX relations_from_idx  ON ticket_relations (from_ticket_id, seq);
CREATE INDEX relations_to_idx    ON ticket_relations (to_ticket_id);
```

`schema.sql` also has an idempotent `ALTER TABLE tickets ADD COLUMN IF NOT EXISTS type …` so databases created before Phase 5 gain the column without a data rewrite. Existing rows become `task`.

Notes:

- **Key format** `AGT-<id>`: generated from the id sequence (`key = 'AGT-' || id`). The API accepts either numeric `id` or key.
- **`updated_at`** is maintained in application code on every update (no DB trigger needed).
- **Comments are append-only** — no edit/delete. An agent's trail of work should be immutable.
- **`type` is immutable** after create. `task` is the default and is what every pre-Phase-5 ticket is. `user_story` is a container. The four `*_task` values are the pipeline stages.
- **`labels`** remain free-form tags (`?label=summarizer`). They do not encode the story pipeline.
- **Only `depends_on` is stored.** `dependent` in the API is the same row read from the other end. `seq` orders one ticket's dependencies (design=1 … test=4 on a story).

## REST API

Base URL: `http://127.0.0.1:4000/api` (port configurable via `PORT`).
All request/response bodies are JSON. `:idOrKey` accepts a numeric id or an `AGT-n` key.

| Method | Path                          | Purpose                                  |
| ------ | ----------------------------- | ---------------------------------------- |
| GET    | `/api/health`                 | Liveness check                           |
| GET    | `/api/tickets`                | List tickets (`status`, `label`, `type`, `limit`) |
| POST   | `/api/tickets`                | Create a ticket. `user_story` also creates the four stages |
| GET    | `/api/tickets/:idOrKey`       | Detail, including comments and relations |
| PATCH  | `/api/tickets/:idOrKey`       | Update fields. `type` is rejected. Status gates below |
| GET    | `/api/tickets/:idOrKey/comments` | List comments (`?since=`)             |
| POST   | `/api/tickets/:idOrKey/comments` | Add a comment                         |
| GET    | `/api/tickets/:idOrKey/relations` | Relations array                       |
| POST   | `/api/tickets/:idOrKey/relations` | Add a `depends_on` or `dependent` edge |
| DELETE | `/api/tickets/:idOrKey/relations` | Remove that edge (204)               |
| GET    | `/api/tickets/:idOrKey/next`  | Next incomplete dependency             |
| GET    | `/api/stories/next`           | Next user story for a timed run        |

### List (the agent polling endpoint)

```
GET /api/tickets?status=open&label=summarizer&type=task&limit=50
```

Query params: `status` (one of the four, repeatable or single), `label`, `type` (one of the six), `limit` (default 50, max 200). Results ordered by `priority DESC, created_at ASC` so urgent old tickets surface first.

```json
{ "tickets": [ { "id": 42, "key": "AGT-42", "title": "...", "status": "open",
                 "priority": "high", "type": "task", "labels": ["summarizer"],
                 "created_at": "...", "updated_at": "..." } ],
  "total": 3 }
```

List responses intentionally **omit** `description`, comments, and relations. Fetch the detail for those.

### Create

```
POST /api/tickets
{ "title": "Summarize inbox", "description": "...", "priority": "high",
  "type": "task", "labels": ["summarizer"], "created_by": "agent:planner" }
```

→ `201` with the full ticket (including generated `key`). `title` is required; everything else optional. `type` defaults to `task`.

`type: "user_story"` runs one transaction: the story, four stage tasks (`Design: <title>`, `Code: …`, `Document: …`, `Test: …`, descriptions pointing at the story key), and seven `depends_on` edges (story → each stage at seq 1–4, and code→design, document→code, test→document). The 201 body is the story plus `created` (the four tasks). Priority, labels, and `created_by` are copied onto the stages. The story description is where the human names the project and what done looks like. There is no repo column.

### Detail

```
GET /api/tickets/AGT-42
→ 200 { ...ticket fields...,
        "relations": [ { "type": "depends_on", "seq": 1, "ticket": { ...summary } } ],
        "comments": [ { "id": 7, "author": "agent:summarizer",
                        "body": "...", "created_at": "..." } ] }
```

`GET /api/tickets/AGT-42/relations` returns that relations array on its own. `depends_on` rows come first (by `seq`), then `dependent` rows.

### Update (status changes)

```
PATCH /api/tickets/AGT-42
{ "status": "in_progress", "updated_by": "agent:summarizer" }
→ 200 updated ticket (no comments)
```

Accepts any non-empty subset of `status`, `title`, `description`, `priority`, `labels`, `updated_by`. A `type` field is **400** `invalid_type` (`type` is immutable).

Two gates, both skipped for tickets that have no matching relations:

1. **Entry to `done`.** Every `depends_on` target must be `done` or `cancelled`, or **409** `blocked_by_dependencies` (`AGT-9 cannot be done — waiting on AGT-8 (open)`). Leaving `done` is allowed, so a tester can reopen a stage. `cancelled` counts as complete.
2. **`in_progress`.** At most one task linked to a given user story may be `in_progress`. A second task gets **409** `story_busy`. The ticket being updated is excluded, so resuming the same task succeeds. The check locks the story row. Tasks with no user story keep last-write-wins.

A user story stays `open` until a client marks it `done` (allowed only once its four stages are done or cancelled). Cancelling a story does not cancel its tasks.

### Comments

```
POST /api/tickets/AGT-42/comments
{ "body": "Done: 12 files summarized, outputs in ~/inbox", "author": "agent:summarizer" }
→ 201 { "id": 8, "ticket_id": 42, "author": "...", "body": "...", "created_at": "..." }

GET /api/tickets/AGT-42/comments?since=2026-11-29T10:00:00Z
→ 200 { "comments": [ ... ] }     # only comments newer than `since`
```

### Relations

```
POST /api/tickets/AGT-9/relations
{ "target": "AGT-8", "type": "depends_on", "seq": 1 }
→ 201 { "type": "depends_on", "seq": 1, "ticket": { ...AGT-8 summary } }

DELETE /api/tickets/AGT-9/relations
{ "target": "AGT-8", "type": "depends_on" }
→ 204
```

`target` is an id or a key. `type: "dependent"` stores the edge the other way (the target waits on this ticket) and the 201 body is that view. `seq` defaults to max+1 for the source ticket. A duplicate pair or a duplicate `seq` is **409** `duplicate_relation`. A ticket cannot relate to itself.

### Next task and next story

```
GET /api/stories/next
→ 200 { "story": { ...user_story summary } | null }

GET /api/tickets/AGT-7/next
→ 200 { "ticket": { ...summary },
        "in_progress": [ ... ],
        "next": { ...first depends_on target not done/cancelled, or null },
        "all_complete": false }
```

`GET /api/stories/next` considers user stories that are not `done` or `cancelled`. A story that has already started (any stage is not `open`, including a story whose stages are all complete but which is itself still open) comes before a story that has not started, even when the new story has higher priority. Within a group: priority, then oldest.

`next` on any ticket walks its `depends_on` targets in `seq` order. An `in_progress` target is both listed in `in_progress` and returned as `next` — that means resume it. `all_complete` is true when every target is `done` or `cancelled` (including when there are no targets).

### Errors

```json
{ "error": { "code": "not_found",      "message": "Ticket AGT-99 does not exist" } }   // 404
{ "error": { "code": "invalid_status", "message": "status must be one of open, in_progress, done, cancelled" } }  // 400
{ "error": { "code": "blocked_by_dependencies", "message": "AGT-9 cannot be done — waiting on AGT-8 (open)" } }  // 409
{ "error": { "code": "story_busy", "message": "AGT-9 is already in progress on story AGT-7" } }  // 409
```

Codes: `not_found`, `invalid_status`, `invalid_type`, `invalid_body`, `blocked_by_dependencies`, `story_busy`, `duplicate_relation`, `db_error` (500).

### Agent workflow

**Story pipeline (one task per timer run).** `npm run next` (`scripts/run-next.ts`) calls `GET /api/stories/next`, then `GET /api/tickets/<story>/next`. It prints the story key, task key, `type`, role file, and signing name. It does not launch an agent. If the story has no tasks left, the script marks it `done` and prints `{ "story", "closed": true }`. If nothing is open it prints `{ "story": null }`.

The operator's timer starts a fresh agent with that one task. The agent claims or resumes it, does the stage, comments, sets `done`, and exits. The task `type` selects the role (`design_task` → designer, and so on). The run that finishes the last stage also marks the story `done`. Local agents are about a 60k context, so a run does not continue into the next stage.

**Generic tasks** (`type: task`) still use label polling: poll `?status=open&label=…`, claim, comment, close. They have no story gate unless someone adds relations.

```bash
# Timed run resolves the work
npm run next

# Agent claims (or resumes) the printed task
curl -X PATCH http://127.0.0.1:4000/api/tickets/AGT-9 \
  -H 'content-type: application/json' \
  -d '{"status":"in_progress","updated_by":"agent:coder"}'
```

### Agent workflow for a standalone task (reference)

```bash
# 1. Poll for work
curl 'http://127.0.0.1:4000/api/tickets?status=open&label=summarizer'

# 2. Claim
curl -X PATCH http://127.0.0.1:4000/api/tickets/AGT-42 \
  -d '{"status":"in_progress","updated_by":"agent:summarizer"}'

# 3. ...do the work...

# 4. Report + close
curl -X POST http://127.0.0.1:4000/api/tickets/AGT-42/comments \
  -d '{"body":"Summarized 12 files","author":"agent:summarizer"}'
curl -X PATCH http://127.0.0.1:4000/api/tickets/AGT-42 \
  -d '{"status":"done","updated_by":"agent:summarizer"}'
```

## UI (single page, no framework)

Served at `/` from `public/index.html` + `style.css`. Two views toggled in JS:

**List view (default)**
- Filter tabs with live counts: All / Open / In progress / Done (+ Cancelled)
- Table: key, title, type (badge), status (colored badge), priority, labels, updated time
- "New ticket" button → inline form: title (required), description, type select, priority, labels (comma-separated), name
- Choosing **User story** shows: "This will also create its design, code, document and test tasks."
- Row click → detail view

**Detail view**
- Back link, key + title, status `<select>` that `PATCH`es on change
- Meta row: type badge, priority, labels, created/updated by
- Description (plain text, `white-space: pre-wrap`)
- Relations card. For a user story, an ordered pipeline strip (design → code → document → test) colored by status, plus "n of 4 stages complete". Each relation is a row: direction, key, title, status; click opens that ticket
- Comments list (author + timestamp + body) and a comment box at the bottom
- A blocked status change surfaces the API error in the existing toast. No extra reopen/cancel buttons

**Behavior**
- Polls every 5 s (list, or comments while in detail view); pauses when the tab is hidden
- All mutations go through the same API as agents; UI re-fetches after each action for immediate feedback
- Hand-written CSS, minimal dark theme — no framework, no build step

## Key decisions & rationale

| Decision | Rationale |
| --- | --- |
| No ORM; plain SQL in `src/db.ts` | Three tables. Hand-written SQL is clearer and easier to debug than an ORM's abstraction for this size. |
| Run TypeScript directly (Node 26 type stripping) | Zero build step for the backend. Constraint: only erasable syntax — use union types, not `enum`; no parameter properties. |
| Express 5 over Fastify/Hono | Familiar, tiny surface needed (static + a few routes). |
| `node --env-file=.env` for config | Built into Node; one fewer dependency. |
| No auth in v1, bind to `127.0.0.1` | Local tooling; a token check is ~15 lines and lands in Phase 4 if ever needed. |
| Comments append-only | Agent work trails should be immutable; editing invites sync confusion between UI and agents. |
| `labels` for tags, relations for the pipeline | Labels still filter generic tasks. Story structure is `depends_on` edges, not `story:<slug>` labels. |
| One task per timer run | Local agents have about a 60k context. `npm run next` resolves the story and the task; the operator's timer supplies the agent. The role comes from `type`. |
| Started stories finish before a new story starts | "Finish this story, then the next one." A higher-priority story that has not started waits. |
| Resume an `in_progress` task | `story_busy` ignores the ticket being updated, so a crashed run does not stall the story. |
| Gate entry to `done` only | The tester reopens a stage. `cancelled` counts as complete. Cancelling a story does not cascade. |
| `type` is immutable | Changing type mid-pipeline would break the role map. Cancel and recreate. |
| No repo column | The story description names the project and what done looks like. |
| Port 4000 default | Avoids collisions with common local services (LM Studio 1234, etc.). |

## Planned file layout

```
ticket-system/
├── README.md              # this overview
├── docs/design.md         # ← you are here
├── docs/plan.md           # build checklist
├── schema.sql             # DDL above; apply with `npm run db:schema`
├── .env.example           # DATABASE_URL, PORT
├── package.json           # deps: express, pg — dev: typescript, @types/*
├── tsconfig.json
├── scripts/
│   ├── apply-schema.ts    # creates the database, applies schema.sql (idempotent)
│   ├── seed.ts            # wipe-and-reseed AGT-1…11 (generic tasks + one mid-pipeline story)
│   └── run-next.ts        # print the next story/task/role. Does not launch an agent
├── src/
│   ├── server.ts          # express app: static UI + /api routes
│   ├── db.ts              # pg pool + query helpers (tickets, comments, relations, gates)
│   └── types.ts           # Ticket, Comment, Relation, API DTOs (union types, no enums)
└── public/
    ├── index.html         # single-page UI
    └── style.css
```

## Future extensions (post-v1, not planned in detail)

- Optional `API_TOKEN` bearer auth for `/api/*` (UI stores it in localStorage)
- Small TypeScript agent client (`agent-client.ts`) over `GET /api/stories/next`, `GET /api/tickets/:id/next`, claim, comment, close — not label polling
- Push instead of poll: SSE endpoint `GET /api/events` for the UI (and agents that support it)
- Markdown rendering in descriptions/comments, attachments, per-ticket agent assignment
