import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fakeFactory, type FakeProvider } from "./fake-provider.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

const { fakes, factory } = fakeFactory();
let ctx: Ctx;
let admin: string;
let agent: string;
let connectionId: string;
let phone: FakeProvider;
let seq = 0;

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
  await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  admin = await login(ctx.app, "admin@quadrata.com");
  agent = await login(ctx.app, "ana@quadrata.com");
  const c = await ctx.prisma.connection.create({ data: { name: "Quadrata" } });
  connectionId = c.id;
  await ctx.app.whatsapp.connect(c.id);
  phone = fakes.get(c.id)!;
  await phone.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });
});

async function createKey(cookie = admin) {
  const res = await ctx.app.inject({ method: "POST", url: "/api/integrations/keys", headers: { cookie }, payload: { name: "APP QUADRATA" } });
  return res;
}

const send = (key: string, body: object = {}) =>
  ctx.app.inject({
    method: "POST",
    url: "/api/integrations/messages",
    headers: { authorization: `Bearer ${key}` },
    payload: {
      phone: "(11) 98888-7777",
      name: "Maria Lima",
      text: "Olá, Maria! Sua apólice já está no app.",
      idempotencyKey: `cm-teste-${++seq}`,
      source: "Caixa Mágica",
      ...body,
    },
  });

describe("chaves de integração", () => {
  it("só o administrador cria; a chave aparece uma vez e só o hash fica no banco", async () => {
    expect((await createKey(agent)).statusCode).toBe(403);
    const res = await createKey();
    expect(res.statusCode).toBe(201);
    const { key, prefix } = res.json();
    expect(key).toMatch(/^wqk_[0-9a-f]{10}_/);
    const row = await ctx.prisma.integrationKey.findUniqueOrThrow({ where: { prefix } });
    expect(row.keyHash).not.toContain(key);
    const list = await ctx.app.inject({ method: "GET", url: "/api/integrations/keys", headers: { cookie: admin } });
    expect(JSON.stringify(list.json())).not.toContain(key);
    expect(list.json().keys[0]).toMatchObject({ name: "APP QUADRATA", prefix, revokedAt: null });
  });

  it("recusa sem chave, com chave errada, com cookie de atendente e com chave revogada", async () => {
    const { key, id } = (await createKey()).json();
    expect((await send("")).statusCode).toBe(401);
    expect((await send(key.slice(0, -2) + "xx")).statusCode).toBe(401);
    const comCookie = await ctx.app.inject({
      method: "POST",
      url: "/api/integrations/messages",
      headers: { cookie: agent },
      payload: { phone: "11988887777", text: "oi", idempotencyKey: "cm-cookie-1" },
    });
    expect(comCookie.statusCode).toBe(401);
    await ctx.app.inject({ method: "DELETE", url: `/api/integrations/keys/${id}`, headers: { cookie: admin } });
    expect((await send(key)).statusCode).toBe(401);
    expect(phone.sent).toHaveLength(0);
  });
});

describe("envio pela integração", () => {
  it("envia sem assinatura, cria contato com etiqueta e deixa nota; conversa nova fica arquivada e sem dono", async () => {
    const { key } = (await createKey()).json();
    const res = await send(key);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "SENT", duplicate: false });
    expect(phone.sent).toHaveLength(1);
    expect(phone.sent[0]).toMatchObject({
      chatJid: "5511988887777@s.whatsapp.net",
      content: { type: "text", text: "Olá, Maria! Sua apólice já está no app." },
    });

    const conv = await ctx.prisma.conversation.findUniqueOrThrow({
      where: { id: res.json().conversationId },
      include: { contact: { include: { tags: { include: { tag: true } } } }, messages: { orderBy: { createdAt: "asc" } } },
    });
    expect(conv).toMatchObject({ status: "ARCHIVED", assignedToId: null });
    expect(conv.contact).toMatchObject({ phone: "5511988887777", name: "Maria Lima" });
    expect(conv.contact.tags.map((t) => t.tag.name)).toEqual(["Caixa Mágica"]);
    expect(conv.messages.map((m) => [m.isNote, m.isBot, m.status])).toEqual([
      [true, false, "SENT"],
      [false, true, "SENT"],
    ]);
    expect(await ctx.prisma.ticket.count()).toBe(0);

    // O cliente responde: a conversa volta para a caixa da equipe e abre chamado.
    await ctx.app.inbox.recordIncoming(connectionId, {
      externalId: "IN-1",
      chatJid: "5511988887777@s.whatsapp.net",
      phone: "5511988887777",
      pushName: "Maria",
      fromMe: false,
      timestamp: new Date(),
      type: "text",
      text: "Obrigada!",
    });
    const depois = await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } });
    expect(depois.status).toBe("OPEN");
    expect(await ctx.prisma.ticket.count()).toBe(1);
  });

  it("mesmo pedido não envia duas vezes", async () => {
    const { key } = (await createKey()).json();
    const a = await send(key, { idempotencyKey: "cm-import-123" });
    const b = await send(key, { idempotencyKey: "cm-import-123" });
    expect(a.json().status).toBe("SENT");
    expect(b.json()).toMatchObject({ status: "SENT", duplicate: true, messageId: a.json().messageId });
    expect(phone.sent).toHaveLength(1);
  });

  it("conversa em atendimento continua aberta e com o mesmo dono", async () => {
    const { key } = (await createKey()).json();
    const first = await send(key);
    const id = first.json().conversationId;
    const ana = await ctx.prisma.user.findUniqueOrThrow({ where: { email: "ana@quadrata.com" } });
    await ctx.prisma.conversation.update({ where: { id }, data: { status: "OPEN", assignedToId: ana.id } });
    await send(key);
    expect(await ctx.prisma.conversation.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "OPEN", assignedToId: ana.id });
  });

  it("limite por minuto barra disparo em massa", async () => {
    const { key } = (await createKey()).json();
    for (let i = 0; i < 10; i++) expect((await send(key)).statusCode).toBe(200);
    const bloqueado = await send(key);
    expect(bloqueado.statusCode).toBe(429);
    expect(phone.sent).toHaveLength(10);
  });

  it("falha no WhatsApp volta como FAILED; sem número conectado responde 503 sem gastar o pedido", async () => {
    const { key } = (await createKey()).json();
    phone.failNextSend = "sem rede";
    expect((await send(key)).json().status).toBe("FAILED");

    await phone.emit({ status: "DISCONNECTED" });
    const fora = await send(key, { idempotencyKey: "cm-fora-1" });
    expect(fora.statusCode).toBe(503);
    await phone.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });
    expect((await send(key, { idempotencyKey: "cm-fora-1" })).json()).toMatchObject({ status: "SENT", duplicate: false });
  });

  it("escolhe o número de origem pelo campo from", async () => {
    const { key } = (await createKey()).json();
    expect((await send(key, { from: "5511947820888" })).statusCode).toBe(400);
    expect((await send(key, { from: "5511938035700" })).json().status).toBe("SENT");
    expect((await send(key, { phone: "123" })).statusCode).toBe(400);
  });
});
