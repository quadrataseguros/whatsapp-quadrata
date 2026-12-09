import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { normalizePhone, parseMoney } from "@wq/shared";
import { fakeFactory, type FakeProvider } from "./fake-provider.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

const { fakes, factory } = fakeFactory();
let ctx: Ctx;
let admin: string;
let ana: { id: string; cookie: string };
let connectionId: string;
let phone: FakeProvider;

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
  await createUser(ctx.prisma, { email: "admin@quadrata.com", name: "Admin", role: "ADMIN" });
  const a = await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  admin = await login(ctx.app, "admin@quadrata.com");
  ana = { id: a.id, cookie: await login(ctx.app, "ana@quadrata.com") };
  const c = await ctx.prisma.connection.create({ data: { name: "Quadrata Digital" } });
  connectionId = c.id;
  await ctx.app.whatsapp.connect(c.id);
  phone = fakes.get(c.id)!;
  await phone.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });
});

const req = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, cookie = ana.cookie) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });

async function createContact(body: object = { phone: "(11) 98888-7777", name: "Maria Lima" }) {
  const res = await req("POST", "/contacts", body);
  expect(res.statusCode).toBe(201);
  return res.json().contact as { id: string; phone: string; optIn: boolean };
}

describe("cadastro de contatos", () => {
  it("normaliza telefone brasileiro e não aceita duplicado", async () => {
    const c = await createContact();
    expect(c.phone).toBe("5511988887777");
    const dup = await req("POST", "/contacts", { phone: "+55 11 98888-7777" });
    expect(dup.statusCode).toBe(409);
    expect((await req("POST", "/contacts", { phone: "123" })).statusCode).toBe(400);
  });

  it("edita e-mail e observações, busca por nome e telefone", async () => {
    const c = await createContact();
    const res = await req("PATCH", `/contacts/${c.id}`, { email: "Maria@Email.com", notes: "Renovação em março" });
    expect(res.json().contact).toMatchObject({ email: "maria@email.com", notes: "Renovação em março" });
    expect((await req("GET", "/contacts?q=maria")).json().total).toBe(1);
    expect((await req("GET", "/contacts?q=8888")).json().total).toBe(1);
    expect((await req("GET", "/contacts?q=joão")).json().total).toBe(0);
    expect((await req("PATCH", `/contacts/${c.id}`, { email: "não-é-email" })).statusCode).toBe(400);
  });

  it("helpers de telefone e dinheiro", () => {
    expect(normalizePhone("11 3333-4444")).toBe("551133334444");
    expect(normalizePhone("+1 415 555 0100")).toBe("14155550100");
    expect(parseMoney("1.234,56")).toBe(123456);
    expect(parseMoney("1234.5")).toBe(123450);
    expect(parseMoney("")).toBeNull();
  });
});

describe("tags", () => {
  it("qualquer atendente cria e aplica; só admin edita e exclui", async () => {
    const vip = (await req("POST", "/tags", { name: "VIP", color: "#d97706" })).json().tag;
    const auto = (await req("POST", "/tags", { name: "Auto" })).json().tag;
    expect((await req("POST", "/tags", { name: "vip" })).statusCode).toBe(409);

    const c = await createContact();
    const tagged = await req("PUT", `/contacts/${c.id}/tags`, { tagIds: [vip.id, auto.id] });
    expect(tagged.json().contact.tags.map((t: { name: string }) => t.name)).toEqual(["Auto", "VIP"]);
    expect((await req("GET", `/contacts?tag=${vip.id}`)).json().total).toBe(1);

    expect((await req("PUT", `/tags/${vip.id}`, { name: "Cliente VIP" })).statusCode).toBe(403);
    expect((await req("DELETE", `/tags/${vip.id}`)).statusCode).toBe(403);
    expect((await req("DELETE", `/tags/${vip.id}`, undefined, admin)).statusCode).toBe(200);
    expect((await req("GET", `/contacts/${c.id}`)).json().contact.tags).toHaveLength(1);
  });
});

