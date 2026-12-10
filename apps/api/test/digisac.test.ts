import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DigisacJob } from "@wq/shared";
import { normalizeDigisacUrl, type FetchLike } from "../src/modules/digisac/client.js";
import { phoneFromDigisac, shortcutFrom } from "../src/modules/digisac/importer.js";
import { pastPeriod, readMessage, stripSignature } from "../src/modules/digisac/history.js";
import { periodStart } from "../src/modules/digisac/service.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

let ctx: Ctx;
let admin: string;
let agent: string;
const TOKEN = "token-secreto-do-digisac-123";

/** Digisac de mentira: 3 páginas de contatos, tags e respostas rápidas. */
const daysAgo = (d: number) => new Date(Date.now() - d * 86400_000).toISOString();

/** Histórico em ordem decrescente de data, como pedido ao Digisac. */
const MESSAGES = [
  { id: "m6", contactId: "c1", type: "chat", text: "Obrigado!", isFromMe: false, timestamp: daysAgo(1) },
  { id: "m5", contactId: "c1", type: "comment", text: "Cliente pediu desconto", isFromMe: true, userId: "u1", timestamp: daysAgo(1.5) },
  { id: "m4", contactId: "c1", type: "chat", text: "Segue a cotação", isFromMe: true, userId: "u1", timestamp: daysAgo(2), files: [{ mimetype: "application/pdf" }] },
  { id: "m3", contactId: "c1", type: "ticket", text: null, isFromMe: true, timestamp: daysAgo(2.5) },
  { id: "m2", contactId: "c2", type: "chat", text: "Oi, quero renovar", isFromMe: false, timestamp: daysAgo(3) },
  { id: "m2b", contactId: "c2", type: "chat", text: "Olá! Escolha uma opção", isFromMe: true, isFromBot: true, timestamp: daysAgo(3) },
  { id: "m1", contactId: "c4", type: "chat", text: "mensagem do grupo", isFromMe: false, timestamp: daysAgo(4) },
  { id: "m0", contactId: "c2", type: "chat", text: "Bom dia", isFromMe: true, userId: "u2", timestamp: daysAgo(5) },
  { id: "old", contactId: "c1", type: "chat", text: "Muito antiga", isFromMe: false, timestamp: daysAgo(400) },
];

function fakeDigisac(opts: { status?: number; rejectFilter?: boolean } = {}) {
  const calls: string[] = [];
  const contacts = [
    { id: "c1", name: "Carlos WhatsApp", internalName: "Carlos Silva", data: { number: "5511999990001" }, tags: [{ id: "t1", label: "Lead - Auto" }] },
    { id: "c2", name: "Bia", data: { number: "5511999990002" }, tagIds: ["t2"] },
    { id: "c3", name: "Bia de novo", data: { number: "5511999990002" }, tags: [{ id: "t1", label: "Lead - Auto" }] }, // duplicado
    { id: "c4", name: "Grupo família", data: { number: "120363025@g.us" } },
    { id: "c5", name: "Já existe", internalName: "Nome do Digisac", data: { number: "5511988887777", email: "ja@existe.com" }, tags: [{ id: "t2", label: "Renovação" }] },
  ];
  const pages = [contacts.slice(0, 2), contacts.slice(2, 4), contacts.slice(4)];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push(url);
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    if (opts.status) return { ok: false, status: opts.status, json: async () => ({}) };
    const u = new URL(url);
    const page = Number(u.searchParams.get("page"));
    let body: unknown;
    if (u.pathname.endsWith("/tags")) body = { data: [{ id: "t1", label: "Lead - Auto", color: "#FF0000" }, { id: "t2", label: "Renovação", color: "#00ff00" }], lastPage: 1 };
    else if (u.pathname.endsWith("/quick-replies"))
      body = { data: [{ title: "Dados Pix", text: "Nossa chave PIX é o CNPJ." }, { title: "Bom dia", text: "Bom dia, {nome}! Aqui é {atendente} da Quadrata Seguros. Em que posso ajudar?" }], lastPage: 1 };
    else if (u.pathname.endsWith("/users"))
      body = { data: [{ id: "u1", name: "Pamela Leite", email: "pamela@quadrataseguros.com" }, { id: "u2", name: "Antiga Atendente" }], lastPage: 1 };
    else if (u.pathname.endsWith("/messages")) {
      if (opts.rejectFilter && JSON.parse(u.searchParams.get("query")!).where) return { ok: false, status: 500, json: async () => ({}) };
      body = { data: MESSAGES.slice((page - 1) * 4, page * 4), lastPage: 3 };
    } else body = { data: pages[page - 1] ?? [], lastPage: 3, currentPage: page };
    return { ok: true, status: 200, json: async () => body };
  };
  return { fetchImpl, calls };
}

