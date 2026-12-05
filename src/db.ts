import pg from 'pg';
import {
  RuleError,
  STAGE_TYPES,
  type Comment,
  type CreateCommentInput,
  type CreateRelationInput,
  type CreateStoryResult,
  type CreateTicketInput,
  type ListTicketsQuery,
  type NextResult,
  type Relation,
  type StageType,
  type StoryNextResult,
  type Ticket,
  type TicketPriority,
  type TicketStatus,
  type TicketSummary,
  type TicketType,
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
            EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'tickets' AND column_name = 'type'
            ) AS has_type`,
  );
  const missing = [
    rows[0].tickets ? '' : 'tickets',
    rows[0].comments ? '' : 'comments',
    rows[0].ticket_relations ? '' : 'ticket_relations',
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new Error(`database is reachable but missing table(s): ${missing.join(', ')} — run \`npm run db:schema\` first.`);
  }
  if (!rows[0].has_type) {
    throw new Error('database is reachable but the schema is out of date (tickets.type) — run `npm run db:schema`.');
  }
}

// ---------------------------------------------------------------------------
// Row mappers. pg decodes int8 (BIGSERIAL) as string, so ids are converted
// explicitly here rather than via a global type parser.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;
type Queryable = pg.Pool | pg.PoolClient;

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

async function insertTicket(db: Queryable, input: CreateTicketInput & { type: TicketType }): Promise<Ticket> {
  const actor = input.created_by ?? 'system';
  // The key (AGT-<id>) depends on the id, so take a sequence value first and
  // insert with it explicitly. A failed insert may leave a gap in the sequence —
  // acceptable for a local tool (Jira behaves the same way). nextval is not
  // rolled back with the transaction.
  const { rows } = await db.query(
    `WITH nid AS (SELECT nextval('tickets_id_seq')::bigint AS id)
     INSERT INTO tickets (id, key, title, description, status, priority, type, labels, created_by, updated_by)
     SELECT n.id, 'AGT-' || n.id, $1, $2, 'open', $3, $4, $5, $6, $6
     FROM nid n
     RETURNING *`,
    [input.title, input.description ?? '', input.priority ?? 'medium', input.type, input.labels ?? [], actor],
  );
  return mapTicket(rows[0]);
}

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

export async function createTicket(input: CreateTicketInput): Promise<Ticket | CreateStoryResult> {
  if (input.type === 'user_story') return createUserStory(input);
  return insertTicket(pool, { ...input, type: input.type ?? 'task' });
}

/** Insert a user story and its four stage tasks, plus the seven dependency edges, in one transaction. */
async function createUserStory(input: CreateTicketInput): Promise<CreateStoryResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const story = await insertTicket(client, { ...input, type: 'user_story' });
    const created: Ticket[] = [];
    for (let i = 0; i < STAGE_TYPES.length; i++) {
      const stage = STAGE_TYPES[i];
      const position = i + 1;
      created.push(
        await insertTicket(client, {
          title: `${STAGE_LABEL[stage][0].toUpperCase()}${STAGE_LABEL[stage].slice(1)}: ${story.title}`,
          description: stageDescription(story.key, position, stage),
          priority: story.priority,
          type: stage,
          labels: story.labels,
          created_by: story.created_by,
        }),
      );
    }

    // The story depends on all four stages, in pipeline order.
    for (let i = 0; i < created.length; i++) {
      await client.query(
        `INSERT INTO ticket_relations (from_ticket_id, to_ticket_id, relation_type, seq)
         VALUES ($1, $2, 'depends_on', $3)`,
        [story.id, created[i].id, i + 1],
      );
    }
    // The stage chain: each stage waits on the one before it.
    for (let i = 1; i < created.length; i++) {
      await client.query(
        `INSERT INTO ticket_relations (from_ticket_id, to_ticket_id, relation_type, seq)
         VALUES ($1, $2, 'depends_on', 1)`,
        [created[i].id, created[i - 1].id],
      );
    }

    await client.query('COMMIT');
    return { ...story, created };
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
    `SELECT id, key, title, status, priority, type, labels, created_at, updated_at,
            count(*) OVER () AS total
     FROM tickets
     WHERE ($1::text[] IS NULL OR status = ANY ($1))
       AND ($2::text IS NULL OR $2 = ANY (labels))
       AND ($3::text IS NULL OR type = $3)
     ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
              created_at ASC
     LIMIT $4`,
    [q.status ?? null, q.label ?? null, q.type ?? null, q.limit],
  );
  const tickets = rows.map((r) => toSummary(mapTicket(r)));
  return { tickets, total: rows.length > 0 ? Number(rows[0].total) : 0 };
}

