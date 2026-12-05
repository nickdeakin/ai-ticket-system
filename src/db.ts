import pg from 'pg';
import {
  RuleError,
  STAGE_TYPES,
  type Comment,
  type CreateCommentInput,
  type CreateProductInput,
  type CreateRelationInput,
  type CreateStoryResult,
  type CreateTicketInput,
  type FeatureStory,
  type ListTicketsQuery,
  type NextResult,
  type Product,
  type QueueState,
  type Relation,
  type StageType,
  type StoryNextResult,
  type Ticket,
  type TicketPriority,
  type TicketStatus,
  type TicketSummary,
  type TicketType,
  type UpdateProductInput,
  type UpdateTicketInput,
} from './types.ts';

const envUrl = process.env.DATABASE_URL;
if (!envUrl) {
  console.error('DATABASE_URL is not set — copy .env.example to .env and fill it in.');
  process.exit(1);
}

// Re-assert the narrowed type: top-level narrowing does not propagate into
// hoisted function declarations, so functions read this `string`-typed const.
const connectionString: string = envUrl;

export const pool = new pg.Pool({ connectionString, max: 5 });

pool.on('error', (err) => {
  console.error('[db] idle client error:', err.message);
});

/** Round-trip check used by GET /api/health. */
export async function checkDatabase(): Promise<{ now: string }> {
  const { rows } = await pool.query('SELECT now() AS now');
  return { now: (rows[0].now as Date).toISOString() };
}

/**
 * Startup gate: the database must be reachable AND the schema applied, or we
 * fail fast with a clear error instead of serving 503s on every request.
 * Throws an Error whose message is safe to print verbatim (password masked).
 */
export async function assertDatabaseReady(): Promise<void> {
  try {
    await pool.query('SELECT now()');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `cannot reach the database at ${connectionString.replace(/:[^:@/]*@/, ':***@')}\n` +
        `  ${message}\n` +
        'Is Postgres running? Check DATABASE_URL in .env, then try `npm run db:schema`.',
    );
  }

  const { rows } = await pool.query(
    `SELECT to_regclass('public.tickets') AS tickets,
            to_regclass('public.comments') AS comments,
            to_regclass('public.ticket_relations') AS ticket_relations,
            to_regclass('public.products') AS products,
            to_regclass('public.queue_pin') AS queue_pin,
            EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'tickets' AND column_name = 'type'
            ) AS has_type,
            EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'tickets' AND column_name = 'product_id'
            ) AS has_product`,
  );
  const missing = [
    rows[0].tickets ? '' : 'tickets',
    rows[0].comments ? '' : 'comments',
    rows[0].ticket_relations ? '' : 'ticket_relations',
    rows[0].products ? '' : 'products',
    rows[0].queue_pin ? '' : 'queue_pin',
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`database is reachable but missing table(s): ${missing.join(', ')} — run \`npm run db:schema\` first.`);
  }
  if (!rows[0].has_type) {
    throw new Error('database is reachable but the schema is out of date (tickets.type) — run `npm run db:schema`.');
  }
  if (!rows[0].has_product) {
    throw new Error('database is reachable but the schema is out of date (tickets.product_id) — run `npm run db:schema`.');
  }

  const check = await pool.query(
    `SELECT pg_get_constraintdef(con.oid) AS def
     FROM pg_constraint con
     JOIN pg_class rel ON rel.oid = con.conrelid
     JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'public'
       AND rel.relname = 'tickets'
       AND con.conname = 'tickets_type_check'`,
  );
  const def = check.rows[0] ? String(check.rows[0].def) : '';
  if (!def.includes('feature')) {
    throw new Error(
      'database is reachable but the schema is out of date (tickets.type feature) — run `npm run db:schema`.',
    );
  }
}

// ---------------------------------------------------------------------------
// Row mappers. pg decodes int8 (BIGSERIAL) as string, so ids are converted
// explicitly here rather than via a global type parser.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;
type Queryable = pg.Pool | pg.PoolClient;

/** Shared column list. Laterals supply feature_key, feature_seq, and story_key. */
const TICKET_COLUMNS = `
  t.id, t.key, t.title, t.description, t.status, t.priority, t.type,
  t.labels, t.created_by, t.updated_by, t.created_at, t.updated_at,
  t.product_id, prod.name AS product_name,
  feat.feature_key, feat.feature_seq, st.story_key`;

const TICKET_LATERALS = `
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
LEFT JOIN products prod ON prod.id = t.product_id`;

const STAGE_SQL = `('design_task', 'code_task', 'document_task', 'test_task')`;

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapTicket(row: Row): Ticket {
  return {
    id: Number(row.id),
    key: String(row.key ?? ''),
    title: String(row.title ?? ''),
    description: row.description === undefined ? '' : String(row.description),
    status: row.status as TicketStatus,
    priority: row.priority as TicketPriority,
    type: (row.type as TicketType) ?? 'task',
    labels: (row.labels ?? []) as string[],
    feature_key: row.feature_key == null ? null : String(row.feature_key),
    feature_seq: row.feature_seq == null ? null : Number(row.feature_seq),
    story_key: row.story_key == null ? null : String(row.story_key),
    product_id: row.product_id == null ? null : Number(row.product_id),
    product_name: row.product_name == null ? null : String(row.product_name),
    created_by: row.created_by === undefined ? 'system' : String(row.created_by),
    updated_by: row.updated_by === undefined ? 'system' : String(row.updated_by),
    created_at: iso(row.created_at as Date | string),
    updated_at: iso(row.updated_at as Date | string),
  };
}

function toSummary(t: Ticket): TicketSummary {
  return {
    id: t.id,
    key: t.key,
    title: t.title,
    status: t.status,
    priority: t.priority,
    type: t.type,
    labels: t.labels,
    feature_key: t.feature_key,
    feature_seq: t.feature_seq,
    story_key: t.story_key,
    product_id: t.product_id,
    product_name: t.product_name,
    created_at: t.created_at,
    updated_at: t.updated_at,
  };
}

function mapComment(row: Row): Comment {
  return {
    id: Number(row.id),
    ticket_id: Number(row.ticket_id),
    author: String(row.author ?? ''),
    body: String(row.body ?? ''),
    created_at: iso(row.created_at as Date | string),
  };
}

