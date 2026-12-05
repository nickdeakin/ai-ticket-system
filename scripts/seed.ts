/**
 * Seeds demo data for a local showcase.
 *
 * Idempotent by wipe-and-reseed: deletes ALL tickets, comments, and relations,
 * then inserts a fixed demo set with stable ids/keys (AGT-1 … AGT-22) and
 * resets the sequences. Running it twice yields the same demo. It destroys
 * any existing data — use only on a local demo database.
 *
 * AGT-1…6 are generic tasks. AGT-7 is the administration feature, in the
 * Admin console product. Its page story (AGT-8) is mid-pipeline: design done,
 * code in progress. The user-table story (AGT-13) waits on that page. AGT-18
 * is an ungrouped Login page story with higher priority that has not started.
 * Sample game is an empty product. Nothing is pinned.
 *
 * Usage: npm run seed   (run `npm run db:schema` first if the tables are missing)
 */
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set — copy .env.example to .env first.');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
} catch (err) {
  console.error(`[seed] cannot reach the database: ${err instanceof Error ? err.message : String(err)}`);
  console.error('[seed] is Postgres running? Check DATABASE_URL in .env, then try `npm run db:schema`.');
  process.exit(1);
}

const hoursAgo = (h: number): Date => new Date(Date.now() - h * 3_600_000);

type Status = 'open' | 'in_progress' | 'done' | 'cancelled';
type Priority = 'low' | 'medium' | 'high';
type TicketType =
  | 'task'
  | 'feature'
  | 'user_story'
  | 'design_task'
  | 'code_task'
  | 'document_task'
  | 'test_task';

type SeedComment = { id: number; ticket_id: number; author: string; body: string; created_at: Date };
type SeedTicket = {
  id: number;
  title: string;
  description: string;
  status: Status;
  priority: Priority;
  type: TicketType;
  labels: string[];
  created_by: string;
  updated_by: string;
  created_at: Date;
  updated_at: Date;
};

const STAGE_NAMES = ['design', 'code', 'document', 'test'] as const;
const STAGE_TYPES = ['design_task', 'code_task', 'document_task', 'test_task'] as const;
const STAGE_TITLES = ['Design', 'Code', 'Document', 'Test'] as const;

function stageDescription(storyId: number, position: number): string {
  const name = STAGE_NAMES[position - 1];
  return (
    `Stage ${position} of 4 (${name}) for AGT-${storyId}.\n` +
    `Read the story description on AGT-${storyId} for the project to change and what done looks like.`
  );
}

/** Four stage tickets starting at `startId`, in design → code → document → test order. */
function stages(input: {
  startId: number;
  storyId: number;
  storyTitle: string;
  statuses: [Status, Status, Status, Status];
  priority: Priority;
  labels: string[];
  created_at: Date;
  updated_at: Date[];
  updated_by: string[];
}): SeedTicket[] {
  return STAGE_TYPES.map((type, i) => ({
    id: input.startId + i,
    title: `${STAGE_TITLES[i]}: ${input.storyTitle}`,
    description: stageDescription(input.storyId, i + 1),
    status: input.statuses[i],
    priority: input.priority,
    type,
    labels: input.labels,
    created_by: 'nick',
    updated_by: input.updated_by[i],
    created_at: input.created_at,
    updated_at: input.updated_at[i],
  }));
}

/** Story depends on its four stages (seq 1–4). Each later stage waits on the one before it. */
function pipeline(storyId: number, firstStageId: number): { from: number; to: number; seq: number }[] {
  const edges = [];
  for (let i = 0; i < 4; i++) edges.push({ from: storyId, to: firstStageId + i, seq: i + 1 });
  for (let i = 1; i < 4; i++) edges.push({ from: firstStageId + i, to: firstStageId + i - 1, seq: 1 });
  return edges;
}

const admin = ['admin'];
const login = ['login'];
const pageTitle = 'Add administration page';
const tableTitle = 'Add user table to administration page';
const loginTitle = 'Login page';

