# Handover — Ticket System

For the next development context. Written 2026-12-02, right after **Phase 3 (Polish & docs) was completed and committed** (`Phase 3`). **Updated 2026-12-03 with the Phase 5 design** (ticket types & relations — the story pipeline; see below). Since then, commit `d8e914d Agent roles` added the agent-facing docs in `Example usage/` (label-based workflow — Phase 5 supersedes parts of it).

## Where we are

| Phase | Scope | Status | Commit |
|---|---|---|---|
| 0 | Scaffold, schema.sql + apply script, `/api/health` | ✅ done | `55b3597 phase 0` |
| 1 | REST API (tickets, comments, keys, error shape) | ✅ done | `c520e43 Phase 1` |
| 2 | Human UI (list + detail, polling) | ✅ done | `4eb1b1f Phase 2` |
| **3** | **Polish & docs (seed, README quickstart, edge cases)** | ✅ done | `Phase 3` |
| **4** | Agent ergonomics (optional, after v1 in use) | ⬜ not started — deferred behind Phase 5 | — |
| **5** | **Ticket types & relations (story pipeline) — NEXT UP** | 📐 designed 2026-12-03, not implemented (design below) | — |

Source of truth for remaining work: [docs/plan.md](docs/plan.md) (checkboxes). Spec: [docs/design.md](docs/design.md). **Phase 5's design lives in this file** (below) until it is ported into docs/design.md during implementation.

**Phase 3 delivered:**
- `scripts/seed.ts` + `npm run seed`: **wipe-and-reseed** (documented choice) — deletes all tickets/comments, inserts a fixed demo set with stable keys `AGT-1…6` (2 open, 1 in_progress, 2 done, 1 cancelled; 4 comments), resets both sequences. Idempotent: run twice → same demo.
- `npm run setup` = `db:schema && seed`, so the README quickstart is literally **two commands** after starting Postgres.
- Startup gate (`assertDatabaseReady()` in `src/db.ts`, called from `server.ts` before binding the port): exits 1 with a clear, password-masked error if the DB is unreachable **or** tables are missing.
- Edge cases verified: whitespace/missing/non-string title → 400 with distinct messages; 20 concurrent PATCHes on one ticket → all 200, single consistent winner (last-write-wins, no 500s); malformed JSON / unknown route unchanged.
- README: Requirements boxes checked, real Quickstart (verified from scratch), Scripts table, "API at a glance" curl examples.

**Phase 3 "done when" — verified:** fresh clone + empty Postgres + two commands → working demo. Note: **Docker is not installed on this machine**, so verification used a fresh local cluster (PostgreSQL 19, `/Library/PostgreSQL/19/bin`, `initdb` + `pg_ctl` on port 5433) — functionally equivalent to `docker run postgres`. The README still documents the Docker path.

## Phase 5 — Design: ticket types & relations (the story pipeline)

**Status:** designed 2026-12-03, **not implemented**. This section is the implementation brief — no code has been written for it yet; everything below is spec (DDL and API shapes are the contract).

### The idea in one paragraph

Tickets get a `type` and can be **related** to other tickets (`depends_on` / `dependent`). A **user story** is a container ticket: creating one auto-creates its four stage tasks — design → code → document → test — wired into a dependency chain. Agents are created **with a user story reference** (its key); each finds the first stage not yet complete, works it (`in_progress` → `done`, where “complete” = `done` in the ticket system’s vocabulary), and stops. Only one stage runs at a time per story; when all four stages are complete, the story itself can be marked `done`.

### 1. Data model (changes to schema.sql)

**`tickets.type` — new column.** Six values; `task` is the default so every existing ticket keeps working:

| Value | Meaning |
| --- | --- |
| `task` (default) | Generic work item — what all current tickets are. The old label-based workflow applies to these. |
| `user_story` | Container for a pipeline; never worked on directly (open → done/cancelled by convention). |
| `design_task` / `code_task` / `document_task` / `test_task` | The four stages, in that fixed order. |

**`ticket_relations` — new table.** One row per directed edge:

```sql
CREATE TABLE IF NOT EXISTS ticket_relations (
  id             BIGSERIAL PRIMARY KEY,
  from_ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, -- the dependent ticket
  to_ticket_id   BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, -- the prerequisite
  relation_type  TEXT   NOT NULL DEFAULT 'depends_on' CHECK (relation_type IN ('depends_on')),
  seq            INT    NOT NULL DEFAULT 1, -- order among a ticket's depends_on targets
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (from_ticket_id, to_ticket_id), -- one edge per pair
  UNIQUE (from_ticket_id, seq)           -- total order → "first incomplete" is well-defined
);
CREATE INDEX IF NOT EXISTS relations_from_idx ON ticket_relations (from_ticket_id, seq);
CREATE INDEX IF NOT EXISTS relations_to_idx   ON ticket_relations (to_ticket_id);
```

