import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import type { Category, Priority, TicketInput } from "../ticket";
import { getTicket, listTickets, submitTicket, type TicketCursor } from "../db/tickets";

import {
  errorResponse, serviceErrors, submissionSchema, ticketListQuerySchema,
  ticketListResponse, ticketParamsSchema, ticketResponse,
} from "./schemas";

interface ListQuery {
  category?: Category;
  priority?: Priority;
  limit?: string;
  cursor?: string;
}

function decodeCursor(value: string): TicketCursor | undefined {
  try {
    if (!/^[a-zA-Z0-9_-]+$/.test(value)) return;
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value) return;
    const decoded: unknown = JSON.parse(bytes.toString("utf8"));
    if (!Array.isArray(decoded) || decoded.length !== 2) return;
    const [createdAt, ticketId] = decoded;
    if (typeof createdAt !== "string" || !/^\d{4}-/.test(createdAt) || createdAt.startsWith("0000")
      || new Date(createdAt).toISOString() !== createdAt) return;
    if (typeof ticketId !== "string" || !ticketId.trim() || ticketId.includes("\0") || Array.from(ticketId).length > 128) return;
    return { createdAt, id: ticketId };
  } catch {
    return undefined;
  }
}

function ticketLocation(ticketId: string): string {
  return `/tickets/${encodeURIComponent(ticketId)}`;
}

export function registerTicketRoutes(app: FastifyInstance, db: Pool, submissionsPerMinute: number): void {
  app.post<{ Body: TicketInput }>("/tickets", {
    schema: {
      summary: "Submit a ticket",
      description: "Accepts a ticket for asynchronous classification. A duplicate ID returns the existing ticket.",
      operationId: "submitTicket",
      tags: ["Tickets"],
      body: submissionSchema,
      response: {
        200: ticketResponse("Existing ticket."),
        202: ticketResponse("Ticket accepted. The Location header points to its status."),
        413: errorResponse("Request body too large."),
        415: errorResponse("Unsupported content type."),
        429: errorResponse("Submission limit exceeded. Retry-After specifies when to retry."),
        ...serviceErrors,
      },
    },
    bodyLimit: 220_000,
    config: { rateLimit: { max: submissionsPerMinute, timeWindow: "1 minute" } },
  }, async (request, reply) => {
    const { id, subject, body } = request.body;
    if (id === "." || id === ".." || ![id, subject, body].every((value) => value.isWellFormed())) {
      return reply.code(400).send({ error: { code: "INVALID_REQUEST", message: "Invalid request." } });
    }
    const { created, ticket } = await submitTicket(db, request.body);
    if (created) reply.header("Location", ticketLocation(ticket.id));
    return reply.code(created ? 202 : 200).send(ticket);
  });

  app.get<{ Params: { id: string } }>("/tickets/:id", {
    schema: {
      summary: "Get a ticket",
      operationId: "getTicket",
      tags: ["Tickets"],
      params: ticketParamsSchema,
      response: {
        200: ticketResponse("Current ticket and classification status."),
        404: errorResponse("Ticket not found."),
        ...serviceErrors,
      },
    },
  }, async (request, reply) => {
    const ticket = await getTicket(db, request.params.id);
    return ticket ?? reply.code(404).send({ error: { code: "TICKET_NOT_FOUND", message: "Ticket not found." } });
  });

  app.get<{ Querystring: ListQuery }>("/tickets", {
    schema: {
      summary: "List tickets",
      operationId: "listTickets",
      tags: ["Tickets"],
      querystring: ticketListQuerySchema,
      response: { 200: ticketListResponse, ...serviceErrors },
    },
  }, async (request, reply) => {
    const { category, priority, limit: requestedLimit, cursor: encoded } = request.query;
    const limit = Number(requestedLimit ?? 20);
    const cursor = encoded === undefined ? undefined : decodeCursor(encoded);
    if (encoded !== undefined && !cursor) {
      return reply.code(400).send({ error: { code: "INVALID_CURSOR", message: "Invalid pagination cursor." } });
    }
    const rows = await listTickets(db, { category, priority, limit, cursor });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const nextCursor = last && rows.length > limit
      ? Buffer.from(JSON.stringify([last.createdAt, last.id])).toString("base64url")
      : null;
    return { items, nextCursor };
  });
}
