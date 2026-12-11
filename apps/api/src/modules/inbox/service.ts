import type { Logger } from "pino";
import type { PrismaClient } from "../../lib/prisma.js";
import { TicketService, protocolOf } from "../stats/tickets.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { VOICE_MIME_TYPE, isRecordedAudio, toVoiceNote } from "./voice.js";
import type {
  DeliveryStatus,
  IncomingMessage,
  MessageChange,
  MessageKind,
  OutgoingContent,
  QuotedRef,
} from "../whatsapp/provider.js";

type DbMessageType = "TEXT" | "IMAGE" | "AUDIO" | "VIDEO" | "DOCUMENT" | "STICKER" | "OTHER";

const KIND_TO_TYPE: Record<MessageKind, DbMessageType> = {
  text: "TEXT",
  image: "IMAGE",
  audio: "AUDIO",
  video: "VIDEO",
  document: "DOCUMENT",
  sticker: "STICKER",
  other: "OTHER",
};

const PREVIEW_LABEL: Record<DbMessageType, string> = {
  TEXT: "",
  IMAGE: "📷 Foto",
  AUDIO: "🎤 Áudio",
  VIDEO: "🎥 Vídeo",
  DOCUMENT: "📄 Documento",
  STICKER: "Figurinha",
  OTHER: "Mensagem não suportada",
};

const STATUS_RANK: Record<string, number> = { PENDING: 0, SENT: 1, DELIVERED: 2, READ: 3 };

export function preview(type: DbMessageType, text?: string | null) {
  const label = PREVIEW_LABEL[type];
  const t = text?.trim();
  const full = label && t ? `${label}: ${t}` : label || t || "";
  return full.length > 120 ? `${full.slice(0, 117)}…` : full;
}

export interface Sender {
  send(connectionId: string, chatJid: string, content: OutgoingContent, opts?: { quoted?: QuotedRef }): Promise<{ externalId: string }>;
  react(connectionId: string, chatJid: string, target: QuotedRef, emoji: string): Promise<void>;
  /** undefined = não deu para consultar agora; null = contato sem foto. */
  getProfilePicture(
    connectionId: string,
    chatJid: string,
  ): Promise<{ data: Buffer; mimeType: string } | null | undefined>;
}

const AVATAR_REFRESH_MS = 24 * 60 * 60 * 1000;

export interface Actor {
  id: string;
  name: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Regras da caixa de conversas: gravar o que chega, enviar, atribuir, arquivar. */
export class InboxService {
  /** Espera antes de gravar uma mensagem "enviada por nós", para não duplicar o eco de um envio feito pelo próprio sistema. */
  echoDelayMs = 1500;
  /** Robô de triagem (ligado em app.ts). */
  readonly tickets: TicketService;
  bot?: { handle(conversationId: string, text: string | undefined, previousIncomingAt: Date | null): Promise<unknown> };

  constructor(
    private readonly prisma: PrismaClient,
    private readonly sender: Sender,
    private readonly logger: Logger,
  ) {
    this.tickets = new TicketService(prisma);
  }

  // ---------------------------------------------------------------- recebimento

