import type { DigisacMessagesPreview } from "@wq/shared";
import type { PrismaClient } from "../../lib/prisma.js";
import { phoneFromDigisac, type RemoteContact } from "./importer.js";

// Histórico de conversas do Digisac: só textos. Fotos, áudios e arquivos entram
// como um aviso no lugar do arquivo. Nada é enviado pelo WhatsApp.

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

export const IMPORT_SOURCE = "digisac";
export const externalIdOf = (id: string) => `digisac:${id}`;

export interface RemoteMessage {
  id: string;
  contactId: string;
  at: Date;
  fromMe: boolean;
  isBot: boolean;
  isNote: boolean;
  text: string;
  media: boolean;
  userId: string | null;
}

export interface RemoteUser {
  id: string;
  name: string | null;
  email: string | null;
}

const MEDIA_LABEL: Record<string, string> = {
  image: "📷 Imagem",
  audio: "🎤 Áudio",
  ptt: "🎤 Áudio",
  video: "🎬 Vídeo",
  document: "📄 Documento",
  sticker: "Figurinha",
  file: "📎 Arquivo",
};

/** Data do Digisac: texto ISO, segundos ou milissegundos. */
export function readDate(v: unknown): Date | null {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v);
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    const d = Number.isFinite(n) && /^\d+$/.test(v.trim()) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function mediaKind(m: Obj): string | null {
  let files: unknown = m.files ?? (m.file ? [m.file] : null);
  if (typeof files === "string") {
    try {
      files = JSON.parse(files);
    } catch {
      files = null;
    }
  }
  const first = Array.isArray(files) && files.length > 0 ? obj(files[0]) : null;
  const type = str(m.type)?.toLowerCase() ?? "";
  if (MEDIA_LABEL[type] && type !== "file") return type;
  if (!first) return null;
  const mime = (str(first.mimetype) ?? str(first.mimeType) ?? str(first.type) ?? "").toLowerCase();
  if (mime.startsWith("image/webp")) return "sticker";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (mime) return "document";
  return "file";
}

/** Uma mensagem do Digisac → mensagem daqui; null para o que não é conversa. */
export function readMessage(raw: unknown): RemoteMessage | null {
  const m = obj(raw);
  const id = m.id != null ? String(m.id) : null;
  const contactId = m.contactId != null ? String(m.contactId) : null;
  const at = readDate(m.timestamp) ?? readDate(m.createdAt);
  if (!id || !contactId || !at) return null;
  if (m.deletedAt || m.visible === false) return null;
  const type = str(m.type)?.toLowerCase() ?? "chat";
  if (type === "ticket" || type === "e2e_notification" || type === "notification" || type === "call_log") return null;
  const isNote = type === "comment";
  const kind = isNote ? null : mediaKind(m);
  const body = typeof m.text === "string" ? m.text.trim() : "";
  if (!kind && !body) return null;
  const text = kind ? `[${MEDIA_LABEL[kind]} — não importado]${body ? `\n${body}` : ""}` : body;
  return {
    id,
    contactId,
    at,
    fromMe: isNote || m.isFromMe === true,
    isBot: m.isFromBot === true || str(m.origin) === "bot",
    isNote,
    text,
    media: !!kind,
    userId: m.userId != null ? String(m.userId) : null,
  };
}

export function readUser(raw: unknown): RemoteUser | null {
  const u = obj(raw);
  if (u.id == null) return null;
  return { id: String(u.id), name: str(u.name), email: str(u.email)?.toLowerCase() ?? null };
}

/**
 * Para de ler quando a página veio em ordem decrescente de data e já passou toda
 * do período. Se o Digisac ignorar a ordem, a leitura segue até o fim.
 */
export function pastPeriod(page: unknown[], since: Date | null): boolean {
  if (!since || page.length === 0) return false;
  const dates = page.map((r) => readDate(obj(r).timestamp) ?? readDate(obj(r).createdAt));
  if (dates.some((d) => !d)) return false;
  const first = dates[0]!.getTime();
  const last = dates[dates.length - 1]!.getTime();
  return first >= last && first < since.getTime();
}

/**
 * O Digisac costuma gravar a assinatura no texto ("*Pamela Leite*:" na primeira
 * linha). O nome já aparece no balão, então a linha sai.
 */
