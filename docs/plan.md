# Build plan

Phases are ordered so the **API is usable by agents as early as possible** (Phase 1), with the human UI layered on top. Each phase has a concrete "done when" so progress is unambiguous.

## Phase 0 — Scaffold & database

- [x] `package.json` (deps: `express`, `pg`; dev: `typescript`, `@types/express`, `@types/node`, `@types/pg`)
- [x] `tsconfig.json` (strict, NodeNext)
- [x] `.env.example` (`DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/tickets`, `PORT=4000`)
- [x] `schema.sql` from the design doc + apply script (`npm run db:schema`, no psql needed)
- [x] `src/db.ts`: pg pool, connection check
- [x] `GET /api/health` returns `{ ok: true }` and a DB round-trip result

**Done when:** `npm run dev` starts against local Postgres and `/api/health` reports the DB is reachable.

## Phase 1 — REST API (agents unblocked)

- [x] `src/types.ts`: `Ticket`, `Comment`, status/priority union types, API DTOs
- [x] Tickets: create (with `AGT-n` key generation), list (`status`, `label`, `limit` filters, priority/age ordering)
- [x] Tickets: detail (with comments), update (`status`, `title`, `description`, `priority`, `labels`; maintains `updated_at`/`updated_by`)
- [x] Comments: list (with `?since=`), create; append-only
- [x] Consistent error shape `{ error: { code, message } }` with 400/404/500
- [x] Accept numeric id **or** `AGT-n` key in all `:idOrKey` routes

**Done when:** the full agent workflow from the design doc works end-to-end with `curl` (poll → claim → comment → done).

## Phase 2 — Human UI

- [x] `public/index.html` + `style.css`: list view (filter tabs with counts, table, new-ticket form)
- [x] Detail view: status select (PATCH on change), description, comments + comment box
- [x] 5 s polling with hidden-tab pause; re-fetch after local mutations
- [x] Express serves `public/` at `/`

**Done when:** a human creates a ticket in the browser and watches it change to `done` (via curl/agent) without refreshing.

## Phase 3 — Polish & docs

- [x] Seed script (`npm run seed`) with a few sample tickets/comments for demo
- [x] README quickstart verified from scratch (Docker Postgres path included)
- [x] Edge cases: empty file/empty title, missing DB (clear startup error), concurrent updates
- [x] `.gitignore` (`node_modules`, `.env`)

**Done when:** a fresh clone + `docker run postgres` + two commands gets to a working demo.

## Phase 5 — Ticket types & relations (story pipeline)

Implemented. Spec: [design.md](design.md). The brief and the corrections live in [handover.md](../handover.md).

- [x] `schema.sql`: `type` column (CREATE + idempotent ALTER), `ticket_relations` + indexes
- [x] `src/types.ts`: `TicketType`, `Relation`, create/next response shapes
- [x] `src/db.ts`: story transaction, relations CRUD, `stories/next`, `/next`, both gates (`story_busy` excludes the ticket being updated)
- [x] `src/server.ts`: `?type=`, relations, `GET /api/stories/next`, `GET /api/tickets/:idOrKey/next`, new error codes
- [x] `scripts/run-next.ts`: prints story, task, type, role file, and signing name. Does not launch an agent
- [x] UI: type select/column/badge, relations card, pipeline strip
- [x] `scripts/seed.ts`: AGT-1…6 stay generic tasks; AGT-7…11 is the mid-pipeline resume story
- [x] `docs/design.md` ported
- [x] Example usage rewritten for one task per run; role files no longer poll labels
- [x] README API glance includes `GET /api/stories/next`

**Done when:** met — see handover.md "Done when (Phase 5)". A user story auto-creates design → code → document → test. A timer run calls `GET /api/stories/next`, then `GET /api/tickets/<story>/next`, and the task `type` is the role. An `in_progress` task is resumed. The run that finishes the last task marks the story `done`.

## Phase 4 — Agent ergonomics (optional, deferred behind Phase 5)

- [ ] Optional `API_TOKEN` bearer auth on `/api/*` (UI prompts once, stores in localStorage)
- [ ] `agent-client.ts`: tiny typed client against the Phase 5 endpoints (`stories/next`, ticket `/next`, claim, comment, close) — not label polling
- [ ] SSE `/api/events` endpoint so the UI (and capable agents) get push updates instead of polling

## Parking lot (explicitly out for now)

- User accounts / roles, multi-project boards, a general subtask tree beyond the Phase 5 story pipeline, attachments
- Webhooks to external systems, email/notification integration
- Anything requiring a JS build step
