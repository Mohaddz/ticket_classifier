import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify from "fastify";
import type { Pool } from "pg";
import { errorSchema, ticketSchema } from "./schemas";
import { registerTicketRoutes } from "./tickets";

export async function buildApi(db: Pool, submissionsPerMinute: number, logger = true) {
  const app = Fastify({
    logger,
    routerOptions: { maxParamLength: 1_600 },
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  await app.register(rateLimit, { global: false });
  await app.register(swagger, {
    openapi: { openapi: "3.0.3", info: { title: "Ticket classification API", version: "1.0.0" } },
  });
  await app.register(swaggerUi, { routePrefix: "/docs", staticCSP: true });
  app.addSchema(ticketSchema);
  app.addSchema(errorSchema);
  registerTicketRoutes(app, db, submissionsPerMinute);

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({ error: { code: "NOT_FOUND", message: "Resource not found." } });
  });

  app.setErrorHandler((error, request, reply) => {
    const { statusCode, code, message } = error as { statusCode?: number; code?: string; message?: string };
    if (statusCode === 429) {
      return reply.code(429).send({ error: {
        code: "RATE_LIMIT_EXCEEDED", message: "Too many ticket submissions. Try again shortly.",
      } });
    }
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({ error: { code: "INVALID_REQUEST", message: "Invalid request." } });
    }

    const unavailable = /^(?:08...|53...|57P0[123]|57014|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|ENETUNREACH|ENOTFOUND|EAI_AGAIN)$/.test(code ?? "")
      || /connection terminated|timeout exceeded when trying to connect/i.test(message ?? "");
    request.log.error({ code }, "Request failed");
    return unavailable
      ? reply.code(503).send({ error: { code: "DATABASE_UNAVAILABLE", message: "Database temporarily unavailable." } })
      : reply.code(500).send({ error: { code: "INTERNAL_ERROR", message: "An internal error occurred." } });
  });

  return app;
}
