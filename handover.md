# Handover — Ticket System

For the next development context. Written 2026-12-02, right after **Phase 3 (Polish & docs) was completed and committed** (`Phase 3`). **Updated 2026-12-03 with the Phase 5 design** (ticket types & relations — the story pipeline; see below). Since then, commit `d8e914d Agent roles` added the agent-facing docs in `Example usage/` (label-based workflow — Phase 5 supersedes parts of it). **Corrected 2026-12-05:** the agent loop is one task per timed run; the server picks the next story, and the task type picks the role (see §3 and §5). **Implemented and committed 2026-12-05:** `c30fd12 Phase 5 design`, then `7a5e6d2 Phase 5 implementation`. **Implemented in the working tree 2026-12-05, not committed:** Phase 6 groups user stories under a feature. Phase 7 groups features under a product and lets a human pin the next feature or user story. The spec is [docs/design.md](docs/design.md). The checklist is [docs/plan.md](docs/plan.md).

## Where we are

| Phase | Scope | Status | Commit |
|---|---|---|---|
| 0 | Scaffold, schema.sql + apply script, `/api/health` | ✅ done | `55b3597 phase 0` |
| 1 | REST API (tickets, comments, keys, error shape) | ✅ done | `c520e43 Phase 1` |
| 2 | Human UI (list + detail, polling) | ✅ done | `4eb1b1f Phase 2` |
| **3** | **Polish & docs (seed, README quickstart, edge cases)** | ✅ done | `Phase 3` |
| **4** | Agent ergonomics (optional, after v1 in use) | ⬜ not started — deferred behind Phase 7 | — |
| **5** | **Ticket types & relations (story pipeline)** | ✅ done | `7a5e6d2 Phase 5 implementation` |
| **6** | **Features group user stories** | ✅ implemented, not committed | — |
| **7** | **Products and a queue pin** | ✅ implemented, not committed | — |

[docs/plan.md](docs/plan.md) is the phase checklist. Spec of record: [docs/design.md](docs/design.md) (Phase 6 and Phase 7 are in the working tree; the last commit is still Phase 5 `7a5e6d2`). The Phase 5 and Phase 6 sections below are the briefs that were built. Phase 7 is specified in docs/design.md.

**Phase 3 delivered:**
- `scripts/seed.ts` + `npm run seed`: **wipe-and-reseed** (documented choice) — deletes all tickets/comments, inserts a fixed demo set with stable keys `AGT-1…6` (2 open, 1 in_progress, 2 done, 1 cancelled; 4 comments), resets both sequences. Idempotent: run twice → same demo.
- `npm run setup` = `db:schema && seed`, so the README quickstart is literally **two commands** after starting Postgres.
- Startup gate (`assertDatabaseReady()` in `src/db.ts`, called from `server.ts` before binding the port): exits 1 with a clear, password-masked error if the DB is unreachable **or** tables are missing.
- Edge cases verified: whitespace/missing/non-string title → 400 with distinct messages; 20 concurrent PATCHes on one ticket → all 200, single consistent winner (last-write-wins, no 500s); malformed JSON / unknown route unchanged.
- README: Requirements boxes checked, real Quickstart (verified from scratch), Scripts table, "API at a glance" curl examples.

**Phase 3 "done when" — verified:** fresh clone + empty Postgres + two commands → working demo. Note: **Docker is not installed on this machine**, so verification used a fresh local cluster (PostgreSQL 19, `/Library/PostgreSQL/19/bin`, `initdb` + `pg_ctl` on port 5433) — functionally equivalent to `docker run postgres`. The README still documents the Docker path.

## Phase 5 — Design: ticket types & relations (the story pipeline)

**Status:** designed 2026-12-03, corrected 2026-12-05, **implemented 2026-12-05**. The section below is the brief that was built. DDL and API shapes are the contract.

### The idea in one paragraph

