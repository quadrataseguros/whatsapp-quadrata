import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  createDealSchema,
  isSaleStage,
  missingSaleFields,
  moveDealSchema,
  stageOrderSchema,
  stageSchema,
  updateDealSchema,
  type DealEvent,
  type PipelineStage,
  type StageKind,
} from "@wq/shared";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";
import { dealInclude, toDealCard, toDealSale } from "../contacts/mappers.js";

const toStage = (s: { id: string; name: string; position: number; kind: StageKind | null }): PipelineStage => ({
  id: s.id,
  name: s.name,
  position: s.position,
  kind: s.kind,
});

type SaleInput = {
  insurer?: string | null;
  product?: string | null;
  saleType?: string | null;
  netPremiumCents?: number | null;
  creditCents?: number | null;
  commissionPct?: number | null;
};

/** Campos de venda enviados → colunas do banco (só os que vieram). */
function saleData(input: SaleInput) {
  return {
    ...(input.insurer !== undefined ? { insurer: input.insurer } : {}),
    ...(input.product !== undefined ? { product: input.product } : {}),
    ...(input.saleType !== undefined ? { saleType: input.saleType } : {}),
    ...(input.netPremiumCents !== undefined ? { netPremiumCents: input.netPremiumCents } : {}),
    ...(input.creditCents !== undefined ? { creditCents: input.creditCents } : {}),
    ...(input.commissionPct !== undefined
      ? { commissionBp: input.commissionPct == null ? null : Math.round(input.commissionPct * 100) }
      : {}),
  };
}

