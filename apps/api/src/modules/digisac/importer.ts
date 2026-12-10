import { TAG_COLORS, type DigisacImportResult, type DigisacMessagesPreview, type DigisacPreview } from "@wq/shared";
import type { PrismaClient } from "../../lib/prisma.js";
import { applyMessages, type MessagesPlan } from "./history.js";

// ------------------------------------------------------------ leitura tolerante dos dados do Digisac

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

export interface RemoteTag {
  id: string;
  label: string;
  color: string | null;
}
export interface RemoteContact {
  id: string | null;
  number: string;
  name: string | null;
  internalName: string | null;
  email: string | null;
  tags: string[];
}
export interface RemoteQuickReply {
  title: string;
  text: string;
}

export function readTag(raw: unknown): RemoteTag | null {
  const t = obj(raw);
  const label = str(t.label) ?? str(t.name);
  if (!label) return null;
  const color = str(t.color);
  return { id: String(t.id ?? label), label, color: color && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : null };
}

export function readContact(raw: unknown, tagsById: Map<string, string>): RemoteContact {
  const c = obj(raw);
  const data = obj(c.data);
  const tags = new Set<string>();
  for (const t of Array.isArray(c.tags) ? c.tags : []) {
    const label = str(obj(t).label) ?? str(obj(t).name) ?? tagsById.get(String(obj(t).id ?? t));
    if (label) tags.add(label);
  }
  for (const id of Array.isArray(c.tagIds) ? c.tagIds : []) {
    const label = tagsById.get(String(id));
    if (label) tags.add(label);
  }
  return {
    id: c.id != null ? String(c.id) : null,
    number: String(data.number ?? c.number ?? c.phone ?? ""),
    name: str(c.name) ?? str(data.name),
    internalName: str(c.internalName),
    email: str(c.email) ?? str(data.email),
    tags: [...tags],
  };
}

export function readQuickReply(raw: unknown): RemoteQuickReply | null {
  const q = obj(raw);
  const text = str(q.text) ?? str(q.message) ?? str(q.content);
  const title = str(q.title) ?? str(q.name) ?? str(q.shortcut) ?? (text ? text.slice(0, 30) : null);
  return text && title ? { title, text } : null;
}

/**
 * Telefone do Digisac → E.164 sem "+". Ficam de fora grupos, listas e
 * identificadores que não são telefone.
 */
export function phoneFromDigisac(number: string): string | null {
  if (number.includes("@")) return null;
  const d = number.replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if (d.length >= 12 && d.length <= 15) return d;
  return null;
}

/** "Dados Pix" → "dados-pix" (regras do atalho de resposta rápida). */
export function shortcutFrom(title: string): string {
  const s = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 26)
    .replace(/-+$/, "");
  return s.length >= 2 ? s : `resposta-${s || "x"}`;
}

// ------------------------------------------------------------ plano

export interface ImportPlan {
  preview: DigisacPreview;
  newTags: { name: string; color: string }[];
  newContacts: { waId: string; phone: string; pushName: string | null; name: string | null; email: string | null; tags: string[] }[];
  updates: { id: string; data: { name?: string; pushName?: string; email?: string }; tags: string[] }[];
  newQuickReplies: { shortcut: string; text: string }[];
  messages: MessagesPlan | null;
}

