import type { PrismaClient } from "../../lib/prisma.js";

/** Protocolo exibido: ano de abertura (São Paulo) e número sequencial. */
export function protocolOf(t: { number: number; openedAt: Date }): string {
  const year = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric" }).format(t.openedAt);
  return `${year}-${String(t.number).padStart(6, "0")}`;
}

/**
 * Chamados: cada ciclo de atendimento de uma conversa. Abre quando o cliente
 * escreve numa conversa sem chamado aberto (ou o atendente puxa a conversa)
 * e fecha no arquivamento.
 */
export class TicketService {
  constructor(private readonly prisma: PrismaClient) {}

  async current(conversationId: string) {
    return this.prisma.ticket.findFirst({ where: { conversationId, closedAt: null } });
  }

  /** Devolve o chamado aberto da conversa, abrindo um se não houver. */
  async ensureOpen(conversationId: string, at: Date, origin: "client" | "agent") {
    const existing = await this.current(conversationId);
    if (existing) return existing;
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { assignedToId: true, departmentId: true },
    });
    try {
      return await this.prisma.ticket.create({
        data: {
          conversationId,
          origin,
          openedAt: at,
          assignedToId: conv?.assignedToId ?? null,
          departmentId: conv?.departmentId ?? null,
        },
      });
    } catch (err) {
      // Duas mensagens ao mesmo tempo: o índice parcial garante um só chamado aberto.
      if ((err as { code?: string }).code === "P2002") {
        const again = await this.current(conversationId);
        if (again) return again;
      }
      throw err;
    }
  }

  async close(conversationId: string, at: Date, closedById: string | null) {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { assignedToId: true, departmentId: true },
    });
    await this.prisma.ticket.updateMany({
      where: { conversationId, closedAt: null },
      data: {
        closedAt: at,
        closedById,
        assignedToId: conv?.assignedToId ?? null,
        departmentId: conv?.departmentId ?? null,
      },
    });
  }

  /** Atendente ou departamento mudou: acompanha no chamado aberto. */
  async sync(conversationId: string, data: { assignedToId?: string | null; departmentId?: string | null }) {
    await this.prisma.ticket.updateMany({ where: { conversationId, closedAt: null }, data });
  }

  async markHandoff(ticketId: string, at: Date) {
    await this.prisma.ticket.updateMany({ where: { id: ticketId, botHandoffAt: null }, data: { botHandoffAt: at } });
  }

  /**
   * Reconstrói os chamados do histórico que já existia antes da etapa 7, a
   * partir das mensagens e dos arquivamentos registrados. Só roda com a
   * tabela de chamados vazia, antes de o WhatsApp ligar.
   */
  async backfillIfEmpty(opts: { botWelcome?: string } = {}): Promise<number> {
    if ((await this.prisma.ticket.count()) > 0) return 0;
    const conversations = await this.prisma.conversation.findMany({
      select: { id: true, status: true, assignedToId: true, departmentId: true },
    });
    type Item =
      | { kind: "msg"; at: Date; id: string; direction: "IN" | "OUT"; isBot: boolean; text: string | null; authorId: string | null }
      | { kind: "archive"; at: Date; authorId: string | null }
      | { kind: "assign"; at: Date; toId: string | null };

    interface Draft {
      conversationId: string;
      origin: "client" | "agent";
      openedAt: Date;
      closedAt: Date | null;
      closedById: string | null;
      assignedToId: string | null;
      departmentId: string | null;
      botHandoffAt: Date | null;
      messageIds: string[];
    }
    const drafts: Draft[] = [];

    for (const conv of conversations) {
      const [messages, events] = await Promise.all([
        this.prisma.message.findMany({
          where: { conversationId: conv.id, isNote: false, importedFrom: null },
          select: { id: true, createdAt: true, direction: true, isBot: true, text: true, authorId: true },
          orderBy: { createdAt: "asc" },
        }),
        this.prisma.event.findMany({
          where: { entity: "conversation", entityId: conv.id, type: { in: ["ARCHIVED", "ASSIGNED", "TRANSFERRED", "UNASSIGNED"] } },
          orderBy: { createdAt: "asc" },
        }),
      ]);
      const items: Item[] = [
        ...messages.map((m) => ({ kind: "msg" as const, at: m.createdAt, ...m })),
        ...events.map((e) =>
          e.type === "ARCHIVED"
            ? { kind: "archive" as const, at: e.createdAt, authorId: e.authorId }
            : { kind: "assign" as const, at: e.createdAt, toId: ((e.data as { toId?: string | null } | null)?.toId ?? null) },
        ),
      ].sort((a, b) => a.at.getTime() - b.at.getTime() || (a.kind === "archive" ? 1 : 0) - (b.kind === "archive" ? 1 : 0));

      let open: (Draft & { botTexts: { at: Date; text: string | null }[]; firstHumanAt: Date | null }) | null = null;
      let assignee: string | null = null;
      const finish = (closedAt: Date | null, closedById: string | null) => {
        if (!open) return;
        const beforeHuman = open.botTexts.filter((b) => !open!.firstHumanAt || b.at <= open!.firstHumanAt);
        const handoff = beforeHuman.filter((b) => (b.text ?? "") !== (opts.botWelcome ?? "")).at(-1);
        drafts.push({
          conversationId: open.conversationId,
          origin: open.origin,
          openedAt: open.openedAt,
          closedAt,
          closedById,
          assignedToId: closedAt ? assignee : conv.assignedToId,
          departmentId: conv.departmentId,
          botHandoffAt: handoff?.at ?? null,
          messageIds: open.messageIds,
        });
        open = null;
      };

      for (const it of items) {
        if (it.kind === "assign") {
          assignee = it.toId;
          continue;
        }
        if (it.kind === "archive") {
          finish(it.at, it.authorId);
          continue;
        }
        const human = it.direction === "OUT" && !it.isBot;
        if (!open) {
          // Mensagem do robô ou do celular sem chamado aberto não abre chamado.
          if (it.direction === "OUT" && !(human && it.authorId)) continue;
          open = {
            conversationId: conv.id,
            origin: it.direction === "IN" ? "client" : "agent",
            openedAt: it.at,
            closedAt: null,
            closedById: null,
            assignedToId: null,
            departmentId: null,
            botHandoffAt: null,
            messageIds: [],
            botTexts: [],
            firstHumanAt: null,
          };
        }
        open.messageIds.push(it.id);
        if (it.isBot) open.botTexts.push({ at: it.at, text: it.text });
        if (human && !open.firstHumanAt) open.firstHumanAt = it.at;
      }
      // Conversa arquivada sem evento de arquivamento (não deveria acontecer): fecha na última mensagem.
      if (open) {
        const o = open as Draft;
        if (conv.status === "ARCHIVED") {
          const last = messages.find((m) => m.id === o.messageIds.at(-1));
          finish(last?.createdAt ?? o.openedAt, null);
        } else finish(null, null);
      }
    }

    drafts.sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime());
    for (const d of drafts) {
      const { messageIds, ...data } = d;
      const t = await this.prisma.ticket.create({ data });
      for (let i = 0; i < messageIds.length; i += 500) {
        await this.prisma.message.updateMany({ where: { id: { in: messageIds.slice(i, i + 500) } }, data: { ticketId: t.id } });
      }
    }
    return drafts.length;
  }
}