/** Funil de vendas: etapas (admin) e negócios (todos), com histórico. */
export async function pipelineRoutes(app: FastifyInstance) {
  const prisma = app.prisma;
  app.addHook("preHandler", app.authenticate);

  const requireAdmin = (req: FastifyRequest) => {
    if (req.currentUser.role !== "ADMIN") throw forbidden("Só administradores podem alterar as etapas do funil");
  };

  async function dealEvent(type: string, dealId: string, req: FastifyRequest, data?: object) {
    await prisma.event.create({
      data: {
        type,
        entity: "deal",
        entityId: dealId,
        authorId: req.currentUser.id,
        data: { actorName: req.currentUser.name, ...data },
      },
    });
  }

  async function loadDeal(id: string) {
    const d = await prisma.deal.findUnique({ where: { id }, include: { stage: true } });
    if (!d) throw notFound("Negócio não encontrado");
    return d;
  }

  async function card(id: string) {
    const states = await app.arena.states([id]);
    return toDealCard(await prisma.deal.findUniqueOrThrow({ where: { id }, include: dealInclude }), states.get(id) ?? null);
  }

  /** Etapa de venda (Proposta enviada, Apólice emitida) só com os dados que a Arena precisa. */
  function ensureSaleComplete(
    d: { ownerId: string | null; insurer: string | null; product: string | null; saleType: string | null; netPremiumCents: number | null; creditCents: number | null; commissionBp: number | null },
    stageName: string,
  ) {
    const missing = missingSaleFields(toDealSale(d), !!d.ownerId);
    if (missing.length > 0) throw badRequest(`Para ficar em "${stageName}", preencha: ${missing.join(", ")}`);
  }

  async function ensureOwner(ownerId: string | null | undefined) {
    if (!ownerId) return;
    const u = await prisma.user.findFirst({ where: { id: ownerId, active: true } });
    if (!u) throw badRequest("Responsável não encontrado ou desativado");
  }

  // ------------------------------------------------------------ quadro

  app.get<{ Querystring: { owner?: string; q?: string } }>("/pipeline", async (req) => {
    const owner = req.query.owner === "me" ? req.currentUser.id : req.query.owner || undefined;
    const q = req.query.q?.trim();
    const [stages, deals] = await Promise.all([
      prisma.pipelineStage.findMany({ orderBy: { position: "asc" } }),
      prisma.deal.findMany({
        where: {
          ...(owner ? { ownerId: owner } : {}),
          ...(q
            ? {
                OR: [
                  { title: { contains: q, mode: "insensitive" as const } },
                  { contact: { name: { contains: q, mode: "insensitive" as const } } },
                  { contact: { pushName: { contains: q, mode: "insensitive" as const } } },
                ],
              }
            : {}),
        },
        include: dealInclude,
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      }),
    ]);
    const states = await app.arena.states(deals.map((d) => d.id));
    return { stages: stages.map(toStage), deals: deals.map((d) => toDealCard(d, states.get(d.id) ?? null)) };
  });

  // ------------------------------------------------------------ etapas

  app.get("/pipeline/stages", async () => {
    const stages = await prisma.pipelineStage.findMany({ orderBy: { position: "asc" } });
    return { stages: stages.map(toStage) };
  });

  app.post("/pipeline/stages", async (req, reply) => {
    requireAdmin(req);
    const { name, kind } = stageSchema.parse(req.body);
    const last = await prisma.pipelineStage.findFirst({ orderBy: { position: "desc" } });
    const s = await prisma.$transaction(async (tx) => {
      if (kind) await tx.pipelineStage.updateMany({ where: { kind }, data: { kind: null } });
      return tx.pipelineStage.create({ data: { name, kind: kind ?? null, position: (last?.position ?? 0) + 1 } });
    });
    return reply.status(201).send({ stage: toStage(s) });
  });

  app.put("/pipeline/stages/order", async (req) => {
    requireAdmin(req);
    const { ids } = stageOrderSchema.parse(req.body);
    const all = await prisma.pipelineStage.findMany({ select: { id: true } });
    const same = ids.length === all.length && new Set(ids).size === ids.length && all.every((s) => ids.includes(s.id));
    if (!same) throw badRequest("Envie todas as etapas, cada uma uma vez");
    await prisma.$transaction(ids.map((id, i) => prisma.pipelineStage.update({ where: { id }, data: { position: i + 1 } })));
    const stages = await prisma.pipelineStage.findMany({ orderBy: { position: "asc" } });
    return { stages: stages.map(toStage) };
  });

  app.put<{ Params: { id: string } }>("/pipeline/stages/:id", async (req) => {
    requireAdmin(req);
    const { name, kind } = stageSchema.parse(req.body);
    const s = await prisma.pipelineStage.findUnique({ where: { id: req.params.id } });
    if (!s) throw notFound("Etapa não encontrada");
    // Cada papel fica em uma etapa só: passar o papel tira da etapa que o tinha.
    const updated = await prisma.$transaction(async (tx) => {
      if (kind) await tx.pipelineStage.updateMany({ where: { kind, NOT: { id: s.id } }, data: { kind: null } });
      return tx.pipelineStage.update({ where: { id: s.id }, data: { name, ...(kind !== undefined ? { kind } : {}) } });
    });
    return { stage: toStage(updated) };
  });

  app.delete<{ Params: { id: string } }>("/pipeline/stages/:id", async (req) => {
    requireAdmin(req);
    const s = await prisma.pipelineStage.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { deals: true } } },
    });
    if (!s) throw notFound("Etapa não encontrada");
    if (s._count.deals > 0) throw conflict("Mova os negócios desta etapa antes de excluí-la");
    if ((await prisma.pipelineStage.count()) <= 1) throw conflict("O funil precisa de pelo menos uma etapa");
    await prisma.pipelineStage.delete({ where: { id: s.id } });
    return { ok: true };
  });

  // ------------------------------------------------------------ negócios

  app.post("/deals", async (req, reply) => {
    const input = createDealSchema.parse(req.body);
    const contact = await prisma.contact.findUnique({ where: { id: input.contactId } });
    if (!contact) throw badRequest("Contato não encontrado");
    const stage = input.stageId
      ? await prisma.pipelineStage.findUnique({ where: { id: input.stageId } })
      : await prisma.pipelineStage.findFirst({ orderBy: { position: "asc" } });
    if (!stage) throw badRequest("Etapa não encontrada");
    const ownerId = input.ownerId === undefined ? req.currentUser.id : input.ownerId;
    await ensureOwner(ownerId);
    const sale = saleData(input);
    const inSale = isSaleStage(stage.kind);
    if (inSale) {
      ensureSaleComplete(
        { ownerId, insurer: null, product: null, saleType: null, netPremiumCents: null, creditCents: null, commissionBp: null, ...sale },
        stage.name,
      );
    }
    const last = await prisma.deal.findFirst({ where: { stageId: stage.id }, orderBy: { position: "desc" } });
    const d = await prisma.deal.create({
      data: {
        title: input.title,
        contactId: contact.id,
        stageId: stage.id,
        ownerId,
        valueCents: input.valueCents ?? null,
        position: (last?.position ?? 0) + 1024,
        ...sale,
        ...(inSale ? { proposalAt: new Date() } : {}),
      },
    });
    await dealEvent("DEAL_CREATED", d.id, req, { toStage: stage.name });
    if (inSale) await app.arena.sync(d.id, stage.kind);
    return reply.status(201).send({ deal: await card(d.id) });
  });

  app.get<{ Params: { id: string } }>("/deals/:id", async (req) => {
    await loadDeal(req.params.id);
    return { deal: await card(req.params.id) };
  });

  app.patch<{ Params: { id: string } }>("/deals/:id", async (req) => {
    const input = updateDealSchema.parse(req.body);
    const d = await loadDeal(req.params.id);
    await ensureOwner(input.ownerId);
    const sale = saleData(input);
    const inSale = isSaleStage(d.stage.kind);
    // Já está na Arena: não pode ficar sem os dados da venda.
    if (inSale) {
      ensureSaleComplete({ ...d, ...sale, ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}) }, d.stage.name);
    }
    await prisma.deal.update({
      where: { id: d.id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
        ...(input.valueCents !== undefined ? { valueCents: input.valueCents } : {}),
        ...sale,
      },
    });
    await dealEvent("DEAL_UPDATED", d.id, req);
    // Valores ou responsável mudaram: atualiza a mesma venda na Arena.
    if (inSale && (Object.keys(sale).length > 0 || input.ownerId !== undefined || input.title !== undefined)) {
      await app.arena.sync(d.id, d.stage.kind);
    }
    return { deal: await card(d.id) };
  });

  /** Arrastar no Kanban: muda de etapa e/ou de posição na coluna. */
  app.post<{ Params: { id: string } }>("/deals/:id/move", async (req) => {
    const { stageId, index } = moveDealSchema.parse(req.body);
    const d = await loadDeal(req.params.id);
    const target = await prisma.pipelineStage.findUnique({ where: { id: stageId } });
    if (!target) throw badRequest("Etapa não encontrada");
    const changing = d.stageId !== stageId;
    const entersSale = changing && isSaleStage(target.kind) && !isSaleStage(d.stage.kind);
    if (changing && isSaleStage(target.kind)) ensureSaleComplete(d, target.name);

    const column = await prisma.deal.findMany({
      where: { stageId, NOT: { id: d.id } },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      select: { id: true },
    });
    const ids = column.map((c) => c.id);
    ids.splice(Math.min(index, ids.length), 0, d.id);
    await prisma.$transaction(
      ids.map((id, i) =>
        prisma.deal.update({
          where: { id },
          data: {
            position: (i + 1) * 1024,
            ...(id === d.id ? { stageId, ...(entersSale ? { proposalAt: new Date() } : {}) } : {}),
          },
        }),
      ),
    );
    if (changing) {
      await dealEvent("STAGE_CHANGED", d.id, req, { fromStage: d.stage.name, toStage: target.name });
      // Entra na Arena em Proposta enviada; sai em Recusada (ou ao voltar para Lead/Cotação).
      if (isSaleStage(target.kind) || isSaleStage(d.stage.kind)) await app.arena.sync(d.id, target.kind);
    }
    return { deal: await card(d.id) };
  });

  app.delete<{ Params: { id: string } }>("/deals/:id", async (req) => {
    const d = await loadDeal(req.params.id);
    if (req.currentUser.role !== "ADMIN" && d.ownerId !== req.currentUser.id) {
      throw forbidden("Só o responsável ou um administrador pode excluir o negócio");
    }
    await prisma.deal.delete({ where: { id: d.id } });
    await prisma.event.deleteMany({ where: { entity: "deal", entityId: d.id } });
    await app.arena.sync(d.id, null, { deleted: true });
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>("/deals/:id/events", async (req) => {
    await loadDeal(req.params.id);
    const rows = await prisma.event.findMany({
      where: { entity: "deal", entityId: req.params.id },
      orderBy: { createdAt: "asc" },
    });
    return {
      events: rows.map((e): DealEvent => {
        const data = (e.data ?? {}) as Record<string, string | null>;
        return {
          id: e.id,
          type: e.type,
          actorName: data.actorName ?? null,
          fromStage: data.fromStage ?? null,
          toStage: data.toStage ?? null,
          createdAt: e.createdAt.toISOString(),
        };
      }),
    };
  });
}