const STAGE_LABEL: Record<StageType, string> = {
  design_task: 'design',
  code_task: 'code',
  document_task: 'document',
  test_task: 'test',
};

function isStage(type: string): type is StageType {
  return (STAGE_TYPES as readonly string[]).includes(type);
}

function stageDescription(storyKey: string, position: number, stage: StageType): string {
  const name = STAGE_LABEL[stage];
  return (
    `Stage ${position} of 4 (${name}) for ${storyKey}.\n` +
    `Read the story description on ${storyKey} for the project to change and what done looks like.`
  );
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code: string }).code === '23505';
}

function duplicateRelationError(err: unknown, seq: number): RuleError {
  const constraint = (err as { constraint?: string }).constraint ?? '';
  const message = constraint.includes('seq')
    ? `seq ${seq} is already used on this ticket`
    : 'relation already exists';
  return new RuleError(409, 'duplicate_relation', message);
}

const PRIO_RANK: Record<TicketPriority, number> = { high: 0, medium: 1, low: 2 };

function isClosed(status: TicketStatus): boolean {
  return status === 'done' || status === 'cancelled';
}

async function readTicketById(db: Queryable, id: number): Promise<Ticket | null> {
  const { rows } = await db.query(
    `SELECT ${TICKET_COLUMNS} FROM tickets t ${TICKET_LATERALS} WHERE t.id = $1`,
    [id],
  );
  return rows[0] ? mapTicket(rows[0]) : null;
}

async function readTicketsByIds(db: Queryable, ids: number[]): Promise<Ticket[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query(
    `SELECT ${TICKET_COLUMNS} FROM tickets t ${TICKET_LATERALS} WHERE t.id = ANY($1::bigint[])`,
    [ids],
  );
  const byId = new Map(rows.map((row) => [Number(row.id), mapTicket(row)]));
  return ids.flatMap((id) => {
    const ticket = byId.get(id);
    return ticket ? [ticket] : [];
  });
}

async function findTicketOn(db: Queryable, idOrKey: string): Promise<Ticket | null> {
  const numeric = /^\d+$/.test(idOrKey);
  const { rows } = await db.query(
    `SELECT ${TICKET_COLUMNS}
     FROM tickets t
     ${TICKET_LATERALS}
     WHERE ${numeric ? 't.id = $1::bigint' : 't.key = $1'}
     LIMIT 1`,
    [idOrKey],
  );
  return rows[0] ? mapTicket(rows[0]) : null;
}

/** Lock these tickets in ascending id order so two writers cannot deadlock. */
async function lockTickets(db: Queryable, ids: number[]): Promise<void> {
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id)).sort((a, b) => a - b);
  if (unique.length === 0) return;
  await db.query(`SELECT id FROM tickets WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE`, [unique]);
}

