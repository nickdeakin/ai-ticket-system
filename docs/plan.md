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

## Phase 6 — Features group user stories

Specified 2026-12-05. Implemented in the working tree 2026-12-05. Not committed. The last commit is still `7a5e6d2`. Spec: [design.md](design.md).

- [x] `docs/design.md`, this file, and `handover.md` specify the feature model
- [x] `schema.sql`: `feature` in the named `tickets_type_check` (CREATE and ADD COLUMN), plus the idempotent `DO` block that drops the old type check. `assertDatabaseReady` requires the check text to contain `feature`
- [x] `src/types.ts`: `feature` on `TICKET_TYPES` (not on `STAGE_TYPES`); `feature_key`, `feature_seq`, `story_key`; create-time `feature` and `depends_on`; `StoryNextResult.feature` and `close_feature`; `NextResult.blocked_by`; error codes `invalid_relation` and `dependency_cycle`
- [x] `src/db.ts` and `src/server.ts`: shared summary SELECT; `toSummary` copies the three derived keys; create and PATCH re-read after the edges exist; feature create; story create with membership and predecessors; attach, move, and detach (guard after canonicalization); story-predecessor and stage-seq rules; cycle walk (`cycles` vs `truncated`); ascending lock order; `story_busy` counts only stage siblings at seq 1–4; `nextWork` filter and `blocked_by`; `nextStory` ranks; feature detail `stories`. Ticket POST copies `feature` and `depends_on`. Relation POST copies boolean `move`
- [x] `scripts/run-next.ts`: `feature`, `feature_title`, `blocked`, `feature_closed`. Close a feature on `close_feature`, and after the last story when that feature's `/next` says `all_complete`. An ungrouped story close does not call feature `/next`. Exit 1 when `next.type` is not a stage. Does not launch an agent
- [x] UI: grouped list, feature and story chips, `#f-feature`, `#d-stories` and add-story form, feature link, story-dependency form, Remove on a predecessor and on the feature row. No new hash route. No `innerHTML`
- [x] `scripts/seed.ts`: wipe-and-reseed AGT-1…22 (administration feature, page story with code in progress, user-table story depending on the page, ungrouped high-priority Login page)
- [x] `README.md`, `Example usage/README.md`, `Example usage/AGENTS.md`. Do not edit `Example usage/roles/*.md`

**Done when:** met — see handover.md "Done when (Phase 6)". `npm run db:schema` accepts `type: feature` and succeeds twice. Creating a feature returns 201 with no `created` array. Creating a story with `feature` and `depends_on` returns the story, four stages, the membership edge, and a predecessor at seq ≥ 5. The reverse predecessor is 409 `dependency_cycle`. A cross-feature predecessor is 400 `invalid_relation`. `GET /api/tickets/{second story}/next` returns the design stage, not the predecessor story. Marking that story or its feature `done` while the predecessor or a member is open is 409 `blocked_by_dependencies`. On the seed, `GET /api/stories/next` returns the administration page story inside the feature, not the user-table story and not the ungrouped Login page. `npm run next` prints the coder resume for AGT-10, closes an ungrouped story without calling feature `/next`, and closes a feature when every member story is done or cancelled (including in the same firing as the last story). The list shows the feature, its stories, Ungrouped, and Tasks. Two concurrent membership inserts of one story into two features produce one 201 and one 409. A stage on one story of the feature does not `story_busy` a stage on the other.

## Phase 7 — Products and a queue pin

Specified and implemented in the working tree 2026-12-05. Not committed. The last commit is still `7a5e6d2`.

- [x] `schema.sql`: `products`, `tickets.product_id` (feature only), singleton `queue_pin`. `assertDatabaseReady` requires them
- [x] Product CRUD and feature `product` on create and PATCH. Stories, stages, and tasks reject `product`
- [x] `GET`/`PUT /api/queue`. An eligible pin wins `stories/next` (`pinned: true`). A skipped pin falls through to the Phase 6 rank
- [x] `scripts/run-next.ts` copies `pinned: true`. It still does not launch an agent
- [x] List filters: product, type (All, Feature, User story, Tasks), and Active as the default status
- [x] New product form. Feature product select. Make next / Clear next on features and user stories
- [x] Seed: Admin console on AGT-7, empty Sample game, no pin. `npm run next` still resumes AGT-10

**Done when:** met — see handover.md "Verified 2026-12-05 (Phase 7)". A feature belongs to at most one product. The list opens on open and in-progress tickets. Filtering by product hides ungrouped stories and tasks. A pin on a user story or feature is the next unit, ahead of other started work, and a blocked pin is skipped. The demo seed still resumes AGT-10 with no pin.

## Phase 4 — Agent ergonomics (optional, deferred behind Phase 7)

- [ ] Optional `API_TOKEN` bearer auth on `/api/*` (UI prompts once, stores in localStorage)
- [ ] `agent-client.ts`: tiny typed client against `stories/next`, ticket `/next`, claim, comment, and close — the Phase 7 JSON (`feature`, `close_feature`, `blocked_by`, `pinned`). Not label polling
- [ ] SSE `/api/events` endpoint so the UI (and capable agents) get push updates instead of polling

## Parking lot (explicitly out for now)

- User accounts / roles, per-product agent queues, permissions, attachments
- A general subtask tree beyond feature → user story → the four stages (nested features, a story under a story, stages that contain tickets)
- Webhooks to external systems, email/notification integration
- Anything requiring a JS build step
