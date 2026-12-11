import type { FastifyInstance } from "fastify";
import {
  contactTagsSchema,
  contactUpdateSchema,
  createContactSchema,
  isSearchable,
  normalizePhone,
  openContactSchema,
  startByPhoneSchema,
  startConversationSchema,
  tagSchema,
  type ContactDetail,
  type ContactSearchResponse,
  type ContactSearchResult,
  type ContactSummary,
} from "@wq/shared";
import { HttpError, badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";
import { findContactByPhone, isPhoneQuery, searchContactIds } from "./search.js";
import { avatarUrl, dealInclude, displayName, toDealCard, toTag } from "./mappers.js";

const PAGE_SIZE = 50;
const SEARCH_LIMIT = 10;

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
    lastMessageAt: c.conversations[0]?.lastMessageAt.toISOString() ?? null,
  };
}

/** Contatos, tags, exportação e exclusão de dados. */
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
      createdAt: c.createdAt.toISOString(),
      conversations: c.conversations.map((v) => ({
        id: v.id,
        connectionName: v.connection.name,
        status: v.status,
        lastMessageAt: v.lastMessageAt.toISOString(),
        assignedTo: v.assignedTo,
      })),
      deals: c.deals.map((d) => toDealCard(d)),
    };
  }

  // ------------------------------------------------------------ contatos

  app.get<{ Querystring: { q?: string; tag?: string; page?: string } }>("/contacts", async (req) => {
    const q = req.query.q?.trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    const tagId = req.query.tag || undefined;
    if (q) {
      // Mesma busca do campo global ("Ver todos"), paginada.
      const { ids, total } = await searchContactIds(prisma, q, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE, tagId });
      const rows = await prisma.contact.findMany({ where: { id: { in: ids } }, include: summaryInclude });
      const byId = new Map(rows.map((r) => [r.id, r]));
      const contacts = ids.flatMap((id) => (byId.has(id) ? [toSummary(byId.get(id)!)] : []));
      return { contacts, total, page, pageSize: PAGE_SIZE };
    }
    const where = tagId ? { tags: { some: { tagId } } } : {};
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

  /** Busca instantânea do campo no topo: até 10 contatos com a conversa mais recente de cada um. */
  app.get<{ Querystring: { q?: string } }>("/contacts/search", async (req): Promise<ContactSearchResponse> => {
    const q = (req.query.q ?? "").slice(0, 100).trim();
    if (!isSearchable(q)) return { results: [], total: 0, newPhone: null };
    const [{ ids, total }, newPhone] = await Promise.all([
      searchContactIds(prisma, q, { limit: SEARCH_LIMIT }),
      (async () => {
        const phone = isPhoneQuery(q) ? normalizePhone(q) : null;
        if (!phone) return null;
        return (await findContactByPhone(prisma, phone)) ? null : phone;
      })(),
    ]);
    const rows = await prisma.contact.findMany({
      where: { id: { in: ids } },
      include: {
        tags: { include: { tag: true }, orderBy: { tag: { name: "asc" } } },
        conversations: {
          include: { assignedTo: { select: { id: true, name: true } } },
          orderBy: { lastMessageAt: "desc" },
          take: 1,
        },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const results = ids.flatMap((id): ContactSearchResult[] => {
      const c = byId.get(id);
      if (!c) return [];
      const v = c.conversations[0];
      return [
        {
          id: c.id,
          displayName: displayName(c),
          name: c.name,
          pushName: c.pushName,
          phone: c.phone,
          avatarUrl: avatarUrl(c.avatarMediaId),
          tags: c.tags.map((t) => toTag(t.tag)),
          conversationId: v?.id ?? null,
          lastMessageAt: v?.lastMessagePreview ? v.lastMessageAt.toISOString() : null,
          lastMessagePreview: v?.lastMessagePreview ?? null,
          assignedTo: v?.assignedTo ?? null,
          status: !v ? null : v.status === "ARCHIVED" ? "closed" : v.assignedToId ? "open" : "queue",
        },
      ];
    });
    return { results, total, newPhone };
  });

  app.post("/contacts", async (req, reply) => {
    const input = createContactSchema.parse(req.body);
    const existing = await findContactByPhone(prisma, input.phone);
    if (existing) throw conflict(`Já existe um contato com este telefone: ${displayName(existing)}`);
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

  /**
   * Conversa do contato por um número da empresa: devolve a que existe ou cria uma nova (vazia).
   * O chamado só abre quando alguém envia a primeira mensagem.
   */
  async function conversationFor(
    contact: { id: string; phone: string | null },
    connectionId: string,
    userId: string,
    departmentId?: string,
  ): Promise<{ conversationId: string; created: boolean }> {
    const connection = await prisma.connection.findUnique({ where: { id: connectionId } });
    if (!connection) throw notFound("Número não encontrado");
    const existing = await prisma.conversation.findUnique({
      where: { connectionId_contactId: { connectionId, contactId: contact.id } },
    });
    if (existing) return { conversationId: existing.id, created: false };

    if (!contact.phone) throw badRequest("Contato sem telefone");
    const department = departmentId
      ? await prisma.department.findUnique({ where: { id: departmentId } })
      : await prisma.department.findFirst({ where: { isDefault: true, active: true } });
    if (departmentId && !department) throw badRequest("Departamento não encontrado");
    const conv = await prisma.conversation.create({
      data: {
        connectionId,
        contactId: contact.id,
        chatJid: `${contact.phone}@s.whatsapp.net`,
        assignedToId: userId,
        departmentId: department?.id ?? null,
        lastMessagePreview: null,
      },
    });
    return { conversationId: conv.id, created: true };
  }

  /** Sem número escolhido: usa a conversa mais recente, ou o único número da empresa. */
  async function openConversation(
    contact: { id: string; phone: string | null },
    userId: string,
    opts: { connectionId?: string; departmentId?: string } = {},
  ) {
    if (opts.connectionId) return conversationFor(contact, opts.connectionId, userId, opts.departmentId);
    const latest = await prisma.conversation.findFirst({ where: { contactId: contact.id }, orderBy: { lastMessageAt: "desc" } });
    if (latest) return { conversationId: latest.id, created: false };
    const connections = await prisma.connection.findMany({ select: { id: true }, take: 2 });
    if (connections.length === 0) throw badRequest("Nenhum número de WhatsApp cadastrado. Peça ao administrador para conectar um.");
    if (connections.length > 1) throw new HttpError(409, "Escolha por qual número falar com o contato", "CHOOSE_CONNECTION");
    return conversationFor(contact, connections[0]!.id, userId, opts.departmentId);
  }

  app.post<{ Params: { id: string } }>("/contacts/:id/conversations", async (req, reply) => {
    const { connectionId } = startConversationSchema.parse(req.body);
    const contact = await loadContact(req.params.id);
    const existing = await prisma.conversation.findUnique({
      where: { connectionId_contactId: { connectionId, contactId: contact.id } },
    });
    if (existing?.status === "ARCHIVED") await app.inbox.reopen(existing.id, actorOf(req));
    const r = await conversationFor(contact, connectionId, req.currentUser.id);
    return reply.status(r.created ? 201 : 200).send({ conversationId: r.conversationId });
  });

  /** Clicar no nome ou na foto em qualquer tela: abre a conversa do contato (RQ-BUS-01). */
  app.post<{ Params: { id: string } }>("/contacts/:id/open", async (req) => {
    const { connectionId } = openContactSchema.parse(req.body ?? {});
    const contact = await loadContact(req.params.id);
    const r = await openConversation(contact, req.currentUser.id, { connectionId });
    return { conversationId: r.conversationId, contactId: contact.id };
  });

  /** Botão "+": abre a conversa com um número; cria o contato só se o número ainda não existe (RQ-BUS-19 a 21). */
  app.post("/contacts/start", async (req, reply) => {
    const input = startByPhoneSchema.parse(req.body);
    let contact = await findContactByPhone(prisma, input.phone);
    const existed = !!contact;
    if (!contact) {
      contact = await prisma.contact.create({ data: { waId: input.phone, phone: input.phone, name: input.name || null } });
      await contactEvent("CONTACT_CREATED", contact.id, actorOf(req));
    }
    if (input.tagIds?.length) {
      const tags = await prisma.tag.findMany({ where: { id: { in: input.tagIds } }, select: { id: true } });
      await prisma.contactTag.createMany({
        data: tags.map((t) => ({ contactId: contact!.id, tagId: t.id })),
        skipDuplicates: true,
      });
    }
    const r = await openConversation(contact, req.currentUser.id, {
      connectionId: input.connectionId,
      departmentId: input.departmentId,
    });
    return reply
      .status(existed ? 200 : 201)
      .send({ conversationId: r.conversationId, contactId: contact.id, existed });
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