- **Canonical direction:** only `depends_on` edges are stored (`from` = the ticket that waits, `to` = what it waits on). The API exposes **both** relation types: a `dependent` edge is the same row viewed from the other side — the server reverses it on read and canonicalizes on write. One row per fact; no double storage, no sync bugs.
- **`seq`** makes “the first depends_on task that is not complete” deterministic (design=1, code=2, document=3, test=4 on a story). Without it, “first” among four open tasks would be ambiguous.
- **Migration (existing DBs):** schema.sql gains the `type` column in the CREATE TABLE (fresh DBs) **and** an idempotent `ALTER TABLE tickets ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'task' CHECK (type IN ('task','user_story','design_task','code_task','document_task','test_task'));` (existing DBs), plus the relations DDL above. All idempotent; `apply-schema.ts` is unchanged (it just runs schema.sql). Existing rows become `task`; no data migration beyond that.
- **Startup gate:** `assertDatabaseReady()` should also check for the `ticket_relations` table (it already checks `tickets`/`comments`).
- **Types (`src/types.ts`):** add a `TicketType` union + `type` on `TicketSummary`/`Ticket`; new `Relation { type: 'depends_on' | 'dependent', seq: number | null, ticket: TicketSummary }`.

### 2. Creating a user story auto-creates the pipeline

`POST /api/tickets` with `"type": "user_story"` runs **one transaction**:

1. Insert the story ticket (`status: open`, `type: user_story`).
2. Insert four task tickets in pipeline order, all starting `open` — titles `Design: <story title>`, `Code: …`, `Document: …`, `Test: …`; descriptions are boilerplate pointing at the story key and stage position; `created_by`/`updated_by`, plus `priority` and `labels`, inherited from the request.
3. Insert **seven** relation edges:
   - story → each of the four tasks (`depends_on`, `seq` 1–4) — *the user story depends on all four*;
   - code → design, document → code, test → document (`depends_on`, `seq` 1) — *the stage chain*.
4. Respond **201** with the story ticket **plus** an additive `created: [ …the four task tickets… ]` array (non-story creates return exactly what they do today).

Keys are `AGT-<id>` as usual (a story created next gets AGT-7, its tasks AGT-8…11).

### 3. API changes

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/tickets` | + `?type=` filter (single value). List items gain `type`; still omit description/comments/relations. Ordering unchanged. |
| POST | `/api/tickets` | + optional `type` (default `task`). `user_story` triggers §2. **`type` is not updatable** via PATCH (immutable — see decisions). |
| GET | `/api/tickets/:idOrKey` | Detail gains `relations: [ { type, seq, ticket } ]` — both directions, each with the related ticket’s summary. |
| GET | `/api/tickets/:idOrKey/relations` | The same `relations` array on its own. |
| POST | `/api/tickets/:idOrKey/relations` | `{ target: "AGT-9" \| 9, type: "depends_on"\|"dependent", seq? }` → 201 the created relation (canonicalized; `seq` defaults to max+1 for that source). |
| DELETE | `/api/tickets/:idOrKey/relations` | `{ target, type }` → 204. |
| GET | `/api/tickets/:idOrKey/next` | **The agent work endpoint** (below). |
| PATCH | `/api/tickets/:idOrKey` | Same fields as today, but now subject to the two transition gates (§4). |

**`GET /api/tickets/:idOrKey/next`** — answers, in one call, the two questions an agent asks of a story (defined for any ticket: over its depends_on targets):

```json
{ "ticket": { …story summary… },
  "in_progress": [ …summaries of depends_on targets that are in_progress… ],
  "next": { …summary of the first depends_on target (in seq order) that is not done/cancelled… } | null,
  "all_complete": true }   // every depends_on target is done or cancelled → the story may be closed