describe("opt-in", () => {
  it("não deixa iniciar conversa com quem nunca escreveu sem opt-in", async () => {
    const c = await createContact();
    const blocked = await req("POST", `/contacts/${c.id}/conversations`, { connectionId });
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error).toMatch(/opt-in/);

    const opt = await req("POST", `/contacts/${c.id}/opt-in`, { source: "Pediu contato pelo site" });
    expect(opt.json().contact).toMatchObject({ optIn: true, optInSource: "Pediu contato pelo site" });
    expect(opt.json().contact.optInAt).toBeTruthy();

    const started = await req("POST", `/contacts/${c.id}/conversations`, { connectionId });
    expect(started.statusCode).toBe(201);
    const conversationId = started.json().conversationId;
    const sent = await req("POST", `/conversations/${conversationId}/messages`, { text: "Olá Maria" });
    expect(sent.statusCode).toBe(201);
    expect(phone.sent[0]!.chatJid).toBe("5511988887777@s.whatsapp.net");

    // A conversa fica atribuída a quem iniciou.
    const conv = await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(conv.assignedToId).toBe(ana.id);
  });

  it("retirar o opt-in bloqueia o primeiro envio de conversa já criada", async () => {
    const c = await createContact();
    await req("POST", `/contacts/${c.id}/opt-in`, { source: "Ligação" });
    const { conversationId } = (await req("POST", `/contacts/${c.id}/conversations`, { connectionId })).json();
    await req("DELETE", `/contacts/${c.id}/opt-in`);
    const res = await req("POST", `/conversations/${conversationId}/messages`, { text: "Olá" });
    expect(res.statusCode).toBe(400);
    expect(phone.sent).toHaveLength(0);
    const events = await ctx.prisma.event.findMany({ where: { entity: "contact", entityId: c.id } });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["OPT_IN", "OPT_OUT"]));
  });

  it("quem já escreveu pode receber resposta mesmo sem opt-in", async () => {
    await ctx.app.inbox.recordIncoming(connectionId, {
      externalId: "IN-1",
      chatJid: "5511977776666@s.whatsapp.net",
      phone: "5511977776666",
      pushName: "João",
      fromMe: false,
      timestamp: new Date(),
      type: "text",
      text: "Oi",
    });
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    expect((await req("POST", `/conversations/${conv.id}/messages`, { text: "Oi João" })).statusCode).toBe(201);
  });

  it("opt-in exige a origem do consentimento", async () => {
    const c = await createContact();
    expect((await req("POST", `/contacts/${c.id}/opt-in`, { source: "" })).statusCode).toBe(400);
  });
});

describe("LGPD", () => {
  async function contactWithHistory() {
    await ctx.app.inbox.recordIncoming(connectionId, {
      externalId: "IN-9",
      chatJid: "5511966665555@s.whatsapp.net",
      phone: "5511966665555",
      pushName: "Paula",
      fromMe: false,
      timestamp: new Date(),
      type: "image",
      text: "minha CNH",
      media: { mimeType: "image/jpeg", download: async () => Buffer.from("jpeg") },
    });
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    await req("POST", `/conversations/${conv.id}/messages`, { text: "Recebido" });
    await req("POST", `/conversations/${conv.id}/notes`, { text: "nota interna" });
    return conv;
  }

  it("exporta os dados do contato em JSON, sem notas internas", async () => {
    const conv = await contactWithHistory();
    const res = await req("GET", `/contacts/${conv.contactId}/export`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toContain("attachment");
    const data = res.json();
    expect(data.contato.telefone).toBe("5511966665555");
    expect(data.conversas[0].mensagens).toHaveLength(2);
    expect(JSON.stringify(data)).not.toContain("nota interna");
  });

  it("só admin exclui, e a exclusão apaga conversas, mensagens e arquivos", async () => {
    const conv = await contactWithHistory();
    expect((await req("DELETE", `/contacts/${conv.contactId}`)).statusCode).toBe(403);
    expect((await req("DELETE", `/contacts/${conv.contactId}`, undefined, admin)).statusCode).toBe(200);
    expect(await ctx.prisma.contact.count()).toBe(0);
    expect(await ctx.prisma.conversation.count()).toBe(0);
    expect(await ctx.prisma.message.count()).toBe(0);
    expect(await ctx.prisma.media.count()).toBe(0);
    expect(await ctx.prisma.event.count({ where: { entityId: conv.id } })).toBe(0);
  });
});

describe("notificações", () => {
  it("avisa mensagens de conversas minhas ou sem dono, não de outros", async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    const msg = (n: number, phoneNumber: string) => ({
      externalId: `N-${n}`,
      chatJid: `${phoneNumber}@s.whatsapp.net`,
      phone: phoneNumber,
      pushName: `Cliente ${n}`,
      fromMe: false,
      timestamp: new Date(),
      type: "text" as const,
      text: `mensagem ${n}`,
    });
    await ctx.app.inbox.recordIncoming(connectionId, msg(1, "5511900000001"));
    await ctx.app.inbox.recordIncoming(connectionId, msg(2, "5511900000002"));
    const other = await createUser(ctx.prisma, { email: "bruno@quadrata.com", name: "Bruno" });
    const c2 = await ctx.prisma.conversation.findFirstOrThrow({ where: { contact: { phone: "5511900000002" } } });
    await ctx.prisma.conversation.update({ where: { id: c2.id }, data: { assignedToId: other.id } });

    const res = await req("GET", `/notifications?since=${encodeURIComponent(since)}`);
    const { notifications, serverTime } = res.json();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ contactName: "Cliente 1", preview: "mensagem 1" });
    expect(serverTime).toBeTruthy();
    expect((await req("GET", `/notifications?since=${encodeURIComponent(serverTime)}`)).json().notifications).toHaveLength(0);
  });

  it("sem login não acessa contatos, tags, funil nem avisos", async () => {
    for (const path of ["/contacts", "/tags", "/pipeline", "/notifications", "/numbers"]) {
      expect((await ctx.app.inject({ method: "GET", url: `/api${path}` })).statusCode).toBe(401);
    }
  });
});
