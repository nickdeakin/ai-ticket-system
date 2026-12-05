/**
 * Seeds demo data for a local showcase.
 *
 * Idempotent by wipe-and-reseed: deletes ALL tickets and comments, then inserts
 * a fixed demo set with stable ids/keys (AGT-1 … AGT-11) and resets the
 * sequences, so running it twice always yields the same demo. It destroys any
 * existing data — use only on a local demo database.
 *
 * AGT-1…6 are generic tasks. AGT-7 is a user story mid-pipeline: design done,
 * code in progress (the resume case for `GET /api/stories/next`).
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

type SeedComment = { id: number; ticket_id: number; author: string; body: string; created_at: Date };
type SeedTicket = {
  id: number;
  title: string;
  description: string;
  status: 'open' | 'in_progress' | 'done' | 'cancelled';
  priority: 'low' | 'medium' | 'high';
  type: 'task' | 'user_story' | 'design_task' | 'code_task' | 'document_task' | 'test_task';
  labels: string[];
  created_by: string;
  updated_by: string;
  created_at: Date;
  updated_at: Date;
};

// The demo set mirrors the agent workflow from docs/design.md: humans create,
// agents claim (in_progress), comment results, and close.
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
    title: 'Login page',
    description:
      'Project: ~/projects/login-page\n' +
      'Done looks like: a login page with email and password fields, a short README, and tests covering the happy path and a rejected password.',
    status: 'open',
    priority: 'medium',
    type: 'user_story',
    labels: ['login'],
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(12),
    updated_at: hoursAgo(1),
  },
  {
    id: 8,
    title: 'Design: Login page',
    description:
      'Stage 1 of 4 (design) for AGT-7.\n' +
      'Read the story description on AGT-7 for the project to change and what done looks like.',
    status: 'done',
    priority: 'medium',
    type: 'design_task',
    labels: ['login'],
    created_by: 'nick',
    updated_by: 'agent:designer',
    created_at: hoursAgo(12),
    updated_at: hoursAgo(8),
  },
  {
    id: 9,
    title: 'Code: Login page',
    description:
      'Stage 2 of 4 (code) for AGT-7.\n' +
      'Read the story description on AGT-7 for the project to change and what done looks like.',
    status: 'in_progress',
    priority: 'medium',
    type: 'code_task',
    labels: ['login'],
    created_by: 'nick',
    updated_by: 'agent:coder',
    created_at: hoursAgo(12),
    updated_at: hoursAgo(1),
  },
  {
    id: 10,
    title: 'Document: Login page',
    description:
      'Stage 3 of 4 (document) for AGT-7.\n' +
      'Read the story description on AGT-7 for the project to change and what done looks like.',
    status: 'open',
    priority: 'medium',
    type: 'document_task',
    labels: ['login'],
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(12),
    updated_at: hoursAgo(12),
  },
  {
    id: 11,
    title: 'Test: Login page',
    description:
      'Stage 4 of 4 (test) for AGT-7.\n' +
      'Read the story description on AGT-7 for the project to change and what done looks like.',
    status: 'open',
    priority: 'medium',
    type: 'test_task',
    labels: ['login'],
    created_by: 'nick',
    updated_by: 'nick',
    created_at: hoursAgo(12),
    updated_at: hoursAgo(12),
  },
];

const comments: SeedComment[] = [
  { id: 1, ticket_id: 1, author: 'agent:summarizer', body: 'Done — 42 messages summarized into 6 threads. Loudest one: the Q3 roadmap call.', created_at: hoursAgo(71.5) },
  { id: 2, ticket_id: 2, author: 'agent:writer', body: 'Claimed. 14 commits since the last tag; drafting around the new agent API.', created_at: hoursAgo(2) },
  { id: 3, ticket_id: 5, author: 'agent:coder', body: 'Removed 3 redundant log steps; CI output is ~90% smaller and the build is ~40s faster.', created_at: hoursAgo(50) },
  { id: 4, ticket_id: 6, author: 'nick', body: 'Dropping this — the docs are already Markdown. My mistake.', created_at: hoursAgo(96) },
  {
    id: 5,
    ticket_id: 8,
    author: 'agent:designer',
    body: 'Spec: one form, email + password, submit posts to /login. Errors sit under the fields. No account-creation link in this story.',
    created_at: hoursAgo(8),
  },
  {
    id: 6,
    ticket_id: 9,
    author: 'agent:coder',
    body: 'Claimed. Form markup is in place; the submit handler and the error states are not done yet.',
    created_at: hoursAgo(1),
  },
];

/** Story depends on the four stages (seq 1–4); each stage waits on the previous one. */
const relations: { from: number; to: number; seq: number }[] = [
  { from: 7, to: 8, seq: 1 },
  { from: 7, to: 9, seq: 2 },
  { from: 7, to: 10, seq: 3 },
  { from: 7, to: 11, seq: 4 },
  { from: 9, to: 8, seq: 1 },
  { from: 10, to: 9, seq: 1 },
  { from: 11, to: 10, seq: 1 },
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
  await client.query(`SELECT setval('tickets_id_seq', (SELECT max(id) FROM tickets))`);
  await client.query(`SELECT setval('comments_id_seq', (SELECT max(id) FROM comments))`);
  await client.query(`SELECT setval('ticket_relations_id_seq', (SELECT max(id) FROM ticket_relations))`);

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

const byStatus = (s: SeedTicket['status']): number => tickets.filter((t) => t.status === s).length;
console.log(
  `[seed] wiped and re-seeded: ${tickets.length} tickets ` +
    `(${byStatus('open')} open, ${byStatus('in_progress')} in_progress, ${byStatus('done')} done, ${byStatus('cancelled')} cancelled), ` +
    `${comments.length} comments.`,
);