beforeAll(async () => {
  ctx = await setupApp();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await createUser(ctx.prisma, { email: "admin@quadrata.com", role: "ADMIN" });
  await createUser(ctx.prisma, { email: "ana@quadrata.com" });
  admin = await login(ctx.app, "admin@quadrata.com");
  agent = await login(ctx.app, "ana@quadrata.com");
});

const req = (method: "GET" | "POST", url: string, payload?: object, cookie = admin) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });

async function run(fake = fakeDigisac(), messages: { connectionId: string; months: number } | null = null) {
  ctx.app.digisac.fetchImpl = fake.fetchImpl;
  const res = await req("POST", "/digisac/import", { baseUrl: "quadrataseguros.digisac.chat", token: TOKEN, messages });
  expect(res.statusCode).toBe(202);
  const id = res.json<{ job: DigisacJob }>().job.id;
  await ctx.app.digisac.settle(id);
  return { id, job: (await req("GET", `/digisac/import/${id}`)).json<{ job: DigisacJob }>().job };
}
async function apply(id: string) {
  expect((await req("POST", `/digisac/import/${id}/apply`)).statusCode).toBe(200);
  await ctx.app.digisac.settle(id);
  return (await req("GET", `/digisac/import/${id}`)).json<{ job: DigisacJob }>().job;
}

describe("regras", () => {
  it("só aceita endereço de conta Digisac em https", () => {
    expect(normalizeDigisacUrl("quadrataseguros.digisac.chat")).toBe("https://quadrataseguros.digisac.chat");
    expect(normalizeDigisacUrl("https://quadrataseguros.digisac.chat/api/v1")).toBe("https://quadrataseguros.digisac.chat");
    expect(normalizeDigisacUrl("http://quadrataseguros.digisac.chat")).toBeNull();
    expect(normalizeDigisacUrl("https://evil.com/?x=digisac.chat")).toBeNull();
    expect(normalizeDigisacUrl("https://digisac.chat.evil.com")).toBeNull();
    expect(normalizeDigisacUrl("https://localhost:5432")).toBeNull();
  });

  it("padroniza telefone e descarta grupos", () => {
    expect(phoneFromDigisac("5511999990001")).toBe("5511999990001");
    expect(phoneFromDigisac("11 99999-0001")).toBe("5511999990001");
    expect(phoneFromDigisac("120363025@g.us")).toBeNull();
    expect(phoneFromDigisac("123")).toBeNull();
  });

  it("gera atalho de resposta rápida", () => {
    expect(shortcutFrom("Dados Pix")).toBe("dados-pix");
    expect(shortcutFrom("Cobrança - Boleto")).toBe("cobranca-boleto");
    expect(shortcutFrom("SUHAI - Opções resumidas")).toBe("suhai-opcoes-resumidas");
  });
});

