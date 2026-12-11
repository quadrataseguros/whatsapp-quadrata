import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { IncomingMessage } from "../src/modules/whatsapp/provider.js";
import { fakeFactory, type FakeProvider } from "./fake-provider.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import ffmpegStatic from "ffmpeg-static";

/** Simula a gravação do Chrome: 1 segundo de áudio em webm/opus. */
async function recordedWebm(): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "wq-teste-"));
  const out = join(dir, "gravacao.webm");
  try {
    await promisify(execFile)((ffmpegStatic as unknown as string | null) ?? "ffmpeg", [
      "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "libopus", out,
    ]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const { fakes, factory } = fakeFactory();
let ctx: Ctx;
let ana: { id: string; cookie: string };
let bruno: { id: string; cookie: string };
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
  const b = await createUser(ctx.prisma, { email: "bruno@quadrata.com", name: "Bruno" });
  ana = { id: a.id, cookie: await login(ctx.app, "ana@quadrata.com") };
  bruno = { id: b.id, cookie: await login(ctx.app, "bruno@quadrata.com") };
  const c = await ctx.prisma.connection.create({ data: { name: "Quadrata Digital" } });
  connectionId = c.id;
  await ctx.app.whatsapp.connect(c.id);
  phone = fakes.get(c.id)!;
  await phone.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });
});

let seq = 0;
function incoming(over: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    externalId: `IN-${++seq}`,
    chatJid: "5511999990000@s.whatsapp.net",
    phone: "5511999990000",
    pushName: "Carlos Cliente",
    fromMe: false,
    timestamp: new Date(),
    type: "text",
    text: "Oi, quero uma cotação",
    ...over,
  };
}
const receive = (msg: IncomingMessage) => ctx.app.inbox.recordIncoming(connectionId, msg);

async function get(path: string, cookie = ana.cookie) {
  return ctx.app.inject({ method: "GET", url: `/api${path}`, headers: { cookie } });
}
async function post(path: string, payload?: unknown, cookie = ana.cookie) {
  return ctx.app.inject({ method: "POST", url: `/api${path}`, headers: { cookie }, payload: payload as object });
}
async function onlyConversation() {
  return ctx.prisma.conversation.findFirstOrThrow({ include: { contact: true } });
}

describe("recebimento", () => {
  it("mensagem nova cria contato, conversa e mensagem", async () => {
    expect(await receive(incoming())).toBe("saved");
    const conv = await onlyConversation();
    expect(conv.contact).toMatchObject({ waId: "5511999990000", phone: "5511999990000", pushName: "Carlos Cliente" });
    expect(conv).toMatchObject({ unreadCount: 1, status: "OPEN", assignedToId: null });
    expect(conv.lastMessagePreview).toBe("Oi, quero uma cotação");
    const msg = await ctx.prisma.message.findFirstOrThrow();
    expect(msg).toMatchObject({ direction: "IN", type: "TEXT", status: "RECEIVED", text: "Oi, quero uma cotação" });
  });

  it("não grava a mesma mensagem duas vezes", async () => {
    const m = incoming();
    await receive(m);
    expect(await receive(m)).toBe("duplicate");
    expect(await ctx.prisma.message.count()).toBe(1);
  });

  it("mensagens do mesmo cliente vão para a mesma conversa", async () => {
    await receive(incoming());
    await receive(incoming({ text: "Alguém?" }));
    expect(await ctx.prisma.conversation.count()).toBe(1);
    expect((await onlyConversation()).unreadCount).toBe(2);
  });

  it("cliente que escreve numa conversa arquivada reabre a conversa", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    await post(`/conversations/${conv.id}/archive`);
    await receive(incoming({ text: "Voltei" }));
    expect((await onlyConversation()).status).toBe("OPEN");
  });

  it("baixa e guarda a mídia recebida", async () => {
    await receive(
      incoming({
        type: "image",
        text: "foto do carro",
        media: { mimeType: "image/jpeg", download: async () => Buffer.from([0xff, 0xd8, 0xff]) },
      }),
    );
    const msg = await ctx.prisma.message.findFirstOrThrow({ include: { media: true } });
    expect(msg.type).toBe("IMAGE");
    expect(msg.media?.size).toBe(3);
    expect((await onlyConversation()).lastMessagePreview).toBe("📷 Foto: foto do carro");
  });

  it("se a mídia não baixar, a mensagem fica registrada com aviso", async () => {
    await receive(
      incoming({
        type: "document",
        media: {
          mimeType: "application/pdf",
          download: async () => {
            throw new Error("expirou");
          },
        },
      }),
    );
    const msg = await ctx.prisma.message.findFirstOrThrow();
    expect(msg.error).toMatch(/Não foi possível baixar/);
  });

  it("mensagem respondida pelo celular entra no histórico como enviada", async () => {
    await receive(incoming());
    await receive(incoming({ fromMe: true, text: "Respondi pelo celular", pushName: undefined }));
    const out = await ctx.prisma.message.findFirstOrThrow({ where: { direction: "OUT" } });
    expect(out).toMatchObject({ authorId: null, status: "SENT" });
    expect((await onlyConversation()).unreadCount).toBe(1);
    expect((await onlyConversation()).contact.pushName).toBe("Carlos Cliente");
  });

  it("contato sem telefone conhecido (@lid) também funciona", async () => {
    await receive(incoming({ chatJid: "123456789@lid", phone: undefined }));
    const conv = await onlyConversation();
    expect(conv.contact).toMatchObject({ waId: "123456789@lid", phone: null });
    expect(conv.chatJid).toBe("123456789@lid");
  });
});