Tickets get a `type` and can be **related** to other tickets (`depends_on` / `dependent`). A **user story** is a small feature: creating one auto-creates its four stage tasks — design → code → document → test — wired into a dependency chain. A timer starts a fresh agent for **one task**. The agent asks the server for the next user story, then for the next task on that story, and assumes the role that matches the task's `type`. It claims the task, does that stage, marks it `done`, and exits. The next timer firing continues the same story. When the story has no tasks left, that run marks the story `done`, and a later run starts the next story. Only one stage runs at a time per story. Local agents have about a 60k context, so a run never walks the rest of the pipeline.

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
2. Insert four task tickets in pipeline order, all starting `open` — titles `Design: <story title>`, `Code: …`, `Document: …`, `Test: …`; descriptions are boilerplate pointing at the story key, the stage position, and the instruction to read the **story description** for the project to change and what done looks like. `created_by`/`updated_by`, plus `priority` and `labels`, are inherited from the request. There is no repo column: the human puts the project path and the definition of done in the story description.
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
| GET | `/api/stories/next` | **Next user story** for a timed run (below). |
| GET | `/api/tickets/:idOrKey/next` | **Next task on that story** (below). |
| PATCH | `/api/tickets/:idOrKey` | Same fields as today, but now subject to the two transition gates (§4). |

**`GET /api/stories/next`** — the first of the two requests a timed run makes. → **200**

```json
{ "story": { …user_story summary, including type… } | null }
```

`story` is `null` when every user story is `done` or `cancelled`. Otherwise the server picks one open user story:

1. **Started stories first.** A story is started when any of its four stage tasks is `in_progress`, `done`, or `cancelled`, including a story whose stages are all complete but which is itself still `open`. Finish that story before starting another, even when a not-yet-started story has higher priority.
2. **Then not-started stories** (all four stages still `open`).
3. Within a group: **priority** (`high` → `medium` → `low`), then **oldest** `created_at`.

The run's second request is `GET /api/tickets/<story.key>/next`. Selection is server-side so every agent does not reimplement it.

**`GET /api/tickets/:idOrKey/next`** — the next task on a known story (defined for any ticket: over its depends_on targets):

```json
{ "ticket": { …story summary… },
  "in_progress": [ …summaries of depends_on targets that are in_progress… ],
  "next": { …summary of the first depends_on target (in seq order) that is not done/cancelled… } | null,
  "all_complete": true }   // every depends_on target is done or cancelled → the story may be closed
```

`next` is the first depends_on target in `seq` order that is not `done` or `cancelled`. When that task is already `in_progress`, it appears in **both** `in_progress` and `next`: that means **resume it**, not "someone else owns the story". A second concurrent run that tries to claim a different task on the same story gets `409 story_busy`.

### 4. Status transition rules (new — replaces v1’s “any → any”)

Two server-enforced gates on `PATCH`:

1. **`done` is gated by dependencies.** A ticket may be set to `done` only when **all** its depends_on targets are `done` or `cancelled`; otherwise → **409** `{ code: "blocked_by_dependencies", message: "AGT-9 cannot be done — waiting on AGT-8 (open)" }`.
   - `cancelled` counts as complete — work no longer wanted unblocks the chain (a human makes that call).
   - The gate applies **only on entry to `done`**. Re-opening a done ticket (`done → open`) stays allowed — the tester’s failure flow depends on it. The chain then self-heals: a story whose design was re-opened simply can’t be marked done again until the stage is redone.
   - Tickets with no depends_on relations (i.e. all existing ones) are unaffected → fully backward compatible.
2. **One `in_progress` per story.** A task may be set to `in_progress` only when **no other ticket sharing its user story** is already `in_progress`; otherwise → **409** `{ code: "story_busy", message: "AGT-8 is already in progress on story AGT-7" }`.
   - “Sharing its story” = linked to the same `user_story` via relations. Tasks with no story are exempt (normal last-write-wins claim, as today).
   - **The ticket being updated is excluded from the check.** A resume `PATCH` of the same task back to `in_progress` succeeds. The guard is `NOT EXISTS` over *sibling* tasks (or an equivalent locked transaction), so two racing agents cannot claim two different tasks, and a crashed run does not stall the story.
   - Implemented atomically so “one at a time” is enforced, not just documented. The agent-side rule (§5) remains the first line of defense.

