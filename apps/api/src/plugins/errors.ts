import type { FastifyError, FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { HttpError } from "../lib/errors.js";

export function registerErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof ZodError) {
      const details: Record<string, string[]> = {};
      for (const issue of err.issues) {
        const key = issue.path.join(".") || "_";
        (details[key] ??= []).push(issue.message);
      }
      const first = err.issues[0]?.message ?? "Dados inválidos";
      return reply.status(400).send({ error: first, details });
    }
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send(err.code ? { error: err.message, code: err.code } : { error: err.message });
    }
    const statusCode = (err as FastifyError).statusCode;
    if (statusCode === 429) {
      return reply.status(429).send({ error: "Muitas tentativas. Aguarde um minuto e tente de novo." });
    }
    if (statusCode && statusCode < 500) {
      return reply.status(statusCode).send({ error: "Requisição inválida" });
    }
    req.log.error({ err }, "erro não tratado");
    return reply.status(500).send({ error: "Erro interno. Tente novamente." });
  });
}
