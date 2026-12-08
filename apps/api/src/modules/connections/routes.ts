import type { FastifyInstance } from "fastify";
import QRCode from "qrcode";
import { createConnectionSchema, type PublicConnection } from "@wq/shared";
import { notFound } from "../../lib/errors.js";

type ConnectionRow = Awaited<ReturnType<FastifyInstance["prisma"]["connection"]["findFirstOrThrow"]>>;

export async function connectionRoutes(app: FastifyInstance) {
  const prisma = app.prisma;
  const manager = app.whatsapp;
  app.addHook("preHandler", app.requireAdmin);

  async function toPublic(c: ConnectionRow): Promise<PublicConnection> {
    const runtime = manager.runtimeState(c.id);
    const status = runtime?.status ?? c.status;
    const qr = status === "QR_PENDING" && runtime?.qr ? await QRCode.toDataURL(runtime.qr, { margin: 1, width: 280 }) : null;
    return {
      id: c.id,
      name: c.name,
      phoneNumber: runtime?.phoneNumber ?? c.phoneNumber,
      status,
      lastError: runtime ? (runtime.error ?? null) : c.lastError,
      connectedAt: c.connectedAt?.toISOString() ?? null,
      qr,
    };
  }

  async function load(id: string) {
    const c = await prisma.connection.findUnique({ where: { id } });
    if (!c) throw notFound("Conexão não encontrada");
    return c;
  }

  app.get("/connections", async () => {
    const rows = await prisma.connection.findMany({ orderBy: { createdAt: "asc" } });
    return { connections: await Promise.all(rows.map(toPublic)) };
  });

  app.get<{ Params: { id: string } }>("/connections/:id", async (req) => {
    return { connection: await toPublic(await load(req.params.id)) };
  });

  app.post("/connections", async (req, reply) => {
    const input = createConnectionSchema.parse(req.body);
    const c = await prisma.connection.create({ data: { name: input.name } });
    req.log.info({ connectionId: c.id, by: req.currentUser.id }, "conexão criada");
    return reply.status(201).send({ connection: await toPublic(c) });
  });

  app.post<{ Params: { id: string } }>("/connections/:id/connect", async (req) => {
    await load(req.params.id);
    await manager.connect(req.params.id);
    req.log.info({ connectionId: req.params.id, by: req.currentUser.id }, "conexão iniciada");
    return { connection: await toPublic(await load(req.params.id)) };
  });

  app.post<{ Params: { id: string } }>("/connections/:id/disconnect", async (req) => {
    await load(req.params.id);
    await manager.disconnect(req.params.id);
    req.log.info({ connectionId: req.params.id, by: req.currentUser.id }, "conexão desconectada");
    return { connection: await toPublic(await load(req.params.id)) };
  });

  app.delete<{ Params: { id: string } }>("/connections/:id", async (req) => {
    await load(req.params.id);
    await manager.remove(req.params.id);
    req.log.info({ connectionId: req.params.id, by: req.currentUser.id }, "conexão removida");
    return { ok: true };
  });
}
