import type { FastifyInstance } from "fastify";
import { quickReplySchema, type QuickReply } from "@wq/shared";
import { conflict, notFound } from "../../lib/errors.js";

type Row = { id: string; shortcut: string; text: string; updatedAt: Date; createdBy: { name: string } | null };

const toPublic = (r: Row): QuickReply => ({
  id: r.id,
  shortcut: r.shortcut,
  text: r.text,
  createdBy: r.createdBy?.name ?? null,
  updatedAt: r.updatedAt.toISOString(),
});

const include = { createdBy: { select: { name: true } } } as const;

/** Banco de frases prontas, compartilhado pela equipe. Todos usam e editam. */
export async function quickReplyRoutes(app: FastifyInstance) {
  const prisma = app.prisma;
  app.addHook("preHandler", app.authenticate);

  app.get("/quick-replies", async () => {
    const rows = await prisma.quickReply.findMany({ include, orderBy: { shortcut: "asc" } });
    return { quickReplies: rows.map(toPublic) };
  });

  app.post("/quick-replies", async (req, reply) => {
    const input = quickReplySchema.parse(req.body);
    if (await prisma.quickReply.findUnique({ where: { shortcut: input.shortcut } })) {
      throw conflict(`Já existe a resposta /${input.shortcut}`);
    }
    const row = await prisma.quickReply.create({
      data: { ...input, createdById: req.currentUser.id },
      include,
    });
    return reply.status(201).send({ quickReply: toPublic(row) });
  });

  app.put<{ Params: { id: string } }>("/quick-replies/:id", async (req) => {
    const input = quickReplySchema.parse(req.body);
    const current = await prisma.quickReply.findUnique({ where: { id: req.params.id } });
    if (!current) throw notFound("Resposta rápida não encontrada");
    const clash = await prisma.quickReply.findUnique({ where: { shortcut: input.shortcut } });
    if (clash && clash.id !== current.id) throw conflict(`Já existe a resposta /${input.shortcut}`);
    const row = await prisma.quickReply.update({ where: { id: current.id }, data: input, include });
    return { quickReply: toPublic(row) };
  });

  app.delete<{ Params: { id: string } }>("/quick-replies/:id", async (req) => {
    const { count } = await prisma.quickReply.deleteMany({ where: { id: req.params.id } });
    if (!count) throw notFound("Resposta rápida não encontrada");
    return { ok: true };
  });
}
