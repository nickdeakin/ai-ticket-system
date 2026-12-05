# Design

One Node process serves both the human UI and the REST API, backed by one PostgreSQL database. No queues, no microservices, no build step. The UI is just another client of the same API agents use.

**Phase 7 is implemented in the working tree (2026-12-05) and is not committed.** The last commit is still Phase 5 (`7a5e6d2`). Phase 6 (features) and Phase 7 (products and the queue pin) are both in that tree. [handover.md](../handover.md) records the running system.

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

Depth is exactly three levels: **feature → user story → four stages**. There is no fourth table and no general subtask tree.

```
feature  Add administration section
  story  Add administration page                 membership seq 1
    design → code → document → test             seq 1–4
  story  Add user table to administration page  membership seq 2
    depends on the page story                   seq 5
    design → code → document → test
```

The timer finishes the page story before it may start the user-table story. Membership order does not create that wait. The wait is a separate edge.

## Data model

Three tables. No projects, assignees, or repo column. A feature is a ticket. Membership and story order are `ticket_relations` rows.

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
              CONSTRAINT tickets_type_check CHECK (type IN (
                'task', 'user_story', 'feature',
                'design_task', 'code_task', 'document_task', 'test_task')),
  labels      TEXT[] NOT NULL DEFAULT '{}',
  created_by  TEXT NOT NULL DEFAULT 'system',
  updated_by  TEXT NOT NULL DEFAULT 'system',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE comments (
  id         BIGSERIAL PRIMARY KEY,
  ticket_id  BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author     TEXT NOT NULL,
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

`CREATE TABLE IF NOT EXISTS` and `ADD COLUMN IF NOT EXISTS` do not replace a CHECK that already exists. Inline CHECKs are AND-ed, so a second looser CHECK does not help. After the idempotent `ADD COLUMN` (whose own CHECK list must also include `feature`), drop every `tickets` check whose definition mentions `user_story`, then add the named check. Status and priority checks do not match. The block is safe to run twice. `apply-schema.ts` already sends the whole file as one simple query.

```sql
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT con.conname AS name
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'tickets'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%user_story%'
  LOOP
    EXECUTE format('ALTER TABLE tickets DROP CONSTRAINT %I', r.name);
  END LOOP;
END $$;

ALTER TABLE tickets ADD CONSTRAINT tickets_type_check
  CHECK (type IN (
    'task', 'user_story', 'feature',
    'design_task', 'code_task', 'document_task', 'test_task'
  ));
```

`assertDatabaseReady` still requires `tickets`, `comments`, `ticket_relations`, and the `type` column. It also loads `pg_get_constraintdef` for `tickets_type_check` and exits 1 when that check is missing or its text does not contain `feature`: `database is reachable but the schema is out of date (tickets.type feature) — run npm run db:schema`. No new table, column, or index.

### Three edge kinds, one stored type

| Kind | from → to | seq on `from` | Who reads it |
| --- | --- | --- | --- |
| Membership | `feature` → `user_story` | 1, 2, 3… Display order. Not a story predecessor. | Feature done-gate. Feature `/next`. List grouping (`feature_key`). |
| Stage | `user_story` → `*_task` | 1 design, 2 code, 3 document, 4 test. Reserved. | Story `/next`. Started-check. Story done-gate. Pipeline strip. |
| Stage chain | `code_task` → `design_task`, and so on | 1 on the later stage | That stage's `/next` and done-gate. Unchanged. |
| Story predecessor | `user_story` → `user_story` | ≥ 5 | Story done-gate. Eligibility in `stories/next`. Not story `/next`. |

`UNIQUE (from_ticket_id, seq)` is per source ticket. The feature's seq 1 and a story's seq 1 do not collide. On a story, seq 1–4 are the stages, so a predecessor cannot use them.

Derived on every summary, not stored:

- `feature_key` / `feature_seq` — the feature that `depends_on` this story. Null otherwise.
- `story_key` — the user story that `depends_on` this stage. Null unless `type` is one of the four stage types. A story predecessor also points at a user story; that edge must not set `story_key` on the predecessor.

A story has at most one feature parent. Enforce it by locking the story and re-checking inside the attach transaction. There is no unique index for it, because the parent type lives on `tickets`.

`toSummary` must copy `feature_key`, `feature_seq`, and `story_key`. Adding them only to the TypeScript interface does nothing: Node strips types, and `toSummary` whitelists fields. `insertTicket` and `updateTicket` use `RETURNING *`, which has none of the three keys. After `createUserStory` inserts the edges, re-read the story and the four stages with the shared SELECT below, inside the same transaction, and return those rows. After `updateTicket`'s `UPDATE`, re-read the same way. A plain feature or task insert may re-read too; the laterals return null.

```sql
SELECT t.id, t.key, t.title, t.description, t.status, t.priority, t.type,
       t.labels, t.created_by, t.updated_by, t.created_at, t.updated_at,
       feat.feature_key, feat.feature_seq, st.story_key
FROM tickets t
LEFT JOIN LATERAL (
  SELECT f.key AS feature_key, r.seq AS feature_seq
  FROM ticket_relations r
  JOIN tickets f ON f.id = r.from_ticket_id AND f.type = 'feature'
  WHERE r.to_ticket_id = t.id
  ORDER BY r.id
  LIMIT 1
) feat ON true
LEFT JOIN LATERAL (
  SELECT s.key AS story_key
  FROM ticket_relations r
  JOIN tickets s ON s.id = r.from_ticket_id AND s.type = 'user_story'
  WHERE r.to_ticket_id = t.id
    AND t.type IN ('design_task', 'code_task', 'document_task', 'test_task')
  ORDER BY r.id
  LIMIT 1
) st ON true
```

Use that column list from `listTickets`, `findTicket`, `listRelations`, `nextWork`, `nextStory`, and the re-reads. `mapTicket` `Number()`s `feature_seq`. List responses still omit `description`, comments, and relations.

Notes that stay:

- **Key format** `AGT-<id>`. The API accepts a numeric id or a key. `pg` returns int8 as strings; `mapTicket` applies `Number()`. `nextval` is not rolled back, so key gaps are acceptable.
- **`updated_at`** is maintained in application code.
- **Comments are append-only.**
- **`type` is immutable** after create. `PATCH` body `type` → 400 `invalid_type`.
- **`labels`** stay free-form tags. They do not encode features or the pipeline.
- **Only `depends_on` is stored.** `dependent` is the same row read from the other end.

## REST API

Base URL: `http://127.0.0.1:4000/api`. Bodies are JSON. `:idOrKey` is a numeric id or an `AGT-n` key. Errors are `{ "error": { "code", "message" } }`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Liveness check |
| GET | `/api/tickets` | List (`status`, `label`, `type`, `limit`). `type` is one value. `feature` is legal. |
| POST | `/api/tickets` | Create. `feature` creates a group. `user_story` creates the four stages and may name a feature and story predecessors. |
| GET | `/api/tickets/:idOrKey` | Detail, comments, relations. A feature also gets `stories`. |
| PATCH | `/api/tickets/:idOrKey` | Update fields. `type`, `feature`, and `depends_on` are rejected. Status gates below. |
| GET | `/api/tickets/:idOrKey/comments` | List comments (`?since=`) |
| POST | `/api/tickets/:idOrKey/comments` | Add a comment |
| GET | `/api/tickets/:idOrKey/relations` | Relations array |
| POST | `/api/tickets/:idOrKey/relations` | Add a `depends_on` or `dependent` edge. `move: true` moves feature membership. |
| DELETE | `/api/tickets/:idOrKey/relations` | Remove that edge (204), subject to the detach guard |
| GET | `/api/tickets/:idOrKey/next` | Next incomplete dependency, filtered by type |
| GET | `/api/stories/next` | Next story for a timed run, inside its feature when it has one |

`src/server.ts` today copies only `title`, `description`, `priority`, `labels`, `created_by`, and `type` on ticket POST, and only `target`, `type`, and `seq` on relation POST. Anything else is ignored. The implementation must copy `feature` (number or non-empty string), `depends_on` (array of those, max 50, no duplicates), and `move` (boolean). A non-boolean `move` is 400 `invalid_body`.

### List

```
GET /api/tickets?status=open&label=summarizer&type=task&limit=50
```

`status` is one of the four (repeatable or single). `label` is one tag. `type` is one of the seven. `limit` defaults to 50 and caps at 200. Order is `priority DESC, created_at ASC`. The UI regroups.

```json
{ "tickets": [ { "id": 8, "key": "AGT-8", "title": "Add administration page",
                 "status": "open", "priority": "medium", "type": "user_story",
                 "labels": ["admin"], "feature_key": "AGT-7", "feature_seq": 1,
                 "story_key": null, "created_at": "...", "updated_at": "..." } ],
  "total": 22 }
```

Tasks, features, and ungrouped stories send nulls for the three derived keys. Stages send `story_key`. Members send `feature_key` and `feature_seq`. Description, comments, and relations stay off the list.

### Create a feature

```
POST /api/tickets
{ "title": "Add administration section", "type": "feature",
  "description": "Administration section for operators.",
  "priority": "medium", "created_by": "nick" }
```

→ `201` the ticket. No `created` array. Status is `open`. The three derived keys are null. A body that also sends `feature` or `depends_on` is 400 `invalid_relation`.

Creating a feature creates no stories.

### Create a user story

```
POST /api/tickets
{ "title": "Add user table to administration page", "type": "user_story",
  "feature": "AGT-7", "depends_on": ["AGT-8"],
  "description": "Project: ~/projects/admin\nDone looks like: a user table on that page.",
  "priority": "medium", "labels": ["admin"], "created_by": "nick" }
```

`feature` and `depends_on` may be omitted. Omitting `feature` is an ungrouped story, which is the Phase 5 create plus the new null keys.

One transaction:

1. Insert the story and the four stages (`Design: …`, `Code: …`, `Document: …`, `Test: …`). Stage descriptions point at the story key. Priority, labels, and `created_by` are copied onto the stages. They do not inherit the feature's priority.
2. Insert the seven stage edges: story → each stage at seq 1–4, and code→design, document→code, test→document at seq 1.
3. If `feature` is set, resolve it. Missing → 404 `not_found`. Not a feature → 400 `invalid_relation`. Insert feature → story at `max(seq)+1` on that feature.
4. If `depends_on` is set, each target must be a user story in the same feature (or both ungrouped, when `feature` was omitted). Insert those edges at seq 5, 6, … in array order. Run the cycle check.
5. Re-read the story and the four stages with the shared SELECT and return them.

→ `201` the story (with `feature_key` and `feature_seq`) plus `created` (four stages, each with `story_key`). A failure rolls back the story, the stages, and the new edges.

| Status | Code | When |
| --- | --- | --- |
| 404 | `not_found` | `feature` or a predecessor does not exist |
| 400 | `invalid_relation` | `feature` is not a feature; a predecessor is not a user story; the predecessor is outside that feature (or is in a feature when this story is ungrouped) |
| 400 | `invalid_body` | `depends_on` is not an array, has more than 50 entries, or repeats a target |
| 409 | `dependency_cycle` | the predecessor list cycles |

The story description is where the human names the project path and what done looks like. The feature description is the operator's summary of the group. The agent reads the story.

### Detail

`GET /api/tickets/:idOrKey` returns the ticket, `relations`, and `comments`. `depends_on` rows come first (by `seq`), then `dependent` rows.

When `type` is `feature`, also add `stories`. Omit that key for every other type. `listFeatureStories` is one query for the members and one for their predecessor stories, called only for a feature.

```json
{ "key": "AGT-7", "type": "feature", "title": "Add administration section",
  "status": "open",
  "relations": [
    { "type": "depends_on", "seq": 1, "ticket": { "key": "AGT-8", "type": "user_story" } }
  ],
  "stories": [
    { "seq": 1,
      "ticket": { "key": "AGT-8", "type": "user_story", "title": "Add administration page",
                  "status": "open", "priority": "medium",
                  "feature_key": "AGT-7", "feature_seq": 1, "story_key": null },
      "depends_on": [],
      "stages_complete": 1, "stages_total": 4 }
  ],
  "comments": [] }
```

`stages_complete` counts stage targets that are `done` or `cancelled`. `depends_on` on a story entry lists predecessor stories (`key`, `title`, `status`).

### Update (status changes)

Accepts any non-empty subset of `status`, `title`, `description`, `priority`, `labels`, `updated_by`.

- `type` → 400 `invalid_type` (`type cannot be changed`).
- `feature` or `depends_on` → 400 `invalid_body` (`feature cannot be changed with PATCH; change the feature's depends_on relation`).
- Other unknown keys stay ignored.

**Entry to `done`.** The existing query stays: the first `depends_on` target by `seq, id` that is not `done` or `cancelled`, or 409 `blocked_by_dependencies` (`AGT-9 cannot be done — waiting on AGT-8 (open)`). Do not filter it to stages.

- A stage still waits on the previous stage.
- A story waits on its four stages and on its predecessor stories. Stages have the lower seq, so an open stage is named before an open predecessor.
- A feature waits on every member story. Zero members: the query finds nothing and the PATCH succeeds. A human may close an empty feature. The script will not.
- Leaving `done` is allowed. `cancelled` counts as complete. The gate applies only on entry to `done`.
- Cancelling a feature does not cancel its stories. Those stories are not selected while the feature is `done` or `cancelled`.

**`in_progress` (`story_busy`).** One in-progress **stage** per user story. The parent lookup still requires `s.type = 'user_story'` and locks that row `FOR UPDATE`. Run the sibling scan only when the row being set to `in_progress` is a stage type, and count only that story's stage targets at seq 1–4, excluding the row itself. A predecessor story is not a sibling stage. Setting a story, a feature, or a generic task to `in_progress` does not run the check. The server never writes a feature or a story to `in_progress`; a human may, from the status dropdown, and that status is not the started-signal.

Two stages of the same story still 409. A stage on one story concurrent with a stage on another story in the same feature is 200. A stage on the successor while the predecessor **story** itself is `in_progress` is 200. The message stays `AGT-10 is already in progress on story AGT-8`. Tasks with no story keep last-write-wins. Resume of the same stage succeeds.

### Relations

`target` is an id or a key. `type: "dependent"` is stored reversed. Self is 400 `invalid_body` (`a ticket cannot relate to itself`). Duplicate pair → 409 `duplicate_relation` (`relation already exists`). Duplicate seq → 409 `duplicate_relation` (`seq 2 is already used on this ticket`).

Canonicalize `dependent` first, then apply the rules to `(from, to)` inside the same transaction as the seq lock.

| Canonical from | Canonical to | Result |
| --- | --- | --- |
| `feature` | `user_story` | Membership. |
| `feature` | anything else | 400 `invalid_relation` (`a feature can only depend on a user story`). |
| `user_story` | `user_story` | Predecessor. Seq ≥ 5. |
| `user_story` | its own stage, or a stage with no `story_key` | Repair. Seq must be 1–4. |
| `user_story` | a stage that belongs to another story | 400 `invalid_relation` (`stage AGT-9 belongs to AGT-8`). |
| `user_story` | `feature` | 400 `invalid_relation` (`a user story cannot depend on a feature`). |
| `user_story` | `task` | 400 `invalid_relation` (`a user story can only depend on its stage tasks or another user story`). |
| stage | stage | Allowed. Unchanged stage chain. |
| stage | `user_story` or `feature` | 400 `invalid_relation`. |
| `task` | anything | Allowed. Generic tasks stay unconstrained. `stories/next` ignores them. |

**Membership.** `POST /api/tickets/{feature}/relations` `{ "target": "<story>", "type": "depends_on" }`. The reverse write on the story (`type: "dependent"`, target the feature) stores the same row.

- Same pair, including `move: true` onto the current owner → 409 `duplicate_relation` (`relation already exists`).
- The story already belongs to a different feature and `move` is omitted → 409 `invalid_relation` (`AGT-18 already belongs to AGT-7`). The owner in the message is the feature that has the edge, which is not the feature in the URL.
- Seq defaults to max+1 on the feature. An explicit seq is allowed.

**Move.** Same POST with `"move": true`. One transaction: lock both features and the story, refuse when any story-to-story edge touches the story (409 `invalid_relation`, `AGT-14 has story dependencies — remove them before moving`), delete the old membership row, insert the new one at max+1. The story is never left ungrouped mid-request. `move` on a pair that is not a feature and a user story → 400 `invalid_relation` (`move applies to feature membership only`).

**Detach.** Both of these are the same operation after canonicalization. The guard runs on the canonical edge:

- `DELETE /api/tickets/{feature}/relations` `{ "target": "<story>", "type": "depends_on" }`
- `DELETE /api/tickets/{story}/relations` `{ "target": "<feature>", "type": "dependent" }`

→ 204, and the story is ungrouped. If any story-to-story edge touches the story → 409 `invalid_relation` (`AGT-18 has story dependencies — remove them before detaching`) and nothing is deleted. Sending `depends_on` from the story toward the feature is the existing 404 (`No depends_on relation from {story} to {feature}`). Deleting a story-to-story edge is allowed and is how the operator clears the guard. Deleting a stage edge stays allowed.

**Story predecessor.** `POST /api/tickets/{story}/relations` `{ "target": "<other story>", "type": "depends_on" }`.

- Both stories share a feature, or both have `feature_key` null. Else 400 `invalid_relation` (`AGT-13 cannot depend on AGT-18 — story dependencies must stay inside one feature`).
- Explicit seq 1–4 → 400 `invalid_relation` (`seq 1–4 are reserved for stage tasks`). Omitted seq → `max(COALESCE(MAX(seq), 0), 4) + 1`. Explicit seq ≥ 5 is stored when free.
- Cycle → 409 `dependency_cycle` (`AGT-13 cannot depend on AGT-8 — that would create a cycle`).

**Stage seq.** Omitted seq on a story→stage edge takes the smallest free integer in 1..4. If none is free → 400 `invalid_relation` (`seq 1–4 are all in use`). Explicit seq outside 1–4 → 400 `invalid_relation` (`stage tasks use seq 1–4`). Do not use the predecessor formula for a stage edge. `/next` ignores a stage outside 1–4, and the done-gate does not, so a seq ≥ 5 stage would make the script close a story the gate then rejects.

**Lock order.** Every transaction that locks more than one ticket for membership or a story edge locks the distinct ids in ascending order, then re-checks. That covers attach, move, detach, `createUserStory`, and `createRelation`. Two attaches of one ungrouped story into two features: one 201, and the loser returns 409 `invalid_relation` (`already belongs to`), not 500. An attach of story 8 to feature 30 and a create that names feature 30 and predecessor 8 lock in the same order and write different edges. They do not 409 each other. If story 8 is already in feature 30, the create commits. If story 8 is still ungrouped, the create returns 400 `invalid_relation`.

**Cycles.** Walk `depends_on` edges whose target type is `user_story`. Do not walk stage edges. Do not run the walk for membership. Depth cap 100. `cycles` at depth ≤ 100 is 409 even when `truncated` is also true. `truncated` alone (a depth-100 row that still has an outgoing story edge not on the path) is 400 `invalid_relation` (`dependency chain is too deep`) and does not insert. An empty walk that never reached depth 100 inserts.

### Next story and next task

`GET /api/stories/next` reads only. It does not return a story whose predecessor is open, whose feature is `done` or `cancelled`, or whose own status is `done` or `cancelled`.

**Eligible story.** `user_story`, not `done` or `cancelled`, every predecessor story is `done` or `cancelled`, and the parent feature is missing or is not `done` or `cancelled`.

**Started story.** Any stage target (seq 1–4, stage type) has status other than `open`. A done predecessor does not count. All stages complete and the story still `open` counts as started.

**Started feature.** Any member story is not `open`, or any member is a started story. A human setting the feature itself to `in_progress` does not, by itself, start it.

**Units and rank.** Then priority `high` → `medium` → `low`, then oldest `created_at` of the unit (the feature, or the ungrouped story).

| Rank | Unit |
| --- | --- |
| 0 | Started feature that has an eligible story, or a started ungrouped story |
| 1 | Feature whose members are all `done` or `cancelled` (at least one member) |
| 2 | Unstarted feature that has an eligible story, or an unstarted ungrouped story |

An empty feature is in no rank. Inside the winning feature: started story, then story priority, then `feature_seq`, then story `created_at`. An ungrouped winner is that story.

```json
{ "story": { "key": "AGT-8", "type": "user_story", "feature_key": "AGT-7" },
  "feature": { "key": "AGT-7", "type": "feature", "title": "Add administration section" } }
```

Ungrouped winner: `"feature": null`. Rank 1: `{ "story": null, "feature": { ... }, "close_feature": true }`. Idle: `{ "story": null, "feature": null }`.

A successor with an open predecessor is never selected, even when one of its stages is `in_progress`. The predecessor is resumed. When the predecessor is done again, the successor's `in_progress` stage is resumed. A `done` feature or a `done` story stays out of the queue until a human sets it back to `open`.

`GET /api/tickets/:idOrKey/next` adds `blocked_by` (always an array).

| Ticket type | Counts for `next`, `in_progress`, and `all_complete` | `blocked_by` |
| --- | --- | --- |
| `user_story` | Stage targets at seq 1–4 | Predecessor stories that are not done or cancelled |
| `feature` | Member stories, by membership seq | `[]` |
| anything else | Every `depends_on` target | `[]` |

Story `all_complete` is stages only. Vacuous `true` when a story, stage, or task has no targets. Feature `all_complete` is true only when there is at least one member and every member is `done` or `cancelled`. An empty feature returns `all_complete: false` and `next: null`.

An `in_progress` stage is in both `in_progress` and `next` (resume). A predecessor story must not appear in `in_progress`. Feature `/next` is the membership strip. It is not the agent selector. Do not point `run-next.ts` at it to choose a task.

A story whose stages are done and whose predecessor is open:

```json
{ "ticket": { "key": "AGT-13", "type": "user_story" },
  "in_progress": [], "next": null, "all_complete": true,
  "blocked_by": [ { "key": "AGT-8", "type": "user_story", "status": "open" } ] }
```

`next` is null. Returning the predecessor here is the bug this phase exists to prevent.

### Errors

Codes: `not_found`, `invalid_status`, `invalid_type`, `invalid_body`, `invalid_relation`, `blocked_by_dependencies`, `story_busy`, `duplicate_relation`, `dependency_cycle`, `db_error` (500).

`invalid_relation` is 400 for a bad pair, a reserved seq, a cross-feature predecessor, and a chain past depth 100. It is 409 for "already belongs to another feature", for a move or detach that still has story dependencies, and for the losing side of two membership races. `dependency_cycle` is 409.

### Agent workflow

`npm run next` (`scripts/run-next.ts`) still does not launch an agent. Exit 0 for idle, closed, feature-closed, blocked, busy, and ready. Exit 1 on an unexpected HTTP error, stderr prefixed `[next]`, stdout empty. Every printed object includes `feature` (key or null) and `feature_title` (string or null). Existing fields keep their meanings: `story`, `task`, `type`, `role_file`, `agent`, `resume`, `closed`, `busy`, `in_progress`. `story` in the script is a key. `story` in the API is a summary.

1. `GET /api/stories/next`.
2. `close_feature` → `PATCH` the feature to `done` as `updated_by: system`. Print `{ "story": null, "feature", "feature_title", "feature_closed": true }`. Stop. Do not start another unit in this firing.
3. `story` null → `{ "story": null, "feature": null, "feature_title": null }`.
4. `GET /api/tickets/<story>/next`.
5. `blocked_by` non-empty, or the close PATCH returns 409 `blocked_by_dependencies` → `{ "feature", "feature_title", "story", "blocked": true, "waiting_on" }` and exit 0. `waiting_on` is the key inside `waiting on AGT-n`. Do not retry.
6. `all_complete` and `next` null → `PATCH` the story to `done`. If `feature` is null, print `{ "feature": null, "feature_title": null, "story", "closed": true }` and do not call feature `/next`. If `feature.key` is set, `GET` that feature's `/next` and, when `all_complete`, `PATCH` the feature to `done` and add `"feature_closed": true`. `closed` still means the story was marked done.
7. `in_progress` contains a key other than `next` → `{ "busy": true, "in_progress": [keys] }`.
8. Otherwise print the stage: `task`, `type`, `role_file`, `agent`, `resume` (`next.status === "in_progress"`). A `next.type` outside the four stage types is stderr and exit 1.

The role map is unchanged: `design_task` → `Example usage/roles/designer.md` / `agent:designer`, and the same for coder, documenter, and tester. The agent does that one stage and exits. The run that finishes the last stage marks the story `done`. The script marks the feature `done`. The agent does not. A crash between the story PATCH and the feature PATCH is repaired by the next firing's `close_feature` branch.

On the Phase 6 seed, `npm run next` resumes AGT-10 (code, in progress) on story AGT-8 inside feature AGT-7. It does not pick the higher-priority ungrouped Login page story, and it does not pick the user-table story while the page story is open.

**Generic tasks** (`type: task`) still use label polling. They have no story gate unless someone adds relations.

**Tester failure.** Reopen the at-fault stage (usually code) to `open` and set the test ticket back to `open`. The next firing receives the reopened stage. If `blocked_by` is non-empty, or the story PATCH returns `blocked_by_dependencies`, do not reopen stages and do not close the feature. The script closes the story once the predecessor is done or cancelled. Role files stay as they are. `Example usage/AGENTS.md` gains this sentence, plus `invalid_relation` and `dependency_cycle` (fix the request; do not retry in a loop).

## UI (single page, no framework)

Served at `/` from `public/index.html` + `style.css`. Hash routes stay `#/` and `#/ticket/:idOrKey`. `textContent` / `el()` only. Poll every 5 s, pause while hidden. No new status button. The status `<select>` remains the way to reopen or cancel.

**List (`#/`)**

One request per tick: `GET /api/tickets?limit=200`. Group in the client.

1. **Features.** A `tr.row.row-feature` (click → the feature), then member stories as `tr.row.row-child` ordered by `feature_seq`. A story with `feature_key` is not also a top-level row.
2. **Ungrouped.** Header only when the section has a visible row. Stories with `feature_key` null.
3. **Tasks.** Header for `type = task` and for stage tickets whose `story_key` is null. Stages with `story_key` set are not rows.

Filter tabs still count every ticket in the payload. A hidden in-progress stage can make the In progress count higher than the visible rows. The story row carries the signal: `.pipeline-chip` `{n}/{total}` (done or cancelled stages) and `.progress-chip` `{Design|Code|Document|Test} in progress`. A feature row shows `work in progress` when any descendant stage is in progress. The status badge stays the ticket's own status.

A story row is visible on a status tab when the story matches or any of its stages match. A feature row is visible when the feature matches or any child story is visible. Hide an empty section header.

If the feature fell outside the 200, render a feature row whose title is the key. If a stage's story fell outside the 200, render one synthetic story row (title is the key, hash `#/ticket/{story_key}`) in Ungrouped and attach the stages that did arrive. Chips are incomplete when `total > tickets.length`. `#list-truncated` stays.

List order is the board: features by priority then `created_at`, stories by `feature_seq`, ungrouped stories and tasks by priority then `created_at`. The queue order is `npm run next`.

Rebuild `#ticket-rows` only when a signature of the grouped model changes (feature and child keys, titles, status, priority, seq, chip texts, `updated_at`). Otherwise refresh relative times in place.

**Create form.** Type options, Task first: Task, Feature, User story, Design task, Code task, Document task, Test task.

- Feature hint: `Groups user stories. It does not create stories. Each story you add creates its own design, code, document and test tasks.`
- User story hint stays: `This will also create its design, code, document and test tasks.`
- When the type is `user_story`, show `#f-feature`: `No feature`, then open features as `{key} {title}`. Send `feature` only when one is selected. Do not send `depends_on` from this form.

`.form-row` stays four columns. The feature control sits under the hint.

**Feature detail** (`#/ticket/{feature key}`). Same shell. Add `#d-stories` above relations, only for `type === feature`:

- One `.story-row` per member from `stories`: seq, key, title, status, priority, `{stages_complete} of {stages_total}`, and `depends on AGT-8` with the predecessor's status when `depends_on` is non-empty.
- Empty: `No stories yet — add one below.`
- Hint: order is the sequence number; a dependency is separate; the timer will not start a story until the stories it depends on are done or cancelled; a started story finishes before an earlier one that has not started.
- `#add-story-form`: title, description, priority, `#s-depends` (`None` plus current members). Submit creates a user story with this feature and the selected predecessor. Stay on the page. Toast `Created AGT-14`. Do not rebuild the form on poll. Skip rebuilding the select while it is focused.

Relations stay, including the membership rows. Do not draw the stage pipeline unless `type === user_story`.

**Story detail.** The pipeline is still `depends_on` targets whose type is a stage. Predecessor rows are not stages. Meta shows `Feature AGT-7` (a link) or `No feature`. A predecessor relation row has a Remove button (`DELETE` with `type: "depends_on"`). A `dependent` row whose ticket is a feature has the same button with `{ "target": "<feature>", "type": "dependent" }`. A 409 from the detach guard goes to the toast. No remove button on stage rows. `#story-dep-form` posts `{ target, type: "depends_on" }` with no seq. Candidates are other stories in the same feature, or other ungrouped stories. When a predecessor is not done or cancelled, a hint above the pipeline: `Waiting on {key} ({status}). The timer will not continue this story until that story is done or cancelled.`

**Mobile.** The existing 640px block stacks the form and the pipeline and hides label cells. Child titles indent (28px, 12px under 640px). Story rows and the two new forms stack. No new column.

**Color.** `.badge-type-feature` uses `#ffa657` at the same 14% mix as the other type badges. Section headers are dim and uppercase. Chips reuse `.chip`.

## Key decisions & rationale

| Decision | Rationale |
| --- | --- |
| No ORM; plain SQL in `src/db.ts` | Three tables. Hand-written SQL is clearer at this size. |
| Run TypeScript directly (Node 26 type stripping) | No build step. Union types, not `enum`. A new interface field does not update a hand-written whitelist. |
| Express 5 over Fastify/Hono | Static files plus a few routes. |
| `node --env-file=.env` for config | Built into Node. |
| No auth in v1, bind to `127.0.0.1` | Local tooling. A token check stays in Phase 4. |
| Comments append-only | Agent work trails stay immutable. |
| `labels` for tags, relations for structure | Labels still filter generic tasks. |
| One task per timer run | Local agents have about a 60k context. The role comes from the stage `type`. |
| `feature` is a seventh ticket type | Same container pattern as a user story. One CHECK change. Keys, comments, status, and immutable type already apply. |
| Membership is feature `depends_on` story | The done-gate already means every outgoing `depends_on` is done or cancelled. A column would fork that rule. Ungrouped means no such edge. |
| Story predecessors use seq ≥ 5 | Seq 1–4 are the stages. A second stored relation type was rejected in Phase 5. |
| Story `/next` sees only stages at seq 1–4 | Otherwise the predecessor is returned as the next task and the script treats it as a role. |
| The done-gate sees every outgoing `depends_on` | A story waits on its predecessor. A feature waits on its members. One query. An open stage is named before an open predecessor. |
| Feature `all_complete` is false with zero members | A human PATCH of an empty feature to `done` is 200. The script does not close it. |
| Same feature, or both ungrouped | A cross-feature edge hides the predecessor from the group the operator is looking at. |
| No implicit predecessor from membership seq | Seq is display order. Parallel stories are allowed. The user-table story waits on the page story because that edge was written. |
| Creating a feature creates no stories | The operator adds small stories on purpose. Each story still creates its four stages. |
| Selection: started unit, then a feature ready to close, then unstarted | Finish work that has started, including closing the feature, before a higher-priority unstarted story. Inside a feature: started story, story priority, membership seq, age. An eligible queue pin wins ahead of every rank. |
| A product is its own record, and only a feature has one | An app or a game is not a ticket. Stories and tasks follow the feature for display. Ungrouped stories and loose tasks show only on All products. |
| One queue pin | A human names one feature or one user story. A done, cancelled, or blocked pin stays stored and is skipped. The product dropdown does not change `stories/next`. |
| A blocked successor is never selected | Including when it already has an in-progress stage. `story_busy` stays one in-progress stage per story, counting only stage targets at seq 1–4. |
| The script closes the feature | The tester closes the story. It cannot know whether other stories remain. |
| Script JSON only adds fields | `feature_closed` is separate from `closed`, so "a story was closed" stays unambiguous. |
| List groups from one `GET /api/tickets?limit=200` | Tens of features fit the existing limit. Feature detail uses the `stories` aggregate so the 5s poll is one GET. |
| Feature detail is `#/ticket/:idOrKey` | A feature is a ticket. |
| Done containers stay done until a human reopens them | Same rule as a story whose stage was reopened, one level up. |
| Cancel does not cascade | Stories under a cancelled feature are not selected. Reopen the feature, or detach the stories after removing their predecessors. |
| Resume an `in_progress` stage | The ticket being updated is excluded, so a crashed run does not stall the story. |
| Gate entry to `done` only | The tester reopens a stage. |
| `type` is immutable | Changing type mid-pipeline breaks the role map. |
| No repo column | The story description names the project and what done looks like. |
| No role-file edits | The agent still receives one stage and the story description. |
| No feature flag, no down migration | Local demo. Schema apply is idempotent. Seed wipes. Revert plus reseed is the rollback. |
| Port 4000 default | Avoids collisions with common local services. |

## Phase 7 — Products and the queue pin

A product is an app or a game. It is a row in `products` (`id`, `name`, `description`), not a ticket. Names are unique ignoring case, 1–80 characters. `tickets.product_id` is set only when `type` is `feature` (`tickets_product_feature_check`). Deleting a product sets those features back to no product.

`GET /api/products` returns `{ products }` ordered by name. `POST /api/products` creates one (201). `PATCH /api/products/:id` renames or edits the description. `DELETE /api/products/:id` is 204. A repeated name is 409 `duplicate_product` with message `a product named {name} already exists`.

`POST /api/tickets` with `type: feature` may include `product` (a product id, or null). The same field on any other type is 400 `invalid_body` with message `only a feature can belong to a product`. `PATCH` accepts `product` only on a feature. Unknown ids are 404 `Product {id} does not exist`. Summaries copy `product_id` and `product_name`. Both are null except on a feature that has a product.

`queue_pin` stores one ticket id. `GET /api/queue` and `PUT /api/queue` with `{ ticket, updated_by? }` share one shape: `{ ticket, eligible, reason }`. `ticket` is an id, an `AGT-n` key, or null to clear. A stage or a loose task is 400 `only a feature or a user story can be next`.

Skip reasons, first match: `{key} is {status}` when the pin is done or cancelled; `{key} cannot be next — waiting on {depKey} ({status})` for the open predecessor with the smallest seq; `{featureKey} is {status}` when the story's feature is done or cancelled; `{key} has no story to run` when a pinned feature has no eligible member and is not ready to close. `reason` is null when `eligible` is true. No pin is `{ ticket: null, eligible: true, reason: null }`.

An eligible pin is what `GET /api/stories/next` returns, with `pinned: true`. A pinned feature still uses the inside-feature order (started story, then priority, then membership seq, then age). A pinned feature whose members are all done or cancelled returns `close_feature: true`. A pinned story returns that story, and its feature when it has one. An ineligible pin is left in place and the Phase 6 rank runs, without `pinned`. `npm run next` copies `pinned: true` onto the printed object. It still does not launch an agent.

The list keeps one `GET /api/tickets?limit=200` and filters in the browser. Defaults, restored on reload: All products, type All, status Active (open or in progress). The product dropdown lists products. The type dropdown is All, Feature, User story, or Tasks. A chosen product shows that product's features and their stories. Ungrouped stories and loose tasks stay on All products. Type Feature hides child rows but keeps a feature visible when a child matches the status filter. Type User story shows story rows under a feature header. Type Tasks shows `type: task` only. Tasks under a chosen product show `Tasks are not grouped by product.`

Feature and user-story rows, and those detail pages, have Make next / Clear next. The pinned row shows a Next badge even when the pin is skipped; the detail page shows `reason`. The new-ticket form sends `product` only when the type is Feature. Feature detail can change the product. A story under a feature shows the product as text. An ungrouped story has no product line.

## Seed (Phase 6 target)

Wipe-and-reseed. AGT-1…6 stay the generic tasks, including AGT-2 in progress and comments 1–4. Replace the Login-page pipeline with the administration feature, and keep one ungrouped story so selection is visible.

| Key | Type | Title | Status | Notes |
| --- | --- | --- | --- | --- |
| AGT-7 | `feature` | Add administration section | open, medium | label `admin`. About 10h old. Product Admin console. |
| AGT-8 | `user_story` | Add administration page | open, medium | member seq 1. `Project: ~/projects/admin`. |
| AGT-9 | `design_task` | Design: Add administration page | done | Designer comment about `/admin`, a heading, and an empty main region. |
| AGT-10 | `code_task` | Code: Add administration page | in progress | **Resume target.** Coder comment about `/admin`, not a login form. |
| AGT-11 | `document_task` | Document: Add administration page | open | |
| AGT-12 | `test_task` | Test: Add administration page | open | |
| AGT-13 | `user_story` | Add user table to administration page | open | member seq 2. Depends on AGT-8 at seq 5. |
| AGT-14…17 | the four stages of AGT-13 | open | |
| AGT-18 | `user_story` | Login page | open, high | Ungrouped. All stages open. About 6h old. Label `login`. |
| AGT-19…22 | the four stages of AGT-18 | open, high | |

22 tickets: 16 open, 2 in progress (AGT-2, AGT-10), 3 done (AGT-1, AGT-5, AGT-9), 1 cancelled (AGT-6). 6 comments. 24 relations. Products: Admin console (AGT-7) and Sample game (no features). The queue pin is empty. `setval` to `max(id)` leaves the next ticket at AGT-23 and the next comment at 7.

`GET /api/stories/next` on this seed returns AGT-8 inside AGT-7, with no `pinned` field. AGT-13 is blocked. AGT-18 is unstarted and loses to the started feature. AGT-2 is a task and is not a story. `npm run seed` loads this set.

## Planned file layout

```
ticket-system/
├── README.md
├── docs/design.md         # ← you are here (Phase 6 and Phase 7; implemented in the working tree)
├── docs/plan.md
├── handover.md
├── schema.sql
├── .env.example
├── package.json
├── tsconfig.json
├── scripts/
│   ├── apply-schema.ts
│   ├── seed.ts            # AGT-1…22
│   └── run-next.ts
├── src/
│   ├── server.ts
│   ├── db.ts
│   └── types.ts
└── public/
    ├── index.html
    └── style.css
```

## Future extensions (not in Phase 6)

- Optional `API_TOKEN` bearer auth for `/api/*` (Phase 4)
- Small TypeScript agent client over `GET /api/stories/next` and `GET /api/tickets/:id/next`, using the Phase 6 JSON (`feature`, `close_feature`, `blocked_by`)
- SSE `GET /api/events`
- Markdown rendering, attachments, per-ticket agent assignment
- Nested features, a story under a story, or stages that contain tickets