export async function buildPlan(
  prisma: PrismaClient,
  remote: { tags: RemoteTag[]; contacts: RemoteContact[]; quickReplies: RemoteQuickReply[] },
): Promise<ImportPlan> {
  // Tags
  const localTags = await prisma.tag.findMany({ select: { name: true } });
  const localTagNames = new Set(localTags.map((t) => t.name.toLowerCase()));
  const newTags: { name: string; color: string }[] = [];
  let existingTags = 0;
  for (const t of remote.tags) {
    if (localTagNames.has(t.label.toLowerCase())) {
      existingTags++;
      continue;
    }
    localTagNames.add(t.label.toLowerCase());
    newTags.push({ name: t.label, color: t.color ?? TAG_COLORS[(localTags.length + newTags.length) % TAG_COLORS.length]! });
  }
  // Tag que só aparece no contato (não veio na lista de tags) também é criada.
  for (const c of remote.contacts) {
    for (const label of c.tags) {
      if (localTagNames.has(label.toLowerCase())) continue;
      localTagNames.add(label.toLowerCase());
      newTags.push({ name: label, color: TAG_COLORS[(localTags.length + newTags.length) % TAG_COLORS.length]! });
    }
  }

  // Contatos: um por telefone; duplicados do Digisac são juntados.
  const byPhone = new Map<string, RemoteContact>();
  const invalid: { name: string; number: string }[] = [];
  let duplicates = 0;
  for (const c of remote.contacts) {
    const phone = phoneFromDigisac(c.number);
    if (!phone) {
      invalid.push({ name: c.internalName ?? c.name ?? "", number: c.number });
      continue;
    }
    const prev = byPhone.get(phone);
    if (prev) {
      duplicates++;
      byPhone.set(phone, {
        ...prev,
        name: prev.name ?? c.name,
        internalName: prev.internalName ?? c.internalName,
        email: prev.email ?? c.email,
        tags: [...new Set([...prev.tags, ...c.tags])],
      });
    } else byPhone.set(phone, c);
  }

  const phones = [...byPhone.keys()];
  const existing = new Map<string, { id: string; name: string | null; pushName: string | null; email: string | null; tags: string[] }>();
  for (let i = 0; i < phones.length; i += 1000) {
    const rows = await prisma.contact.findMany({
      where: { OR: [{ waId: { in: phones.slice(i, i + 1000) } }, { phone: { in: phones.slice(i, i + 1000) } }] },
      select: { id: true, waId: true, phone: true, name: true, pushName: true, email: true, tags: { select: { tag: { select: { name: true } } } } },
    });
    for (const r of rows) {
      const entry = { id: r.id, name: r.name, pushName: r.pushName, email: r.email, tags: r.tags.map((t) => t.tag.name.toLowerCase()) };
      existing.set(r.waId, entry);
      if (r.phone) existing.set(r.phone, entry);
    }
  }

  const newContacts: ImportPlan["newContacts"] = [];
  const updates: ImportPlan["updates"] = [];
  let unchanged = 0;
  for (const [phone, c] of byPhone) {
    const local = existing.get(phone);
    if (!local) {
      newContacts.push({ waId: phone, phone, pushName: c.name, name: c.internalName, email: c.email, tags: c.tags });
      continue;
    }
    // Só preenche o que está vazio aqui: nada que a equipe editou é sobrescrito.
    const data: { name?: string; pushName?: string; email?: string } = {};
    if (!local.name && c.internalName) data.name = c.internalName;
    if (!local.pushName && c.name) data.pushName = c.name;
    if (!local.email && c.email) data.email = c.email;
    const tags = c.tags.filter((t) => !local.tags.includes(t.toLowerCase()));
    if (Object.keys(data).length === 0 && tags.length === 0) unchanged++;
    else updates.push({ id: local.id, data, tags });
  }

  // Respostas rápidas: não repete texto que já existe; atalho sem conflito.
  const localReplies = await prisma.quickReply.findMany({ select: { shortcut: true, text: true } });
  const usedShortcuts = new Set(localReplies.map((r) => r.shortcut));
  const knownTexts = new Set(localReplies.map((r) => r.text.trim()));
  const newQuickReplies: { shortcut: string; text: string; title: string }[] = [];
  let skippedReplies = 0;
  for (const q of remote.quickReplies) {
    if (knownTexts.has(q.text.trim())) {
      skippedReplies++;
      continue;
    }
    knownTexts.add(q.text.trim());
    const base = shortcutFrom(q.title);
    let shortcut = base;
    for (let n = 2; usedShortcuts.has(shortcut); n++) shortcut = `${base}-${n}`;
    usedShortcuts.add(shortcut);
    newQuickReplies.push({ shortcut, text: q.text.slice(0, 4096), title: q.title });
  }

  return {
    preview: {
      contacts: {
        remote: remote.contacts.length,
        new: newContacts.length,
        update: updates.length,
        unchanged,
        duplicates,
        invalid: invalid.length,
      },
      tags: { remote: remote.tags.length, new: newTags.map((t) => t.name), existing: existingTags },
      quickReplies: { remote: remote.quickReplies.length, new: newQuickReplies.map((q) => ({ shortcut: q.shortcut, title: q.title })), skipped: skippedReplies },
      samples: newContacts.slice(0, 10).map((c) => ({ name: c.name ?? c.pushName ?? "", phone: c.phone, tags: c.tags })),
      invalidSamples: invalid.slice(0, 10),
      messages: null,
    },
    newTags,
    newContacts,
    updates,
    newQuickReplies: newQuickReplies.map(({ shortcut, text }) => ({ shortcut, text })),
    messages: null,
  };
}