export function stripSignature(text: string, name: string | null): string {
  if (!name) return text;
  const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^[*_~\\s]*${escaped}[*_~\\s]*:?[*_~]*\\s*\\n`, "i");
  const out = text.replace(re, "");
  return out.trim() ? out : text;
}

// ------------------------------------------------------------ plano

export interface MessagesPlan {
  connectionId: string;
  preview: DigisacMessagesPreview;
  items: {
    externalId: string;
    phone: string;
    at: Date;
    fromMe: boolean;
    isBot: boolean;
    isNote: boolean;
    text: string;
    authorId: string | null;
    authorName: string | null;
  }[];
}

export async function buildMessagesPlan(
  prisma: PrismaClient,
  input: {
    connectionId: string;
    messages: RemoteMessage[];
    contacts: RemoteContact[];
    users: RemoteUser[];
    truncated: boolean;
  },
): Promise<MessagesPlan> {
  const phoneById = new Map<string, string>();
  const nameByPhone = new Map<string, string>();
  for (const c of input.contacts) {
    const phone = phoneFromDigisac(c.number);
    if (!c.id || !phone) continue;
    phoneById.set(c.id, phone);
    const name = c.internalName ?? c.name;
    if (name && !nameByPhone.has(phone)) nameByPhone.set(phone, name);
  }

  // Atendentes: o do Digisac vira o daqui quando o e-mail ou o nome batem.
  const localUsers = await prisma.user.findMany({ select: { id: true, name: true, email: true } });
  const localByKey = new Map<string, string>();
  for (const u of localUsers) {
    localByKey.set(u.email.toLowerCase(), u.id);
    localByKey.set(u.name.trim().toLowerCase(), u.id);
  }
  const remoteUsers = new Map(input.users.map((u) => [u.id, u]));
  const authorOf = new Map<string, { id: string | null; name: string | null }>();
  for (const u of input.users) {
    const id = (u.email && localByKey.get(u.email)) || (u.name && localByKey.get(u.name.toLowerCase())) || null;
    authorOf.set(u.id, { id, name: u.name });
  }

  // Sem repetir: a mesma mensagem pode aparecer em duas páginas.
  const seen = new Set<string>();
  const candidates: MessagesPlan["items"] = [];
  let withoutContact = 0;
  for (const m of input.messages) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    const phone = phoneById.get(m.contactId);
    if (!phone) {
      withoutContact++;
      continue;
    }
    const author = m.fromMe && !m.isBot && m.userId ? authorOf.get(m.userId) : undefined;
    const authorName = author?.name ?? (m.fromMe && m.userId ? (remoteUsers.get(m.userId)?.name ?? null) : null);
    candidates.push({
      externalId: externalIdOf(m.id),
      phone,
      at: m.at,
      fromMe: m.fromMe,
      isBot: m.isBot,
      isNote: m.isNote,
      text: m.isNote ? m.text : stripSignature(m.text, authorName),
      authorId: author?.id ?? null,
      authorName,
    });
  }

  const existingIds = new Set<string>();
  const ids = candidates.map((c) => c.externalId);
  for (let i = 0; i < ids.length; i += 5000) {
    const rows = await prisma.message.findMany({ where: { externalId: { in: ids.slice(i, i + 5000) } }, select: { externalId: true } });
    for (const r of rows) existingIds.add(r.externalId!);
  }
  const items = candidates.filter((c) => !existingIds.has(c.externalId)).sort((a, b) => a.at.getTime() - b.at.getTime());

  const usedAuthors = new Set(items.filter((i) => i.fromMe && !i.isBot).map((i) => i.authorName).filter((n): n is string => !!n));
  const matched = new Set(items.filter((i) => i.authorId && i.authorName).map((i) => i.authorName!));
  const newest = items.at(-1)?.at ?? null;
  const oldest = items[0]?.at ?? null;

  return {
    connectionId: input.connectionId,
    items,
    preview: {
      remote: input.messages.length,
      new: items.length,
      existing: existingIds.size,
      notes: items.filter((i) => i.isNote).length,
      media: input.messages.filter((m) => m.media && phoneById.has(m.contactId)).length,
      withoutContact,
      conversations: new Set(items.map((i) => i.phone)).size,
      authorsMatched: [...matched].sort(),
      authorsUnmatched: [...usedAuthors].filter((n) => !matched.has(n)).sort(),
      truncated: input.truncated,
      oldest: oldest?.toISOString() ?? null,
      newest: newest?.toISOString() ?? null,
      samples: items
        .filter((i) => !i.isNote)
        .slice(-8)
        .reverse()
        .map((i) => ({
          contact: nameByPhone.get(i.phone) ?? i.phone,
          at: i.at.toISOString(),
          direction: i.fromMe ? ("OUT" as const) : ("IN" as const),
          author: i.isBot ? "Robô" : i.authorName,
          text: i.text.length > 120 ? `${i.text.slice(0, 117)}…` : i.text,
        })),
    },
  };
}

// ------------------------------------------------------------ aplicação

const previewOf = (text: string) => (text.length > 100 ? `${text.slice(0, 97)}…` : text);

/**
 * Grava o histórico. Conversa nova entra arquivada; conversa que já existe só
 * ganha as mensagens antigas. Mensagens importadas ficam sem chamado, por isso
 * não entram nas estatísticas.
 */
export async function applyMessages(
  prisma: PrismaClient,
  plan: MessagesPlan,
  onProgress: (text: string) => void,
): Promise<{ messagesCreated: number; conversationsCreated: number }> {
  const byPhone = new Map<string, MessagesPlan["items"]>();
  for (const i of plan.items) {
    const list = byPhone.get(i.phone);
    if (list) list.push(i);
    else byPhone.set(i.phone, [i]);
  }
  const phones = [...byPhone.keys()];
  const contactByPhone = new Map<string, string>();
  for (let i = 0; i < phones.length; i += 1000) {
    const chunk = phones.slice(i, i + 1000);
    const rows = await prisma.contact.findMany({
      where: { OR: [{ waId: { in: chunk } }, { phone: { in: chunk } }] },
      select: { id: true, waId: true, phone: true },
    });
    for (const r of rows) {
      contactByPhone.set(r.waId, r.id);
      if (r.phone && !contactByPhone.has(r.phone)) contactByPhone.set(r.phone, r.id);
    }
  }
  const defaultDepartment = await prisma.department.findFirst({ where: { isDefault: true, active: true }, select: { id: true } });

  let messagesCreated = 0;
  let conversationsCreated = 0;
  let done = 0;
  for (const [phone, items] of byPhone) {
    if (done % 50 === 0) onProgress(`Importando conversas: ${done} de ${byPhone.size}…`);
    done++;
    let contactId = contactByPhone.get(phone);
    if (!contactId) {
      // Contato que só aparece nas mensagens (ex.: apagado da lista do Digisac).
      const c = await prisma.contact.upsert({ where: { waId: phone }, create: { waId: phone, phone }, update: {}, select: { id: true } });
      contactId = c.id;
    }
    const lastIn = items.filter((i) => !i.fromMe).at(-1)?.at ?? null;
    const last = items.filter((i) => !i.isNote).at(-1) ?? null;
    let conv = await prisma.conversation.findUnique({
      where: { connectionId_contactId: { connectionId: plan.connectionId, contactId } },
      select: { id: true, lastMessageAt: true, lastIncomingAt: true },
    });
    if (!conv) {
      conv = await prisma.conversation.create({
        data: {
          connectionId: plan.connectionId,
          contactId,
          chatJid: `${phone}@s.whatsapp.net`,
          status: "ARCHIVED",
          departmentId: defaultDepartment?.id ?? null,
          lastMessageAt: last?.at ?? items.at(-1)!.at,
          lastMessagePreview: last ? previewOf(last.text) : null,
          lastIncomingAt: lastIn,
          unreadCount: 0,
        },
        select: { id: true, lastMessageAt: true, lastIncomingAt: true },
      });
      conversationsCreated++;
    } else {
      const data: { lastIncomingAt?: Date; lastMessageAt?: Date; lastMessagePreview?: string } = {};
      if (lastIn && (!conv.lastIncomingAt || lastIn > conv.lastIncomingAt)) data.lastIncomingAt = lastIn;
      if (last && last.at > conv.lastMessageAt) {
        data.lastMessageAt = last.at;
        data.lastMessagePreview = previewOf(last.text);
      }
      if (Object.keys(data).length > 0) await prisma.conversation.update({ where: { id: conv.id }, data });
    }
    for (let i = 0; i < items.length; i += 1000) {
      messagesCreated += (
        await prisma.message.createMany({
          data: items.slice(i, i + 1000).map((m) => ({
            conversationId: conv.id,
            direction: m.fromMe ? ("OUT" as const) : ("IN" as const),
            type: "TEXT" as const,
            text: m.text,
            externalId: m.externalId,
            status: m.fromMe ? ("SENT" as const) : ("RECEIVED" as const),
            authorId: m.authorId,
            isNote: m.isNote,
            isBot: m.isBot,
            importedFrom: IMPORT_SOURCE,
            importedAuthor: m.authorName,
            createdAt: m.at,
          })),
          skipDuplicates: true,
        })
      ).count;
    }
  }
  return { messagesCreated, conversationsCreated };
}