async function featureParentId(db: Queryable, storyId: number): Promise<number | null> {
  const { rows } = await db.query(
    `SELECT f.id
     FROM ticket_relations r
     JOIN tickets f ON f.id = r.from_ticket_id AND f.type = 'feature'
     WHERE r.to_ticket_id = $1
     ORDER BY r.id
     LIMIT 1`,
    [storyId],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

async function nextSeq(db: Queryable, fromId: number): Promise<number> {
  const { rows } = await db.query(
    `SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM ticket_relations WHERE from_ticket_id = $1`,
    [fromId],
  );
  return Number(rows[0].seq);
}

async function insertEdge(db: Queryable, fromId: number, toId: number, seq: number): Promise<void> {
  try {
    await db.query(
      `INSERT INTO ticket_relations (from_ticket_id, to_ticket_id, relation_type, seq)
       VALUES ($1, $2, 'depends_on', $3)`,
      [fromId, toId, seq],
    );
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    throw duplicateRelationError(err, seq);
  }
}

async function hasStoryDependency(db: Queryable, storyId: number): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1
     FROM ticket_relations r
     JOIN tickets a ON a.id = r.from_ticket_id AND a.type = 'user_story'
     JOIN tickets b ON b.id = r.to_ticket_id AND b.type = 'user_story'
     WHERE r.from_ticket_id = $1 OR r.to_ticket_id = $1
     LIMIT 1`,
    [storyId],
  );
  return Boolean(rows[0]);
}

/**
 * Walk story→story depends_on edges from `toId`. A path back to `fromId` is a cycle.
 * A chain that is still going at depth 100, with no cycle, is too deep to insert.
 */
async function assertNoStoryCycle(
  db: Queryable,
  fromId: number,
  toId: number,
  fromKey: string,
  toKey: string,
): Promise<void> {
  const { rows } = await db.query(
    `WITH RECURSIVE walk AS (
       SELECT $2::bigint AS id,
              1 AS depth,
              ARRAY[$1::bigint, $2::bigint] AS path,
              ($2::bigint = $1::bigint) AS is_cycle
       UNION ALL
       SELECT nxt.id,
              w.depth + 1,
              w.path || nxt.id,
              (nxt.id = ANY (w.path)) AS is_cycle
       FROM walk w
       JOIN ticket_relations r ON r.from_ticket_id = w.id
       JOIN tickets nxt ON nxt.id = r.to_ticket_id AND nxt.type = 'user_story'
       WHERE w.is_cycle = false
         AND w.depth < 100
     )
     SELECT
       COALESCE(bool_or(is_cycle), false) AS cycles,
       COALESCE(bool_or(
         depth = 100 AND EXISTS (
           SELECT 1
           FROM ticket_relations r
           JOIN tickets nxt ON nxt.id = r.to_ticket_id AND nxt.type = 'user_story'
           WHERE r.from_ticket_id = walk.id
             AND NOT (nxt.id = ANY (walk.path))
         )
       ), false) AS truncated
     FROM walk`,
    [fromId, toId],
  );
  const cycles = rows[0]?.cycles === true;
  const truncated = rows[0]?.truncated === true;
  if (cycles) {
    throw new RuleError(
      409,
      'dependency_cycle',
      `${fromKey} cannot depend on ${toKey} — that would create a cycle`,
    );
  }
  if (truncated) {
    throw new RuleError(400, 'invalid_relation', 'dependency chain is too deep');
  }
}

async function insertTicket(db: Queryable, input: CreateTicketInput & { type: TicketType }): Promise<Ticket> {
  const actor = input.created_by ?? 'system';
  // The key (AGT-<id>) depends on the id, so take a sequence value first and
  // insert with it explicitly. A failed insert may leave a gap in the sequence —
  // acceptable for a local tool (Jira behaves the same way). nextval is not
  // rolled back with the transaction.
  const { rows } = await db.query(
    `WITH nid AS (SELECT nextval('tickets_id_seq')::bigint AS id)
     INSERT INTO tickets (id, key, title, description, status, priority, type, labels, created_by, updated_by, product_id)
     SELECT n.id, 'AGT-' || n.id, $1, $2, 'open', $3, $4, $5, $6, $6, $7
     FROM nid n
     RETURNING id`,
    [
      input.title,
      input.description ?? '',
      input.priority ?? 'medium',
      input.type,
      input.labels ?? [],
      actor,
      input.product ?? null,
    ],
  );
  const ticket = await readTicketById(db, Number(rows[0].id));
  if (!ticket) throw new RuleError(500, 'db_error', 'ticket was inserted but could not be read back');
  return ticket;
}

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

async function assertProduct(db: Queryable, id: number): Promise<void> {
  const { rows } = await db.query('SELECT 1 FROM products WHERE id = $1', [id]);
  if (!rows[0]) throw new RuleError(404, 'not_found', `Product ${id} does not exist`);
}

export async function createTicket(input: CreateTicketInput): Promise<Ticket | CreateStoryResult> {
  const type = input.type ?? 'task';
  if (input.product != null && type !== 'feature') {
    throw new RuleError(400, 'invalid_body', 'only a feature can belong to a product');
  }
  if (type === 'feature' && (input.feature !== undefined || input.depends_on !== undefined)) {
    throw new RuleError(400, 'invalid_relation', 'a feature cannot set feature or depends_on');
  }
  if (type === 'user_story') return createUserStory(input);
  if (input.feature !== undefined || input.depends_on !== undefined) {
    throw new RuleError(400, 'invalid_relation', 'feature and depends_on are only valid when creating a user story');
  }
  if (type === 'feature' && input.product != null) await assertProduct(pool, input.product);
  return insertTicket(pool, { ...input, type });
}

/** Insert a user story, its four stages, and any feature or predecessor edges, in one transaction. */
async function createUserStory(input: CreateTicketInput): Promise<CreateStoryResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let feature: Ticket | null = null;
    if (input.feature !== undefined) {
      feature = await findTicketOn(client, input.feature);
      if (!feature) throw new RuleError(404, 'not_found', `Ticket ${input.feature} does not exist`);
      if (feature.type !== 'feature') {
        throw new RuleError(400, 'invalid_relation', `${feature.key} is not a feature`);
      }
    }

    const predecessors: Ticket[] = [];
    for (const ref of input.depends_on ?? []) {
      const pred = await findTicketOn(client, ref);
      if (!pred) throw new RuleError(404, 'not_found', `Ticket ${ref} does not exist`);
      predecessors.push(pred);
    }

    const lockIds = [
      ...(feature ? [feature.id] : []),
      ...predecessors.map((p) => p.id),
    ];
    for (const pred of predecessors) {
      const parent = await featureParentId(client, pred.id);
      if (parent !== null) lockIds.push(parent);
    }
    await lockTickets(client, lockIds);

    if (feature) {
      const again = await readTicketById(client, feature.id);
      if (!again) throw new RuleError(404, 'not_found', `Ticket ${feature.key} does not exist`);
      if (again.type !== 'feature') throw new RuleError(400, 'invalid_relation', `${again.key} is not a feature`);
      feature = again;
    }
    for (let i = 0; i < predecessors.length; i++) {
      const again = await readTicketById(client, predecessors[i].id);
      if (!again) throw new RuleError(404, 'not_found', `Ticket ${predecessors[i].key} does not exist`);
      predecessors[i] = again;
    }

    const story = await insertTicket(client, { ...input, type: 'user_story' });
    await lockTickets(client, [story.id]);

    const createdIds: number[] = [];
    for (let i = 0; i < STAGE_TYPES.length; i++) {
      const stage = STAGE_TYPES[i];
      const position = i + 1;
      const row = await insertTicket(client, {
        title: `${STAGE_LABEL[stage][0].toUpperCase()}${STAGE_LABEL[stage].slice(1)}: ${story.title}`,
        description: stageDescription(story.key, position, stage),
        priority: story.priority,
        type: stage,
        labels: story.labels,
        created_by: story.created_by,
      });
      createdIds.push(row.id);
    }

    for (let i = 0; i < createdIds.length; i++) {
      await insertEdge(client, story.id, createdIds[i], i + 1);
    }
    for (let i = 1; i < createdIds.length; i++) {
      await insertEdge(client, createdIds[i], createdIds[i - 1], 1);
    }

    const intendedFeature = feature ? feature.key : null;
    for (const pred of predecessors) {
      if (pred.type !== 'user_story') {
        throw new RuleError(400, 'invalid_relation', `${pred.key} is not a user story`);
      }
      if (pred.id === story.id) throw new RuleError(400, 'invalid_body', 'a ticket cannot relate to itself');
      if (pred.feature_key !== intendedFeature) {
        throw new RuleError(
          400,
          'invalid_relation',
          `${story.key} cannot depend on ${pred.key} — story dependencies must stay inside one feature`,
        );
      }
    }

    if (feature) {
      const seq = await nextSeq(client, feature.id);
      await insertEdge(client, feature.id, story.id, seq);
    }

    for (let i = 0; i < predecessors.length; i++) {
      const pred = predecessors[i];
      await assertNoStoryCycle(client, story.id, pred.id, story.key, pred.key);
      await insertEdge(client, story.id, pred.id, 5 + i);
    }

    const storyOut = await readTicketById(client, story.id);
    const created = await readTicketsByIds(client, createdIds);
    if (!storyOut) throw new RuleError(500, 'db_error', 'story was inserted but could not be read back');

    await client.query('COMMIT');
    return { ...storyOut, created };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function listTickets(
  q: ListTicketsQuery,
): Promise<{ tickets: TicketSummary[]; total: number }> {
  // count(*) OVER () is computed before LIMIT, so `total` reflects the full
  // filtered set even when only a page is returned.
  const { rows } = await pool.query(
    `SELECT ${TICKET_COLUMNS}, count(*) OVER () AS total
     FROM tickets t
     ${TICKET_LATERALS}
     WHERE ($1::text[] IS NULL OR t.status = ANY ($1))
       AND ($2::text IS NULL OR $2 = ANY (t.labels))
       AND ($3::text IS NULL OR t.type = $3)
     ORDER BY CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
              t.created_at ASC
     LIMIT $4`,
    [q.status ?? null, q.label ?? null, q.type ?? null, q.limit],
  );
  const tickets = rows.map((r) => toSummary(mapTicket(r)));
  return { tickets, total: rows.length > 0 ? Number(rows[0].total) : 0 };
}

/** Looks a ticket up by numeric id or AGT-n key. Returns null when missing. */
export async function findTicket(idOrKey: string): Promise<Ticket | null> {
  return findTicketOn(pool, idOrKey);
}

export async function updateTicket(id: number, input: UpdateTicketInput): Promise<Ticket | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM tickets WHERE id = $1 FOR UPDATE', [id]);
    if (!current.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    const ticket = mapTicket(current.rows[0]);

    // Gate entry to `done` only. Leaving `done` (the tester reopens a stage) stays free.
    // Every outgoing depends_on counts, including predecessor stories and feature members.
    if (input.status === 'done' && ticket.status !== 'done') {
      const blocked = await client.query(
        `SELECT t.key, t.status
         FROM ticket_relations r
         JOIN tickets t ON t.id = r.to_ticket_id
         WHERE r.from_ticket_id = $1
           AND t.status NOT IN ('done', 'cancelled')
         ORDER BY r.seq, r.id
         LIMIT 1`,
        [id],
      );
      if (blocked.rows[0]) {
        throw new RuleError(
          409,
          'blocked_by_dependencies',
          `${ticket.key} cannot be done — waiting on ${blocked.rows[0].key} (${blocked.rows[0].status})`,
        );
      }
    }

    // One in_progress stage per user story. Count only stage targets at seq 1–4,
    // and only when the row being updated is itself a stage. Resume of the same
    // stage is allowed because the row is excluded.
    if (input.status === 'in_progress' && isStage(ticket.type)) {
      const stories = await client.query(
        `SELECT s.id, s.key
         FROM ticket_relations r
         JOIN tickets s ON s.id = r.from_ticket_id
         WHERE r.to_ticket_id = $1 AND s.type = 'user_story'
         FOR UPDATE OF s`,
        [id],
      );
      for (const story of stories.rows) {
        const busy = await client.query(
          `SELECT t.key
           FROM ticket_relations r
           JOIN tickets t ON t.id = r.to_ticket_id
           WHERE r.from_ticket_id = $1
             AND r.seq BETWEEN 1 AND 4
             AND t.type IN ${STAGE_SQL}
             AND t.id <> $2
             AND t.status = 'in_progress'
           LIMIT 1`,
          [story.id, id],
        );
        if (busy.rows[0]) {
          throw new RuleError(
            409,
            'story_busy',
            `${busy.rows[0].key} is already in progress on story ${story.key}`,
          );
        }
      }
    }

    const assignments: string[] = [];
    const params: unknown[] = [];
    const set = (column: string, value: unknown): void => {
      params.push(value);
      assignments.push(`${column} = $${params.length}`);
    };

    if (input.product !== undefined) {
      if (ticket.type !== 'feature') {
        throw new RuleError(400, 'invalid_body', 'only a feature can belong to a product');
      }
      if (input.product !== null) await assertProduct(client, input.product);
      set('product_id', input.product);
    }
    if (input.status !== undefined) set('status', input.status);
    if (input.title !== undefined) set('title', input.title);
    if (input.description !== undefined) set('description', input.description);
    if (input.priority !== undefined) set('priority', input.priority);
    if (input.labels !== undefined) set('labels', input.labels);
    if (input.updated_by !== undefined) set('updated_by', input.updated_by);
    assignments.push('updated_at = now()');

    await client.query(
      `UPDATE tickets SET ${assignments.join(', ')} WHERE id = $${params.length + 1}`,
      [...params, id],
    );
    const updated = await readTicketById(client, id);
    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Members of a feature, plus their predecessor stories and stage counts. */
export async function listFeatureStories(featureId: number): Promise<FeatureStory[]> {
  const { rows } = await pool.query(
    `SELECT r.seq AS membership_seq,
            ${TICKET_COLUMNS},
            (SELECT count(*)::int
             FROM ticket_relations sr
             JOIN tickets stg ON stg.id = sr.to_ticket_id
             WHERE sr.from_ticket_id = t.id
               AND sr.seq BETWEEN 1 AND 4
               AND stg.type IN ${STAGE_SQL}) AS stages_total,
            (SELECT count(*)::int
             FROM ticket_relations sr
             JOIN tickets stg ON stg.id = sr.to_ticket_id
             WHERE sr.from_ticket_id = t.id
               AND sr.seq BETWEEN 1 AND 4
               AND stg.type IN ${STAGE_SQL}
               AND stg.status IN ('done', 'cancelled')) AS stages_complete
     FROM ticket_relations r
     JOIN tickets t ON t.id = r.to_ticket_id AND t.type = 'user_story'
     ${TICKET_LATERALS}
     WHERE r.from_ticket_id = $1
     ORDER BY r.seq, r.id`,
    [featureId],
  );
  if (rows.length === 0) return [];

  const ids = rows.map((row) => Number(row.id));
  const preds = await pool.query(
    `SELECT r.from_ticket_id AS story_id, p.key, p.title, p.status
     FROM ticket_relations r
     JOIN tickets p ON p.id = r.to_ticket_id AND p.type = 'user_story'
     WHERE r.from_ticket_id = ANY($1::bigint[])
     ORDER BY r.seq, r.id`,
    [ids],
  );
  const byStory = new Map<number, FeatureStory['depends_on']>();
  for (const row of preds.rows) {
    const storyId = Number(row.story_id);
    const list = byStory.get(storyId) ?? [];
    list.push({
      key: String(row.key),
      title: String(row.title),
      status: row.status as TicketStatus,
    });
    byStory.set(storyId, list);
  }

  return rows.map((row) => ({
    seq: Number(row.membership_seq),
    ticket: toSummary(mapTicket(row)),
    depends_on: byStory.get(Number(row.id)) ?? [],
    stages_complete: Number(row.stages_complete),
    stages_total: Number(row.stages_total),
  }));
}

// ---------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------

/** Both directions. `depends_on` rows come first, ordered by seq; then `dependent` rows. */
export async function listRelations(ticketId: number): Promise<Relation[]> {
  const { rows } = await pool.query(
    `SELECT 'depends_on' AS view_type, r.seq AS relation_seq, r.id AS rel_id, ${TICKET_COLUMNS}
     FROM ticket_relations r
     JOIN tickets t ON t.id = r.to_ticket_id
     ${TICKET_LATERALS}
     WHERE r.from_ticket_id = $1
     UNION ALL
     SELECT 'dependent' AS view_type, r.seq AS relation_seq, r.id AS rel_id, ${TICKET_COLUMNS}
     FROM ticket_relations r
     JOIN tickets t ON t.id = r.from_ticket_id
     ${TICKET_LATERALS}
     WHERE r.to_ticket_id = $1
     ORDER BY view_type DESC, relation_seq, rel_id`,
    [ticketId],
  );
  // view_type DESC puts 'depends_on' before 'dependent' (alphabetical).
  return rows.map((row) => ({
    type: row.view_type === 'dependent' ? 'dependent' : 'depends_on',
    seq: Number(row.relation_seq),
    ticket: toSummary(mapTicket(row)),
  }));
}

async function writeMembership(
  db: Queryable,
  feature: Ticket,
  story: Ticket,
  input: CreateRelationInput,
): Promise<void> {
  const ownerId = await featureParentId(db, story.id);
  const owner = ownerId === null ? null : await readTicketById(db, ownerId);

  const existing = await db.query(
    `SELECT 1 FROM ticket_relations WHERE from_ticket_id = $1 AND to_ticket_id = $2`,
    [feature.id, story.id],
  );
  if (existing.rows[0]) {
    throw new RuleError(409, 'duplicate_relation', 'relation already exists');
  }

  if (owner && owner.id !== feature.id) {
    if (!input.move) {
      throw new RuleError(409, 'invalid_relation', `${story.key} already belongs to ${owner.key}`);
    }
    if (await hasStoryDependency(db, story.id)) {
      throw new RuleError(
        409,
        'invalid_relation',
        `${story.key} has story dependencies — remove them before moving`,
      );
    }
    await db.query(`DELETE FROM ticket_relations WHERE from_ticket_id = $1 AND to_ticket_id = $2`, [
      owner.id,
      story.id,
    ]);
    await insertEdge(db, feature.id, story.id, await nextSeq(db, feature.id));
    return;
  }

  const seq = input.seq ?? (await nextSeq(db, feature.id));
  await insertEdge(db, feature.id, story.id, seq);
}

async function writePredecessor(db: Queryable, from: Ticket, to: Ticket, explicitSeq: number | undefined): Promise<void> {
  if (from.feature_key !== to.feature_key) {
    throw new RuleError(
      400,
      'invalid_relation',
      `${from.key} cannot depend on ${to.key} — story dependencies must stay inside one feature`,
    );
  }
  let seq: number;
  if (explicitSeq !== undefined) {
    if (explicitSeq <= 4) {
      throw new RuleError(400, 'invalid_relation', 'seq 1–4 are reserved for stage tasks');
    }
    seq = explicitSeq;
  } else {
    const { rows } = await db.query(
      `SELECT GREATEST(COALESCE(MAX(seq), 0), 4) + 1 AS seq
       FROM ticket_relations WHERE from_ticket_id = $1`,
      [from.id],
    );
    seq = Number(rows[0].seq);
  }
  await assertNoStoryCycle(db, from.id, to.id, from.key, to.key);
  await insertEdge(db, from.id, to.id, seq);
}

/** Smallest free integer in 1..4. An explicit seq outside that range is rejected. */
async function stageSeq(db: Queryable, fromId: number, explicit: number | undefined): Promise<number> {
  if (explicit !== undefined) {
    if (explicit < 1 || explicit > 4) {
      throw new RuleError(400, 'invalid_relation', 'stage tasks use seq 1–4');
    }
    return explicit;
  }
  const { rows } = await db.query(
    `SELECT seq FROM ticket_relations WHERE from_ticket_id = $1 AND seq BETWEEN 1 AND 4`,
    [fromId],
  );
  const used = new Set(rows.map((row) => Number(row.seq)));
  for (let seq = 1; seq <= 4; seq++) {
    if (!used.has(seq)) return seq;
  }
  throw new RuleError(400, 'invalid_relation', 'seq 1–4 are all in use');
}

/**
 * Store one `depends_on` edge. `dependent` is the same edge written from the
 * other end: the target waits on this ticket. Returns the relation as seen
 * from `ticketId`.
 */
export async function createRelation(ticketId: number, input: CreateRelationInput): Promise<Relation> {
  const target = await findTicket(input.target);
  if (!target) throw new RuleError(404, 'not_found', `Ticket ${input.target} does not exist`);
  if (target.id === ticketId) throw new RuleError(400, 'invalid_body', 'a ticket cannot relate to itself');

  const fromId = input.type === 'depends_on' ? ticketId : target.id;
  const toId = input.type === 'depends_on' ? target.id : ticketId;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // One ascending lock of both ends and any feature that already owns them.
    // If a parent appears after that read, restart so the new id joins the same ordered lock.
    const parentIds = async (): Promise<number[]> => {
      const { rows } = await client.query(
        `SELECT f.id
         FROM ticket_relations r
         JOIN tickets f ON f.id = r.from_ticket_id AND f.type = 'feature'
         WHERE r.to_ticket_id = ANY($1::bigint[])`,
        [[fromId, toId]],
      );
      return rows.map((row) => Number(row.id));
    };
    let parents = await parentIds();
    await lockTickets(client, [fromId, toId, ...parents]);
    const parentsNow = await parentIds();
    if (parentsNow.some((id) => !parents.includes(id))) {
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      parents = await parentIds();
      await lockTickets(client, [fromId, toId, ...parents]);
    }

    const from = await readTicketById(client, fromId);
    const to = await readTicketById(client, toId);
    if (!from || !to) throw new RuleError(404, 'not_found', 'Ticket does not exist');

    if (input.move && !(from.type === 'feature' && to.type === 'user_story')) {
      throw new RuleError(400, 'invalid_relation', 'move applies to feature membership only');
    }

    if (from.type === 'feature') {
      if (to.type !== 'user_story') {
        throw new RuleError(400, 'invalid_relation', 'a feature can only depend on a user story');
      }
      await writeMembership(client, from, to, input);
    } else if (from.type === 'user_story' && to.type === 'user_story') {
      await writePredecessor(client, from, to, input.seq);
    } else if (from.type === 'user_story' && isStage(to.type)) {
      if (to.story_key && to.story_key !== from.key) {
        throw new RuleError(400, 'invalid_relation', `stage ${to.key} belongs to ${to.story_key}`);
      }
      await insertEdge(client, from.id, to.id, await stageSeq(client, from.id, input.seq));
    } else if (from.type === 'user_story' && to.type === 'feature') {
      throw new RuleError(400, 'invalid_relation', 'a user story cannot depend on a feature');
    } else if (from.type === 'user_story') {
      throw new RuleError(
        400,
        'invalid_relation',
        'a user story can only depend on its stage tasks or another user story',
      );
    } else if (isStage(from.type) && (to.type === 'user_story' || to.type === 'feature' || to.type === 'task')) {
      throw new RuleError(400, 'invalid_relation', `a ${from.type} cannot depend on a ${to.type}`);
    } else {
      await insertEdge(client, from.id, to.id, input.seq ?? (await nextSeq(client, from.id)));
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const relations = await listRelations(ticketId);
  const created = relations.find((r) => r.type === input.type && r.ticket.id === target.id);
  if (!created) throw new RuleError(500, 'db_error', 'relation was inserted but could not be read back');
  return created;
}

/** Remove the canonical edge described by `input`, viewed from `ticketId`. Returns false when absent. */
export async function deleteRelation(
  ticketId: number,
  input: { target: string; type: CreateRelationInput['type'] },
): Promise<boolean> {
  const target = await findTicket(input.target);
  if (!target) throw new RuleError(404, 'not_found', `Ticket ${input.target} does not exist`);

  const fromId = input.type === 'depends_on' ? ticketId : target.id;
  const toId = input.type === 'depends_on' ? target.id : ticketId;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockTickets(client, [fromId, toId]);
    const from = await readTicketById(client, fromId);
    const to = await readTicketById(client, toId);
    if (!from || !to) {
      await client.query('ROLLBACK');
      return false;
    }

    const existing = await client.query(
      `SELECT 1 FROM ticket_relations WHERE from_ticket_id = $1 AND to_ticket_id = $2`,
      [fromId, toId],
    );
    if (!existing.rows[0]) {
      await client.query('ROLLBACK');
      return false;
    }

    if (from.type === 'feature' && to.type === 'user_story' && (await hasStoryDependency(client, to.id))) {
      throw new RuleError(
        409,
        'invalid_relation',
        `${to.key} has story dependencies — remove them before detaching`,
      );
    }

    await client.query(`DELETE FROM ticket_relations WHERE from_ticket_id = $1 AND to_ticket_id = $2`, [fromId, toId]);
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Next incomplete dependency.
 * A user story counts only stage targets at seq 1–4. Open predecessor stories
 * are returned in `blocked_by` and are not `next`. A feature counts member stories.
 * An in_progress counted target is both listed and returned as `next` (resume).
 */
export async function nextWork(ticketId: number): Promise<NextResult | null> {
  const ticket = await readTicketById(pool, ticketId);
  if (!ticket) return null;

  const { rows } = await pool.query(
    `SELECT ${TICKET_COLUMNS}, r.seq AS rel_seq
     FROM ticket_relations r
     JOIN tickets t ON t.id = r.to_ticket_id
     ${TICKET_LATERALS}
     WHERE r.from_ticket_id = $1
     ORDER BY r.seq, r.id`,
    [ticketId],
  );
  const targets = rows.map((row) => ({ ticket: mapTicket(row), seq: Number(row.rel_seq) }));

  let counted: Ticket[];
  let blocked: Ticket[];
  if (ticket.type === 'user_story') {
    counted = targets.filter((item) => item.seq >= 1 && item.seq <= 4 && isStage(item.ticket.type)).map((item) => item.ticket);
    blocked = targets
      .filter((item) => item.ticket.type === 'user_story' && !isClosed(item.ticket.status))
      .map((item) => item.ticket);
  } else if (ticket.type === 'feature') {
    counted = targets.filter((item) => item.ticket.type === 'user_story').map((item) => item.ticket);
    blocked = [];
  } else {
    counted = targets.map((item) => item.ticket);
    blocked = [];
  }

  const inProgress = counted.filter((item) => item.status === 'in_progress').map(toSummary);
  const next = counted.find((item) => !isClosed(item.status)) ?? null;
  const allComplete =
    ticket.type === 'feature'
      ? counted.length > 0 && counted.every((item) => isClosed(item.status))
      : counted.every((item) => isClosed(item.status));

  return {
    ticket: toSummary(ticket),
    in_progress: inProgress,
    next: next ? toSummary(next) : null,
    all_complete: allComplete,
    blocked_by: blocked.map(toSummary),
  };
}

interface RankedStory extends Ticket {
  started: boolean;
  predecessorsClear: boolean;
}

interface Board {
  stories: RankedStory[];
  features: Ticket[];
}

/** Every user story and every feature. Closed features stay in the board for pin reasons. */
async function loadBoard(): Promise<Board> {
  const storyResult = await pool.query(
    `SELECT ${TICKET_COLUMNS},
            EXISTS (
              SELECT 1
              FROM ticket_relations r
              JOIN tickets stg ON stg.id = r.to_ticket_id
              WHERE r.from_ticket_id = t.id
                AND r.seq BETWEEN 1 AND 4
                AND stg.type IN ${STAGE_SQL}
                AND stg.status <> 'open'
            ) AS started,
            NOT EXISTS (
              SELECT 1
              FROM ticket_relations r
              JOIN tickets p ON p.id = r.to_ticket_id AND p.type = 'user_story'
              WHERE r.from_ticket_id = t.id
                AND p.status NOT IN ('done', 'cancelled')
            ) AS predecessors_clear
     FROM tickets t
     ${TICKET_LATERALS}
     WHERE t.type = 'user_story'`,
  );
  const featureResult = await pool.query(
    `SELECT ${TICKET_COLUMNS}
     FROM tickets t
     ${TICKET_LATERALS}
     WHERE t.type = 'feature'`,
  );
  return {
    stories: storyResult.rows.map((row) => ({
      ...mapTicket(row),
      started: row.started === true,
      predecessorsClear: row.predecessors_clear === true,
    })),
    features: featureResult.rows.map((row) => mapTicket(row)),
  };
}

function openFeatureKeys(board: Board): Set<string> {
  return new Set(board.features.filter((feature) => !isClosed(feature.status)).map((feature) => feature.key));
}

function storyIsEligible(story: RankedStory, openKeys: Set<string>): boolean {
  if (isClosed(story.status) || !story.predecessorsClear) return false;
  if (story.feature_key && !openKeys.has(story.feature_key)) return false;
  return true;
}

function byInsideFeature(a: RankedStory, b: RankedStory): number {
  if (a.started !== b.started) return a.started ? -1 : 1;
  if (PRIO_RANK[a.priority] !== PRIO_RANK[b.priority]) return PRIO_RANK[a.priority] - PRIO_RANK[b.priority];
  const seqA = a.feature_seq ?? 0;
  const seqB = b.feature_seq ?? 0;
  if (seqA !== seqB) return seqA - seqB;
  if (a.created_at < b.created_at) return -1;
  if (a.created_at > b.created_at) return 1;
  return 0;
}

function featureMembers(featureKey: string, board: Board): { choices: RankedStory[]; allDone: boolean } {
  const openKeys = openFeatureKeys(board);
  const members = board.stories.filter((story) => story.feature_key === featureKey);
  return {
    choices: members.filter((story) => storyIsEligible(story, openKeys)),
    allDone: members.length > 0 && members.every((member) => isClosed(member.status)),
  };
}

async function blockingPredecessor(storyId: number): Promise<{ key: string; status: string } | null> {
  const { rows } = await pool.query(
    `SELECT p.key, p.status
     FROM ticket_relations r
     JOIN tickets p ON p.id = r.to_ticket_id AND p.type = 'user_story'
     WHERE r.from_ticket_id = $1
       AND p.status NOT IN ('done', 'cancelled')
     ORDER BY r.seq, r.id
     LIMIT 1`,
    [storyId],
  );
  return rows[0] ? { key: String(rows[0].key), status: String(rows[0].status) } : null;
}

/** Why a pin cannot run. Null means the pin is the next unit. */
async function pinBlock(pin: Ticket, board: Board): Promise<string | null> {
  if (pin.type !== 'feature' && pin.type !== 'user_story') {
    return 'only a feature or a user story can be next';
  }
  if (isClosed(pin.status)) return `${pin.key} is ${pin.status}`;
  if (pin.type === 'user_story') {
    const story = board.stories.find((item) => item.id === pin.id);
    if (!story || !story.predecessorsClear) {
      const pred = await blockingPredecessor(pin.id);
      if (pred) return `${pin.key} cannot be next — waiting on ${pred.key} (${pred.status})`;
    }
    const featureKey = story?.feature_key ?? pin.feature_key;
    if (featureKey) {
      const feature = board.features.find((item) => item.key === featureKey);
      if (!feature || isClosed(feature.status)) {
        return `${featureKey} is ${feature ? feature.status : 'done'}`;
      }
    }
    return null;
  }
  const { choices, allDone } = featureMembers(pin.key, board);
  if (choices.length > 0 || allDone) return null;
  return `${pin.key} has no story to run`;
}

/** The unit an eligible pin selects. Inside a feature, started members still win. */
function pinnedResult(pin: Ticket, board: Board): StoryNextResult | null {
  if (pin.type === 'user_story') {
    const story = board.stories.find((item) => item.id === pin.id);
    if (!story) return null;
    const feature = story.feature_key
      ? board.features.find((item) => item.key === story.feature_key) ?? null
      : null;
    return { story: toSummary(story), feature: feature ? toSummary(feature) : null, pinned: true };
  }
  if (pin.type !== 'feature') return null;
  const feature = board.features.find((item) => item.id === pin.id) ?? pin;
  const { choices, allDone } = featureMembers(feature.key, board);
  if (choices.length > 0) {
    const chosen = choices.slice().sort(byInsideFeature)[0];
    return { story: toSummary(chosen), feature: toSummary(feature), pinned: true };
  }
  if (allDone) return { story: null, feature: toSummary(feature), close_feature: true, pinned: true };
  return null;
}

/**
 * The user story a timed run should continue, or the feature it should close.
 * An eligible pin wins ahead of every rank. Otherwise rank 0 is a started unit
 * that still has an eligible story, rank 1 is a feature whose members are all
 * done or cancelled, and rank 2 is unstarted work.
 * Inside a feature: started story, then story priority, then membership seq, then age.
 */
export async function nextStory(): Promise<StoryNextResult> {
  const board = await loadBoard();
  const pin = await readPin();
  if (pin) {
    const reason = await pinBlock(pin, board);
    if (!reason) {
      const picked = pinnedResult(pin, board);
      if (picked) return picked;
    }
  }
  return rankBoard(board);
}

function rankBoard(board: Board): StoryNextResult {
  const openKeys = openFeatureKeys(board);
  const eligible = (story: RankedStory): boolean => storyIsEligible(story, openKeys);

  interface Unit {
    rank: number;
    priority: TicketPriority;
    created_at: string;
    feature: Ticket | null;
    story: RankedStory | null;
    choices: RankedStory[];
  }

  const units: Unit[] = [];
  for (const feature of board.features) {
    if (isClosed(feature.status)) continue;
    const members = board.stories.filter((story) => story.feature_key === feature.key);
    const choices = members.filter(eligible);
    const started =
      members.some((member) => member.status !== 'open') || members.some((member) => member.started);
    const allDone = members.length > 0 && members.every((member) => isClosed(member.status));
    let rank: number | null = null;
    if (started && choices.length > 0) rank = 0;
    else if (allDone) rank = 1;
    else if (choices.length > 0) rank = 2;
    if (rank === null) continue;
    units.push({ rank, priority: feature.priority, created_at: feature.created_at, feature, story: null, choices });
  }

  for (const story of board.stories) {
    if (story.feature_key || !eligible(story)) continue;
    units.push({
      rank: story.started ? 0 : 2,
      priority: story.priority,
      created_at: story.created_at,
      feature: null,
      story,
      choices: [story],
    });
  }

  units.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (PRIO_RANK[a.priority] !== PRIO_RANK[b.priority]) return PRIO_RANK[a.priority] - PRIO_RANK[b.priority];
    if (a.created_at < b.created_at) return -1;
    if (a.created_at > b.created_at) return 1;
    return 0;
  });

  const winner = units[0];
  if (!winner) return { story: null, feature: null };
  if (winner.rank === 1 && winner.feature) {
    return { story: null, feature: toSummary(winner.feature), close_feature: true };
  }
  if (!winner.feature && winner.story) return { story: toSummary(winner.story), feature: null };

  const chosen = winner.choices.slice().sort(byInsideFeature)[0];
  return {
    story: chosen ? toSummary(chosen) : null,
    feature: winner.feature ? toSummary(winner.feature) : null,
  };
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

const PRODUCT_SELECT = `
  SELECT p.id, p.name, p.description, p.created_at, p.updated_at,
         (SELECT count(*)::int FROM tickets t WHERE t.product_id = p.id) AS feature_count
  FROM products p`;

function mapProduct(row: Row): Product {
  return {
    id: Number(row.id),
    name: String(row.name ?? ''),
    description: row.description === undefined || row.description === null ? '' : String(row.description),
    feature_count: Number(row.feature_count ?? 0),
    created_at: iso(row.created_at as Date | string),
    updated_at: iso(row.updated_at as Date | string),
  };
}

function productNameTaken(err: unknown, name: string): never {
  if (isUniqueViolation(err)) {
    throw new RuleError(409, 'duplicate_product', `a product named ${name} already exists`);
  }
  throw err;
}

async function readProduct(id: number): Promise<Product | null> {
  const { rows } = await pool.query(`${PRODUCT_SELECT} WHERE p.id = $1`, [id]);
  return rows[0] ? mapProduct(rows[0]) : null;
}

export async function listProducts(): Promise<Product[]> {
  const { rows } = await pool.query(`${PRODUCT_SELECT} ORDER BY lower(p.name), p.id`);
  return rows.map(mapProduct);
}

export async function createProduct(input: CreateProductInput): Promise<Product> {
  try {
    const { rows } = await pool.query(
      `INSERT INTO products (name, description) VALUES ($1, $2) RETURNING id`,
      [input.name, input.description ?? ''],
    );
    const product = await readProduct(Number(rows[0].id));
    if (!product) throw new RuleError(500, 'db_error', 'product was inserted but could not be read back');
    return product;
  } catch (err) {
    productNameTaken(err, input.name);
  }
}

export async function updateProduct(id: number, input: UpdateProductInput): Promise<Product | null> {
  const current = await readProduct(id);
  if (!current) return null;
  try {
    await pool.query(
      `UPDATE products
       SET name = COALESCE($2, name),
           description = COALESCE($3, description),
           updated_at = now()
       WHERE id = $1`,
      [id, input.name ?? null, input.description ?? null],
    );
  } catch (err) {
    productNameTaken(err, input.name ?? current.name);
  }
  return readProduct(id);
}

/** Removes the product. Features that pointed at it become unassigned. */
export async function deleteProduct(id: number): Promise<boolean> {
  const { rowCount } = await pool.query('DELETE FROM products WHERE id = $1', [id]);
  return (rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Queue pin
// ---------------------------------------------------------------------------

async function readPin(): Promise<Ticket | null> {
  const { rows } = await pool.query(
    `SELECT ${TICKET_COLUMNS}
     FROM queue_pin q
     JOIN tickets t ON t.id = q.ticket_id
     ${TICKET_LATERALS}
     WHERE q.id = 1`,
  );
  return rows[0] ? mapTicket(rows[0]) : null;
}

export async function getQueue(): Promise<QueueState> {
  const pin = await readPin();
  if (!pin) return { ticket: null, eligible: true, reason: null };
  const reason = await pinBlock(pin, await loadBoard());
  return { ticket: toSummary(pin), eligible: reason === null, reason };
}

/** `ref` is a ticket id or AGT-n key. Null clears the pin. */
export async function setQueue(ref: string | null, updatedBy: string): Promise<QueueState> {
  let ticketId: number | null = null;
  if (ref !== null) {
    const ticket = await findTicket(ref);
    if (!ticket) throw new RuleError(404, 'not_found', `Ticket ${ref} does not exist`);
    if (ticket.type !== 'feature' && ticket.type !== 'user_story') {
      throw new RuleError(400, 'invalid_body', 'only a feature or a user story can be next');
    }
    ticketId = ticket.id;
  }
  await pool.query(
    `INSERT INTO queue_pin (id, ticket_id, updated_by)
     VALUES (1, $1, $2)
     ON CONFLICT (id) DO UPDATE
       SET ticket_id = EXCLUDED.ticket_id,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()`,
    [ticketId, updatedBy],
  );
  return getQueue();
}

// ---------------------------------------------------------------------------
// Comments (append-only)
// ---------------------------------------------------------------------------

export async function listComments(ticketId: number, since?: string | null): Promise<Comment[]> {
  const { rows } = await pool.query(
    `SELECT * FROM comments
     WHERE ticket_id = $1 AND ($2::timestamptz IS NULL OR created_at > $2)
     ORDER BY created_at ASC, id ASC`,
    [ticketId, since ?? null],
  );
  return rows.map(mapComment);
}

export async function createComment(ticketId: number, input: CreateCommentInput): Promise<Comment> {
  const { rows } = await pool.query(
    `INSERT INTO comments (ticket_id, author, body) VALUES ($1, $2, $3) RETURNING *`,
    [ticketId, input.author ?? 'system', input.body],
  );
  return mapComment(rows[0]);
}
