import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { normalizePhone, phoneProblem, phoneVariants } from "@wq/shared";
import { fakeFactory, type FakeProvider } from "./fake-provider.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

const { fakes, factory } = fakeFactory();
let ctx: Ctx;
let ana: { id: string; cookie: string };
let bruno: { id: string; cookie: string };
let connectionId: string;
let phone: FakeProvider;
void bruno;

beforeAll(async () => {
  ctx = await setupApp({ providerFactory: factory });
  ctx.app.inbox.echoDelayMs = 30;
  await ctx.app.whatsapp.boot();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  fakes.clear();
  await resetDb(ctx.prisma);
  const a = await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  const b = await createUser(ctx.prisma, { email: "bruno@quadrata.com", name: "Bruno" });
  ana = { id: a.id, cookie: await login(ctx.app, "ana@quadrata.com") };
  bruno = { id: b.id, cookie: await login(ctx.app, "bruno@quadrata.com") };
  const c = await ctx.prisma.connection.create({ data: { name: "Quadrata Digital" } });
  connectionId = c.id;
  await ctx.app.whatsapp.connect(c.id);
  phone = fakes.get(c.id)!;
  await phone.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });
});

const req = (method: "GET" | "POST", url: string, payload?: object, cookie = ana.cookie) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });

let seq = 0;
const receiveFrom = (phoneNumber: string, text: string) =>
  ctx.app.inbox.recordIncoming(connectionId, {
    externalId: `IN-${++seq}`,
    chatJid: `${phoneNumber}@s.whatsapp.net`,
    phone: phoneNumber,
    pushName: "Cliente",
    fromMe: false,
    timestamp: new Date(),
    type: "text",
    text,
  });

const search = async (q: string) => {
  const res = await req("GET", `/contacts/search?q=${encodeURIComponent(q)}`);
  expect(res.statusCode).toBe(200);
  return res.json() as { results: { id: string; displayName: string; status: string | null; conversationId: string | null }[]; total: number; newPhone: string | null };
};
const names = async (q: string) => (await search(q)).results.map((r) => r.displayName);

async function seed() {
  const mk = (phone: string, data: { name?: string; pushName?: string; email?: string } = {}) =>
    ctx.prisma.contact.create({ data: { waId: phone, phone, ...data } });
  const maria = await mk("5511987654321", { name: "Maria da Silva", pushName: "Mari" });
  const joao = await mk("5521998765432", { name: "João Conceição", email: "joao@exemplo.com" });
  const fabricio = await mk("5511984315118", { name: "Fabricio Molina" });
  const fabricia = await mk("5531947820000", { pushName: "FABRICIA" });
  const tag = await ctx.prisma.tag.create({ data: { name: "Auto Renovação" } });
  await ctx.prisma.contactTag.create({ data: { contactId: fabricia.id, tagId: tag.id } });
  return { maria, joao, fabricio, fabricia };
}

describe("telefone", () => {
  it("valida DDD e quantidade de dígitos", () => {
    expect(normalizePhone("(11) 98765-4321")).toBe("5511987654321");
    expect(normalizePhone("+55 11 98765 4321")).toBe("5511987654321");
    expect(normalizePhone("1187654321")).toBe("551187654321");
    expect(phoneProblem("(20) 98765-4321")).toBe("DDD 20 não existe");
    expect(phoneProblem("11 8765-432")).not.toBeNull();
    expect(phoneProblem("11 88765-4321")).toBe("Celular com 9 dígitos deve começar com 9");
    expect(normalizePhone("+1 415 555 0100")).toBe("14155550100");
  });

  it("considera o 9º dígito", () => {
    expect(phoneVariants("5511987654321")).toEqual(["5511987654321", "551187654321"]);
    expect(phoneVariants("551187654321")).toEqual(["551187654321", "5511987654321"]);
    expect(phoneVariants("551133334444")).toEqual(["551133334444"]);
  });
});

