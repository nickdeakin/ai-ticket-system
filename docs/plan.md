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

- [ ] `public/index.html` + `style.css`: list view (filter tabs with counts, table, new-ticket form)
- [ ] Detail view: status select (PATCH on change), description, comments + comment box
- [ ] 5 s polling with hidden-tab pause; re-fetch after local mutations
- [ ] Express serves `public/` at `/`

**Done when:** a human creates a ticket in the browser and watches it change to `done` (via curl/agent) without refreshing.

## Phase 3 — Polish & docs

- [ ] Seed script (`npm run seed`) with a few sample tickets/comments for demo
- [ ] README quickstart verified from scratch (Docker Postgres path included)
- [ ] Edge cases: empty file/empty title, missing DB (clear startup error), concurrent updates
- [x] `.gitignore` (`node_modules`, `.env`)

**Done when:** a fresh clone + `docker run postgres` + two commands gets to a working demo.

## Phase 4 — Agent ergonomics (optional, after v1 is in use)

- [ ] Optional `API_TOKEN` bearer auth on `/api/*` (UI prompts once, stores in localStorage)
- [ ] `agent-client.ts`: tiny typed client — `pollOpen(label?)`, `claim(id)`, `comment(id, body)`, `close(id, summary)`
- [ ] SSE `/api/events` endpoint so the UI (and capable agents) get push updates instead of polling

## Parking lot (explicitly out for now)

- User accounts / roles, multi-project boards, subtasks, attachments
- Webhooks to external systems, email/notification integration
- Anything requiring a JS build step
