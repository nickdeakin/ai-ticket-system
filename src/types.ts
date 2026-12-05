// Shared domain types and API input DTOs.
// Note: only erasable TypeScript syntax is allowed here (Node type stripping) — no enums.

export const TICKET_STATUSES = ['open', 'in_progress', 'done', 'cancelled'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_PRIORITIES = ['low', 'medium', 'high'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const TICKET_TYPES = [
  'task',
  'user_story',
  'design_task',
  'code_task',
  'document_task',
  'test_task',
] as const;
export type TicketType = (typeof TICKET_TYPES)[number];

export const RELATION_TYPES = ['depends_on', 'dependent'] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

/** The four pipeline stages, in order. Creating a user story inserts one of each. */
export const STAGE_TYPES = ['design_task', 'code_task', 'document_task', 'test_task'] as const;
export type StageType = (typeof STAGE_TYPES)[number];

/** Lightweight ticket shape returned by list endpoints (no description). */
export interface TicketSummary {
  id: number;
  key: string;
  title: string;
  status: TicketStatus;
  priority: TicketPriority;
  type: TicketType;
  labels: string[];
  created_at: string;
  updated_at: string;
}

/** Full ticket shape (detail, create and update responses). */
export interface Ticket extends TicketSummary {
  description: string;
  created_by: string;
  updated_by: string;
}

/** One edge as seen from a ticket. `dependent` is a stored `depends_on` row read backwards. */
export interface Relation {
  type: RelationType;
  seq: number | null;
  ticket: TicketSummary;
}

export interface Comment {
  id: number;
  ticket_id: number;
  author: string;
  body: string;
  created_at: string;
}

export interface CreateTicketInput {
  title: string;
  description?: string;
  priority?: TicketPriority;
  type?: TicketType;
  labels?: string[];
  created_by?: string;
}

/** `POST /api/tickets` with `type: user_story` — the story plus the four stage tasks. */
export interface CreateStoryResult extends Ticket {
  created: Ticket[];
}

export interface UpdateTicketInput {
  status?: TicketStatus;
  title?: string;
  description?: string;
  priority?: TicketPriority;
  labels?: string[];
  updated_by?: string;
}

export interface CreateCommentInput {
  body: string;
  author?: string;
}

export interface CreateRelationInput {
  /** Ticket id (numeric string) or `AGT-n` key of the other end of the edge. */
  target: string;
  type: RelationType;
  seq?: number;
}

export interface ListTicketsQuery {
  /** One or more statuses (the API accepts repeated ?status= params). */
  status: readonly TicketStatus[] | null;
  /** Filter to tickets carrying this label. */
  label: string | null;
  /** Filter to this single ticket type. */
  type: TicketType | null;
  limit: number;
}

/** `GET /api/stories/next` */
export interface StoryNextResult {
  story: TicketSummary | null;
}

/** `GET /api/tickets/:idOrKey/next` */
export interface NextResult {
  ticket: TicketSummary;
  in_progress: TicketSummary[];
  next: TicketSummary | null;
  all_complete: boolean;
}

/** Rule the API surfaces as `{ error: { code, message } }`. Thrown from `src/db.ts`. */
export class RuleError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'RuleError';
    this.status = status;
    this.code = code;
  }
}
