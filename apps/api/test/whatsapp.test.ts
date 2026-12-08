import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DisconnectReason, proto, type WAMessage } from "baileys";
import { Encryptor } from "../src/lib/crypto.js";
import { PostgresAuthStore } from "../src/modules/whatsapp/auth-store.js";
import { decideOnClose } from "../src/modules/whatsapp/close-policy.js";
import { toIncoming } from "../src/modules/whatsapp/baileys-provider.js";
import { createPrisma, type PrismaClient } from "../src/lib/prisma.js";
import { resetDb } from "./helpers.js";

let prisma: PrismaClient;
const encryptor = new Encryptor(process.env.ENCRYPTION_KEY!);

beforeAll(() => {
  prisma = createPrisma(process.env.DATABASE_URL!);
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(prisma);
});

describe("sessão salva no banco", () => {
  async function newStore() {
    const c = await prisma.connection.create({ data: { name: "Teste" } });
    return { store: new PostgresAuthStore(prisma, encryptor, c.id), connectionId: c.id };
  }

  it("cria credenciais novas e salva criptografado", async () => {
    const { store, connectionId } = await newStore();
    const { state, saveCreds } = await store.load();
    expect(state.creds.noiseKey.private).toBeInstanceOf(Uint8Array);
    await saveCreds();

    const row = await prisma.whatsAppAuth.findFirstOrThrow({ where: { connectionId, key: "creds" } });
    expect(row.value).toMatch(/^v1:/);
    expect(row.value).not.toContain("noiseKey");

    // Recarrega: mesmas chaves (sobrevive a reinício do servidor).
    const again = await store.load();
    expect(Buffer.from(again.state.creds.noiseKey.private)).toEqual(Buffer.from(state.creds.noiseKey.private));
    expect(again.state.creds.registrationId).toBe(state.creds.registrationId);
  });

  it("grava, lê e apaga chaves do Signal", async () => {
    const { store } = await newStore();
    const { state } = await store.load();
    const keyPair = { public: Buffer.from([1, 2, 3]), private: Buffer.from([4, 5, 6]) };
    await state.keys.set({ "pre-key": { "1": keyPair, "2": keyPair } });

    const got = await state.keys.get("pre-key", ["1", "2", "3"]);
    expect(Object.keys(got).sort()).toEqual(["1", "2"]);
    expect(Buffer.from(got["1"]!.private)).toEqual(Buffer.from([4, 5, 6]));

    await state.keys.set({ "pre-key": { "1": null } });
    expect(Object.keys(await state.keys.get("pre-key", ["1", "2"]))).toEqual(["2"]);
  });

  it("restaura app-state-sync-key como objeto protobuf", async () => {
    const { store } = await newStore();
    const { state } = await store.load();
    const data = proto.Message.AppStateSyncKeyData.fromObject({ keyData: Buffer.from([9, 9]), timestamp: 123 });
    await state.keys.set({ "app-state-sync-key": { abc: data } });
    const got = await state.keys.get("app-state-sync-key", ["abc"]);
    expect(got.abc).toBeInstanceOf(proto.Message.AppStateSyncKeyData);
  });

  it("não confunde sessões de conexões diferentes", async () => {
    const a = await newStore();
    const b = await newStore();
    const sa = await a.store.load();
    await sa.state.keys.set({ session: { x: Buffer.from([1]) } });
    const sb = await b.store.load();
    expect(await sb.state.keys.get("session", ["x"])).toEqual({});
  });

  it("sabe se já foi pareada e limpa tudo ao desconectar", async () => {
    const { store, connectionId } = await newStore();
    const { state, saveCreds } = await store.load();
    await saveCreds();
    expect(await store.hasPairedSession()).toBe(false);
    state.creds.me = { id: "5511938035700:1@s.whatsapp.net" };
    await saveCreds();
    expect(await store.hasPairedSession()).toBe(true);
    await store.clear();
    expect(await prisma.whatsAppAuth.count({ where: { connectionId } })).toBe(0);
  });

  it("remover a conexão apaga a sessão junto", async () => {
    const { store, connectionId } = await newStore();
    await (await store.load()).saveCreds();
    await prisma.connection.delete({ where: { id: connectionId } });
    expect(await prisma.whatsAppAuth.count()).toBe(0);
  });
});

describe("o que fazer quando a conexão cai", () => {
  it("desvinculado pelo celular: para e pede novo QR Code", () => {
    const d = decideOnClose({ statusCode: DisconnectReason.loggedOut, paired: true, attempt: 1 });
    expect(d).toMatchObject({ action: "stop", status: "DISCONNECTED", clearSession: true });
  });

  it("logo após ler o QR Code (515): reconecta na hora", () => {
    expect(decideOnClose({ statusCode: DisconnectReason.restartRequired, paired: true, attempt: 1 })).toEqual({
      action: "reconnect",
      delayMs: 0,
    });
  });

  it("QR Code expirou sem leitura: para, sem gerar QR para sempre", () => {
    const d = decideOnClose({ statusCode: DisconnectReason.timedOut, paired: false, qrShown: true, attempt: 1 });
    expect(d).toMatchObject({ action: "stop", status: "DISCONNECTED" });
  });

  it("não conseguiu nem gerar QR Code: mostra erro de comunicação", () => {
    const d = decideOnClose({ statusCode: DisconnectReason.connectionLost, paired: false, qrShown: false, attempt: 1 });
    expect(d).toMatchObject({ action: "stop", status: "ERROR" });
    expect(d.action === "stop" && d.error).toMatch(/servidores do WhatsApp/);
  });

  it("aberta em outro lugar: para e avisa", () => {
    const d = decideOnClose({ statusCode: DisconnectReason.connectionReplaced, paired: true, attempt: 1 });
    expect(d).toMatchObject({ action: "stop", status: "ERROR", clearSession: false });
  });

  it("queda de rede com sessão pareada: reconecta esperando cada vez mais, até 1 minuto", () => {
    const delays = [1, 2, 3, 10].map((attempt) => {
      const d = decideOnClose({ statusCode: DisconnectReason.connectionLost, paired: true, attempt });
      return d.action === "reconnect" ? d.delayMs : -1;
    });
    expect(delays).toEqual([1000, 2000, 4000, 60000]);
  });
});

describe("mensagens recebidas", () => {
  const base = (over: Partial<WAMessage>): WAMessage =>
    ({
      key: { remoteJid: "5511999990000@s.whatsapp.net", id: "ABC123", fromMe: false },
      messageTimestamp: 1765000000,
      message: { conversation: "Olá" },
      ...over,
    }) as WAMessage;

  it("converte texto", () => {
    expect(toIncoming(base({}))).toMatchObject({
      externalId: "ABC123",
      chatJid: "5511999990000@s.whatsapp.net",
      phone: "5511999990000",
      text: "Olá",
      fromMe: false,
      type: "text",
      timestamp: new Date(1765000000 * 1000),
    });
  });

  it("identifica imagem e documento", () => {
    expect(toIncoming(base({ message: { imageMessage: {} } }))?.type).toBe("image");
    expect(toIncoming(base({ message: { documentMessage: {} } }))?.type).toBe("document");
  });

  it("ignora grupos e status", () => {
    expect(toIncoming(base({ key: { remoteJid: "123-456@g.us", id: "1" } }))).toBeNull();
    expect(toIncoming(base({ key: { remoteJid: "status@broadcast", id: "1" } }))).toBeNull();
  });

  it("ignora mensagens de controle", () => {
    expect(toIncoming(base({ message: { protocolMessage: {} } }))).toBeNull();
    expect(toIncoming(base({ message: undefined }))).toBeNull();
  });
});