```

### 4. Status transition rules (new — replaces v1’s “any → any”)

Two server-enforced gates on `PATCH`:

1. **`done` is gated by dependencies.** A ticket may be set to `done` only when **all** its depends_on targets are `done` or `cancelled`; otherwise → **409** `{ code: "blocked_by_dependencies", message: "AGT-9 cannot be done — waiting on AGT-8 (open)" }`.
   - `cancelled` counts as complete — work no longer wanted unblocks the chain (a human makes that call).
   - The gate applies **only on entry to `done`**. Re-opening a done ticket (`done → open`) stays allowed — the tester’s failure flow depends on it. The chain then self-heals: a story whose design was re-opened simply can’t be marked done again until the stage is redone.
   - Tickets with no depends_on relations (i.e. all existing ones) are unaffected → fully backward compatible.
2. **One `in_progress` per story.** A task may be set to `in_progress` only when **no other ticket sharing its user story** is already `in_progress`; otherwise → **409** `{ code: "story_busy", message: "AGT-8 is already in progress on story AGT-7" }`.
   - “Sharing its story” = linked to the same `user_story` via relations. Tasks with no story are exempt (normal last-write-wins claim, as today).
   - Implemented **atomically** (a single UPDATE with a `NOT EXISTS` guard over sibling tasks, or an equivalent locked transaction) so two racing agents can’t both claim — “one at a time” is enforced, not just documented. The agent-side rule (§5) remains the first line of defense.

New error codes: `invalid_type` (400), `blocked_by_dependencies` (409), `story_busy` (409), `duplicate_relation` (409).

### 5. Agent workflow (what the roles do now)

An agent is created with three things: a **role**, a **name**, and **a user story key** (e.g. `AGT-7`). Role → type: designer→`design_task`, coder→`code_task`, documenter→`document_task`, tester→`test_task`.

```
loop (gentle interval, back off when idle):
  1. GET /tickets/<story>/next
  2. in_progress non-empty? → another agent is on this story; do not proceed (stop or wait).
  3. next == null? → all stages complete: if you are the tester, PATCH the story to done (the gate now allows it); otherwise stop.
  4. next.type != your type? → not your stage (the pipeline is ahead of or behind you); stop. Never skip ahead.
  5. CLAIM: PATCH /tickets/<next.key> { "status": "in_progress", "updated_by": "<you>" } — on 409, stop.
  6. READ: GET the ticket (full) + the previous stage’s deliverable comment (next’s depends_on target, if any).
  7. WORK: do the work; post a summary comment (author = <you>).
  8. CLOSE: PATCH → done. The server verifies the previous stage is done; on 409, re-GET and stop — don’t retry blindly.
  9. Stop — your stage is complete; the orchestrator creates the next agent for the same story.
