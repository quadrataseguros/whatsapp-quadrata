import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { IncomingMessage } from "../src/modules/whatsapp/provider.js";
import { toChange } from "../src/modules/whatsapp/baileys-provider.js";
import { fakeFactory, type FakeProvider } from "./fake-provider.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

const { fakes, factory } = fakeFactory();
let ctx: Ctx;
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
  const a = await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  ana = { id: a.id, cookie: await login(ctx.app, "ana@quadrata.com") };
  const c = await ctx.prisma.connection.create({ data: { name: "Quadrata Digital" } });
  connectionId = c.id;
  await ctx.app.whatsapp.connect(c.id);
  phone = fakes.get(c.id)!;
  await phone.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });
});

let seq = 0;
function incoming(over: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    externalId: `M-${++seq}`,
    chatJid: "5511999990000@s.whatsapp.net",
    phone: "5511999990000",
    pushName: "Carlos Cliente",
    fromMe: false,
    timestamp: new Date(),
    type: "text",
    text: "Olá, meu carro é placa ABC1D23",
    ...over,
  };
}
const receive = (msg: IncomingMessage) => ctx.app.inbox.recordIncoming(connectionId, msg);
const req = (method: "GET" | "POST", url: string, payload?: object) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie: ana.cookie }, payload });
async function messages(conversationId: string) {
  return (await req("GET", `/conversations/${conversationId}/messages`)).json().messages as Record<string, any>[];
}

describe("mensagem apagada pelo cliente", () => {
  it("continua no chat com o texto original e a marca de apagada", async () => {
    const m = incoming();
    await receive(m);
    await phone.change({ kind: "revoked", externalId: m.externalId, at: new Date() });
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    const [msg] = await messages(conv.id);
    expect(msg).toMatchObject({ text: "Olá, meu carro é placa ABC1D23" });
    expect(msg!.deletedAt).toBeTruthy();
    expect(await ctx.prisma.message.count()).toBe(1);
  });

  it("foto apagada continua abrindo", async () => {
    const m = incoming({
      type: "image",
      text: "CNH",
      media: { mimeType: "image/jpeg", download: async () => Buffer.from("jpeg-bytes") },
    });
    await receive(m);
    await phone.change({ kind: "revoked", externalId: m.externalId, at: new Date() });
    const stored = await ctx.prisma.message.findFirstOrThrow();
    expect(stored.deletedAt).toBeTruthy();
    const file = await req("GET", `/media/${stored.mediaId}`);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.toString()).toBe("jpeg-bytes");
    const download = await req("GET", `/media/${stored.mediaId}?download=1`);
    expect(download.headers["content-disposition"]).toContain("attachment");
  });

  it("converte o aviso de exclusão e de edição do Baileys", () => {
    expect(toChange("X1", { messageStubType: 1 } as never)).toMatchObject({ kind: "revoked", externalId: "X1" });
    expect(
      toChange("X2", { message: { editedMessage: { message: { conversation: "novo texto" } } }, messageTimestamp: 1_800_000_000 } as never),
    ).toMatchObject({ kind: "edited", externalId: "X2", text: "novo texto" });
    expect(toChange("X3", { status: 3 } as never)).toBeNull();
  });
});

describe("mensagem editada pelo cliente", () => {
  it("mostra o texto novo e guarda as versões", async () => {
    const m = incoming({ text: "placa ABC1D23" });
    await receive(m);
    await phone.change({ kind: "edited", externalId: m.externalId, text: "placa ABC1D24", at: new Date() });
    await phone.change({ kind: "edited", externalId: m.externalId, text: "placa ABC1D24", at: new Date() }); // repetido
    await phone.change({ kind: "edited", externalId: m.externalId, text: "placa XYZ9K87", at: new Date() });
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    const [msg] = await messages(conv.id);
    expect(msg).toMatchObject({ text: "placa XYZ9K87" });
    expect(msg!.editedAt).toBeTruthy();
    const info = (await req("GET", `/messages/${msg!.id}/info`)).json().info;
    expect(info.versions.map((v: { text: string }) => v.text)).toEqual(["placa ABC1D23", "placa ABC1D24"]);
  });
});

describe("reações", () => {
  it("registra a reação do cliente e a remoção", async () => {
    const out = incoming();
    await receive(out);
    await phone.change({ kind: "reaction", externalId: out.externalId, emoji: "👍", fromMe: false });
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    expect((await messages(conv.id))[0]!.reactions).toEqual([{ emoji: "👍", by: "contact", userName: null }]);
    await phone.change({ kind: "reaction", externalId: out.externalId, emoji: null, fromMe: false });
    expect((await messages(conv.id))[0]!.reactions).toEqual([]);
  });

  it("atendente reage: vai para o WhatsApp e mostra quem reagiu", async () => {
    const m = incoming();
    await receive(m);
    const msg = await ctx.prisma.message.findFirstOrThrow();
    const res = await req("POST", `/messages/${msg.id}/react`, { emoji: "❤️" });
    expect(res.json().message.reactions).toEqual([{ emoji: "❤️", by: "company", userName: "Ana" }]);
    expect(phone.reactions[0]).toMatchObject({ emoji: "❤️", target: { externalId: m.externalId, fromMe: false } });
    // O eco do próprio WhatsApp não apaga o nome de quem reagiu.
    await phone.change({ kind: "reaction", externalId: m.externalId, emoji: "❤️", fromMe: true });
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    expect((await messages(conv.id))[0]!.reactions[0].userName).toBe("Ana");
  });

  it("não reage a nota interna", async () => {
    await receive(incoming());
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    const note = (await req("POST", `/conversations/${conv.id}/notes`, { text: "nota" })).json().message;
    expect((await req("POST", `/messages/${note.id}/react`, { emoji: "👍" })).statusCode).toBe(400);
  });
});

