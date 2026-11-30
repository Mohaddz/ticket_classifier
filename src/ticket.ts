export const categories = ["billing", "technical", "account", "other"] as const;
export const priorities = ["low", "medium", "high"] as const;

export const ticketStatuses = ["pending", "classified", "failed"] as const;

export type Category = (typeof categories)[number];
export type Priority = (typeof priorities)[number];
export type TicketStatus = (typeof ticketStatuses)[number];

export interface TicketInput {
  id: string;
  subject: string;
  body: string;
}

export interface Classification {
  category: Category;
  priority: Priority;
  summary: string;
}

export interface Ticket extends TicketInput {
  status: TicketStatus;
  category: Category | null;
  priority: Priority | null;
  summary: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClassificationJob {
  ticketId: string;
  runId: string;
}