New error codes: `invalid_type` (400), `blocked_by_dependencies` (409), `story_busy` (409), `duplicate_relation` (409).

### 5. Agent workflow (one task per timed run)

A timer runs one fresh agent. The run is given a base URL and nothing else about the work: the server chooses the story, and the task's `type` chooses the role. The agent does **that one task** and exits. The next firing continues the pipeline. This is what keeps each run inside a ~60k context.

| `next.type` | Role file | Sign as |
| --- | --- | --- |
| `design_task` | `Example usage/roles/designer.md` | `agent:designer` |
| `code_task` | `Example usage/roles/coder.md` | `agent:coder` |
| `document_task` | `Example usage/roles/documenter.md` | `agent:documenter` |
| `test_task` | `Example usage/roles/tester.md` | `agent:tester` |

```
one timer firing:
  1. GET /stories/next
     story == null → nothing to do; exit.
  2. GET /tickets/<story.key>/next
  3. all_complete and next == null → PATCH the story to done; exit.
     (This repairs a run that finished the last task and died before closing the story.
      The following firing then receives the next story.)
  4. in_progress contains a ticket other than next → stop (a second run is on this story).
  5. ROLE = the role file for next.type. Sign as that role's name.
  6. CLAIM or RESUME: PATCH /tickets/<next.key> { "status": "in_progress", "updated_by": "<you>" }
     — also sent when next is already in_progress (resume). On 409, stop.
  7. READ: GET the task (full) and the story description (project path + definition of done).
     Read the previous stage's deliverable comment (next's depends_on target, if any).
  8. WORK: do only this stage; post a summary comment (author = <you>).
  9. CLOSE: PATCH the task → done. On 409 blocked_by_dependencies, re-GET and stop — don’t retry blindly.
 10. If this task was the last incomplete stage, PATCH the story → done.
 11. Exit. Do not start the next stage in this run.
```

**Failure flow (tester):** test fails → post a detailed comment; PATCH the at-fault stage (usually `code`) back to `open`; **PATCH your own test ticket back to `open` too** (so the story isn’t “busy”); stop. The next firing's `/next` returns the re-opened code task (design is already `done`). After the fix, a later firing claims `test` and re-tests. The story is not complete until a clean pass.

**Who calls the API.** The agent performs the steps above. The timer starts it with `Example usage/AGENTS.md` and no ticket key. The repo does not choose or embed an agent binary. One invocation, one task. `scripts/run-next.ts` is an optional printer of the same decisions. A firing does not run it.

- The old `?status=open&label=<stage>` polling workflow **remains valid for standalone generic tasks** (`type: task`). The story pipeline does not use it.
- The `story:<slug>` label mechanism in AGENTS.md §2 is **superseded by relations** — structure lives in the database, not labels. Labels remain for free-form tagging.
- **Story closure** is part of the run that finishes the last stage, and of a later run that finds `all_complete`. A human can always do it from the UI.
- **Where the work happens** is the story description (project path and definition of done). Stage boilerplate only points at the story.

### 6. UI changes (public/index.html, same vanilla-JS constraints)

- **New ticket form:** a `type` select — Task (default), User story, Design task, Code task, Document task, Test task. Selecting *User story* shows a hint: “This will also create its design, code, document and test tasks.”
- **List view:** a Type column (badge). **Detail meta row:** type badge.
- **Detail view — Relations card:** one row per relation: direction (`depends on` / `is dependent of`), key + title, status badge; clickable → that ticket. For a **user story**, render the four stages as an ordered pipeline strip (design → code → document → test) colored by status, with a “2 of 4 stages complete” line. The existing 5 s polling keeps it live; keep the anti-flicker rules (rebuild only on signature change, `textContent` for all data).
- If a human tries to mark the story done while blocked, the status-select PATCH fails and the existing toast shows which stage is outstanding — no special UI needed.

