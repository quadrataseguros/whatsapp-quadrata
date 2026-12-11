import type { FastifyInstance } from "fastify";
import { Prisma } from "../../generated/prisma/client.js";
import {
  MAX_PROPOSAL_PDF_BYTES,
  PRODUCT_LABELS,
  launchProposalSchema,
  normalizePhone,
  proposalReadingSchema,
  type ProposalItem,
  type ProposalStatusInfo,
} from "@wq/shared";
import { HttpError, badRequest, conflict, notFound } from "../../lib/errors.js";
import { displayName } from "../contacts/mappers.js";
import { findContactByPhone } from "../contacts/search.js";
import { authenticateKey } from "../integrations/key-auth.js";
import { ensureSaleComplete, saleData } from "../pipeline/sale.js";
import { pdfDigest, proposalInclude, toProposalItem } from "./service.js";

const OPEN = ["QUEUED", "SENT", "READ", "DUPLICATE", "FAILED"] as const;
/** Estados em que a vendedora já pode conferir e lançar (inclui falhas: dá para lançar à mão). */
const LAUNCHABLE = ["SENT", "READ", "DUPLICATE", "FAILED"] as const;
const PURGE_AFTER_MS = 30 * 24 * 60 * 60_000;

/** Caixa de PDF do Dashboard: arrastar a proposta, acompanhar a leitura e lançar a venda. */
export async function proposalRoutes(app: FastifyInstance) {
  const prisma = app.prisma;

  async function purgeOld() {
    await prisma.proposalUpload.deleteMany({
      where: { status: { in: ["LAUNCHED", "DISCARDED"] }, updatedAt: { lt: new Date(Date.now() - PURGE_AFTER_MS) } },
    });
  }

  // ------------------------------------------------------------ painel (login)

  await app.register(async (panel) => {
    panel.addHook("preHandler", app.authenticate);

    panel.get("/proposals", async () => {
      void purgeOld().catch(() => undefined);
      const rows = await prisma.proposalUpload.findMany({
        where: { status: { in: [...OPEN] } },
        include: proposalInclude,
        orderBy: { createdAt: "desc" },
        take: 50,
      });
      const info: ProposalStatusInfo = { configured: app.proposals.configured };
      return { ...info, items: rows.map(toProposalItem) satisfies ProposalItem[] };
    });

    panel.post("/proposals", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
      if (!app.proposals.configured) {
        throw new HttpError(503, "A caixa de PDF ainda não está ligada: falta CAIXA_MAGICA_URL e CAIXA_MAGICA_TOKEN no servidor.");
      }
      const file = await req.file();
      if (!file) throw badRequest("Escolha o PDF da proposta");
      const data = await file.toBuffer();
      if (file.file.truncated || data.length > MAX_PROPOSAL_PDF_BYTES) throw badRequest("O PDF passa de 16 MB");
      if (data.length === 0) throw badRequest("Arquivo vazio");
      if (data.subarray(0, 5).toString("latin1") !== "%PDF-") throw badRequest(`"${file.filename}" não é um PDF`);

      const same = await prisma.proposalUpload.findFirst({
        where: { sha256: pdfDigest(data), status: { notIn: ["DISCARDED"] } },
        include: proposalInclude,
        orderBy: { createdAt: "desc" },
      });
      if (same && same.status !== "FAILED") {
        throw conflict(
          same.status === "LAUNCHED"
            ? "Este PDF já virou uma venda."
            : `Este PDF já foi arrastado${same.user ? ` por ${same.user.name}` : ""}. Veja na lista abaixo.`,
        );
      }
      const row = await app.proposals.enqueue(req.currentUser.id, file.filename || "proposta.pdf", data);
      await prisma.event.create({
        data: {
          type: "PROPOSAL_UPLOADED",
          entity: "proposal",
          entityId: row.id,
          authorId: req.currentUser.id,
          data: { actorName: req.currentUser.name },
        },
      });
      return reply.status(201).send({ item: toProposalItem(row) });
    });

    panel.post<{ Params: { id: string } }>("/proposals/:id/retry", async (req) => {
      const ok = await app.proposals.retry(req.params.id);
      if (!ok) throw conflict("Só dá para tentar de novo um envio com erro que ainda tem o PDF");
      return { ok: true };
    });

    panel.delete<{ Params: { id: string } }>("/proposals/:id", async (req) => {
      const row = await prisma.proposalUpload.findUnique({ where: { id: req.params.id } });
      if (!row) throw notFound("Proposta não encontrada");
      if (row.status === "LAUNCHED") throw conflict("Esta proposta já virou uma venda");
      // Descartar apaga o PDF e os dados pessoais da leitura.
      await prisma.proposalUpload.update({
        where: { id: row.id },
        data: { status: "DISCARDED", pdf: null, reading: Prisma.DbNull, readAt: null },
      });
      return { ok: true };
    });

    /** Conferiu e completou: cria o cartão em "Proposta enviada" (a venda segue para a Arena). */
    panel.post<{ Params: { id: string } }>("/proposals/:id/launch", async (req, reply) => {
      const input = launchProposalSchema.parse(req.body);
      const upload = await prisma.proposalUpload.findUnique({ where: { id: req.params.id }, include: proposalInclude });
      if (!upload) throw notFound("Proposta não encontrada");
      if (upload.status === "LAUNCHED") throw conflict("Esta proposta já virou uma venda");
      if (!(LAUNCHABLE as readonly string[]).includes(upload.status)) {
        throw conflict(upload.status === "QUEUED" ? "O PDF ainda está sendo enviado à Caixa Mágica" : "Esta proposta foi descartada");
      }

      const stage = await prisma.pipelineStage.findFirst({ where: { kind: "PROPOSAL" } });
      if (!stage) throw conflict('Defina qual etapa do funil é a "Proposta enviada" (Editar etapas)');

      // Dono da venda: quem arrastou o PDF (ou, se saiu da equipe, quem está lançando).
      const uploader = upload.userId ? await prisma.user.findFirst({ where: { id: upload.userId, active: true } }) : null;
      const ownerId = uploader?.id ?? req.currentUser.id;

      const reading = proposalReadingSchema.safeParse(upload.reading);
      const readPhone = reading.success && reading.data.estado === "lida" ? normalizePhone(reading.data.segurado.telefone ?? "") : null;
      const readName = reading.success && reading.data.estado === "lida" ? reading.data.segurado.nome?.trim() || null : null;

      let contact = input.contactId ? await prisma.contact.findUnique({ where: { id: input.contactId } }) : null;
      if (input.contactId && !contact) throw badRequest("Contato não encontrado");
      if (!contact) {
        const phone = (input.phone ? normalizePhone(input.phone) : null) ?? readPhone;
        if (!phone) throw badRequest("Escolha o cliente: o PDF não trouxe um telefone válido");
        contact = await findContactByPhone(prisma, phone);
        if (!contact) {
          contact = await prisma.contact.create({
            data: { waId: phone, phone, name: input.clientName?.trim() || readName },
          });
          await prisma.event.create({
            data: {
              type: "CONTACT_CREATED",
              entity: "contact",
              entityId: contact.id,
              authorId: req.currentUser.id,
              data: { actorName: req.currentUser.name },
            },
          });
        }
      }

      const sale = saleData(input);
      const missingFields = { insurer: null, product: null, saleType: null, netPremiumCents: null, creditCents: null, commissionBp: null };
      const full = { ...missingFields, ...sale, ownerId };
      ensureSaleComplete(full, stage.name);

      const label = [PRODUCT_LABELS[input.product!], full.insurer].filter(Boolean).join(" ");
      const title = `${label} - ${displayName(contact)}`.slice(0, 120);
      const last = await prisma.deal.findFirst({ where: { stageId: stage.id }, orderBy: { position: "desc" } });

      const deal = await prisma.$transaction(async (tx) => {
        // Só um lançamento por proposta, mesmo com dois cliques ao mesmo tempo.
        const claimed = await tx.proposalUpload.updateMany({
          where: { id: upload.id, status: { in: [...LAUNCHABLE] } },
          data: { status: "LAUNCHED" },
        });
        if (claimed.count === 0) throw conflict("Esta proposta já foi lançada");
        const d = await tx.deal.create({
          data: {
            title,
            contactId: contact.id,
            stageId: stage.id,
            ownerId,
            position: (last?.position ?? 0) + 1024,
            proposalAt: new Date(),
            ...sale,
          },
        });
        // Depois de lançada, a leitura (nome e telefone) não precisa mais ficar aqui.
        await tx.$executeRaw`UPDATE "proposal_uploads" SET "reading" = NULL, "pdf" = NULL, "deal_id" = ${d.id} WHERE "id" = ${upload.id}`;
        await tx.event.create({
          data: {
            type: "DEAL_CREATED",
            entity: "deal",
            entityId: d.id,
            authorId: req.currentUser.id,
            data: { actorName: req.currentUser.name, toStage: stage.name, fromProposal: true },
          },
        });
        return d;
      });
      await app.arena.sync(deal.id, stage.kind);
      return reply.status(201).send({ dealId: deal.id });
    });
  });

  // ------------------------------------------------------------ Caixa Mágica avisa a leitura (chave de integração)

  app.post<{ Params: { ref: string } }>(
    "/integrations/proposals/:ref/reading",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (req) => {
      await authenticateKey(prisma, req);
      const reading = proposalReadingSchema.parse(req.body);
      if (!/^[0-9a-f-]{36}$/.test(req.params.ref)) throw badRequest("Referência inválida");
      const row = await prisma.proposalUpload.findUnique({ where: { id: req.params.ref } });
      // Pedido que não é daqui (ou já descartado/lançado): aceita sem guardar, para a Caixa Mágica não insistir.
      if (!row || row.status === "LAUNCHED" || row.status === "DISCARDED") return { ok: true, ignored: true };
      await prisma.proposalUpload.update({
        where: { id: row.id },
        data: {
          reading,
          readAt: new Date(),
          status: reading.estado === "lida" ? "READ" : "FAILED",
          lastError: reading.estado === "erro" ? (reading.motivos[0] ?? "Não foi possível ler o PDF.").slice(0, 300) : null,
          pdf: null,
        },
      });
      return { ok: true, ignored: false };
    },
  );
}