describe("busca instantânea", () => {
  it("acha pelo número em qualquer formato, parte do número e sem o 9º dígito", async () => {
    await seed();
    for (const q of ["(11) 98765-4321", "11987654321", "+55 11 98765 4321", "98765", "4321", "1187654321"]) {
      expect(await names(q), q).toContain("Maria da Silva");
    }
    expect(await names("4782")).toEqual(["FABRICIA"]);
    // Menos de 3 dígitos ainda não busca.
    expect((await search("43")).results).toEqual([]);
  });

  it("ignora acentos e maiúsculas, aceita palavras em qualquer ordem e parte da palavra", async () => {
    await seed();
    expect(await names("joao")).toEqual(["João Conceição"]);
    expect(await names("conceicao")).toEqual(["João Conceição"]);
    expect(await names("silva maria")).toEqual(["Maria da Silva"]);
    expect(await names("mari")).toEqual(["Maria da Silva"]); // nome do WhatsApp
    expect(await names("fabr")).toEqual(expect.arrayContaining(["Fabricio Molina", "FABRICIA"]));
    expect(await names("exemplo.com")).toEqual(["João Conceição"]); // e-mail
    expect(await names("renovacao")).toEqual(["FABRICIA"]); // tag
    expect(await names("100%")).toEqual([]);
    expect((await search("a")).results).toEqual([]); // 1 letra ainda não busca
  });

  it("coloca primeiro o que bate exatamente, depois o que começa com o texto", async () => {
    await seed();
    await ctx.prisma.contact.create({ data: { waId: "5511900000001", phone: "5511900000001", name: "Ana Fabricia" } });
    await ctx.prisma.contact.create({ data: { waId: "5511900000002", phone: "5511900000002", name: "Fabricia" } });
    const r = await names("fabricia");
    expect(r.slice(0, 2).sort()).toEqual(["FABRICIA", "Fabricia"]);
    expect(r.indexOf("Ana Fabricia")).toBe(r.length - 1);
  });

  it("mostra a situação do atendimento e oferece iniciar conversa com número novo", async () => {
    const { maria } = await seed();
    await receiveFrom("5511987654321", "Oi, quero cotar");
    let r = await search("98765-4321");
    expect(r.results[0]).toMatchObject({ id: maria.id, status: "queue" });
    expect(r.results[0]!.conversationId).toBeTruthy();
    expect(r.newPhone).toBeNull();

    r = await search("(11) 91234-0000");
    expect(r.results).toEqual([]);
    expect(r.newPhone).toBe("5511912340000");
    // Número inválido não oferece.
    expect((await search("(20) 91234-0000")).newPhone).toBeNull();
  });

  it("'Ver todos' usa a mesma busca na lista de contatos", async () => {
    await seed();
    const res = await req("GET", "/contacts?q=silva%20maria");
    expect(res.json().total).toBe(1);
  });

  it("exige login", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/contacts/search?q=maria" });
    expect(res.statusCode).toBe(401);
  });
});