// ------------------------------------------------------------ aplicação

export async function applyPlan(
  prisma: PrismaClient,
  plan: ImportPlan,
  actorId: string,
  onProgress: (text: string) => void = () => undefined,
): Promise<DigisacImportResult> {
  onProgress("Criando tags…");
  const tagsCreated = (await prisma.tag.createMany({ data: plan.newTags, skipDuplicates: true })).count;
  const allTags = await prisma.tag.findMany({ select: { id: true, name: true } });
  const tagId = new Map(allTags.map((t) => [t.name.toLowerCase(), t.id]));

  let contactsCreated = 0;
  const links: { contactId: string; tagId: string }[] = [];
  for (let i = 0; i < plan.newContacts.length; i += 500) {
    onProgress(`Criando contatos: ${Math.min(i + 500, plan.newContacts.length)} de ${plan.newContacts.length}…`);
    const chunk = plan.newContacts.slice(i, i + 500);
    contactsCreated += (
      await prisma.contact.createMany({
        data: chunk.map(({ tags: _tags, ...c }) => ({ ...c, notes: null })),
        skipDuplicates: true,
      })
    ).count;
    const ids = await prisma.contact.findMany({ where: { waId: { in: chunk.map((c) => c.waId) } }, select: { id: true, waId: true } });
    const idByWa = new Map(ids.map((r) => [r.waId, r.id]));
    for (const c of chunk) {
      const contactId = idByWa.get(c.waId);
      if (!contactId) continue;
      for (const t of c.tags) {
        const id = tagId.get(t.toLowerCase());
        if (id) links.push({ contactId, tagId: id });
      }
    }
  }

  let contactsUpdated = 0;
  for (const [n, u] of plan.updates.entries()) {
    if (n % 200 === 0) onProgress(`Atualizando contatos existentes: ${n} de ${plan.updates.length}…`);
    if (Object.keys(u.data).length > 0) {
      await prisma.contact.update({ where: { id: u.id }, data: u.data });
    }
    contactsUpdated++;
    for (const t of u.tags) {
      const id = tagId.get(t.toLowerCase());
      if (id) links.push({ contactId: u.id, tagId: id });
    }
  }

  onProgress("Aplicando tags nos contatos…");
  let contactTagsAdded = 0;
  for (let i = 0; i < links.length; i += 1000) {
    contactTagsAdded += (await prisma.contactTag.createMany({ data: links.slice(i, i + 1000), skipDuplicates: true })).count;
  }

  onProgress("Criando respostas rápidas…");
  const quickRepliesCreated = (
    await prisma.quickReply.createMany({
      data: plan.newQuickReplies.map((q) => ({ ...q, createdById: actorId })),
      skipDuplicates: true,
    })
  ).count;

  const history = plan.messages ? await applyMessages(prisma, plan.messages, onProgress) : { messagesCreated: 0, conversationsCreated: 0 };

  const result = { contactsCreated, contactsUpdated, tagsCreated, contactTagsAdded, quickRepliesCreated, ...history };
  await prisma.event.create({ data: { type: "DIGISAC_IMPORT", entity: "system", entityId: "digisac", authorId: actorId, data: { ...result } } });
  return result;
}