describe("histórico: leitura", () => {
  it("lê texto, nota e arquivo; ignora registro de chamado e apagadas", () => {
    expect(readMessage(MESSAGES[0])).toMatchObject({ id: "m6", fromMe: false, isNote: false, text: "Obrigado!" });
    expect(readMessage(MESSAGES[1])).toMatchObject({ isNote: true, fromMe: true });
    expect(readMessage(MESSAGES[2])!.text).toBe("[📄 Documento — não importado]\nSegue a cotação");
    expect(readMessage({ id: "x", contactId: "c1", type: "audio", timestamp: daysAgo(1) })!.text).toBe("[🎤 Áudio — não importado]");
    expect(readMessage(MESSAGES[3])).toBeNull();
    expect(readMessage({ ...MESSAGES[0], deletedAt: daysAgo(0) })).toBeNull();
    expect(readMessage({ id: "y", contactId: "c1", type: "chat", text: "", timestamp: daysAgo(1) })).toBeNull();
    expect(readMessage({ ...MESSAGES[0], timestamp: 1765000000 })!.at.toISOString()).toBe("2025-12-06T05:46:40.000Z");
  });

  it("tira a assinatura do Digisac da primeira linha", () => {
    expect(stripSignature("*Pamela Leite*:\nBom dia!", "Pamela Leite")).toBe("Bom dia!");
    expect(stripSignature("*_Pamela Leite_*\nBom dia!", "Pamela Leite")).toBe("Bom dia!");
    expect(stripSignature("Pamela Leite:\nBom dia!", "Pamela Leite")).toBe("Bom dia!");
    expect(stripSignature("Bom dia!\nPamela Leite", "Pamela Leite")).toBe("Bom dia!\nPamela Leite");
    expect(stripSignature("*Pamela Leite*:\n", "Pamela Leite")).toBe("*Pamela Leite*:\n");
    expect(stripSignature("*A.B (x)*:\nOi", "A.B (x)")).toBe("Oi");
  });

  it("para de ler só quando a página está em ordem decrescente e já passou do período", () => {
    const since = periodStart(6)!;
    expect(pastPeriod([{ timestamp: daysAgo(400) }, { timestamp: daysAgo(401) }], since)).toBe(true);
    expect(pastPeriod([{ timestamp: daysAgo(401) }, { timestamp: daysAgo(400) }], since)).toBe(false); // ordem crescente: segue
    expect(pastPeriod([{ timestamp: daysAgo(1) }, { timestamp: daysAgo(400) }], since)).toBe(false);
    expect(pastPeriod([{ timestamp: daysAgo(400) }], null)).toBe(false);
  });
});

