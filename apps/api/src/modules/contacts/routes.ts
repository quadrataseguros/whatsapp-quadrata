import type { FastifyInstance } from "fastify";
import {
  contactTagsSchema,
  contactUpdateSchema,
  createContactSchema,
  optInSchema,
  startConversationSchema,
  tagSchema,
  type ContactDetail,
  type ContactSummary,
} from "@wq/shared";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";
import { avatarUrl, dealInclude, displayName, toDealCard, toTag } from "./mappers.js";

const PAGE_SIZE = 50;

const summaryInclude = {
  tags: { include: { tag: true }, orderBy: { tag: { name: "asc" as const } } },
  conversations: { select: { lastMessageAt: true }, orderBy: { lastMessageAt: "desc" as const }, take: 1 },
} as const;

type SummaryRow = {
  id: string;
  name: string | null;
  pushName: string | null;
  phone: string | null;
  email: string | null;
  avatarMediaId: string | null;
  optIn: boolean;
  tags: { tag: { id: string; name: string; color: string } }[];
  conversations: { lastMessageAt: Date }[];
};

function toSummary(c: SummaryRow): ContactSummary {
  return {
    id: c.id,
    displayName: displayName(c),
    name: c.name,
    pushName: c.pushName,
    phone: c.phone,
    email: c.email,
    avatarUrl: avatarUrl(c.avatarMediaId),
    tags: c.tags.map((t) => toTag(t.tag)),
    optIn: c.optIn,
    lastMessageAt: c.conversations[0]?.lastMessageAt.toISOString() ?? null,
  };
}