describe("responder citando", () => {
  it("resposta do atendente vai como citação no WhatsApp", async () => {
    const m = incoming();
    await receive(m);
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    const quoted = await ctx.prisma.message.findFirstOrThrow();
    const res = await req("POST", `/conversations/${conv.id}/messages`, { text: "Recebido!", quotedMessageId: quoted.id });
    expect(res.json().message.quoted).toMatchObject({ id: quoted.id, text: "Olá, meu carro é placa ABC1D23" });
    expect(phone.sent[0]!.quoted).toMatchObject({ externalId: m.externalId, fromMe: false });
  });

  it("resposta citada do cliente aponta para a mensagem original", async () => {
    await receive(incoming());
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    await req("POST", `/conversations/${conv.id}/messages`, { text: "Qual o CEP?" });
    const ours = await ctx.prisma.message.findFirstOrThrow({ where: { direction: "OUT" } });
    await receive(incoming({ text: "06454-000", quotedExternalId: ours.externalId! }));
    const list = await messages(conv.id);
    expect(list.at(-1)!.quoted).toMatchObject({ id: ours.id, authorName: "Ana" });
  });
});

describe("encaminhar", () => {
  it("encaminha para outras conversas sem assinatura e marca como encaminhada", async () => {
    await receive(incoming());
    await receive(incoming({ chatJid: "5511888880000@s.whatsapp.net", phone: "5511888880000", pushName: "Bia", text: "oi" }));
    const [first, second] = await ctx.prisma.conversation.findMany({ orderBy: { createdAt: "asc" } });
    const original = await ctx.prisma.message.findFirstOrThrow({ where: { conversationId: first!.id } });
    const res = await req("POST", `/messages/${original.id}/forward`, { conversationIds: [second!.id] });
    expect(res.json()).toEqual({ sent: 1, failed: 0 });
    expect(phone.sent[0]).toMatchObject({
      chatJid: "5511888880000@s.whatsapp.net",
      content: { type: "text", text: "Olá, meu carro é placa ABC1D23" },
    });
    const fwd = await ctx.prisma.message.findFirstOrThrow({ where: { conversationId: second!.id, direction: "OUT" } });
    expect(fwd.forwarded).toBe(true);
  });

  it("encaminha arquivo com o conteúdo original", async () => {
    await receive(incoming({ type: "document", text: undefined, media: { mimeType: "application/pdf", fileName: "apolice.pdf", download: async () => Buffer.from("%PDF") } }));
    await receive(incoming({ chatJid: "5511888880000@s.whatsapp.net", phone: "5511888880000", text: "oi" }));
    const [first, second] = await ctx.prisma.conversation.findMany({ orderBy: { createdAt: "asc" } });
    const original = await ctx.prisma.message.findFirstOrThrow({ where: { conversationId: first!.id } });
    await req("POST", `/messages/${original.id}/forward`, { conversationIds: [second!.id] });
    expect(phone.sent[0]!.content).toMatchObject({ type: "document", fileName: "apolice.pdf", mimeType: "application/pdf" });
  });
});

describe("informações e exportar", () => {
  it("mostra quem enviou e os horários de entrega e leitura", async () => {
    await receive(incoming());
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    const sent = (await req("POST", `/conversations/${conv.id}/messages`, { text: "Oi Carlos" })).json().message;
    const stored = await ctx.prisma.message.findUniqueOrThrow({ where: { id: sent.id } });
    await ctx.app.inbox.updateDelivery(stored.externalId!, "DELIVERED");
    await ctx.app.inbox.updateDelivery(stored.externalId!, "READ");
    const info = (await req("GET", `/messages/${sent.id}/info`)).json().info;
    expect(info).toMatchObject({ sentBy: "Ana", connectionName: "Quadrata Digital", status: "READ" });
    expect(info.deliveredAt).toBeTruthy();
    expect(info.readAt).toBeTruthy();
  });

  it("exporta a mensagem com o contexto", async () => {
    await receive(incoming());
    const msg = await ctx.prisma.message.findFirstOrThrow();
    const res = await req("GET", `/messages/${msg.id}/export`);
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.body).toContain("Cliente: Carlos Cliente");
    expect(res.body).toContain("> [");
    expect(res.body).toContain("placa ABC1D23");
  });
});
