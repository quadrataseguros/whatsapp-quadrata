import type { FastifyInstance } from "fastify";
import {
  assignSchema,
  CONVERSATION_FILTERS,
  conversationDepartmentSchema,
  formatPhone,
  noteSchema,
  forwardSchema,
  reactSchema,
  type MessageInfo,
  sendTextSchema,
  type ChatMessage,
  type ConversationEvent,
  type ConversationFilter,
  type ConversationListItem,
  type NotificationItem,
} from "@wq/shared";
import { protocolOf } from "../stats/tickets.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { preview } from "./service.js";
import { displayName } from "../contacts/mappers.js";

const conversationInclude = {
  contact: true,
  connection: { select: { id: true, name: true } },
  assignedTo: { select: { id: true, name: true } },
  department: { select: { id: true, name: true } },
} as const;

type ConversationRow = {
  id: string;
  status: "OPEN" | "ARCHIVED";
  unreadCount: number;
  lastMessageAt: Date;
  lastMessagePreview: string | null;
  contact: { id: string; name: string | null; pushName: string | null; phone: string | null; avatarMediaId: string | null };
  connection: { id: string; name: string };
  assignedTo: { id: string; name: string } | null;
  department?: { id: string; name: string } | null;
};

export function toListItem(c: ConversationRow): ConversationListItem {
  return {
    id: c.id,
    status: c.status,
    contact: {
      id: c.contact.id,
      displayName: c.contact.name || c.contact.pushName || formatPhone(c.contact.phone) || "Contato sem número",
      phone: c.contact.phone,
      name: c.contact.name,
      pushName: c.contact.pushName,
      avatarUrl: c.contact.avatarMediaId ? `/api/media/${c.contact.avatarMediaId}` : null,
    },
    connection: c.connection,
    assignedTo: c.assignedTo,
    department: c.department ?? null,
    unreadCount: c.unreadCount,
    lastMessageAt: c.lastMessageAt.toISOString(),
    lastMessagePreview: c.lastMessagePreview,
  };
}

type MessageRow = {
  id: string;
  direction: "IN" | "OUT";
  type: ChatMessage["type"];
  text: string | null;
  status: ChatMessage["status"];
  isNote: boolean;
  isBot: boolean;
  error: string | null;
  externalId: string | null;
  importedFrom: string | null;
  importedAuthor: string | null;
  deletedAt: Date | null;
  editedAt: Date | null;
  forwarded: boolean;
  createdAt: Date;
  author: { id: string; name: string } | null;
  media: { id: string; mimeType: string; fileName: string | null; size: number } | null;
  quoted: {
    id: string;
    direction: "IN" | "OUT";
    type: ChatMessage["type"];
    text: string | null;
    isBot: boolean;
    deletedAt: Date | null;
    author: { name: string } | null;
  } | null;
  reactions: { actor: string; emoji: string; user: { name: string } | null }[];
};

export function toChatMessage(m: MessageRow): ChatMessage {
  return {
    id: m.id,
    direction: m.direction,
    type: m.type,
    text: m.text,
    status: m.status,
    isNote: m.isNote,
    isBot: m.isBot,
    author: m.author,
    imported: !!m.importedFrom,
    importedAuthor: m.importedAuthor,
    media: m.media,
    error: m.error,
    deletedAt: m.deletedAt?.toISOString() ?? null,
    editedAt: m.editedAt?.toISOString() ?? null,
    forwarded: m.forwarded,
    quoted: m.quoted
      ? {
          id: m.quoted.id,
          direction: m.quoted.direction,
          type: m.quoted.type,
          text: m.quoted.text,
          authorName: m.quoted.direction === "IN" ? null : m.quoted.isBot ? "Robô" : (m.quoted.author?.name ?? null),
          deleted: !!m.quoted.deletedAt,
        }
      : null,
    reactions: m.reactions.map((r) => ({
      emoji: r.emoji,
      by: r.actor === "contact" ? "contact" : "company",
      userName: r.user?.name ?? null,
    })),
    // Histórico importado não existe no WhatsApp deste aparelho: não dá para reagir nem citar.
    canReact: !!m.externalId && !m.isNote && !m.importedFrom,
    createdAt: m.createdAt.toISOString(),
  };
}

