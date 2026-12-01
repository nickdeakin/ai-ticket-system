// Shared domain types and API input DTOs.
// Note: only erasable TypeScript syntax is allowed here (Node type stripping) — no enums.

export const TICKET_STATUSES = ['open', 'in_progress', 'done', 'cancelled'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_PRIORITIES = ['low', 'medium', 'high'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

/** Lightweight ticket shape returned by list endpoints (no description). */
export interface TicketSummary {
  id: number;
  key: string;
  title: string;
  status: TicketStatus;
  priority: TicketPriority;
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
  labels?: string[];
  created_by?: string;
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

export interface ListTicketsQuery {
  /** One or more statuses (the API accepts repeated ?status= params). */
  status: readonly TicketStatus[] | null;
  /** Filter to tickets carrying this label. */
  label: string | null;
  limit: number;
}