describe("histórico: importação", () => {
  let connectionId: string;
  beforeEach(async () => {
    connectionId = (await ctx.prisma.connection.create({ data: { name: "Digital", status: "CONNECTED" } })).id;
    await createUser(ctx.prisma, { email: "pamela@quadrataseguros.com", name: "Pamela Leite" });
  });

  it("grava as conversas arquivadas, com autor, sem chamado e sem duplicar", async () => {
    const { id, job } = await run(fakeDigisac(), { connectionId, months: 6 });
    expect(job.status).toBe("ready");
    const m = job.preview!.messages!;
    expect(m).toMatchObject({ new: 6, existing: 0, notes: 1, media: 1, withoutContact: 1, conversations: 2, truncated: false });
    expect(m.authorsMatched).toEqual(["Pamela Leite"]);
    expect(m.authorsUnmatched).toEqual(["Antiga Atendente"]);
    expect(m.samples[0]).toMatchObject({ contact: "Carlos Silva", direction: "IN", text: "Obrigado!" });
    expect(await ctx.prisma.message.count()).toBe(0); // prévia não grava

    const done = await apply(id);
    expect(done.result).toMatchObject({ messagesCreated: 6, conversationsCreated: 2 });

    const carlos = await ctx.prisma.contact.findUniqueOrThrow({ where: { waId: "5511999990001" } });
    const conv = await ctx.prisma.conversation.findUniqueOrThrow({
      where: { connectionId_contactId: { connectionId, contactId: carlos.id } },
      include: { messages: { orderBy: { createdAt: "asc" }, include: { author: true } } },
    });
    expect(conv).toMatchObject({ status: "ARCHIVED", unreadCount: 0, chatJid: "5511999990001@s.whatsapp.net", lastMessagePreview: "Obrigado!" });
    expect(conv.lastIncomingAt?.toISOString()).toBe(MESSAGES[0]!.timestamp);
    expect(conv.messages.map((x) => [x.direction, x.isNote, x.author?.name ?? x.importedAuthor, x.ticketId])).toEqual([
      ["OUT", false, "Pamela Leite", null],
      ["OUT", true, "Pamela Leite", null],
      ["IN", false, null, null],
    ]);
    expect(conv.messages.every((x) => x.importedFrom === "digisac")).toBe(true);
    expect(await ctx.prisma.ticket.count()).toBe(0); // fora das estatísticas
    const bot = await ctx.prisma.message.findUniqueOrThrow({ where: { externalId: "digisac:m2b" } });
    expect(bot).toMatchObject({ isBot: true, direction: "OUT" });
    expect((await ctx.prisma.message.findUniqueOrThrow({ where: { externalId: "digisac:m0" } })).importedAuthor).toBe("Antiga Atendente");

    // Na tela: histórico importado não aceita reação nem citação.
    const list = await req("GET", `/conversations/${conv.id}/messages`);
    const msgs = list.json<{ messages: { id: string; imported: boolean; canReact: boolean }[] }>().messages;
    expect(msgs.every((x) => x.imported && !x.canReact)).toBe(true);
    expect((await req("POST", `/messages/${msgs.at(-1)!.id}/react`, { emoji: "👍" })).statusCode).toBe(400);

    // Segunda rodada: nada novo.
    const again = await run(fakeDigisac(), { connectionId, months: 6 });
    expect(again.job.preview!.messages).toMatchObject({ new: 0, existing: 6 });
    await apply(again.id);
    expect(await ctx.prisma.message.count()).toBe(6);
  });

  it("conversa que já existe ganha o histórico sem mudar de status nem de não lidas", async () => {
    const contact = await ctx.prisma.contact.create({ data: { waId: "5511999990002", phone: "5511999990002" } });
    const now = new Date();
    const conv = await ctx.prisma.conversation.create({
      data: { connectionId, contactId: contact.id, chatJid: "5511999990002@s.whatsapp.net", unreadCount: 2, lastMessageAt: now, lastIncomingAt: now, lastMessagePreview: "Atual" },
    });
    const { id } = await run(fakeDigisac(), { connectionId, months: 6 });
    await apply(id);
    const after = await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } });
    expect(after).toMatchObject({ status: "OPEN", unreadCount: 2, lastMessagePreview: "Atual" });
    expect(after.lastIncomingAt?.getTime()).toBe(now.getTime());
    expect(await ctx.prisma.message.count({ where: { conversationId: conv.id } })).toBe(3);
  });

  it("período 'tudo' traz as antigas; filtro recusado pelo Digisac é refeito sem filtro", async () => {
    const all = await run(fakeDigisac(), { connectionId, months: 0 });
    expect(all.job.preview!.messages!.new).toBe(7);
    const fallback = await run(fakeDigisac({ rejectFilter: true }), { connectionId, months: 6 });
    expect(fallback.job.status).toBe("ready");
    expect(fallback.job.preview!.messages!.new).toBe(6);
  });

  it("a tela retoma a importação mais recente", async () => {
    const { id } = await run(fakeDigisac(), { connectionId, months: 6 });
    const current = (await req("GET", "/digisac/import/current")).json<{ job: DigisacJob }>().job;
    expect(current).toMatchObject({ id, status: "ready" });
    expect(current.preview!.messages!.new).toBe(6);
    expect((await req("GET", "/digisac/import/current", undefined, agent)).statusCode).toBe(403);
  });

  it("pede o período e a ordem também no formato where[...] / order[...]", async () => {
    const fake = fakeDigisac();
    await run(fake, { connectionId, months: 6 });
    const url = new URL(fake.calls.find((c) => c.includes("/messages"))!);
    expect(url.searchParams.get("where[timestamp][$gte]")).toBeTruthy();
    expect(url.searchParams.get("order[0][0]")).toBe("timestamp");
    expect(url.searchParams.get("order[0][1]")).toBe("DESC");
  });

  it("parar na leitura não grava nada e libera uma nova importação", async () => {
    const fake = fakeDigisac();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    ctx.app.digisac.fetchImpl = async (url, init) => {
      if (url.includes("/messages")) await gate;
      return fake.fetchImpl(url, init);
    };
    const res = await req("POST", "/digisac/import", { baseUrl: "quadrataseguros.digisac.chat", token: TOKEN, messages: { connectionId, months: 6 } });
    const id = res.json<{ job: DigisacJob }>().job.id;
    await new Promise((r) => setTimeout(r, 50));
    const stopped = (await req("POST", `/digisac/import/${id}/stop`)).json<{ job: DigisacJob }>().job;
    expect(stopped).toMatchObject({ status: "error", error: "Importação parada. Nada foi gravado." });
    release();
    await new Promise((r) => setTimeout(r, 100));
    expect((await req("GET", `/digisac/import/${id}`)).json<{ job: DigisacJob }>().job.status).toBe("error");
    expect(await ctx.prisma.message.count()).toBe(0);
    expect(await ctx.prisma.contact.count()).toBe(0);
    const again = await run(fakeDigisac(), { connectionId, months: 6 }); // não fica "em andamento"
    expect(again.job.status).toBe("ready");
  });

  it("parar na prévia descarta a prévia", async () => {
    const { id } = await run(fakeDigisac(), { connectionId, months: 6 });
    await req("POST", `/digisac/import/${id}/stop`);
    expect((await req("POST", `/digisac/import/${id}/apply`)).statusCode).toBe(400);
    expect(await ctx.prisma.message.count()).toBe(0);
    expect((await req("POST", `/digisac/import/${id}/stop`, undefined, agent)).statusCode).toBe(403);
  });

  it("sem histórico pedido, não lê mensagens", async () => {
    const fake = fakeDigisac();
    const { job } = await run(fake);
    expect(job.preview!.messages).toBeNull();
    expect(fake.calls.some((c) => c.includes("/messages"))).toBe(false);
  });
});