export const messageInclude = {
  author: { select: { id: true, name: true } },
  media: { select: { id: true, mimeType: true, fileName: true, size: true } },
  quoted: {
    select: {
      id: true,
      direction: true,
      type: true,
      text: true,
      isBot: true,
      deletedAt: true,
      author: { select: { name: true } },
    },
  },
  reactions: { select: { actor: true, emoji: true, user: { select: { name: true } } }, orderBy: { createdAt: "asc" as const } },
} as const;

export async function inboxRoutes(app: FastifyInstance) {
  const prisma = app.prisma;
  const inbox = app.inbox;
  app.addHook("preHandler", app.authenticate);

  const actor = (req: { currentUser: { id: string; name: string } }) => ({
    id: req.currentUser.id,
    name: req.currentUser.name,
  });

  async function loadItem(id: string) {
    const c = await prisma.conversation.findUnique({ where: { id }, include: conversationInclude });
    if (!c) throw notFound("Conversa não encontrada");
    return toListItem(c);
  }

  app.get<{ Querystring: { filter?: string; q?: string; department?: string } }>("/conversations", async (req) => {
    const filter = (CONVERSATION_FILTERS as readonly string[]).includes(req.query.filter ?? "")
      ? (req.query.filter as ConversationFilter)
      : "all";
    const me = req.currentUser.id;
    const byFilter = {
      mine: { status: "OPEN" as const, assignedToId: me },
      unassigned: { status: "OPEN" as const, assignedToId: null },
      all: { status: "OPEN" as const },
      archived: { status: "ARCHIVED" as const },
    }[filter];

    const q = req.query.q?.trim();
    const digits = q?.replace(/\D/g, "");
    const search = q
      ? {
          contact: {
            OR: [
              { name: { contains: q, mode: "insensitive" as const } },
              { pushName: { contains: q, mode: "insensitive" as const } },
              ...(digits && digits.length >= 3 ? [{ phone: { contains: digits } }] : []),
            ],
          },
        }
      : {};

    const [rows, mine, unassigned, all] = await Promise.all([
      prisma.conversation.findMany({
        where: { ...byFilter, ...search, ...(req.query.department ? { departmentId: req.query.department } : {}) },
        include: conversationInclude,
        orderBy: { lastMessageAt: "desc" },
        take: 200,
      }),
      prisma.conversation.count({ where: { status: "OPEN", assignedToId: me } }),
      prisma.conversation.count({ where: { status: "OPEN", assignedToId: null } }),
      prisma.conversation.count({ where: { status: "OPEN" } }),
    ]);
    return { conversations: rows.map(toListItem), counts: { mine, unassigned, all } };
  });

  app.get<{ Params: { id: string } }>("/conversations/:id", async (req) => {
    const item = await loadItem(req.params.id);
    // Ao abrir a conversa, busca a foto se estiver desatualizada (em segundo plano).
    void inbox.refreshAvatar(item.id);
    // Protocolo do chamado aberto (ou do último, se a conversa está arquivada).
    const ticket = await prisma.ticket.findFirst({ where: { conversationId: item.id }, orderBy: { openedAt: "desc" } });
    return { conversation: item, protocol: ticket ? protocolOf(ticket) : null };
  });

  app.get<{ Params: { id: string }; Querystring: { before?: string } }>(
    "/conversations/:id/messages",
    async (req) => {
      await loadItem(req.params.id);
      const before = req.query.before ? new Date(req.query.before) : undefined;
      if (before && Number.isNaN(before.getTime())) throw badRequest("Data inválida");
      const PAGE = 100;
      const rows = await prisma.message.findMany({
        where: { conversationId: req.params.id, ...(before ? { createdAt: { lt: before } } : {}) },
        include: messageInclude,
        orderBy: { createdAt: "desc" },
        take: PAGE + 1,
      });
      const hasMore = rows.length > PAGE;
      const page = rows.slice(0, PAGE).reverse();
      // Eventos (transferências etc.) no mesmo intervalo das mensagens desta página.
      const createdAt: { gte?: Date; lt?: Date } = {};
      if (hasMore && page[0]) createdAt.gte = page[0].createdAt;
      if (before) createdAt.lt = before;
      const events = await prisma.event.findMany({
        where: { entity: "conversation", entityId: req.params.id, createdAt },
        orderBy: { createdAt: "asc" },
      });
      return {
        messages: page.map(toChatMessage),
        events: events.map((e): ConversationEvent => {
          const d = (e.data ?? {}) as Record<string, string | null>;
          return {
            id: e.id,
            type: e.type,
            actorName: d.actorName ?? null,
            fromName: d.fromName ?? null,
            toName: d.toName ?? null,
            protocol: d.protocol ?? null,
            createdAt: e.createdAt.toISOString(),
          };
        }),
        hasMore,
      };
    },
  );

  app.post<{ Params: { id: string } }>("/conversations/:id/messages", async (req, reply) => {
    const { text, quotedMessageId } = sendTextSchema.parse(req.body);
    const m = await inbox.send(req.params.id, actor(req), { type: "text", text }, { quotedMessageId });
    const full = await prisma.message.findUniqueOrThrow({ where: { id: m.id }, include: messageInclude });
    return reply.status(201).send({ message: toChatMessage(full) });
  });

  app.post<{ Params: { id: string } }>("/conversations/:id/files", async (req, reply) => {
    const file = await req.file();
    if (!file) throw badRequest("Escolha um arquivo");
    const data = await file.toBuffer();
    if (file.file.truncated) throw badRequest("Arquivo maior que 16 MB");
    if (data.length === 0) throw badRequest("Arquivo vazio");
    const captionField = file.fields.caption;
    const caption =
      captionField && !Array.isArray(captionField) && captionField.type === "field" ? String(captionField.value) : undefined;
    const quotedField = file.fields.quotedMessageId;
    const quotedMessageId =
      quotedField && !Array.isArray(quotedField) && quotedField.type === "field" && String(quotedField.value)
        ? String(quotedField.value)
        : undefined;
    const m = await inbox.send(
      req.params.id,
      actor(req),
      { type: "file", data, mimeType: file.mimetype || "application/octet-stream", fileName: file.filename, caption },
      { quotedMessageId },
    );
    const full = await prisma.message.findUniqueOrThrow({ where: { id: m.id }, include: messageInclude });
    return reply.status(201).send({ message: toChatMessage(full) });
  });

  // Áudio gravado pelo microfone do painel: o servidor converte e envia como mensagem de voz.
  app.post<{ Params: { id: string } }>("/conversations/:id/voice", async (req, reply) => {
    const file = await req.file();
    if (!file) throw badRequest("Grave um áudio");
    const data = await file.toBuffer();
    if (file.file.truncated) throw badRequest("Áudio maior que 16 MB");
    if (data.length === 0) throw badRequest("Áudio vazio");
    const quotedField = file.fields.quotedMessageId;
    const quotedMessageId =
      quotedField && !Array.isArray(quotedField) && quotedField.type === "field" && String(quotedField.value)
        ? String(quotedField.value)
        : undefined;
    const m = await inbox.send(req.params.id, actor(req), { type: "voice", data, mimeType: file.mimetype || "" }, { quotedMessageId });
    const full = await prisma.message.findUniqueOrThrow({ where: { id: m.id }, include: messageInclude });
    return reply.status(201).send({ message: toChatMessage(full) });
  });

  app.post<{ Params: { id: string } }>("/conversations/:id/notes", async (req, reply) => {
    const { text } = noteSchema.parse(req.body);
    const m = await inbox.addNote(req.params.id, actor(req), text);
    const full = await prisma.message.findUniqueOrThrow({ where: { id: m.id }, include: messageInclude });
    return reply.status(201).send({ message: toChatMessage(full) });
  });

  app.post<{ Params: { id: string } }>("/conversations/:id/assign", async (req) => {
    const { userId } = assignSchema.parse(req.body);
    await inbox.assign(req.params.id, actor(req), userId);
    return { conversation: await loadItem(req.params.id) };
  });

  app.post<{ Params: { id: string } }>("/conversations/:id/department", async (req) => {
    const { departmentId } = conversationDepartmentSchema.parse(req.body);
    await inbox.setDepartment(req.params.id, actor(req), departmentId);
    return { conversation: await loadItem(req.params.id) };
  });

  app.post<{ Params: { id: string } }>("/conversations/:id/archive", async (req) => {
    await inbox.archive(req.params.id, actor(req));
    return { conversation: await loadItem(req.params.id) };
  });

  app.post<{ Params: { id: string } }>("/conversations/:id/reopen", async (req) => {
    await inbox.reopen(req.params.id, actor(req));
    return { conversation: await loadItem(req.params.id) };
  });

  app.post<{ Params: { id: string } }>("/conversations/:id/read", async (req) => {
    await inbox.markRead(req.params.id);
    return { ok: true };
  });

  /**
   * Mensagens novas de clientes em conversas abertas que são minhas ou sem
   * dono. O painel consulta a cada poucos segundos para avisar o atendente.
   */
  app.get<{ Querystring: { since?: string } }>("/notifications", async (req) => {
    const now = new Date();
    const since = req.query.since ? new Date(req.query.since) : now;
    if (Number.isNaN(since.getTime())) throw badRequest("Data inválida");
    // Nunca volta mais que 10 minutos: evita uma enxurrada de avisos ao reabrir o painel.
    const from = new Date(Math.max(since.getTime(), now.getTime() - 10 * 60 * 1000));
    const rows = await prisma.message.findMany({
      where: {
        direction: "IN",
        createdAt: { gt: from, lte: now },
        conversation: {
          status: "OPEN",
          OR: [{ assignedToId: req.currentUser.id }, { assignedToId: null }],
        },
      },
      include: { conversation: { include: { contact: true } } },
      orderBy: { createdAt: "asc" },
      take: 20,
    });
    const notifications: NotificationItem[] = rows.map((m) => ({
      messageId: m.id,
      conversationId: m.conversationId,
      contactName: displayName(m.conversation.contact),
      preview: preview(m.type, m.text),
      createdAt: m.createdAt.toISOString(),
    }));
    // Administrador: aviso de chamados parados (RQ-EST-13).
    const agedTickets = req.currentUser.role === "ADMIN" ? await app.stats.agedCount() : undefined;
    return { notifications, serverTime: now.toISOString(), agedTickets };
  });

  // ------------------------------------------------------------ ações na mensagem

  async function loadMessage(id: string) {
    const m = await prisma.message.findUnique({
      where: { id },
      include: {
        ...messageInclude,
        versions: { orderBy: { createdAt: "asc" } },
        conversation: { include: { connection: { select: { name: true } }, contact: true } },
      },
    });
    if (!m) throw notFound("Mensagem não encontrada");
    return m;
  }

  app.post<{ Params: { id: string } }>("/messages/:id/react", async (req) => {
    const { emoji } = reactSchema.parse(req.body);
    await inbox.react(req.params.id, actor(req), emoji);
    return { message: toChatMessage(await loadMessage(req.params.id)) };
  });

  app.post<{ Params: { id: string } }>("/messages/:id/forward", async (req) => {
    const { conversationIds } = forwardSchema.parse(req.body);
    const sent = await inbox.forward(req.params.id, actor(req), conversationIds);
    return { sent: sent.length, failed: sent.filter((m) => m.status === "FAILED").length };
  });

  app.get<{ Params: { id: string } }>("/messages/:id/info", async (req) => {
    const m = await loadMessage(req.params.id);
    const info: MessageInfo = {
      id: m.id,
      direction: m.direction,
      sentBy:
        m.direction === "IN"
          ? `Cliente (${displayName(m.conversation.contact)})`
          : m.isBot
            ? "Robô"
            : m.isNote
              ? `Nota interna de ${m.author?.name ?? "atendente"}`
              : (m.author?.name ?? "Pelo celular da empresa"),
      connectionName: m.conversation.connection.name,
      createdAt: m.createdAt.toISOString(),
      deliveredAt: m.deliveredAt?.toISOString() ?? null,
      readAt: m.readAt?.toISOString() ?? null,
      status: m.status,
      deletedAt: m.deletedAt?.toISOString() ?? null,
      editedAt: m.editedAt?.toISOString() ?? null,
      forwarded: m.forwarded,
      versions: m.versions.map((v) => ({ text: v.text, at: v.createdAt.toISOString() })),
    };
    return { info };
  });

  /** Mensagem com o contexto (cliente, número, data e as vizinhas), para baixar ou mandar a um colega. */
  app.get<{ Params: { id: string } }>("/messages/:id/export", async (req, reply) => {
    const m = await loadMessage(req.params.id);
    const around = async (dir: "lt" | "gt") =>
      prisma.message.findMany({
        where: { conversationId: m.conversationId, isNote: false, createdAt: { [dir]: m.createdAt } },
        orderBy: { createdAt: dir === "lt" ? "desc" : "asc" },
        take: 5,
        include: { author: { select: { name: true } } },
      });
    const [before, after] = await Promise.all([around("lt"), around("gt")]);
    const fmt = (d: Date) => d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
    const contactName = displayName(m.conversation.contact);
    const who = (x: { direction: string; isBot: boolean; author: { name: string } | null }) =>
      x.direction === "IN" ? contactName : x.isBot ? "Robô" : (x.author?.name ?? "Empresa");
    const line = (x: typeof before[number], mark = "  ") =>
      `${mark}[${fmt(x.createdAt)}] ${who(x)}: ${x.text ?? `(${x.type.toLowerCase()})`}${x.deletedAt ? " [apagada]" : ""}`;
    const body = [
      "Quadrata Atendimento: mensagem exportada",
      `Cliente: ${contactName}`,
      `Telefone: ${formatPhone(m.conversation.contact.phone) ?? "-"}`,
      `Número da empresa: ${m.conversation.connection.name}`,
      `Data: ${fmt(m.createdAt)}`,
      `Link interno: /conversas/${m.conversationId}?msg=${m.id}`,
      "",
      ...before.reverse().map((x) => line(x)),
      line({ ...m, author: m.author ? { name: m.author.name } : null } as typeof before[number], "> "),
      ...after.map((x) => line(x)),
      "",
    ].join("\n");
    return reply
      .header("Content-Type", "text/plain; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="mensagem-${m.createdAt.toISOString().slice(0, 10)}.txt"`)
      .send(body);
  });

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>("/media/:id", async (req, reply) => {
    const media = await prisma.media.findUnique({ where: { id: req.params.id } });
    if (!media) throw notFound("Arquivo não encontrado");
    const name = encodeURIComponent(media.fileName ?? "arquivo");
    // Só abre no navegador tipos seguros; o resto (HTML, SVG...) é sempre baixado.
    const safeInline = !req.query.download && /^(image\/(jpeg|png|webp|gif)|audio\/.+|video\/mp4|application\/pdf)$/.test(media.mimeType);
    return reply
      .header("Content-Type", media.mimeType)
      .header("Content-Length", media.size)
      .header("Content-Disposition", `${safeInline ? "inline" : "attachment"}; filename*=UTF-8''${name}`)
      .header("Cache-Control", "private, max-age=86400")
      .header("X-Content-Type-Options", "nosniff")
      .send(Buffer.from(media.data));
  });

  /** Atendentes ativos, para transferir conversas. */
  app.get("/team", async () => {
    const users = await prisma.user.findMany({
      where: { active: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
    return { users };
  });
}
