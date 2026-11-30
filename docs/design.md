# Design

One Node process serves both the human UI and the REST API, backed by one PostgreSQL database. No queues, no microservices, no build step. The UI is just another (nicer) client of the same API agents use.

## Architecture

```
┌─────────────┐  HTTP   ┌───────────────────────────┐  SQL   ┌─────────────┐
│ Human UI    │────────▶│ Node + TypeScript         │───────▶│ PostgreSQL  │
│ (vanilla JS,│◀────────│ Express app               │◀───────│  tickets    │
│  polls 5 s) │         │   /        → static UI    │        │  comments   │
└─────────────┘         │   /api/*   → REST API    │        └─────────────┘
┌─────────────┐  HTTP   │ (127.0.0.1:4000)         │
│ AI agents   │────────▶│                           │
└─────────────┘         └───────────────────────────┘
```

## Data model

Two tables. Deliberately flat — no projects, assignees, or links in v1.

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
  labels      TEXT[] NOT NULL DEFAULT '{}',    -- e.g. {'summarizer'} — lets agents filter by work type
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

CREATE INDEX tickets_status_idx  ON tickets (status);
CREATE INDEX comments_ticket_idx ON comments (ticket_id, created_at);
```

Notes:

- **Key format** `AGT-<id>`: generated after insert (`key = 'AGT-' || id`). Human-friendly in URLs and chat; the API accepts either numeric `id` or key.
- **`updated_at`** is maintained in application code on every update (no DB trigger needed).
- **Comments are append-only** in v1 — no edit/delete. An agent's trail of work should be immutable.
- **`labels`** is the one extension beyond bare Jira-minimal: it lets different agents claim only their own work (`?label=summarizer`) without adding a projects table.

## REST API

Base URL: `http://127.0.0.1:4000/api` (port configurable via `PORT`).
All request/response bodies are JSON. `:idOrKey` accepts a numeric id or an `AGT-n` key.

| Method | Path                          | Purpose                                  |
| ------ | ----------------------------- | ---------------------------------------- |
| GET    | `/api/health`                 | Liveness check                           |
| GET    | `/api/tickets`                | List tickets (agent polling)             |
| POST   | `/api/tickets`                | Create ticket                            |
| GET    | `/api/tickets/:idOrKey`       | Ticket detail **including comments**     |
| PATCH  | `/api/tickets/:idOrKey`       | Update status / title / description      |
| GET    | `/api/tickets/:idOrKey/comments` | List comments (supports `?since=`)    |
| POST   | `/api/tickets/:idOrKey/comments` | Add comment                           |

### List (the agent polling endpoint)

```
GET /api/tickets?status=open&label=summarizer&limit=50
```

Query params: `status` (one of the four, repeatable or single), `label`, `limit` (default 50, max 200). Results ordered by `priority DESC, created_at ASC` so urgent old tickets surface first.

```json
{ "tickets": [ { "id": 42, "key": "AGT-42", "title": "...", "status": "open",
                 "priority": "high", "labels": ["summarizer"],
                 "created_at": "...", "updated_at": "..." } ],
  "total": 3 }
```

List responses intentionally **omit** `description` and comments to keep polling cheap; fetch the detail for those.

### Create

```
POST /api/tickets
{ "title": "Summarize inbox", "description": "...", "priority": "high",
  "labels": ["summarizer"], "created_by": "agent:planner" }
```

→ `201` with the full ticket (including generated `key`). `title` is required; everything else optional.

### Detail

```
GET /api/tickets/AGT-42
→ 200 { ...ticket fields..., "comments": [ { "id": 7, "author": "agent:summarizer",
                                             "body": "...", "created_at": "..." } ] }
```

### Update (status changes)

```
PATCH /api/tickets/AGT-42
{ "status": "in_progress", "updated_by": "agent:summarizer" }
→ 200 updated ticket (no comments)
```

Accepts any subset of `status`, `title`, `description`, `priority`, `labels`. Any status → any status is allowed in v1.

### Comments

```
POST /api/tickets/AGT-42/comments
{ "body": "Done: 12 files summarized, outputs in ~/inbox", "author": "agent:summarizer" }
→ 201 { "id": 8, "ticket_id": 42, "author": "...", "body": "...", "created_at": "..." }

GET /api/tickets/AGT-42/comments?since=2026-11-29T10:00:00Z
→ 200 { "comments": [ ... ] }     # only comments newer than `since`
```

### Errors

Consistent shape, proper status codes:

```json
{ "error": { "code": "not_found",      "message": "Ticket AGT-99 does not exist" } }   // 404
{ "error": { "code": "invalid_status", "message": "status must be one of open, in_progress, done, cancelled" } }  // 400
```

Codes: `not_found`, `invalid_status`, `invalid_body`, `db_error` (500).

### Agent workflow (reference)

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
- Table: key, title, status (colored badge), priority, labels, updated time
- "New ticket" button → inline form: title (required), description, priority select, labels (comma-separated)
- Row click → detail view

**Detail view**
- Back link, key + title, status `<select>` that `PATCH`es on change
- Description (plain text, `white-space: pre-wrap`)
- Comments list (author + timestamp + body) and a comment box at the bottom

**Behavior**
- Polls every 5 s (list, or comments while in detail view); pauses when the tab is hidden
- All mutations go through the same API as agents; UI re-fetches after each action for immediate feedback
- Hand-written CSS, minimal dark theme — no framework, no build step

## Key decisions & rationale

| Decision | Rationale |
| --- | --- |
| No ORM; plain SQL in `src/db.ts` | Two tables. Hand-written SQL is clearer and easier to debug than an ORM's abstraction for this size. |
| Run TypeScript directly (Node 26 type stripping) | Zero build step for the backend. Constraint: only erasable syntax — use union types, not `enum`; no parameter properties. |
| Express 5 over Fastify/Hono | Familiar, tiny surface needed (static + a few routes). |
| `node --env-file=.env` for config | Built into Node; one fewer dependency. |
| No auth in v1, bind to `127.0.0.1` | Local tooling; a token check is ~15 lines and lands in Phase 4 if ever needed. |
| Comments append-only | Agent work trails should be immutable; editing invites sync confusion between UI and agents. |
| `labels` instead of projects | One array column gives agents a work-type filter without a second relational layer. |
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
│   └── apply-schema.ts    # creates the database, applies schema.sql (idempotent)
├── src/
│   ├── server.ts          # express app: static UI + /api routes
│   ├── db.ts              # pg pool + query helpers (tickets, comments)
│   └── types.ts           # Ticket, Comment, API DTOs (union types, no enums)
└── public/
    ├── index.html         # single-page UI
    └── style.css
```

## Future extensions (post-v1, not planned in detail)

- Optional `API_TOKEN` bearer auth for `/api/*` (UI stores it in localStorage)
- Small TypeScript agent client library (`agent-client.ts`) wrapping poll/claim/comment/close
- Push instead of poll: SSE endpoint `GET /api/events` for the UI (and agents that support it)
- Markdown rendering in descriptions/comments, attachments, per-ticket agent assignment