describe("iniciar conversa pelo número", () => {
  it("cria contato e conversa, sem abrir chamado antes da primeira mensagem", async () => {
    const res = await req("POST", "/contacts/start", { phone: "(11) 91234-0000", name: "Cliente Novo" });
    expect(res.statusCode).toBe(201);
    const { conversationId, contactId, existed } = res.json();
    expect(existed).toBe(false);
    const contact = await ctx.prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    expect(contact).toMatchObject({ phone: "5511912340000", name: "Cliente Novo" });
    expect(await ctx.prisma.ticket.count({ where: { conversationId } })).toBe(0);

    const sent = await req("POST", `/conversations/${conversationId}/messages`, { text: "Olá!" });
    expect(sent.statusCode).toBeLessThan(300);
    expect(await ctx.prisma.ticket.count({ where: { conversationId } })).toBe(1);
  });

  it("não duplica: número já cadastrado (com ou sem o 9º dígito) abre a conversa existente", async () => {
    const { maria } = await seed();
    const first = await req("POST", "/contacts/start", { phone: "11 8765-4321" });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ contactId: maria.id, existed: true });
    const again = await req("POST", "/contacts/start", { phone: "+55 (11) 98765-4321" });
    expect(again.json().conversationId).toBe(first.json().conversationId);
    expect(await ctx.prisma.contact.count({ where: { phone: { contains: "87654321" } } })).toBe(1);
    // O cadastro comum também barra o duplicado sem o 9.
    expect((await req("POST", "/contacts", { phone: "1187654321" })).statusCode).toBe(409);
  });

  it("recusa número inválido com mensagem clara e não salva", async () => {
    const res = await req("POST", "/contacts/start", { phone: "(20) 91234-0000" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("DDD 20 não existe");
    expect(await ctx.prisma.contact.count()).toBe(0);
  });

  it("aplica tags e departamento", async () => {
    const tag = await ctx.prisma.tag.create({ data: { name: "Saúde" } });
    const dep = await ctx.prisma.department.findFirstOrThrow({ where: { isDefault: false } });
    const res = await req("POST", "/contacts/start", { phone: "11912340000", tagIds: [tag.id], departmentId: dep.id });
    const conv = await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: res.json().conversationId } });
    expect(conv.departmentId).toBe(dep.id);
    expect(await ctx.prisma.contactTag.count({ where: { tagId: tag.id } })).toBe(1);
  });

  it("com mais de um número da empresa, pede para escolher", async () => {
    const other = await ctx.prisma.connection.create({ data: { name: "Quadrata Sinistros" } });
    const res = await req("POST", "/contacts/start", { phone: "11912340000" });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("CHOOSE_CONNECTION");
    const ok = await req("POST", "/contacts/start", { phone: "11912340000", connectionId: other.id });
    expect(ok.statusCode).toBe(200); // o contato já foi criado na primeira tentativa
    const conv = await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: ok.json().conversationId } });
    expect(conv.connectionId).toBe(other.id);
  });
});

describe("abrir conversa clicando no contato", () => {
  it("abre a conversa mais recente, mesmo com chamado de outro atendente", async () => {
    const { maria } = await seed();
    await receiveFrom("5511987654321", "Oi");
    const conv = await ctx.prisma.conversation.findFirstOrThrow({ where: { contactId: maria.id } });
    await ctx.prisma.conversation.update({ where: { id: conv.id }, data: { assignedToId: bruno.id } });
    const res = await req("POST", `/contacts/${maria.id}/open`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().conversationId).toBe(conv.id);
    // Abrir não muda o dono.
    expect((await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } })).assignedToId).toBe(bruno.id);
  });

  it("contato sem conversa ganha uma conversa vazia no único número", async () => {
    const { joao } = await seed();
    const res = await req("POST", `/contacts/${joao.id}/open`, {});
    expect(res.statusCode).toBe(200);
    const conv = await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: res.json().conversationId } });
    expect(conv).toMatchObject({ contactId: joao.id, connectionId, status: "OPEN", assignedToId: ana.id });
  });

  it("enviar mensagem numa conversa encerrada reabre a conversa e abre novo chamado", async () => {
    const { maria } = await seed();
    await receiveFrom("5511987654321", "Oi");
    const conv = await ctx.prisma.conversation.findFirstOrThrow({ where: { contactId: maria.id } });
    expect((await req("POST", `/conversations/${conv.id}/archive`, {})).statusCode).toBeLessThan(300);
    const sent = await req("POST", `/conversations/${conv.id}/messages`, { text: "Voltando ao seu pedido" });
    expect(sent.statusCode).toBeLessThan(300);
    const after = await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } });
    expect(after.status).toBe("OPEN");
    expect(await ctx.prisma.ticket.count({ where: { conversationId: conv.id, closedAt: null } })).toBe(1);
  });
});
