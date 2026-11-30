import { categories, priorities, ticketStatuses } from "../ticket";

const text = (maxLength: number) => ({ type: "string", maxLength, pattern: "^[^\\u0000]*$" });
const requiredText = (maxLength: number) => ({ ...text(maxLength), pattern: "^(?=[^\\u0000]*\\S)[^\\u0000]+$" });
const id = requiredText(128);

export const submissionSchema = {
  type: "object",
  required: ["id", "subject", "body"],
  additionalProperties: false,
  properties: { id, subject: text(500), body: requiredText(16_000) },
  examples: [{ id: "t-demo-1", subject: "Invoice", body: "Where can I download my invoice?" }],
};

export const ticketParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { ...id, description: "The ID supplied when creating the ticket." } },
};

export const ticketListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    category: { type: "string", enum: categories },
    priority: { type: "string", enum: priorities },
    limit: { type: "string", pattern: "^(?:[1-9][0-9]?|100)$", description: "Page size from 1 to 100. Defaults to 20." },
    cursor: { type: "string", maxLength: 1200, description: "Pass nextCursor from the previous page." },
  },
};

export const ticketSchema = {
  $id: "Ticket",
  title: "Ticket",
  type: "object",
  required: ["id", "subject", "body", "status", "category", "priority", "summary", "createdAt", "updatedAt"],
  properties: {
    id: { type: "string" },
    subject: { type: "string" },
    body: { type: "string" },
    status: { type: "string", enum: ticketStatuses },
    category: { type: "string", nullable: true, enum: [...categories, null] },
    priority: { type: "string", nullable: true, enum: [...priorities, null] },
    summary: { type: "string", nullable: true },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
};

export const errorSchema = {
  $id: "ApiError",
  title: "API error",
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: { code: { type: "string" }, message: { type: "string" } },
    },
  },
};

export const ticketResponse = (description: string) => ({ $ref: "Ticket#", description });
export const errorResponse = (description: string) => ({ $ref: "ApiError#", description });

export const ticketListResponse = {
  description: "A page of tickets, newest first.",
  type: "object",
  required: ["items", "nextCursor"],
  properties: {
    items: { type: "array", items: { $ref: "Ticket#" } },
    nextCursor: { type: "string", nullable: true, description: "Null on the last page." },
  },
};

export const serviceErrors = {
  400: errorResponse("Invalid request."),
  500: errorResponse("Internal error."),
  503: errorResponse("Database temporarily unavailable."),
};
