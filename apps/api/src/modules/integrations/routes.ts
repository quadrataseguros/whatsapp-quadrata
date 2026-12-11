import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  INTEGRATION_LIMITS,
  createIntegrationKeySchema,
  integrationMessageSchema,
  type IntegrationKeyItem,
} from "@wq/shared";
import { HttpError, badRequest, notFound, unauthorized } from "../../lib/errors.js";
import { generateKey, prefixOf, verifyKey } from "./keys.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;

/**
 * Integrações com outros sistemas da Quadrata.
 * - Chaves (só administrador, com login): criar, listar, revogar.
 * - Envio de aviso (`POST /integrations/messages`): autenticado pela chave no cabeçalho
 *   `Authorization: Bearer wqk_...`, nunca por cookie. Limites por chave contra disparo em massa.
 */
export async function integrationRoutes(app: FastifyInstance) {
  const prisma = app.prisma;

  // ------------------------------------------------------------ chaves (painel)

  await app.register(async (admin) => {
    admin.addHook("preHandler", app.requireAdmin);

    admin.get("/integrations/keys", async () => {
      const since = new Date(Date.now() - DAY_MS);
      const keys = await prisma.integrationKey.findMany({ orderBy: { createdAt: "desc" } });
      const counts = await prisma.integrationRequest.groupBy({
        by: ["keyId"],
        where: { createdAt: { gte: since }, status: "SENT" },
        _count: { _all: true },
      });
      const byKey = new Map(counts.map((c) => [c.keyId, c._count._all]));
      const items: IntegrationKeyItem[] = keys.map((k) => ({
        id: k.id,
        name: k.name,
        prefix: k.prefix,
        createdAt: k.createdAt.toISOString(),
        lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
        revokedAt: k.revokedAt?.toISOString() ?? null,
        sentLast24h: byKey.get(k.id) ?? 0,
      }));
      return { keys: items };
    });

    admin.post("/integrations/keys", async (req, reply) => {
      const { name } = createIntegrationKeySchema.parse(req.body);
      const { key, prefix, hash } = await generateKey();
      const created = await prisma.integrationKey.create({
        data: { name, prefix, keyHash: hash, createdById: req.currentUser.id },
      });
      await prisma.event.create({
        data: {
          type: "INTEGRATION_KEY_CREATED",
          entity: "integration_key",
          entityId: created.id,
          authorId: req.currentUser.id,
          data: { actorName: req.currentUser.name, name },
        },
      });
      // A chave completa só aparece nesta resposta.
      return reply.status(201).send({ id: created.id, name, prefix, key });
    });

    admin.delete<{ Params: { id: string } }>("/integrations/keys/:id", async (req) => {
      const k = await prisma.integrationKey.findUnique({ where: { id: req.params.id } });
      if (!k) throw notFound("Chave não encontrada");
      if (!k.revokedAt) {
        await prisma.integrationKey.update({ where: { id: k.id }, data: { revokedAt: new Date() } });
        await prisma.event.create({
          data: {
            type: "INTEGRATION_KEY_REVOKED",
            entity: "integration_key",
            entityId: k.id,
            authorId: req.currentUser.id,
            data: { actorName: req.currentUser.name, name: k.name },
          },
        });
      }
      return { ok: true };
    });
  });

  // ------------------------------------------------------------ envio (outro sistema)

  async function keyFromRequest(req: FastifyRequest) {
    const header = req.headers.authorization ?? "";
    const raw = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const prefix = prefixOf(raw);
    if (!prefix) throw unauthorized("Chave de integração ausente ou inválida");
    const key = await prisma.integrationKey.findUnique({ where: { prefix } });
    if (!key || key.revokedAt || !(await verifyKey(key.keyHash, raw))) {
      throw unauthorized("Chave de integração ausente ou inválida");
    }
    await prisma.integrationKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
    return key;
  }

  async function pickConnection(from?: string) {
    if (from) {
      const c = await prisma.connection.findFirst({ where: { phoneNumber: from } });
      if (!c) throw badRequest("Número de origem não cadastrado");
      if (c.status !== "CONNECTED") throw new HttpError(503, "O número de origem não está conectado agora");
      return c;
    }
    const connected = await prisma.connection.findMany({ where: { status: "CONNECTED" } });
    if (connected.length === 0) throw new HttpError(503, "Nenhum número conectado agora");
    if (connected.length > 1) throw badRequest("Há mais de um número conectado: informe o número de origem (from)");
    return connected[0]!;
  }

  app.post(
    "/integrations/messages",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const key = await keyFromRequest(req);
      const input = integrationMessageSchema.parse(req.body);

      const previous = await prisma.integrationRequest.findUnique({
        where: { keyId_idempotencyKey: { keyId: key.id, idempotencyKey: input.idempotencyKey } },
      });
      if (previous) {
        return { status: previous.status, duplicate: true, conversationId: previous.conversationId, messageId: previous.messageId };
      }

      const now = Date.now();
      const [lastMinute, lastDay] = await Promise.all([
        prisma.integrationRequest.count({ where: { keyId: key.id, createdAt: { gte: new Date(now - MINUTE_MS) } } }),
        prisma.integrationRequest.count({ where: { keyId: key.id, createdAt: { gte: new Date(now - DAY_MS) } } }),
      ]);
      if (lastMinute >= INTEGRATION_LIMITS.perMinute || lastDay >= INTEGRATION_LIMITS.perDay) {
        return reply.status(429).send({ error: "Limite de envios da integração atingido. Tente mais tarde." });
      }

      const connection = await pickConnection(input.from);

      let request;
      try {
        request = await prisma.integrationRequest.create({
          data: { keyId: key.id, idempotencyKey: input.idempotencyKey, source: input.source },
        });
      } catch {
        // Pedido repetido ao mesmo tempo: o outro é que envia.
        return reply.status(409).send({ error: "Pedido em andamento" });
      }

      const { conversationId, message } = await app.inbox.sendIntegration({
        connectionId: connection.id,
        phone: input.phone,
        name: input.name,
        text: input.text,
        source: input.source,
      });
      const status = message.status === "FAILED" ? "FAILED" : "SENT";
      await prisma.integrationRequest.update({
        where: { id: request.id },
        data: { conversationId, messageId: message.id, status, error: message.error },
      });
      return { status, duplicate: false, conversationId, messageId: message.id };
    },
  );
}
