-- Ticket system schema (see docs/design.md). Idempotent — safe to re-run.
-- CREATE covers fresh databases; ALTER adds columns/tables on databases created before Phase 5.

CREATE TABLE IF NOT EXISTS tickets (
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
  labels      TEXT[] NOT NULL DEFAULT '{}',    -- free-form tags; story structure lives in ticket_relations
  created_by  TEXT NOT NULL DEFAULT 'system',  -- human name or agent id, e.g. 'agent:coder'
  updated_by  TEXT NOT NULL DEFAULT 'system',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Existing databases: CREATE TABLE IF NOT EXISTS will not add the column.
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'task'
  CHECK (type IN (
    'task', 'user_story', 'feature',
    'design_task', 'code_task', 'document_task', 'test_task'));

-- CREATE TABLE / ADD COLUMN do not replace a CHECK that already exists.
-- Drop every tickets check that mentions user_story (status and priority do not),
-- then add the named check. Safe to run twice: the new definition still matches.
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

CREATE TABLE IF NOT EXISTS comments (
  id         BIGSERIAL PRIMARY KEY,
  ticket_id  BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author     TEXT NOT NULL,                    -- 'nick' or 'agent:coder'
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per dependency. `from` waits on `to`. A `dependent` edge is this row read backwards.
CREATE TABLE IF NOT EXISTS ticket_relations (
  id             BIGSERIAL PRIMARY KEY,
  from_ticket_id BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  to_ticket_id   BIGINT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  relation_type  TEXT   NOT NULL DEFAULT 'depends_on' CHECK (relation_type IN ('depends_on')),
  seq            INT    NOT NULL DEFAULT 1, -- order among a ticket's depends_on targets
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (from_ticket_id, to_ticket_id), -- one edge per pair
  UNIQUE (from_ticket_id, seq)           -- total order → "first incomplete" is well-defined
);

CREATE INDEX IF NOT EXISTS tickets_status_idx  ON tickets (status);
CREATE INDEX IF NOT EXISTS comments_ticket_idx ON comments (ticket_id, created_at);
CREATE INDEX IF NOT EXISTS relations_from_idx ON ticket_relations (from_ticket_id, seq);
CREATE INDEX IF NOT EXISTS relations_to_idx   ON ticket_relations (to_ticket_id);

-- A product is an app or a game. Only a feature may reference one.
CREATE TABLE IF NOT EXISTS products (
  id          BIGSERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS products_name_lower_idx ON products (lower(name));

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS product_id BIGINT REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_product_feature_check;
ALTER TABLE tickets ADD CONSTRAINT tickets_product_feature_check
  CHECK (product_id IS NULL OR type = 'feature');

-- One pin. The human names the feature or user story the timer should run next.
CREATE TABLE IF NOT EXISTS queue_pin (
  id         SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  ticket_id  BIGINT REFERENCES tickets (id) ON DELETE SET NULL,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO queue_pin (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