describe("envio", () => {
  it("envia texto pelo número, marca como enviada e a conversa vira de quem respondeu", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    const res = await post(`/conversations/${conv.id}/messages`, { text: "Olá Carlos!" });
    expect(res.statusCode).toBe(201);
    expect(res.json().message).toMatchObject({ status: "SENT", direction: "OUT", author: { name: "Ana" } });
    expect(phone.sent).toEqual([{ chatJid: "5511999990000@s.whatsapp.net", content: { type: "text", text: "*_Ana_*\nOlá Carlos!" } }]);
    // No histórico fica só a mensagem; o nome aparece no balão.
    expect(res.json().message.text).toBe("Olá Carlos!");
    expect((await onlyConversation()).assignedToId).toBe(ana.id);
  });

  it("o eco do próprio envio não duplica a mensagem", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    const res = await post(`/conversations/${conv.id}/messages`, { text: "Olá" });
    const sent = await ctx.prisma.message.findUniqueOrThrow({ where: { id: res.json().message.id } });
    await receive(incoming({ externalId: sent.externalId!, fromMe: true, text: "Olá" }));
    expect(await ctx.prisma.message.count({ where: { direction: "OUT" } })).toBe(1);
  });

  it("número desconectado: a mensagem fica como falhou, com o motivo", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    await phone.emit({ status: "CONNECTING" });
    const res = await post(`/conversations/${conv.id}/messages`, { text: "Olá" });
    expect(res.json().message.status).toBe("FAILED");
    expect(res.json().message.error).toMatch(/desconectado/);
  });

  it("tiques só avançam: enviada → entregue → lida", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    const res = await post(`/conversations/${conv.id}/messages`, { text: "Olá" });
    const { externalId } = await ctx.prisma.message.findUniqueOrThrow({ where: { id: res.json().message.id } });
    await phone.events.onDeliveryStatus(externalId!, "READ");
    await phone.events.onDeliveryStatus(externalId!, "DELIVERED");
    const msg = await ctx.prisma.message.findUniqueOrThrow({ where: { id: res.json().message.id } });
    expect(msg.status).toBe("READ");
  });

  it("envia arquivo", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    const boundary = "----teste";
    const body =
      `--${boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\nSua apólice\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="apolice.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 teste\r\n` +
      `--${boundary}--\r\n`;
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/conversations/${conv.id}/files`,
      headers: { cookie: ana.cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().message).toMatchObject({ type: "DOCUMENT", text: "Sua apólice", status: "SENT" });
    expect(phone.sent[0]!.content).toMatchObject({
      type: "document",
      fileName: "apolice.pdf",
      mimeType: "application/pdf",
      caption: "*_Ana_*\nSua apólice",
    });

    const media = await get(`/media/${res.json().message.media.id}`);
    expect(media.headers["content-type"]).toBe("application/pdf");
    expect(media.body).toContain("%PDF");
  });

  it("envia áudio gravado no microfone como mensagem de voz", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    const recorded = await recordedWebm();
    const boundary = "----voz";
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="gravacao.webm"\r\nContent-Type: audio/webm;codecs=opus\r\n\r\n`,
      ),
      recorded,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/conversations/${conv.id}/voice`,
      headers: { cookie: ana.cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().message).toMatchObject({ type: "AUDIO", status: "SENT" });
    const sent = phone.sent[0]!.content;
    expect(sent).toMatchObject({ type: "audio", mimeType: "audio/ogg; codecs=opus", ptt: true });
    expect(sent.type !== "text" && sent.data.subarray(0, 4).toString()).toBe("OggS");

    const media = await get(`/media/${res.json().message.media.id}`);
    expect(media.headers["content-type"]).toBe("audio/ogg; codecs=opus");
    expect((await ctx.prisma.conversation.findUniqueOrThrow({ where: { id: conv.id } })).lastMessagePreview).toContain("Áudio");
  });

  it("áudio do microfone em formato estranho é recusado", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    const boundary = "----voz";
    const body =
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF\r\n` +
      `--${boundary}--\r\n`;
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/conversations/${conv.id}/voice`,
      headers: { cookie: ana.cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(res.statusCode).toBe(400);
    expect(phone.sent).toHaveLength(0);
  });

  it("nota interna nunca vai para o cliente", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    const res = await post(`/conversations/${conv.id}/notes`, { text: "Cliente pediu desconto" });
    expect(res.json().message.isNote).toBe(true);
    expect(phone.sent).toHaveLength(0);
  });

  it("mensagem vazia é recusada", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    expect((await post(`/conversations/${conv.id}/messages`, { text: "   " })).statusCode).toBe(400);
  });
});

describe("foto do contato", () => {
  // Espera a busca de foto que o recebimento dispara em segundo plano.
  const settle = () => new Promise((r) => setTimeout(r, 150));

  it("busca a foto, guarda e mostra na lista", async () => {
    phone.picture = { data: Buffer.from([0xff, 0xd8, 0xff, 0x01]), mimeType: "image/jpeg" };
    await receive(incoming());
    await settle();
    const conv = await onlyConversation();
    await ctx.app.inbox.refreshAvatar(conv.id, { force: true });
    const item = (await get(`/conversations/${conv.id}`)).json().conversation;
    expect(item.contact.avatarUrl).toMatch(/^\/api\/media\//);
    const img = await get(item.contact.avatarUrl.replace("/api", ""));
    expect(img.headers["content-type"]).toBe("image/jpeg");
  });

  it("consulta no máximo uma vez por dia", async () => {
    await receive(incoming());
    await settle();
    const conv = await onlyConversation();
    await ctx.app.inbox.refreshAvatar(conv.id, { force: true });
    const calls = phone.pictureCalls;
    await ctx.app.inbox.refreshAvatar(conv.id);
    await ctx.app.inbox.refreshAvatar(conv.id);
    expect(phone.pictureCalls).toBe(calls);
  });

  it("contato que tirou a foto fica sem foto, e a antiga é apagada", async () => {
    phone.picture = { data: Buffer.from([1, 2, 3]), mimeType: "image/jpeg" };
    await receive(incoming());
    await settle();
    const conv = await onlyConversation();
    await ctx.app.inbox.refreshAvatar(conv.id, { force: true });
    phone.picture = null;
    await ctx.app.inbox.refreshAvatar(conv.id, { force: true });
    const contact = await ctx.prisma.contact.findUniqueOrThrow({ where: { id: conv.contactId } });
    expect(contact.avatarMediaId).toBeNull();
    expect(await ctx.prisma.media.count()).toBe(0);
  });

  it("número desconectado: não marca como consultado, tenta de novo depois", async () => {
    await receive(incoming());
    await settle();
    const conv = await onlyConversation();
    await ctx.prisma.contact.update({ where: { id: conv.contactId }, data: { avatarCheckedAt: null } });
    await phone.emit({ status: "CONNECTING" });
    await ctx.app.inbox.refreshAvatar(conv.id, { force: true });
    const contact = await ctx.prisma.contact.findUniqueOrThrow({ where: { id: conv.contactId } });
    expect(contact.avatarCheckedAt).toBeNull();
  });
});

describe("assinatura do atendente", () => {
  it("nome em negrito itálico na primeira linha e mensagem na letra normal", async () => {
    const { signed } = await import("../src/modules/inbox/service.js");
    expect(signed("Manuella", "Felipe, consegue me enviar as fotos?")).toBe("*_Manuella_*\nFelipe, consegue me enviar as fotos?");
    expect(signed("Fa*bri_cio", "Oi")).toBe("*_Fabricio_*\nOi");
    expect(signed("Fabricio")).toBe("*_Fabricio_*");
    expect(signed("", "Oi")).toBe("Oi");
  });
});

describe("divisão do trabalho", () => {
  it("assumir, transferir e o histórico registra tudo", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    await post(`/conversations/${conv.id}/assign`, { userId: ana.id });
    const t = await post(`/conversations/${conv.id}/assign`, { userId: bruno.id });
    expect(t.json().conversation.assignedTo).toEqual({ id: bruno.id, name: "Bruno" });

    const res = await get(`/conversations/${conv.id}/messages`, bruno.cookie);
    const events = res.json().events.map((e: { type: string; fromName: string; toName: string }) => [
      e.type,
      e.fromName,
      e.toName,
    ]);
    expect(events).toEqual([
      ["ASSIGNED", null, "Ana"],
      ["TRANSFERRED", "Ana", "Bruno"],
    ]);
  });

  it("não transfere para atendente desativado", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    await ctx.prisma.user.update({ where: { id: bruno.id }, data: { active: false } });
    expect((await post(`/conversations/${conv.id}/assign`, { userId: bruno.id })).statusCode).toBe(400);
  });

  it("filtros: minhas, não atribuídas, todas e arquivadas", async () => {
    await receive(incoming());
    await receive(incoming({ chatJid: "5511888880000@s.whatsapp.net", phone: "5511888880000", pushName: "Daniela" }));
    await receive(incoming({ chatJid: "5511777770000@s.whatsapp.net", phone: "5511777770000", pushName: "Eduardo" }));
    const [c1, c2, c3] = await ctx.prisma.conversation.findMany({ orderBy: { createdAt: "asc" } });
    await post(`/conversations/${c1!.id}/assign`, { userId: ana.id });
    await post(`/conversations/${c2!.id}/assign`, { userId: bruno.id });
    await post(`/conversations/${c3!.id}/archive`);

    const names = async (filter: string, cookie = ana.cookie) =>
      (await get(`/conversations?filter=${filter}`, cookie))
        .json()
        .conversations.map((c: { contact: { displayName: string } }) => c.contact.displayName)
        .sort();
    expect(await names("mine")).toEqual(["Carlos Cliente"]);
    expect(await names("mine", bruno.cookie)).toEqual(["Daniela"]);
    expect(await names("unassigned")).toEqual([]);
    expect(await names("all")).toEqual(["Carlos Cliente", "Daniela"]);
    expect(await names("archived")).toEqual(["Eduardo"]);
    const counts = (await get("/conversations?filter=all")).json().counts;
    expect(counts).toEqual({ mine: 1, unassigned: 0, all: 2 });
  });

  it("busca por nome ou número", async () => {
    await receive(incoming());
    await receive(incoming({ chatJid: "5511888880000@s.whatsapp.net", phone: "5511888880000", pushName: "Daniela" }));
    const search = async (q: string) =>
      (await get(`/conversations?filter=all&q=${encodeURIComponent(q)}`)).json().conversations.length;
    expect(await search("dani")).toBe(1);
    expect(await search("8888")).toBe(1);
    expect(await search("(11) 99999")).toBe(1);
    expect(await search("ninguém")).toBe(0);
  });

  it("abrir a conversa zera as não lidas", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    await post(`/conversations/${conv.id}/read`);
    expect((await onlyConversation()).unreadCount).toBe(0);
  });

  it("renomear contato muda o nome exibido", async () => {
    await receive(incoming());
    const conv = await onlyConversation();
    await ctx.app.inject({
      method: "PATCH",
      url: `/api/contacts/${conv.contactId}`,
      headers: { cookie: ana.cookie },
      payload: { name: "Carlos Souza (Auto)" },
    });
    expect((await get(`/conversations/${conv.id}`)).json().conversation.contact.displayName).toBe("Carlos Souza (Auto)");
  });
});

describe("permissões", () => {
  it("sem login, nada da caixa de conversas", async () => {
    for (const path of ["/conversations", "/team"]) {
      expect((await ctx.app.inject({ method: "GET", url: `/api${path}` })).statusCode).toBe(401);
    }
  });

  it("arquivo perigoso (HTML) é sempre baixado, nunca aberto no navegador", async () => {
    const m = await ctx.prisma.media.create({
      data: { mimeType: "text/html", fileName: "x.html", size: 4, data: new Uint8Array(Buffer.from("<b>")) },
    });
    const res = await get(`/media/${m.id}`);
    expect(res.headers["content-disposition"]).toMatch(/^attachment/);
  });

  it("lista da equipe mostra só atendentes ativos", async () => {
    await ctx.prisma.user.update({ where: { id: bruno.id }, data: { active: false } });
    const res = await get("/team");
    expect(res.json().users.map((u: { name: string }) => u.name)).toEqual(["Ana"]);
  });
});