const tickets: SeedTicket[] = [
  {
    id: 1,
    title: 'Summarize inbox',
    description: '42 unread messages. Produce a short digest of the top threads.',
    status: 'done',
    priority: 'high',
    type: 'task',
    labels: ['summarizer'],
    created_by: 'nick',
    updated_by: 'agent:summarizer',
    created_at: hoursAgo(72),
    updated_at: hoursAgo(71.5),
  },
  {
    id: 2,
    title: 'Draft release notes for v0.1',
    description: 'Cover everything since the last tag; keep it under 30 lines.',
    status: 'in_progress',
    priority: 'medium',
    type: 'task',
    labels: ['writer'],
    created_by: 'nick',
    updated_by: 'agent:writer',
    created_at: hoursAgo(48),
    updated_at: hoursAgo(2),
  },
  {
    id: 3,
    title: 'Fix flaky login test',
    description: 'login.spec.ts fails ~1 in 5 runs on CI, always on the redirect assertion.',
    status: 'open',
    priority: 'high',
    type: 'task',
    labels: ['coder'],
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(20),
    updated_at: hoursAgo(20),
  },
  {
    id: 4,
    title: 'Research vector databases for the search feature',
    description: 'Compare pgvector vs a dedicated store; recommend one with rationale.',
    status: 'open',
    priority: 'medium',
    type: 'task',
    labels: ['researcher'],
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(18),
    updated_at: hoursAgo(18),
  },
  {
    id: 5,
    title: 'Clean up CI logs',
    description: 'The build log is 40k lines; most of it is redundant dependency output.',
    status: 'done',
    priority: 'low',
    type: 'task',
    labels: ['coder'],
    created_by: 'system',
    updated_by: 'agent:coder',
    created_at: hoursAgo(96),
    updated_at: hoursAgo(50),
  },
  {
    id: 6,
    title: 'Migrate docs to Markdown',
    description: 'Move the remaining wiki pages into docs/ as .md files.',
    status: 'cancelled',
    priority: 'low',
    type: 'task',
    labels: ['writer'],
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(120),
    updated_at: hoursAgo(96),
  },
  {
    id: 7,
    title: 'Add administration section',
    description:
      'Administration section for operators. Stories under this feature are the page, then the user table on that page.',
    status: 'open',
    priority: 'medium',
    type: 'feature',
    labels: admin,
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(10),
    updated_at: hoursAgo(10),
  },
  {
    id: 8,
    title: pageTitle,
    description:
      'Project: ~/projects/admin\n' +
      'Done looks like: a heading, an empty main region, a short README, and a route test.',
    status: 'open',
    priority: 'medium',
    type: 'user_story',
    labels: admin,
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(9.5),
    updated_at: hoursAgo(1),
  },
  ...stages({
    startId: 9,
    storyId: 8,
    storyTitle: pageTitle,
    statuses: ['done', 'in_progress', 'open', 'open'],
    priority: 'medium',
    labels: admin,
    created_at: hoursAgo(9.5),
    updated_at: [hoursAgo(8), hoursAgo(1), hoursAgo(9.5), hoursAgo(9.5)],
    updated_by: ['agent:designer', 'agent:coder', 'nick', 'nick'],
  }),
  {
    id: 13,
    title: tableTitle,
    description:
      'Project: ~/projects/admin\n' +
      'Done looks like: a user table on the administration page, with one row per user.',
    status: 'open',
    priority: 'medium',
    type: 'user_story',
    labels: admin,
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(9),
    updated_at: hoursAgo(9),
  },
  ...stages({
    startId: 14,
    storyId: 13,
    storyTitle: tableTitle,
    statuses: ['open', 'open', 'open', 'open'],
    priority: 'medium',
    labels: admin,
    created_at: hoursAgo(9),
    updated_at: [hoursAgo(9), hoursAgo(9), hoursAgo(9), hoursAgo(9)],
    updated_by: ['nick', 'nick', 'nick', 'nick'],
  }),
  {
    id: 18,
    title: loginTitle,
    description:
      'Project: ~/projects/login-page\n' +
      'Done looks like: a login page with email and password fields, a short README, and tests covering the happy path and a rejected password.',
    status: 'open',
    priority: 'high',
    type: 'user_story',
    labels: login,
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(6),
    updated_at: hoursAgo(6),
  },
  ...stages({
    startId: 19,
    storyId: 18,
    storyTitle: loginTitle,
    statuses: ['open', 'open', 'open', 'open'],
    priority: 'high',
    labels: login,
    created_at: hoursAgo(6),
    updated_at: [hoursAgo(6), hoursAgo(6), hoursAgo(6), hoursAgo(6)],
    updated_by: ['nick', 'nick', 'nick', 'nick'],
  }),
];