```

**Failure flow (tester):** test fails → post a detailed comment; PATCH the at-fault stage (usually `code`) back to `open`; **PATCH your own test ticket back to `open` too** (so the story isn’t “busy”); stop. The orchestrator then creates a coder agent for the same story; `/next` finds the re-opened code first (design is done). After the fix, a new tester agent claims `test` and re-tests. The story is not complete until a clean pass.

- The old `?status=open&label=<stage>` polling workflow **remains valid for standalone generic tasks** (`type: task`); the story pipeline is driven by the story key, not label polling.
- The `story:<slug>` label mechanism in AGENTS.md §2 is **superseded by relations** — structure lives in the database, not labels. Labels remain for free-form tagging.
- **Story closure:** recommended — the tester marks the story `done` as its final step (fully agent-driven); a human can always do it from the UI.

### 6. UI changes (public/index.html, same vanilla-JS constraints)

- **New ticket form:** a `type` select — Task (default), User story, Design task, Code task, Document task, Test task. Selecting *User story* shows a hint: “This will also create its design, code, document and test tasks.”
- **List view:** a Type column (badge). **Detail meta row:** type badge.
- **Detail view — Relations card:** one row per relation: direction (`depends on` / `is dependent of`), key + title, status badge; clickable → that ticket. For a **user story**, render the four stages as an ordered pipeline strip (design → code → document → test) colored by status, with a “2 of 4 stages complete” line. The existing 5 s polling keeps it live; keep the anti-flicker rules (rebuild only on signature change, `textContent` for all data).
- If a human tries to mark the story done while blocked, the status-select PATCH fails and the existing toast shows which stage is outstanding — no special UI needed.

### 7. Seed data (scripts/seed.ts)

Keep wipe-and-reseed idempotency + stable keys. Keep AGT-1…6 as generic `task` tickets (the old label workflow demo) and add a **mid-pipeline story**:

- AGT-7 `user_story` “Login page” — open
- AGT-8 `design_task` — done (agent:designer’s spec comment)
- AGT-9 `code_task` — in_progress (agent:coder, progress comment)
- AGT-10 `document_task` — open · AGT-11 `test_task` — open
- The seven relations from §2 + a few comments.

Update the README Scripts table and this file when done.

### 8. Implementation checklist (in suggested order)

- [ ] schema.sql: `type` column (CREATE + idempotent ALTER), `ticket_relations` table + indexes
- [ ] src/types.ts: `TicketType`, `Relation`, DTO fields (`type` on create; relations/next response shapes)
- [ ] src/db.ts: row mappers; story creation transaction (§2); relations CRUD + `next` query; the two transition gates (§4)
- [ ] src/server.ts: routes — `?type=` filter, `type` on create, relations + next endpoints; new error codes
- [ ] public/index.html + style.css: type select/column/badge, relations card, pipeline strip
- [ ] scripts/seed.ts: the story demo set (§7)
- [ ] docs/design.md: **port this design** (data model, API table, decisions) — it is the spec of record
- [ ] docs/plan.md: add a Phase 5 section mirroring the checklist above
- [ ] Example usage/AGENTS.md: rewrite §2 (story & stage model) + §3 workflow for the story-key flow; update roles/*.md “When it’s your turn” / “How you work”
- [ ] README.md: API at a glance + a story example

### 9. Key decisions & rationale

| Decision | Rationale |
| --- | --- |
| `task` as a sixth, default type (beyond the five named) | Existing tickets and the label-based workflow must keep working; `task` is what they already are. |
| Store only `depends_on` canonically; `dependent` is a view | One row per fact. Storing both directions doubles every edge and invites sync bugs; the API still exposes both types as specified. |
| `seq` on relations | “First incomplete” must be deterministic; the pipeline order is data, not agent-side hardcoding. |
| Gate **entry to `done`** only (not leaving it) | The tester’s failure flow re-opens stages; the invariant self-heals, and a story with a re-opened stage simply can’t be closed until it is redone. |
| `cancelled` counts as complete for the gates | Work no longer wanted shouldn’t block the chain; a human makes that call. |
| Server-side `story_busy` guard (atomic) | Last-write-wins means two agents can race a claim; an atomic check makes “one task at a time” real, not just documented. |
| `type` is immutable after creation | Changing a ticket’s type mid-pipeline would break role routing and chain semantics; cancel + recreate is the escape hatch. |
| The story stays `open` until all stages are done (never `in_progress`) | It is a container; progress is derived from its tasks. |

### 10. Open questions (decide at implementation time)

- Should cancelling a user story cascade-cancel its four tasks? Leaning **no** for v1 (keep it manual; note in AGENTS.md).
- Should the UI add explicit “re-open stage” / “cancel stage” affordances beyond the status select? (The select already allows both; a hint may suffice.)

### Done when (Phase 5)

- Fresh DB: `npm run setup` → the seed shows a story + four tasks with relations; the UI renders the pipeline strip live.
- Existing DB (the current one, AGT-1…6): `npm run db:schema` adds the column/table **without data loss**; all old tickets are `task`; their API behavior is unchanged.
- curl: create a user story → 201 with the story + `created[4]`; all seven edges exist; PATCH a code task to `done` before design is done → 409 `blocked_by_dependencies`; two concurrent claims on the same story → exactly one succeeds, the other 409 `story_busy`; four sequential agent-style runs complete the pipeline and close the story.
- The agent docs (AGENTS.md + roles) describe the new flow and work end-to-end against the live server.

## Quickstart (verified state)

- **Node v26** runs `.ts` directly via native type stripping — there is **no build step**, ever.
- **Postgres** at `127.0.0.1:5432` (user/pass `postgres`/`postgres`, db `tickets`) — a **local install** of PostgreSQL 19 (`/Library/PostgreSQL/19/bin`). No Docker, and **no psql in PATH** on this machine.
- **Dev server**: `npm run dev` from this folder → `127.0.0.1:4000` (UI + API; log at `/tmp/tickets-dev.log`).
- **No psql client in PATH.** Do DB work with the project's `pg` dep, e.g.:
  ```bash
  node --env-file=.env -e "import('pg').then(async ({default: pg}) => { const p = new pg.Pool({connectionString: process.env.DATABASE_URL}); console.log((await p.query('SELECT 1')).rows); await p.end(); })"
  ```
- **Current DB state:** exactly the seed set — 6 tickets `AGT-1…6` + 4 comments; sequences at 6/4, so the next created ticket is `AGT-7`.
- **Git:** branch `main`, tree clean, do **not** push. Commit style is short: `phase 0` / `Phase 1` / `Phase 2` / `Phase 3`.

## Repo map

| Path | What it is |
|---|---|
| `src/server.ts` | Express 5 app: all `/api/*` routes + serves `public/` at `/`. Binds 127.0.0.1:4000. Fails fast at startup if DB unreachable/schema missing. |
| `src/db.ts` | pg pool + all SQL (tickets, comments) + `assertDatabaseReady()` startup gate. List endpoint: `?status=&label=&limit=` (max 200) → `{tickets, total}`, omits description/comments. |
| `src/types.ts` | `Ticket`, `Comment`, status/priority unions, API DTOs. |
| `public/index.html` | The whole UI: single page, inline vanilla JS (~560 lines). Hash routing `#/` and `#/ticket/:idOrKey`. |
| `public/style.css` | Hand-written dark theme (~280 lines), status colors, responsive. |
| `schema.sql` + `scripts/apply-schema.ts` | Schema; `npm run db:schema` applies it (idempotent-ish, no psql needed). |
| `scripts/seed.ts` | Wipe-and-reseed demo data (AGT-1…6 + 4 comments, stable keys, sequences reset). |
| `docs/design.md` | Spec: data model, API contract, UI spec, key decisions. |
| `docs/plan.md` | Phased checklist — the roadmap. |
| `Example usage/` | Agent-facing docs (commit `d8e914d`): `AGENTS.md` operating manual, `README.md` human setup guide, `roles/{designer,coder,documenter,tester}.md`. Currently **label-based** (stage labels + `story:<slug>`); Phase 5 rewrites them for types + relations. |
| `.env` / `.env.example` | `DATABASE_URL`, `PORT=4000`. Loaded via built-in `node --env-file=.env` (no dotenv). |

## Conventions & decisions to preserve

Hard constraints from the docs: **no JS build step, vanilla JS UI, minimal deps** (only `express` + `pg`), dark theme, localhost-only.

- **API:** consistent error shape `{ error: { code, message } }` with 400/404/500. All `:idOrKey` routes accept numeric id **or** `AGT-n` key. Comments are append-only (no update/delete routes). Keys generated as `AGT-<id>` on create.
- **Startup gate:** fail fast (exit 1, clear message) when the DB is unreachable or uncreated — do not serve 503s. Keep it before `app.listen`.
- **Seed contract:** wipe-and-reseed with deterministic keys AGT-1…6. If you change the demo set, keep it idempotent and update the README Scripts table + this file.
- **UI (Phase 2, in `public/index.html`):** unchanged by Phase 3.
  - List polls `GET /api/tickets?limit=200` once per tick and filters client-side so all tab counts work; "All" count uses the API `total`; shows a note if total > 200.
  - Detail polls the **full ticket** (`GET /api/tickets/:idOrKey`) every 5 s — this is what catches agent status changes without refresh.
  - Polling is a `setTimeout` chain, **paused on `visibilitychange`** when the tab is hidden.
  - Anti-flicker: list rows rebuilt only when a JSON signature changes (else in-place relative-time refresh); detail fields updated only on change; the status `<select>` is never clobbered while focused or mid-PATCH (`statusChangePending` flag); comments appended by id-dedupe, rebuilt if out of sync.
  - All user data rendered via `textContent` (no innerHTML with data). Agent authors (`agent:*`) get accent color. ⌘/Ctrl+Enter submits a comment.
  - Optional "Your name" field in the new-ticket form, persisted to `localStorage['ticket-system:name']`; used for `created_by`/`updated_by`/comment author, falling back to `'system'`.

## Verification notes (Phase 3)

- **From-scratch run:** fresh clone in the session scratchpad + brand-new cluster on port 5433 (trust auth) → `npm install && cp .env.example .env` (sed 5432→5433, PORT 4001) → `npm run setup && npm run dev` → health ok, 6 seeded tickets served, UI HTML loads. (Docker unavailable; fresh local cluster is the equivalent.)
- **Edge cases** against the live server: whitespace/missing/non-string title → 400 with distinct messages; empty PATCH body → 400 "no fields to update"; malformed JSON → 400; unknown `/api/*` route → 404; **20 concurrent PATCHes** on AGT-1 → all 200, one consistent winner; dead `DATABASE_URL` at startup → clear error + exit 1.
- The Phase 2 smoke harness survived the reboot at `/tmp/ui-smoke/harness.mjs` (DOM stubs + real API on :4000, 17/17 checks). It's in `/tmp` (ephemeral); move into `scripts/` if you want it kept.

## Next up

**Phase 5 — implement the design above.** Work through its §8 checklist in order (schema → types → db → server → UI → seed → docs). Phase 4 stays optional and deferred; if `agent-client.ts` is ever built, build it against the Phase 5 API (story key + `type`) rather than the old label polling.