  async recordIncoming(connectionId: string, msg: IncomingMessage): Promise<"saved" | "duplicate"> {
    if (await this.exists(msg.externalId)) return "duplicate";
    if (msg.fromMe) {
      await sleep(this.echoDelayMs);
      if (await this.exists(msg.externalId)) return "duplicate";
    }

    const waId = msg.phone ?? msg.chatJid;
    const contact = await this.prisma.contact.upsert({
      where: { waId },
      create: { waId, phone: msg.phone, pushName: msg.pushName },
      update: {
        ...(msg.pushName ? { pushName: msg.pushName } : {}),
        ...(msg.phone ? { phone: msg.phone } : {}),
      },
    });

    const type = KIND_TO_TYPE[msg.type];
    const incoming = !msg.fromMe;
    const previous = await this.prisma.conversation.findUnique({
      where: { connectionId_contactId: { connectionId, contactId: contact.id } },
      select: { lastIncomingAt: true },
    });
    const defaultDepartment = previous
      ? null
      : await this.prisma.department.findFirst({ where: { isDefault: true, active: true }, select: { id: true } });
    const conversation = await this.prisma.conversation.upsert({
      where: { connectionId_contactId: { connectionId, contactId: contact.id } },
      create: {
        connectionId,
        contactId: contact.id,
        chatJid: msg.chatJid,
        departmentId: defaultDepartment?.id ?? null,
        lastMessageAt: msg.timestamp,
        lastMessagePreview: preview(type, msg.text),
        unreadCount: incoming ? 1 : 0,
        lastIncomingAt: incoming ? msg.timestamp : null,
      },
      update: {
        lastMessageAt: msg.timestamp,
        lastMessagePreview: preview(type, msg.text),
        ...(incoming
          ? {
              chatJid: msg.chatJid,
              unreadCount: { increment: 1 },
              lastIncomingAt: msg.timestamp,
              status: "OPEN", // cliente escreveu: reabre se estava arquivada
            }
          : {}),
      },
    });

    // Cliente escreveu: abre chamado se não houver. Mensagem do celular entra no chamado aberto, se houver.
    const ticket = incoming
      ? await this.tickets.ensureOpen(conversation.id, msg.timestamp, "client")
      : await this.tickets.current(conversation.id);

    let message;
    try {
      message = await this.prisma.message.create({
        data: {
          conversationId: conversation.id,
          ticketId: ticket?.id ?? null,
          direction: incoming ? "IN" : "OUT",
          type,
          text: msg.text,
          externalId: msg.externalId,
          status: incoming ? "RECEIVED" : "SENT",
          createdAt: msg.timestamp,
          forwarded: !!msg.forwarded,
          quotedId: msg.quotedExternalId ? await this.idByExternal(msg.quotedExternalId, conversation.id) : null,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code === "P2002") return "duplicate";
      throw err;
    }

    if (incoming) void this.refreshAvatar(conversation.id);

    if (msg.media) {
      try {
        const data = await msg.media.download();
        const media = await this.prisma.media.create({
          data: {
            mimeType: msg.media.mimeType,
            fileName: msg.media.fileName,
            size: data.length,
            data: new Uint8Array(data),
          },
        });
        await this.prisma.message.update({ where: { id: message.id }, data: { mediaId: media.id } });
      } catch (err) {
        this.logger.warn({ err, messageId: message.id }, "não foi possível baixar a mídia");
        await this.prisma.message.update({
          where: { id: message.id },
          data: { error: "Não foi possível baixar o arquivo." },
        });
      }
    }
    if (incoming && this.bot) await this.bot.handle(conversation.id, msg.text, previous?.lastIncomingAt ?? null);
    return "saved";
  }

  /** Atualiza a foto do contato no máximo uma vez por dia. Nunca lança erro. */
  async refreshAvatar(conversationId: string, opts: { force?: boolean } = {}): Promise<void> {
    try {
      const conv = await this.prisma.conversation.findUnique({
        where: { id: conversationId },
        include: { contact: true },
      });
      if (!conv) return;
      const checked = conv.contact.avatarCheckedAt?.getTime() ?? 0;
      if (!opts.force && Date.now() - checked < AVATAR_REFRESH_MS) return;

      const picture = await this.sender.getProfilePicture(conv.connectionId, conv.chatJid);
      if (picture === undefined) return; // número desconectado: tenta outra hora

      const oldMediaId = conv.contact.avatarMediaId;
      let avatarMediaId: string | null = null;
      if (picture) {
        const media = await this.prisma.media.create({
          data: { mimeType: picture.mimeType, size: picture.data.length, data: new Uint8Array(picture.data) },
        });
        avatarMediaId = media.id;
      }
      await this.prisma.contact.update({
        where: { id: conv.contactId },
        data: { avatarMediaId, avatarCheckedAt: new Date() },
      });
      if (oldMediaId && oldMediaId !== avatarMediaId) {
        await this.prisma.media.deleteMany({ where: { id: oldMediaId } });
      }
    } catch (err) {
      this.logger.warn({ err, conversationId }, "não foi possível atualizar a foto do contato");
    }
  }

  private async exists(externalId: string) {
    return !!(await this.prisma.message.findUnique({ where: { externalId }, select: { id: true } }));
  }

  async updateDelivery(externalId: string, status: DeliveryStatus) {
    const msg = await this.prisma.message.findUnique({ where: { externalId } });
    if (!msg || msg.direction !== "OUT") return;
    if (status === "FAILED") {
      if (msg.status === "PENDING" || msg.status === "SENT") {
        await this.prisma.message.update({ where: { id: msg.id }, data: { status: "FAILED" } });
      }
      return;
    }
    // Só avança: enviada → entregue → lida.
    if ((STATUS_RANK[status] ?? -1) > (STATUS_RANK[msg.status] ?? 99)) {
      const now = new Date();
      await this.prisma.message.update({
        where: { id: msg.id },
        data: {
          status,
          ...(status === "DELIVERED" || status === "READ" ? { deliveredAt: msg.deliveredAt ?? now } : {}),
          ...(status === "READ" ? { readAt: now } : {}),
        },
      });
    }
  }

  private async idByExternal(externalId: string, conversationId: string) {
    const m = await this.prisma.message.findFirst({ where: { externalId, conversationId }, select: { id: true } });
    return m?.id ?? null;
  }

  // ---------------------------------------------------------------- apagadas, editadas, reações

  /**
   * Aviso do WhatsApp sobre uma mensagem que já está gravada. Nada é apagado
   * do banco: a mensagem apagada é só marcada, e cada edição guarda a versão anterior.
   */
  async applyChange(change: MessageChange) {
    const msg = await this.prisma.message.findUnique({ where: { externalId: change.externalId } });
    if (!msg) return "unknown";

    if (change.kind === "revoked") {
      if (msg.deletedAt) return "ignored";
      await this.prisma.message.update({ where: { id: msg.id }, data: { deletedAt: change.at } });
      return "revoked";
    }

    if (change.kind === "edited") {
      if ((msg.text ?? "") === change.text) return "ignored";
      await this.prisma.$transaction([
        this.prisma.messageVersion.create({
          data: { messageId: msg.id, text: msg.text, createdAt: msg.editedAt ?? msg.createdAt },
        }),
        this.prisma.message.update({ where: { id: msg.id }, data: { text: change.text, editedAt: change.at } }),
      ]);
      return "edited";
    }

    const actor = change.fromMe ? "company" : "contact";
    if (!change.emoji) {
      await this.prisma.messageReaction.deleteMany({ where: { messageId: msg.id, actor } });
      return "reaction";
    }
    const existing = await this.prisma.messageReaction.findUnique({ where: { messageId_actor: { messageId: msg.id, actor } } });
    // Eco de uma reação feita pelo painel: mantém quem reagiu.
    if (existing?.emoji === change.emoji) return "ignored";
    await this.prisma.messageReaction.upsert({
      where: { messageId_actor: { messageId: msg.id, actor } },
      create: { messageId: msg.id, actor, emoji: change.emoji },
      update: { emoji: change.emoji, userId: null, createdAt: new Date() },
    });
    return "reaction";
  }

  /** Reação do atendente, enviada ao cliente. Emoji vazio remove. */
  async react(messageId: string, actor: Actor, emoji: string) {
    const msg = await this.prisma.message.findUnique({ where: { id: messageId }, include: { conversation: true } });
    if (!msg) throw notFound("Mensagem não encontrada");
    if (msg.isNote || !msg.externalId || msg.importedFrom) throw badRequest("Não dá para reagir a esta mensagem");
    await this.sender.react(msg.conversation.connectionId, msg.conversation.chatJid, this.quotedRef(msg), emoji);
    if (!emoji) {
      await this.prisma.messageReaction.deleteMany({ where: { messageId, actor: "company" } });
      return;
    }
    await this.prisma.messageReaction.upsert({
      where: { messageId_actor: { messageId, actor: "company" } },
      create: { messageId, actor: "company", userId: actor.id, emoji },
      update: { emoji, userId: actor.id, createdAt: new Date() },
    });
  }

  private quotedRef(m: { externalId: string | null; direction: "IN" | "OUT"; text: string | null }): QuotedRef {
    return { externalId: m.externalId!, fromMe: m.direction === "OUT", text: m.text ?? undefined };
  }

  /** Encaminha uma mensagem (texto ou arquivo) para outras conversas, sem assinatura. */
  async forward(messageId: string, actor: Actor, conversationIds: string[]) {
    const msg = await this.prisma.message.findUnique({ where: { id: messageId }, include: { media: true } });
    if (!msg) throw notFound("Mensagem não encontrada");
    if (msg.isNote) throw badRequest("Notas internas não podem ser encaminhadas");
    if (!msg.text && !msg.media) throw badRequest("Esta mensagem não tem conteúdo para encaminhar");
    const results = [];
    for (const id of [...new Set(conversationIds)]) {
      const input = msg.media
        ? {
            type: "file" as const,
            data: Buffer.from(msg.media.data),
            mimeType: msg.media.mimeType,
            fileName: msg.media.fileName ?? undefined,
            caption: msg.text ?? undefined,
          }
        : { type: "text" as const, text: msg.text! };
      results.push(await this.send(id, actor, input, { forwarded: true }));
    }
    return results;
  }

  // ---------------------------------------------------------------- envio

  private async loadConversation(id: string) {
    const conv = await this.prisma.conversation.findUnique({ where: { id } });
    if (!conv) throw notFound("Conversa não encontrada");
    return conv;
  }

  async send(
    conversationId: string,
    actor: Actor,
    input:
      | { type: "text"; text: string }
      | { type: "file"; data: Buffer; mimeType: string; fileName?: string; caption?: string }
      /** Gravação do microfone do painel: vira mensagem de voz. */
      | { type: "voice"; data: Buffer; mimeType: string },
    opts: { quotedMessageId?: string; forwarded?: boolean } = {},
  ) {
    const conv = await this.loadConversation(conversationId);
    // Encaminhada vai como o original, sem assinatura.
    const sign = (t?: string) => (opts.forwarded ? t : signed(actor.name, t));
    let quoted: { id: string; ref: QuotedRef } | undefined;
    if (opts.quotedMessageId) {
      const q = await this.prisma.message.findFirst({ where: { id: opts.quotedMessageId, conversationId: conv.id } });
      if (!q || !q.externalId || q.isNote) throw badRequest("Mensagem citada não encontrada");
      if (q.importedFrom) throw badRequest("Mensagem importada do Digisac não pode ser citada");
      quoted = { id: q.id, ref: this.quotedRef(q) };
    }

    let content: OutgoingContent;
    let type: DbMessageType;
    let text: string | undefined;
    let mediaId: string | undefined;

    if (input.type === "text") {
      text = input.text.trim();
      if (!text) throw badRequest("Escreva uma mensagem");
      content = { type: "text", text: sign(text)! };
      type = "TEXT";
    } else if (input.type === "voice") {
      if (!isRecordedAudio(input.mimeType)) throw badRequest("Formato de áudio não suportado");
      const data = await toVoiceNote(input.data);
      type = "AUDIO";
      content = { type: "audio", data, mimeType: VOICE_MIME_TYPE, ptt: true };
      const media = await this.prisma.media.create({
        data: { mimeType: VOICE_MIME_TYPE, fileName: "audio.ogg", size: data.length, data: new Uint8Array(data) },
      });
      mediaId = media.id;
    } else {
      const kind = fileKind(input.mimeType);
      type = KIND_TO_TYPE[kind];
      text = input.caption?.trim() || undefined;
      content = {
        type: kind,
        data: input.data,
        mimeType: input.mimeType,
        fileName: input.fileName,
        caption: sign(text),
        // Áudio OGG (ex.: mensagem de voz encaminhada) continua indo como mensagem de voz.
        ptt: kind === "audio" && input.mimeType.startsWith("audio/ogg"),
      };
      const media = await this.prisma.media.create({
        data: { mimeType: input.mimeType, fileName: input.fileName, size: input.data.length, data: new Uint8Array(input.data) },
      });
      mediaId = media.id;
    }

    // Mensagem numa conversa encerrada reabre a conversa (e o chamado abaixo).
    if (conv.status === "ARCHIVED") await this.reopen(conv.id, actor);
    const ticket = await this.tickets.ensureOpen(conv.id, new Date(), "agent");
    const message = await this.prisma.message.create({
      data: {
        conversationId: conv.id,
        ticketId: ticket.id,
        direction: "OUT",
        type,
        text,
        status: "PENDING",
        authorId: actor.id,
        mediaId,
        quotedId: quoted?.id,
        forwarded: !!opts.forwarded,
      },
    });

    // Responder conversa sem dono: ela passa a ser de quem respondeu.
    if (!conv.assignedToId) await this.assign(conv.id, actor, actor.id);

    let result;
    try {
      const { externalId } = await this.sender.send(conv.connectionId, conv.chatJid, content, { quoted: quoted?.ref });
      result = await this.prisma.message.update({ where: { id: message.id }, data: { externalId, status: "SENT" } });
    } catch (err) {
      const error = err instanceof Error ? err.message : "Falha ao enviar";
      this.logger.warn({ conversationId: conv.id, messageId: message.id, error }, "falha no envio");
      result = await this.prisma.message.update({ where: { id: message.id }, data: { status: "FAILED", error } });
    }

    await this.prisma.conversation.update({
      where: { id: conv.id },
      data: { lastMessageAt: new Date(), lastMessagePreview: preview(type, text), unreadCount: 0 },
    });
    return result;
  }

  /** Mensagem do robô: texto simples, sem assinatura e sem mudar o dono da conversa. */
  async sendBot(conversationId: string, text: string, opts: { handoff?: boolean } = {}) {
    const conv = await this.loadConversation(conversationId);
    const ticket = await this.tickets.current(conv.id);
    const message = await this.prisma.message.create({
      data: { conversationId: conv.id, ticketId: ticket?.id ?? null, direction: "OUT", type: "TEXT", text, status: "PENDING", isBot: true },
    });
    // Opção escolhida no menu: daqui em diante o cliente espera a equipe.
    if (opts.handoff && ticket) await this.tickets.markHandoff(ticket.id, message.createdAt);
    try {
      const { externalId } = await this.sender.send(conv.connectionId, conv.chatJid, { type: "text", text });
      await this.prisma.message.update({ where: { id: message.id }, data: { externalId, status: "SENT" } });
    } catch (err) {
      const error = err instanceof Error ? err.message : "Falha ao enviar";
      this.logger.warn({ conversationId: conv.id, messageId: message.id, error }, "falha no envio do robô");
      await this.prisma.message.update({ where: { id: message.id }, data: { status: "FAILED", error } });
    }
    await this.prisma.conversation.update({
      where: { id: conv.id },
      data: { lastMessageAt: new Date(), lastMessagePreview: preview("TEXT", text) },
    });
  }

  /**
   * Aviso enviado por outro sistema (integração), ex.: boas-vindas da Caixa Mágica.
   * Acha ou cria o contato e a conversa, envia o texto sem assinatura e deixa uma nota interna com a origem.
   * Conversa nova fica arquivada (não ocupa a caixa da equipe); se o cliente responder, ela reabre sozinha.
   * Não atribui atendente e não abre chamado.
   */
  async sendIntegration(input: { connectionId: string; phone: string; name?: string; text: string; source: string }) {
    const contact = await this.prisma.contact.upsert({
      where: { waId: input.phone },
      create: { waId: input.phone, phone: input.phone, name: input.name || null },
      update: {},
    });
    if (!contact.name && input.name) {
      await this.prisma.contact.update({ where: { id: contact.id }, data: { name: input.name } });
    }
    const tag = await this.prisma.tag.upsert({ where: { name: input.source }, create: { name: input.source }, update: {} });
    await this.prisma.contactTag.upsert({
      where: { contactId_tagId: { contactId: contact.id, tagId: tag.id } },
      create: { contactId: contact.id, tagId: tag.id },
      update: {},
    });

    const existing = await this.prisma.conversation.findUnique({
      where: { connectionId_contactId: { connectionId: input.connectionId, contactId: contact.id } },
    });
    const conv =
      existing ??
      (await this.prisma.conversation.create({
        data: {
          connectionId: input.connectionId,
          contactId: contact.id,
          chatJid: `${input.phone}@s.whatsapp.net`,
          status: "ARCHIVED",
          lastMessagePreview: null,
        },
      }));

    const ticket = await this.tickets.current(conv.id);
    await this.prisma.message.create({
      data: {
        conversationId: conv.id,
        ticketId: ticket?.id ?? null,
        direction: "OUT",
        type: "TEXT",
        text: `Mensagem automática enviada pela ${input.source}.`,
        status: "SENT",
        isNote: true,
      },
    });
    const message = await this.prisma.message.create({
      data: { conversationId: conv.id, ticketId: ticket?.id ?? null, direction: "OUT", type: "TEXT", text: input.text, status: "PENDING", isBot: true },
    });
    let result;
    try {
      const { externalId } = await this.sender.send(conv.connectionId, conv.chatJid, { type: "text", text: input.text });
      result = await this.prisma.message.update({ where: { id: message.id }, data: { externalId, status: "SENT" } });
    } catch (err) {
      const error = err instanceof Error ? err.message : "Falha ao enviar";
      this.logger.warn({ conversationId: conv.id, messageId: message.id, error }, "falha no envio da integração");
      result = await this.prisma.message.update({ where: { id: message.id }, data: { status: "FAILED", error } });
    }
    await this.prisma.conversation.update({
      where: { id: conv.id },
      data: { lastMessageAt: new Date(), lastMessagePreview: preview("TEXT", input.text) },
    });
    return { conversationId: conv.id, message: result };
  }

  async setDepartment(conversationId: string, actor: { id: string | null; name: string }, departmentId: string | null) {
    const conv = await this.loadConversation(conversationId);
    if (conv.departmentId === departmentId) return conv;
    const [from, to] = await Promise.all([
      conv.departmentId ? this.prisma.department.findUnique({ where: { id: conv.departmentId } }) : null,
      departmentId ? this.prisma.department.findUnique({ where: { id: departmentId } }) : null,
    ]);
    if (departmentId && !to) throw badRequest("Departamento não encontrado");
    const updated = await this.prisma.conversation.update({ where: { id: conv.id }, data: { departmentId } });
    await this.tickets.sync(conv.id, { departmentId });
    await this.event("DEPARTMENT_CHANGED", conv.id, actor, { fromName: from?.name ?? null, toName: to?.name ?? null });
    return updated;
  }

  async addNote(conversationId: string, actor: Actor, text: string) {
    const conv = await this.loadConversation(conversationId);
    const t = text.trim();
    if (!t) throw badRequest("Escreva a nota");
    const ticket = await this.tickets.current(conv.id);
    return this.prisma.message.create({
      data: { conversationId: conv.id, ticketId: ticket?.id ?? null, direction: "OUT", type: "TEXT", text: t, status: "SENT", isNote: true, authorId: actor.id },
    });
  }

  // ---------------------------------------------------------------- organização

  async assign(conversationId: string, actor: Actor, userId: string | null) {
    const conv = await this.loadConversation(conversationId);
    if (conv.assignedToId === userId) return conv;
    let target: { id: string; name: string } | null = null;
    if (userId) {
      target = await this.prisma.user.findFirst({ where: { id: userId, active: true }, select: { id: true, name: true } });
      if (!target) throw badRequest("Atendente não encontrado ou desativado");
    }
    const previous = conv.assignedToId
      ? await this.prisma.user.findUnique({ where: { id: conv.assignedToId }, select: { id: true, name: true } })
      : null;

    const updated = await this.prisma.conversation.update({
      where: { id: conv.id },
      data: { assignedToId: userId },
    });
    await this.tickets.sync(conv.id, { assignedToId: userId });
    const type = !userId ? "UNASSIGNED" : previous ? "TRANSFERRED" : "ASSIGNED";
    await this.event(type, conv.id, actor, {
      fromId: previous?.id ?? null,
      fromName: previous?.name ?? null,
      toId: target?.id ?? null,
      toName: target?.name ?? null,
    });
    return updated;
  }

  async archive(conversationId: string, actor: Actor) {
    const conv = await this.loadConversation(conversationId);
    if (conv.status === "ARCHIVED") return conv;
    const updated = await this.prisma.conversation.update({
      where: { id: conv.id },
      data: { status: "ARCHIVED", unreadCount: 0 },
    });
    // Encerrar atendimento: fecha o chamado (protocolo) e guarda o número no registro da conversa.
    const ticket = await this.tickets.current(conv.id);
    await this.event("ARCHIVED", conv.id, actor, ticket ? { protocol: protocolOf(ticket) } : undefined);
    await this.tickets.close(conv.id, new Date(), actor.id);
    return updated;
  }

  async reopen(conversationId: string, actor: Actor) {
    const conv = await this.loadConversation(conversationId);
    if (conv.status === "OPEN") return conv;
    const updated = await this.prisma.conversation.update({ where: { id: conv.id }, data: { status: "OPEN" } });
    await this.event("REOPENED", conv.id, actor);
    return updated;
  }

  async markRead(conversationId: string) {
    await this.prisma.conversation.updateMany({ where: { id: conversationId }, data: { unreadCount: 0 } });
  }

  private async event(
    type: string,
    conversationId: string,
    actor: { id: string | null; name: string },
    data?: Record<string, unknown>,
  ) {
    await this.prisma.event.create({
      data: { type, entity: "conversation", entityId: conversationId, authorId: actor.id, data: { actorName: actor.name, ...data } },
    });
  }
}

/**
 * Assinatura do atendente, igual à do WhatsApp da equipe: o nome em negrito
 * itálico na primeira linha e a mensagem embaixo, na letra normal.
 * No histórico do sistema a mensagem fica sem assinatura.
 */
export function signed(name: string, text?: string): string {
  const clean = name.replace(/[*_~`]/g, "").trim();
  const body = text ?? "";
  if (!clean) return body;
  return body ? `*_${clean}_*\n${body}` : `*_${clean}_*`;
}

export function fileKind(mimeType: string): "image" | "video" | "audio" | "document" {
  if (/^image\/(jpeg|png|webp)$/.test(mimeType)) return "image";
  if (mimeType === "video/mp4") return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  return "document";
}