/** Looks a ticket up by numeric id or AGT-n key. Returns null when missing. */
export async function findTicket(idOrKey: string): Promise<Ticket | null> {
  const numeric = /^\d+$/.test(idOrKey);
  const { rows } = await pool.query(
    `SELECT * FROM tickets WHERE ${numeric ? 'id = $1::bigint' : 'key = $1'} LIMIT 1`,
    [idOrKey],
  );
  return rows[0] ? mapTicket(rows[0]) : null;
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

    // One in_progress task per user story. The ticket being updated is excluded,
    // so resuming the same task does not trip the guard. Lock the story row so
    // two claims cannot both pass the check.
    if (input.status === 'in_progress') {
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
           WHERE r.from_ticket_id = $1 AND t.id <> $2 AND t.status = 'in_progress'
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

    if (input.status !== undefined) set('status', input.status);
    if (input.title !== undefined) set('title', input.title);
    if (input.description !== undefined) set('description', input.description);
    if (input.priority !== undefined) set('priority', input.priority);
    if (input.labels !== undefined) set('labels', input.labels);
    if (input.updated_by !== undefined) set('updated_by', input.updated_by);
    assignments.push('updated_at = now()');

    const { rows } = await client.query(
      `UPDATE tickets SET ${assignments.join(', ')} WHERE id = $${params.length + 1} RETURNING *`,
      [...params, id],
    );
    await client.query('COMMIT');
    return rows[0] ? mapTicket(rows[0]) : null;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------

/** Both directions. `depends_on` rows come first, ordered by seq; then `dependent` rows. */
export async function listRelations(ticketId: number): Promise<Relation[]> {
  const { rows } = await pool.query(
    `SELECT 'depends_on' AS view_type, r.seq, t.*
     FROM ticket_relations r
     JOIN tickets t ON t.id = r.to_ticket_id
     WHERE r.from_ticket_id = $1
     UNION ALL
     SELECT 'dependent' AS view_type, r.seq, t.*
     FROM ticket_relations r
     JOIN tickets t ON t.id = r.from_ticket_id
     WHERE r.to_ticket_id = $1
     ORDER BY view_type DESC, seq, id`,
    [ticketId],
  );
  // view_type DESC puts 'depends_on' before 'dependent' (alphabetical).
  return rows.map((row) => ({
    type: row.view_type === 'dependent' ? 'dependent' : 'depends_on',
    seq: Number(row.seq),
    ticket: toSummary(mapTicket(row)),
  }));
}

/**
 * Store one `depends_on` edge. `dependent` is the same edge written from the
 * other end: the target waits on this ticket. Returns the relation as seen
 * from `ticketId`.
 */
export async function createRelation(ticketId: number, input: CreateRelationInput): Promise<Relation> {
  const target = await findTicket(input.target);
  if (!target) {
    throw new RuleError(404, 'not_found', `Ticket ${input.target} does not exist`);
  }
  if (target.id === ticketId) {
    throw new RuleError(400, 'invalid_body', 'a ticket cannot relate to itself');
  }

  const fromId = input.type === 'depends_on' ? ticketId : target.id;
  const toId = input.type === 'depends_on' ? target.id : ticketId;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize seq assignment for this source ticket.
    await client.query('SELECT id FROM tickets WHERE id = $1 FOR UPDATE', [fromId]);

    let seq = input.seq;
    if (seq === undefined) {
      const { rows } = await client.query(
        `SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM ticket_relations WHERE from_ticket_id = $1`,
        [fromId],
      );
      seq = Number(rows[0].seq);
    }

    try {
      await client.query(
        `INSERT INTO ticket_relations (from_ticket_id, to_ticket_id, relation_type, seq)
         VALUES ($1, $2, 'depends_on', $3)`,
        [fromId, toId, seq],
      );
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const constraint = (err as { constraint?: string }).constraint ?? '';
      const message = constraint.includes('seq')
        ? `seq ${seq} is already used on this ticket`
        : 'relation already exists';
      throw new RuleError(409, 'duplicate_relation', message);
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
export async function deleteRelation(ticketId: number, input: { target: string; type: CreateRelationInput['type'] }): Promise<boolean> {
  const target = await findTicket(input.target);
  if (!target) throw new RuleError(404, 'not_found', `Ticket ${input.target} does not exist`);

  const fromId = input.type === 'depends_on' ? ticketId : target.id;
  const toId = input.type === 'depends_on' ? target.id : ticketId;
  const { rowCount } = await pool.query(
    `DELETE FROM ticket_relations WHERE from_ticket_id = $1 AND to_ticket_id = $2`,
    [fromId, toId],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Next incomplete `depends_on` target, in seq order.
 * A target that is already `in_progress` is both listed in `in_progress` and returned as `next` (resume).
 */
export async function nextWork(ticketId: number): Promise<NextResult | null> {
  const ticket = await pool.query('SELECT * FROM tickets WHERE id = $1', [ticketId]);
  if (!ticket.rows[0]) return null;

  const { rows } = await pool.query(
    `SELECT t.*, r.seq
     FROM ticket_relations r
     JOIN tickets t ON t.id = r.to_ticket_id
     WHERE r.from_ticket_id = $1
     ORDER BY r.seq, r.id`,
    [ticketId],
  );
  const targets = rows.map((row) => mapTicket(row));
  const inProgress = targets.filter((t) => t.status === 'in_progress').map(toSummary);
  const next = targets.find((t) => t.status !== 'done' && t.status !== 'cancelled') ?? null;
  const allComplete = targets.every((t) => t.status === 'done' || t.status === 'cancelled');

  return {
    ticket: toSummary(mapTicket(ticket.rows[0])),
    in_progress: inProgress,
    next: next ? toSummary(next) : null,
    all_complete: allComplete,
  };
}

/**
 * The user story a timed run should continue.
 * Started stories (any stage no longer `open`) come before stories that have not started,
 * even when an unstarted story has higher priority. Within a group: priority, then oldest.
 */
export async function nextStory(): Promise<StoryNextResult> {
  const { rows } = await pool.query(
    `SELECT s.*
     FROM tickets s
     WHERE s.type = 'user_story'
       AND s.status NOT IN ('done', 'cancelled')
     ORDER BY
       CASE WHEN EXISTS (
         SELECT 1
         FROM ticket_relations r
         JOIN tickets t ON t.id = r.to_ticket_id
         WHERE r.from_ticket_id = s.id
           AND t.status <> 'open'
       ) THEN 0 ELSE 1 END,
       CASE s.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
       s.created_at ASC
     LIMIT 1`,
  );
  return { story: rows[0] ? toSummary(mapTicket(rows[0])) : null };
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