describe("importação", () => {
  it("prévia não grava nada; depois importa contatos, tags e respostas sem sobrescrever o que a equipe editou", async () => {
    await ctx.prisma.contact.create({ data: { waId: "5511988887777", phone: "5511988887777", name: "Nome da equipe" } });
    await ctx.prisma.quickReply.create({ data: { shortcut: "bomdia", text: "Bom dia, {nome}! Aqui é {atendente} da Quadrata Seguros. Em que posso ajudar?" } });

    const { id, job } = await run();
    expect(job.status).toBe("ready");
    expect(job.preview!.contacts).toEqual({ remote: 5, new: 2, update: 1, unchanged: 0, duplicates: 1, invalid: 1 });
    expect(job.preview!.tags.new.sort()).toEqual(["Lead - Auto", "Renovação"]);
    expect(job.preview!.quickReplies).toEqual({ remote: 2, new: [{ shortcut: "dados-pix", title: "Dados Pix" }], skipped: 1 });
    expect(await ctx.prisma.contact.count()).toBe(1); // nada gravado ainda

    const done = await apply(id);
    expect(done.status).toBe("done");
    expect(done.result).toMatchObject({ contactsCreated: 2, contactsUpdated: 1, tagsCreated: 2, quickRepliesCreated: 1 });

    const carlos = await ctx.prisma.contact.findUniqueOrThrow({ where: { waId: "5511999990001" }, include: { tags: { include: { tag: true } } } });
    expect(carlos).toMatchObject({ name: "Carlos Silva", pushName: "Carlos WhatsApp" });
    expect(carlos.tags.map((t) => t.tag.name)).toEqual(["Lead - Auto"]);
    const bia = await ctx.prisma.contact.findUniqueOrThrow({ where: { waId: "5511999990002" }, include: { tags: { include: { tag: true } } } });
    expect(bia.tags.map((t) => t.tag.name).sort()).toEqual(["Lead - Auto", "Renovação"]);
    const existing = await ctx.prisma.contact.findUniqueOrThrow({ where: { waId: "5511988887777" }, include: { tags: { include: { tag: true } } } });
    expect(existing).toMatchObject({ name: "Nome da equipe", email: "ja@existe.com" }); // nome da equipe mantido; e-mail vazio preenchido
    expect(existing.tags.map((t) => t.tag.name)).toEqual(["Renovação"]);
    expect((await ctx.prisma.tag.findFirstOrThrow({ where: { name: "Lead - Auto" } })).color).toBe("#ff0000");
    expect(await ctx.prisma.quickReply.findUnique({ where: { shortcut: "dados-pix" } })).not.toBeNull();
  });

  it("rodar de novo não duplica nada", async () => {
    const first = await run();
    await apply(first.id);
    const counts = async () => [await ctx.prisma.contact.count(), await ctx.prisma.tag.count(), await ctx.prisma.contactTag.count(), await ctx.prisma.quickReply.count()];
    const before = await counts();
    const second = await run();
    expect(second.job.preview!.contacts).toMatchObject({ new: 0, update: 0, unchanged: 3 });
    await apply(second.id);
    expect(await counts()).toEqual(before);
  });

  it("token recusado vira mensagem clara, sem o token na resposta", async () => {
    const { job } = await run(fakeDigisac({ status: 401 }));
    expect(job.status).toBe("error");
    expect(job.error).toContain("token");
    expect(JSON.stringify(job)).not.toContain(TOKEN);
  });

  it("endereço que não é do Digisac é recusado antes de qualquer chamada", async () => {
    const fake = fakeDigisac();
    ctx.app.digisac.fetchImpl = fake.fetchImpl;
    const res = await req("POST", "/digisac/import", { baseUrl: "https://example.com", token: TOKEN });
    expect(res.statusCode).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });

  it("só administradores", async () => {
    expect((await req("POST", "/digisac/import", { baseUrl: "x.digisac.chat", token: TOKEN }, agent)).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "POST", url: "/api/digisac/import", payload: {} })).statusCode).toBe(401);
  });
});
