// Shared domain types and API input DTOs.
// Note: only erasable TypeScript syntax is allowed here (Node type stripping) — no enums.

export const TICKET_STATUSES = ['open', 'in_progress', 'done', 'cancelled'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_PRIORITIES = ['low', 'medium', 'high'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const TICKET_TYPES = [
  'task',
  'user_story',
  'feature',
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
  /** Feature that depends_on this ticket. Null when it has no feature parent. */
  feature_key: string | null;
  /** Membership seq on that feature. Null when feature_key is null. */
  feature_seq: number | null;
  /** User story that depends_on this stage. Null unless type is a stage. */
  story_key: string | null;
  /** Set only on a feature that belongs to a product. */
  product_id: number | null;
  /** Set only on a feature that belongs to a product. */
  product_name: string | null;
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
  /** Create-time only. Id or key of the feature a new user story joins. */
  feature?: string;
  /** Create-time only. Predecessor user stories, in edge order. */
  depends_on?: string[];
  /** Create-time only. Product id for a feature. Null leaves the feature unassigned. */
  product?: number | null;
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
  /** Product id for a feature. Null clears it. */
  product?: number | null;
}

export interface Product {
  id: number;
  name: string;
  description: string;
  feature_count: number;
  created_at: string;
  updated_at: string;
}

export interface CreateProductInput {
  name: string;
  description?: string;
}

export interface UpdateProductInput {
  name?: string;
  description?: string;
}

/** `GET /api/queue` and `PUT /api/queue`. */
export interface QueueState {
  ticket: TicketSummary | null;
  eligible: boolean;
  /** Why an existing pin was skipped. Null when the pin is eligible or absent. */
  reason: string | null;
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
  /** Move a story from its current feature to this one. */
  move?: boolean;
}

/** One member of a feature, as returned on feature detail. */
export interface FeatureStory {
  seq: number;
  ticket: TicketSummary;
  depends_on: { key: string; title: string; status: TicketStatus }[];
  stages_complete: number;
  stages_total: number;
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
  feature: TicketSummary | null;
  /** Present only when the winning unit is a feature whose members are all done or cancelled. */
  close_feature?: boolean;
  /** Present only when an eligible queue pin chose this unit. */
  pinned?: boolean;
}

/** `GET /api/tickets/:idOrKey/next` */
export interface NextResult {
  ticket: TicketSummary;
  in_progress: TicketSummary[];
  next: TicketSummary | null;
  all_complete: boolean;
  /** Predecessor stories that are not done or cancelled. Empty except on a user story. */
  blocked_by: TicketSummary[];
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