### 7. Seed data (scripts/seed.ts)

Keep wipe-and-reseed idempotency + stable keys. Keep AGT-1…6 as generic `task` tickets (the old label workflow demo) and add a **mid-pipeline story**:

- AGT-7 `user_story` “Login page” — open. Its description names a project path and what done looks like, so a timed run has something to resume against.
- AGT-8 `design_task` — done (agent:designer’s spec comment)
- AGT-9 `code_task` — in_progress (agent:coder, progress comment). This is the resume case: `GET /api/stories/next` returns AGT-7, and `/next` returns AGT-9 in both `in_progress` and `next`.
- AGT-10 `document_task` — open · AGT-11 `test_task` — open
- The seven relations from §2 + a few comments.

Update the README Scripts table and this file when done.

### 8. Implementation checklist (in suggested order)

- [x] schema.sql: `type` column (CREATE + idempotent ALTER), `ticket_relations` table + indexes
- [x] src/types.ts: `TicketType`, `Relation`, DTO fields (`type` on create; relations, `/stories/next`, and `/next` response shapes)
- [x] src/db.ts: row mappers; story creation transaction (§2); relations CRUD; `stories/next` selection (§3); `next` query; the two transition gates (§4), with `story_busy` excluding the ticket being updated
- [x] src/server.ts: routes — `?type=` filter, `type` on create, relations, `GET /api/stories/next`, `GET /api/tickets/:idOrKey/next`; new error codes
- [x] scripts/run-next.ts: one invocation does `GET /api/stories/next` then `/next` and prints story, task, type, role file, and signing name (§5). Does not launch an agent.
- [x] public/index.html + style.css: type select/column/badge, relations card, pipeline strip
- [x] scripts/seed.ts: the story demo set (§7), including the in_progress resume case
- [x] docs/design.md: **port this design** (data model, API table, decisions) — it is the spec of record
- [x] docs/plan.md: expand the Phase 5 pointer into a checklist mirroring the items above
- [x] Example usage/AGENTS.md and README.md: rewrite for the two-request, one-task-per-run loop. Update roles/*.md “When it’s your turn” / “How you work” so each role is invoked for a single ticket of its type and does not poll labels.
- [x] README.md: API at a glance + a story example, including `GET /api/stories/next`

### 9. Key decisions & rationale

| Decision | Rationale |
| --- | --- |
| `task` as a sixth, default type (beyond the five named) | Existing tickets and the label-based workflow must keep working; `task` is what they already are. |
| Store only `depends_on` canonically; `dependent` is a view | One row per fact. Storing both directions doubles every edge and invites sync bugs; the API still exposes both types as specified. |
| `seq` on relations | “First incomplete” must be deterministic; the pipeline order is data, not agent-side hardcoding. |
| Gate **entry to `done`** only (not leaving it) | The tester’s failure flow re-opens stages; the invariant self-heals, and a story with a re-opened stage simply can’t be closed until it is redone. |
| `cancelled` counts as complete for the gates | Work no longer wanted shouldn’t block the chain; a human makes that call. |
| Server-side `story_busy` guard (atomic), excluding the ticket being updated | Last-write-wins means two agents can race a claim; an atomic check makes “one task at a time” real. Excluding self means a resume of the same task does not 409, so a crashed run does not stall the story. |
| `type` is immutable after creation | Changing a ticket’s type mid-pipeline would break role routing and chain semantics; cancel + recreate is the escape hatch. |
| The story stays `open` until all stages are done (never `in_progress`) | It is a container; progress is derived from its tasks. |
| One task per timer run; the role comes from `next.type` | Local agents have about a 60k context. A fresh run per stage spends that budget on one small task. The server picks the story (`GET /api/stories/next`); the agent is not started with a story key or a fixed role. |
| Started stories are finished before a new story starts | “Finish this story, then the next one.” A higher-priority story that has not started waits behind a story that already has progress. |
| `in_progress` on the selected task means resume | Treating any `in_progress` as a foreign claim would wedge the pipeline after a crash. A *different* `in_progress` ticket still means stop. |
| No repo / workdir column | The story description carries the project path and the definition of done. Stage descriptions point at the story. |
| `scripts/run-next.ts` does not launch the agent | The operator's timer supplies the local agent command. The script only resolves the next task and the role prompt. |
| Cancelling a user story does **not** cascade to its tasks (v1) | Keep cancellation manual; say so in AGENTS.md. |
| No extra “re-open stage” / “cancel stage” controls | The status select already allows both. A blocked story-close still surfaces through the existing error toast. |

### 10. Open questions

None. The two questions left open on 2026-12-03 (cascade-cancel, extra stage buttons) are decided in §9.

### Done when (Phase 5)

- Fresh DB: `npm run setup` → the seed shows a story + four tasks with relations; the UI renders the pipeline strip live.
- Existing DB (the current one, AGT-1…6): `npm run db:schema` adds the column/table **without data loss**; all old tickets are `task`; their API behavior is unchanged.
- curl: create a user story → 201 with the story + `created[4]`; all seven edges exist; PATCH a code task to `done` before design is done → 409 `blocked_by_dependencies`; two concurrent claims on different tasks of the same story → exactly one succeeds, the other 409 `story_busy`; a second PATCH of the same `in_progress` task to `in_progress` succeeds (resume). `GET /api/stories/next` returns a started story ahead of a higher-priority story that has not started. Four sequential one-task runs complete the pipeline; the run that finishes the last stage marks the story `done`; the next `GET /api/stories/next` moves on.
- `scripts/run-next.ts` prints the story, the task, the type, and the role file for the seed's in-progress code task, and prints `story: null` when nothing is open.
- The agent docs (`Example usage/README.md`, `AGENTS.md`, and `roles/`) describe the one-task loop and match the API.

## Phase 6 — Design: features group user stories

**Status:** designed and implemented in the working tree 2026-12-05, **not committed**. DDL, API shapes, selection, and UI are the contract in [docs/design.md](docs/design.md). This section is the brief that was built. Phase 4 stays deferred.

### The idea in one paragraph

A user story is already one small pipeline (design → code → document → test). A larger change is a **feature**: a ticket of type `feature` that groups several stories. Creating a feature creates no stories. Each story is added on purpose and still creates its four stages. The feature `depends_on` each member story; that sequence is display order, not a wait. A story waits on another story with a second `depends_on` edge at seq ≥ 5. The user-table story depends on the administration-page story, so the timer finishes the page before it starts the table. Stories with no feature keep working.

```
feature AGT-7   Add administration section
  story AGT-8   Add administration page          membership seq 1
    design → code → document → test
  story AGT-13  Add user table …                 membership seq 2, depends on AGT-8 at seq 5
    design → code → document → test
story AGT-18    Login page                       ungrouped, higher priority, must not jump the started feature
```

### What changes

- **Type.** `feature` joins the CHECK, named `tickets_type_check`. Existing databases drop the old type check (any `tickets` check whose definition mentions `user_story`) and add the named one. `assertDatabaseReady` fails closed until that check mentions `feature`. No new table or column.
- **Derived keys** on every summary: `feature_key`, `feature_seq`, `story_key`. `toSummary` must copy them. Create and PATCH re-read through the shared SELECT after the edges exist. `RETURNING *` does not carry them.
- **`/next` on a story** sees only stage targets at seq 1–4. The predecessor goes in `blocked_by`. The done-gate still sees every outgoing `depends_on`. A feature cannot be marked done while a member is open. A human may mark an empty feature done; the agent will not (`all_complete` is false with zero members).
- **Selection.** Rank 0: a started feature with an eligible story, or a started ungrouped story. Rank 1: a feature whose members are all done or cancelled (the agent marks it done and stops). Rank 2: unstarted work. Within a rank: priority, then oldest. Inside a feature: started story, then story priority, then membership seq, then age. A story whose predecessor is not done or cancelled is not eligible, even if one of its stages is `in_progress`.
- **`story_busy`** stays one in-progress stage per story. The sibling scan counts only stage targets at seq 1–4, and only when the row being claimed is a stage. It does not widen to the feature.
- **Story dependencies** stay inside one feature, or both stories are ungrouped. Cross-feature is 400 `invalid_relation`. Cycles are 409 `dependency_cycle`. Move and detach are refused while a story-to-story edge touches the story. Lock ticket ids in ascending order.
- **A firing uses the API only.** The agent calls `GET /api/stories/next`, then `GET /api/tickets/<story>/next`. It closes the story, and it closes the feature when `close_feature` is true or the feature's `/next` is `all_complete`. An ungrouped story close does not call feature `/next`. `npm run next` is an optional printer of the same decisions. It does not launch an agent, and a firing does not run it.
- **UI.** No new hash route. The list groups features, their stories, Ungrouped, and Tasks. Feature detail has a Stories card and an add-story form. Story detail can add or remove a predecessor and shows the feature link. Status stays on the existing dropdown.

### Seed when this phase lands

Wipe-and-reseed AGT-1…22. AGT-1…6 stay generic tasks. AGT-7 is the administration feature. AGT-8…12 are the page story with design done and code in progress (the resume target, AGT-10). AGT-13…17 are the user-table story, depending on AGT-8 at seq 5. AGT-18…22 are an ungrouped high-priority Login page, all stages open, so the selector prefers the started feature. Comments on AGT-9 and AGT-10 describe `/admin`. Label `admin` is on the feature as well as its stories and stages. 22 tickets, 6 comments, 24 relations. Next ticket AGT-23. Next comment 7.

### Implementation checklist

Mirrors [docs/plan.md](docs/plan.md). Spec detail is [docs/design.md](docs/design.md).

- [x] docs/design.md, docs/plan.md, handover.md specify Phase 6
- [x] schema.sql type check + startup gate
- [x] src/types.ts
- [x] src/db.ts and src/server.ts (API, gates, selection)
- [x] scripts/run-next.ts
- [x] public/index.html and style.css
- [x] scripts/seed.ts AGT-1…22
- [x] README.md and Example usage (not the role files)

### Done when (Phase 6)

Met 2026-12-05. See the verification note at the end of this file. The database was reseeded to AGT-1…22 afterwards.

- `npm run db:schema` on the current database allows `feature` and succeeds a second time. Existing rows stay.
- Create a feature → 201, no `created`. Create a story in it with `depends_on` another story → membership edge and a predecessor at seq ≥ 5. The reverse edge → 409 `dependency_cycle`. A predecessor in another feature → 400 `invalid_relation`.
- `GET /api/tickets/{waiting story}/next` returns that story's design stage, not the predecessor. `blocked_by` names the predecessor. PATCH of the waiting story or of the feature to `done` while the predecessor or a member is open → 409 `blocked_by_dependencies`.
- On the new seed, `GET /api/stories/next` returns AGT-8 and feature AGT-7. `npm run next` prints the coder resume for AGT-10. It does not start AGT-13 or AGT-18.
- Closing the last story of a feature also closes the feature. Closing an ungrouped story prints `closed` with `feature: null` and does not request `/tickets/null/next`.
- The list shows the administration feature and its two stories, Login page under Ungrouped, and AGT-1…6 under Tasks. Stage rows stay off the list.
- Two concurrent attaches of one ungrouped story into two features → one 201 and one 409, not 500. A stage of AGT-8 concurrent with a stage of AGT-13 is 200. Two stages of AGT-8 are `story_busy`.

### Open questions

None. The model, seq reservation, cross-feature rule, selection rank, empty-feature close, and the `/next` filter are specified in docs/design.md.

## Quickstart (verified state)

- **Node v26** runs `.ts` directly via native type stripping — there is **no build step**, ever.
- **Postgres** at `127.0.0.1:5432` (user/pass `postgres`/`postgres`, db `tickets`) — a **local install** of PostgreSQL 19 (`/Library/PostgreSQL/19/bin`). No Docker, and **no psql in PATH** on this machine.
- **Dev server**: `npm run dev` from this folder → `127.0.0.1:4000` (UI + API; log at `/tmp/tickets-dev.log`). After that, a firing uses the API only. The agent follows `Example usage/AGENTS.md`. `npm run next` is an optional printer and is not part of a firing.
- **No psql client in PATH.** Do DB work with the project's `pg` dep, e.g.:
  ```bash
  node --env-file=.env -e "import('pg').then(async ({default: pg}) => { const p = new pg.Pool({connectionString: process.env.DATABASE_URL}); console.log((await p.query('SELECT 1')).rows); await p.end(); })"
  ```
- **Current DB state:** the Phase 7 seed — 22 tickets `AGT-1…22` (16 open, 2 in progress: AGT-2 and AGT-10, 3 done: AGT-1, AGT-5, AGT-9, 1 cancelled: AGT-6) + 6 comments + 24 relations + 2 products (Admin console on AGT-7, Sample game empty). No queue pin. Next ticket is `AGT-23`. Next comment is 7.
- **Git:** branch `main`, do **not** push. Commit style is short: `phase 0` / `Phase 1` / `Phase 2` / `Phase 3` / `Phase 5 design` / `Phase 5 implementation`. Last commit is `7a5e6d2`. Phase 6 and Phase 7 are in the working tree and are not committed.

## Repo map

| Path | What it is |
|---|---|
| `src/server.ts` | Express 5 app: all `/api/*` routes + serves `public/` at `/`. Binds 127.0.0.1:4000. Fails fast at startup if DB unreachable/schema missing. |
| `src/db.ts` | pg pool + SQL (tickets, comments, relations, gates) + `assertDatabaseReady()` startup gate. List: `?status=&label=&type=&limit=` (max 200). |
| `src/types.ts` | `Ticket`, `Comment`, status/priority unions, API DTOs. |
| `public/index.html` | The whole UI: single page, inline vanilla JS. Hash routing `#/` and `#/ticket/:idOrKey`. The list groups features, then Ungrouped, then Tasks, and filters by product, type, and status. Active is the default. |
| `public/style.css` | Hand-written dark theme (~280 lines), status colors, responsive. |
| `schema.sql` + `scripts/apply-schema.ts` | Schema; `npm run db:schema` applies it (idempotent-ish, no psql needed). |
| `scripts/seed.ts` | Wipe-and-reseed demo data (AGT-1…22, 6 comments, 24 relations, Admin console and Sample game, no pin). |
| `scripts/run-next.ts` | Optional `npm run next`. Prints the same choice the agent reads from the API. A firing does not run it. The agent closes a finished story or feature with `PATCH`. |
| `docs/design.md` | Spec of record. Phase 6 and Phase 7 are implemented in the working tree and not committed. |
| `docs/plan.md` | Phased checklist — the roadmap. |
| `Example usage/` | Agent-facing docs: `AGENTS.md`, `README.md`, `roles/{designer,coder,documenter,tester}.md`. Rewritten for the timed loop: next story, next task, role taken from the task type, one task per run. |
| `.env` / `.env.example` | `DATABASE_URL`, `PORT=4000`. Loaded via built-in `node --env-file=.env` (no dotenv). |

## Conventions & decisions to preserve

Hard constraints from the docs: **no JS build step, vanilla JS UI, minimal deps** (only `express` + `pg`), dark theme, localhost-only.

- **API:** consistent error shape `{ error: { code, message } }` with 400/404/500. All `:idOrKey` routes accept numeric id **or** `AGT-n` key. Comments are append-only (no update/delete routes). Keys generated as `AGT-<id>` on create.
- **Startup gate:** fail fast (exit 1, clear message) when the DB is unreachable or uncreated — do not serve 503s. Keep it before `app.listen`.
- **Seed contract:** wipe-and-reseed with deterministic keys AGT-1…22, Admin console on AGT-7, and an empty Sample game. The queue pin is clear. If you change the demo set, keep it idempotent and update the README Scripts table + this file.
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

Phase 7 is implemented in the working tree and not committed. Phase 4 stays optional. If `agent-client.ts` is ever built, build it against `GET /api/stories/next` and `GET /api/tickets/:idOrKey/next` using the Phase 7 JSON (`feature`, `close_feature`, `blocked_by`, `pinned`), not the old label polling. An agent does not call `PUT /api/queue`.

**Verified 2026-12-05 (Phase 5):** `npm run db:schema` on the existing 6-ticket database added `type` (all `task`) and `ticket_relations` without dropping rows. After that seed: `GET /api/stories/next` returns AGT-7; `/next` returns AGT-9 in both `in_progress` and `next`; resume PATCH succeeds; a second task on that story gets `409 story_busy`; code cannot be marked `done` before design; two concurrent claims produce one 200 and one 409; a started story beats a higher-priority unstarted story; four sequential stage closes let the story be marked `done`. `npm run next` prints the coder role for that seed, `{ "story": null }` when nothing is open, and `{ "closed": true }` when the stages are already done. Headless Chrome created a user story, showed “0 of 4 stages complete”, showed the blocked-done toast, and opened the design stage.

**Verified 2026-12-05 (Phase 6):** `npm run db:schema` succeeded twice. On the AGT-1…22 seed, `GET /api/stories/next` returns AGT-8 inside feature AGT-7, and `npm run next` prints the coder resume for AGT-10 (`resume: true`). `GET /api/tickets/AGT-13/next` returns design stage AGT-14 with `blocked_by` AGT-8. Marking AGT-13 or AGT-7 done while a stage or member is open returns 409 `blocked_by_dependencies`; the story names the open stage ahead of the predecessor. Creating a feature returns 201 with no `created`. A story created with `feature` and `depends_on` gets a predecessor at seq 5. The reverse edge is 409 `dependency_cycle`. A cross-feature predecessor is 400 `invalid_relation`. Two concurrent attaches of one story return one 201 and one 409. A stage on AGT-13 can be `in_progress` while AGT-10 is `in_progress`; a second stage on AGT-8 returns `story_busy`. An ungrouped story whose stages are done prints `{ "closed": true, "feature": null }`. A feature whose members are all done or cancelled prints `feature_closed: true`. One firing that finishes the last story of a feature prints both `closed: true` and `feature_closed: true`. Headless Chrome showed the grouped list (feature, its two stories, Ungrouped, Tasks; stage rows hidden), added a story on the feature page (toast `Created AGT-23`, stayed on the page), showed the cycle toast and the detach toast, removed a predecessor, showed the blocked-done toast, created a story from the list form into the feature, and checked the layout at 1280px and 390px. The database was reseeded to AGT-1…22 after those checks.

**Verified 2026-12-05 (Phase 7):** `npm run db:schema` succeeded twice. Products Admin console and Sample game load with the seed. AGT-7's `product_name` is Admin console. A same-name product is 409 `duplicate_product`. A story create or PATCH with `product` is 400 `only a feature can belong to a product`. Deleting a product clears `product_id` on its feature. Pinning AGT-18 makes `stories/next` return that story with `pinned: true`, and `npm run next` prints its design task. Pinning AGT-13 is ineligible (`waiting on AGT-8`) and the rank still returns AGT-8 with no `pinned` field. Pinning AGT-7 returns AGT-8 with `pinned: true`. A feature whose members are all done returns `close_feature: true` and `pinned: true`. An empty feature pin is skipped (`has no story to run`). A stage or a task cannot be pinned. Clearing the pin restores the AGT-8 resume. Headless Chrome confirmed the Active default (done and cancelled hidden; Done and Cancelled tabs still list them), the type filters, Admin console hiding Login page and Tasks, the empty Sample game message, creating a product without leaving All products, assigning it on the feature page, the story product note, Make next / Clear next, and a 390px toolbar stacked in one column. The database was reseeded afterward: AGT-1…22, Admin console on AGT-7, Sample game empty, no pin. `npm run next` resumes AGT-10.