const comments: SeedComment[] = [
  { id: 1, ticket_id: 1, author: 'agent:summarizer', body: 'Done — 42 messages summarized into 6 threads. Loudest one: the Q3 roadmap call.', created_at: hoursAgo(71.5) },
  { id: 2, ticket_id: 2, author: 'agent:writer', body: 'Claimed. 14 commits since the last tag; drafting around the new agent API.', created_at: hoursAgo(2) },
  { id: 3, ticket_id: 5, author: 'agent:coder', body: 'Removed 3 redundant log steps; CI output is ~90% smaller and the build is ~40s faster.', created_at: hoursAgo(50) },
  { id: 4, ticket_id: 6, author: 'nick', body: 'Dropping this — the docs are already Markdown. My mistake.', created_at: hoursAgo(96) },
  {
    id: 5,
    ticket_id: 9,
    author: 'agent:designer',
    body: 'Spec: one administration page, a heading, and an empty main region. No user table in this story. The route is /admin.',
    created_at: hoursAgo(8),
  },
  {
    id: 6,
    ticket_id: 10,
    author: 'agent:coder',
    body: 'Claimed. The /admin route and the heading render. The empty main region is not in place yet.',
    created_at: hoursAgo(1),
  },
];

const relations: { from: number; to: number; seq: number }[] = [
  { from: 7, to: 8, seq: 1 },
  { from: 7, to: 13, seq: 2 },
  ...pipeline(8, 9),
  ...pipeline(13, 14),
  { from: 13, to: 8, seq: 5 },
  ...pipeline(18, 19),
];

try {
  await client.query('BEGIN');

  // Wipe. Relations and comments reference tickets; delete them explicitly.
  await client.query('DELETE FROM ticket_relations');
  await client.query('DELETE FROM comments');
  await client.query('DELETE FROM tickets');

  for (const t of tickets) {
    await client.query(
      `INSERT INTO tickets (id, key, title, description, status, priority, type, labels, created_by, updated_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [t.id, `AGT-${t.id}`, t.title, t.description, t.status, t.priority, t.type, t.labels, t.created_by, t.updated_by, t.created_at, t.updated_at],
    );
  }

  for (const c of comments) {
    await client.query(
      `INSERT INTO comments (id, ticket_id, author, body, created_at) VALUES ($1, $2, $3, $4, $5)`,
      [c.id, c.ticket_id, c.author, c.body, c.created_at],
    );
  }

  for (const r of relations) {
    await client.query(
      `INSERT INTO ticket_relations (from_ticket_id, to_ticket_id, relation_type, seq) VALUES ($1, $2, 'depends_on', $3)`,
      [r.from, r.to, r.seq],
    );
  }

  // Reset sequences so the next created ticket continues after the demo set.
  await client.query('DELETE FROM products');
  await client.query(
    `INSERT INTO products (id, name, description) VALUES
       (1, 'Admin console', 'Operator application.'),
       (2, 'Sample game', '')`,
  );
  await client.query('UPDATE tickets SET product_id = 1 WHERE id = 7');
  await client.query(
    `INSERT INTO queue_pin (id, ticket_id, updated_by)
     VALUES (1, NULL, 'system')
     ON CONFLICT (id) DO UPDATE
       SET ticket_id = NULL, updated_by = 'system', updated_at = now()`,
  );

  await client.query(`SELECT setval('tickets_id_seq', (SELECT max(id) FROM tickets))`);
  await client.query(`SELECT setval('comments_id_seq', (SELECT max(id) FROM comments))`);
  await client.query(`SELECT setval('ticket_relations_id_seq', (SELECT max(id) FROM ticket_relations))`);
  await client.query(`SELECT setval('products_id_seq', (SELECT max(id) FROM products))`);

  await client.query('COMMIT');
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  const e = err as { code?: string; message: string };
  if (e.code === '42P01') {
    console.error('[seed] the schema is missing — run `npm run db:schema` first.');
  } else {
    console.error(`[seed] failed: ${e.message}`);
  }
  process.exit(1);
} finally {
  await client.end();
}

const byStatus = (s: Status): number => tickets.filter((t) => t.status === s).length;
console.log(
  `[seed] wiped and re-seeded: ${tickets.length} tickets ` +
    `(${byStatus('open')} open, ${byStatus('in_progress')} in_progress, ${byStatus('done')} done, ${byStatus('cancelled')} cancelled), ` +
    `${comments.length} comments, ${relations.length} relations, 2 products.`,
);