/** Contatos, tags, opt-in (LGPD), exportação e exclusão de dados. */
export async function contactRoutes(app: FastifyInstance) {
  const prisma = app.prisma;
  app.addHook("preHandler", app.authenticate);

  const actorOf = (req: { currentUser: { id: string; name: string } }) => ({
    id: req.currentUser.id,
    name: req.currentUser.name,
  });

  async function loadContact(id: string) {
    const c = await prisma.contact.findUnique({ where: { id } });
    if (!c) throw notFound("Contato não encontrado");
    return c;
  }

  async function contactEvent(type: string, contactId: string, actor: { id: string; name: string }, data?: object) {
    await prisma.event.create({
      data: { type, entity: "contact", entityId: contactId, authorId: actor.id, data: { actorName: actor.name, ...data } },
    });
  }

  async function detail(id: string): Promise<ContactDetail> {
    const c = await prisma.contact.findUnique({
      where: { id },
      include: {
        ...summaryInclude,
        conversations: {
          include: { connection: { select: { name: true } }, assignedTo: { select: { id: true, name: true } } },
          orderBy: { lastMessageAt: "desc" },
        },
        deals: { include: dealInclude, orderBy: { updatedAt: "desc" } },
      },
    });
    if (!c) throw notFound("Contato não encontrado");
    return {
      ...toSummary(c),
      notes: c.notes,
      optInAt: c.optInAt?.toISOString() ?? null,
      optInSource: c.optInSource,
      createdAt: c.createdAt.toISOString(),
      conversations: c.conversations.map((v) => ({
        id: v.id,
        connectionName: v.connection.name,
        status: v.status,
        lastMessageAt: v.lastMessageAt.toISOString(),
        assignedTo: v.assignedTo,
      })),
      deals: c.deals.map(toDealCard),
    };
  }

  // ------------------------------------------------------------ contatos

  app.get<{ Querystring: { q?: string; tag?: string; page?: string } }>("/contacts", async (req) => {
    const q = req.query.q?.trim();
    const digits = q?.replace(/\D/g, "");
    const page = Math.max(1, Number(req.query.page) || 1);
    const where = {
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" as const } },
              { pushName: { contains: q, mode: "insensitive" as const } },
              { email: { contains: q, mode: "insensitive" as const } },
              ...(digits && digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
            ],
          }
        : {}),
      ...(req.query.tag ? { tags: { some: { tagId: req.query.tag } } } : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.contact.findMany({
        where,
        include: summaryInclude,
        orderBy: { updatedAt: "desc" },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
      prisma.contact.count({ where }),
    ]);
    return { contacts: rows.map(toSummary), total, page, pageSize: PAGE_SIZE };
  });

  app.post("/contacts", async (req, reply) => {
    const input = createContactSchema.parse(req.body);
    const existing = await prisma.contact.findFirst({ where: { OR: [{ waId: input.phone }, { phone: input.phone }] } });
    if (existing) throw conflict("Já existe um contato com este telefone");
    const c = await prisma.contact.create({
      data: { waId: input.phone, phone: input.phone, name: input.name || null, email: input.email ?? null },
    });
    await contactEvent("CONTACT_CREATED", c.id, actorOf(req));
    return reply.status(201).send({ contact: await detail(c.id) });
  });

  app.get<{ Params: { id: string } }>("/contacts/:id", async (req) => {
    return { contact: await detail(req.params.id) };
  });

  app.patch<{ Params: { id: string } }>("/contacts/:id", async (req) => {
    const input = contactUpdateSchema.parse(req.body);
    await loadContact(req.params.id);
    await prisma.contact.update({
      where: { id: req.params.id },
      data: {
        ...(input.name !== undefined ? { name: input.name || null } : {}),
        ...(input.email !== undefined ? { email: input.email || null } : {}),
        ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
      },
    });
    return { contact: await detail(req.params.id) };
  });

  app.put<{ Params: { id: string } }>("/contacts/:id/tags", async (req) => {
    const { tagIds } = contactTagsSchema.parse(req.body);
    await loadContact(req.params.id);
    const ids = [...new Set(tagIds)];
    const found = await prisma.tag.count({ where: { id: { in: ids } } });
    if (found !== ids.length) throw badRequest("Tag não encontrada");
    await prisma.$transaction([
      prisma.contactTag.deleteMany({ where: { contactId: req.params.id } }),
      prisma.contactTag.createMany({ data: ids.map((tagId) => ({ contactId: req.params.id, tagId })) }),
    ]);
    return { contact: await detail(req.params.id) };
  });

  // ------------------------------------------------------------ opt-in (LGPD)

  app.post<{ Params: { id: string } }>("/contacts/:id/opt-in", async (req) => {
    const { source } = optInSchema.parse(req.body);
    await loadContact(req.params.id);
    await prisma.contact.update({
      where: { id: req.params.id },
      data: { optIn: true, optInAt: new Date(), optInSource: source },
    });
    await contactEvent("OPT_IN", req.params.id, actorOf(req), { source });
    return { contact: await detail(req.params.id) };
  });

  app.delete<{ Params: { id: string } }>("/contacts/:id/opt-in", async (req) => {
    await loadContact(req.params.id);
    await prisma.contact.update({
      where: { id: req.params.id },
      data: { optIn: false, optInAt: null, optInSource: null },
    });
    await contactEvent("OPT_OUT", req.params.id, actorOf(req));
    return { contact: await detail(req.params.id) };
  });

  // ------------------------------------------------------------ iniciar conversa

  /** Números conectados, para escolher por qual falar com o contato. */
  app.get("/numbers", async () => {
    const rows = await prisma.connection.findMany({ orderBy: { createdAt: "asc" } });
    return {
      numbers: rows.map((c) => {
        const runtime = app.whatsapp.runtimeState(c.id);
        return { id: c.id, name: c.name, connected: (runtime?.status ?? c.status) === "CONNECTED" };
      }),
    };
  });

  app.post<{ Params: { id: string } }>("/contacts/:id/conversations", async (req, reply) => {
    const { connectionId } = startConversationSchema.parse(req.body);
    const contact = await loadContact(req.params.id);
    const connection = await prisma.connection.findUnique({ where: { id: connectionId } });
    if (!connection) throw notFound("Número não encontrado");

    const existing = await prisma.conversation.findUnique({
      where: { connectionId_contactId: { connectionId, contactId: contact.id } },
    });
    if (existing) {
      if (existing.status === "ARCHIVED") await app.inbox.reopen(existing.id, actorOf(req));
      return { conversationId: existing.id };
    }

    if (!contact.phone) throw badRequest("Contato sem telefone");
    const wroteBefore = await prisma.conversation.count({
      where: { contactId: contact.id, lastIncomingAt: { not: null } },
    });
    if (!contact.optIn && !wroteBefore) {
      throw badRequest("Registre o opt-in do contato antes de iniciar a conversa");
    }
    const conv = await prisma.conversation.create({
      data: {
        connectionId,
        contactId: contact.id,
        chatJid: `${contact.phone}@s.whatsapp.net`,
        assignedToId: req.currentUser.id,
        lastMessagePreview: null,
      },
    });
    return reply.status(201).send({ conversationId: conv.id });
  });

  // ------------------------------------------------------------ LGPD

  app.get<{ Params: { id: string } }>("/contacts/:id/export", async (req, reply) => {
    const c = await prisma.contact.findUnique({
      where: { id: req.params.id },
      include: {
        tags: { include: { tag: true } },
        deals: { include: { stage: true, owner: { select: { name: true } } } },
        conversations: {
          include: {
            connection: { select: { name: true } },
            messages: {
              where: { isNote: false },
              include: { author: { select: { name: true } }, media: { select: { mimeType: true, fileName: true } } },
              orderBy: { createdAt: "asc" },
            },
          },
        },
      },
    });
    if (!c) throw notFound("Contato não encontrado");
    await contactEvent("DATA_EXPORTED", c.id, actorOf(req));
    const data = {
      exportadoEm: new Date().toISOString(),
      contato: {
        nome: c.name,
        nomeNoWhatsApp: c.pushName,
        telefone: c.phone,
        email: c.email,
        observacoes: c.notes,
        optIn: c.optIn,
        optInEm: c.optInAt?.toISOString() ?? null,
        optInOrigem: c.optInSource,
        criadoEm: c.createdAt.toISOString(),
        tags: c.tags.map((t) => t.tag.name),
      },
      negocios: c.deals.map((d) => ({
        titulo: d.title,
        etapa: d.stage.name,
        responsavel: d.owner?.name ?? null,
        valor: d.valueCents != null ? d.valueCents / 100 : null,
        criadoEm: d.createdAt.toISOString(),
      })),
      conversas: c.conversations.map((v) => ({
        numero: v.connection.name,
        mensagens: v.messages.map((m) => ({
          data: m.createdAt.toISOString(),
          de: m.direction === "IN" ? "cliente" : (m.author?.name ?? "empresa"),
          tipo: m.type,
          texto: m.text,
          arquivo: m.media ? (m.media.fileName ?? m.media.mimeType) : null,
        })),
      })),
    };
    const fileName = `contato-${c.phone ?? c.id}.json`;
    return reply
      .header("Content-Type", "application/json; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${fileName}"`)
      .send(JSON.stringify(data, null, 2));
  });

  /** Exclusão definitiva (LGPD). Só administradores. */
  app.delete<{ Params: { id: string } }>("/contacts/:id", async (req) => {
    if (req.currentUser.role !== "ADMIN") throw forbidden("Só administradores podem excluir contatos");
    const c = await loadContact(req.params.id);
    const messages = await prisma.message.findMany({
      where: { conversation: { contactId: c.id }, mediaId: { not: null } },
      select: { mediaId: true },
    });
    const conversations = await prisma.conversation.findMany({ where: { contactId: c.id }, select: { id: true } });
    const mediaIds = [...messages.map((m) => m.mediaId!), ...(c.avatarMediaId ? [c.avatarMediaId] : [])];
    const dealIds = (await prisma.deal.findMany({ where: { contactId: c.id }, select: { id: true } })).map((d) => d.id);
    await prisma.$transaction([
      prisma.contact.delete({ where: { id: c.id } }),
      prisma.media.deleteMany({ where: { id: { in: mediaIds } } }),
      prisma.event.deleteMany({
        where: {
          OR: [
            { entity: "contact", entityId: c.id },
            { entity: "conversation", entityId: { in: conversations.map((v) => v.id) } },
            { entity: "deal", entityId: { in: dealIds } },
          ],
        },
      }),
    ]);
    // Registro mínimo de que houve exclusão, sem dados pessoais.
    await prisma.event.create({
      data: { type: "CONTACT_DELETED", entity: "contact", entityId: c.id, authorId: req.currentUser.id, data: { actorName: req.currentUser.name } },
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ tags

  app.get("/tags", async () => {
    const rows = await prisma.tag.findMany({
      orderBy: { name: "asc" },
      include: { _count: { select: { contacts: true } } },
    });
    return { tags: rows.map((t) => ({ ...toTag(t), contactCount: t._count.contacts })) };
  });

  app.post("/tags", async (req, reply) => {
    const input = tagSchema.parse(req.body);
    const clash = await prisma.tag.findFirst({ where: { name: { equals: input.name, mode: "insensitive" } } });
    if (clash) throw conflict(`Já existe a tag ${input.name}`);
    const t = await prisma.tag.create({ data: input });
    return reply.status(201).send({ tag: toTag(t) });
  });

  app.put<{ Params: { id: string } }>("/tags/:id", async (req) => {
    if (req.currentUser.role !== "ADMIN") throw forbidden("Só administradores podem editar tags");
    const input = tagSchema.parse(req.body);
    const t = await prisma.tag.findUnique({ where: { id: req.params.id } });
    if (!t) throw notFound("Tag não encontrada");
    const clash = await prisma.tag.findFirst({ where: { name: { equals: input.name, mode: "insensitive" }, NOT: { id: t.id } } });
    if (clash) throw conflict(`Já existe a tag ${input.name}`);
    return { tag: toTag(await prisma.tag.update({ where: { id: t.id }, data: input })) };
  });

  app.delete<{ Params: { id: string } }>("/tags/:id", async (req) => {
    if (req.currentUser.role !== "ADMIN") throw forbidden("Só administradores podem excluir tags");
    const { count } = await prisma.tag.deleteMany({ where: { id: req.params.id } });
    if (!count) throw notFound("Tag não encontrada");
    return { ok: true };
  });
}
