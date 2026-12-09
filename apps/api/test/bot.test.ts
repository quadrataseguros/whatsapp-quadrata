import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_BUSINESS_HOURS, matchBotOption, normalizeBotText } from "@wq/shared";
import type { IncomingMessage } from "../src/modules/whatsapp/provider.js";
import { isWithinBusinessHours } from "../src/modules/bot/hours.js";
import { fakeFactory, type FakeProvider } from "./fake-provider.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

const { fakes, factory } = fakeFactory();
let ctx: Ctx;
let admin: string;
let agent: { id: string; cookie: string };
let connectionId: string;
let phone: FakeProvider;

// Terça, 15/12/2026, horário de Brasília (UTC-3).
const NIGHT = new Date("2026-12-15T22:00:00-03:00");
const DAY = new Date("2026-12-15T10:00:00-03:00");
const CHRISTMAS = new Date("2026-12-25T10:00:00-03:00");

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
  ctx.app.bot.now = () => NIGHT;
  await createUser(ctx.prisma, { email: "admin@quadrata.com", name: "Admin", role: "ADMIN" });
  const a = await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  admin = await login(ctx.app, "admin@quadrata.com");
  agent = { id: a.id, cookie: await login(ctx.app, "ana@quadrata.com") };
  const c = await ctx.prisma.connection.create({ data: { name: "Quadrata Digital", botEnabled: true } });
  connectionId = c.id;
  await ctx.app.whatsapp.connect(c.id);
  phone = fakes.get(c.id)!;
  await phone.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });
});

let seq = 0;
function msg(text: string, over: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    externalId: `BOT-${++seq}`,
    chatJid: "5511999990000@s.whatsapp.net",
    phone: "5511999990000",
    pushName: "Carlos",
    fromMe: false,
    timestamp: new Date(),
    type: "text",
    text,
    ...over,
  };
}
const receive = (text: string, over: Partial<IncomingMessage> = {}) =>
  ctx.app.inbox.recordIncoming(connectionId, msg(text, over));
const conversation = () =>
  ctx.prisma.conversation.findFirstOrThrow({ include: { department: true, contact: { include: { tags: { include: { tag: true } } } } } });
const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, cookie = admin) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });

describe("expediente", () => {
  const holidays = new Set(["2026-12-25"]);
  it("considera dia da semana, horário de Brasília e feriados", () => {
    expect(isWithinBusinessHours(DAY, DEFAULT_BUSINESS_HOURS, holidays)).toBe(true);
    expect(isWithinBusinessHours(NIGHT, DEFAULT_BUSINESS_HOURS, holidays)).toBe(false);
    expect(isWithinBusinessHours(new Date("2026-12-15T08:29:00-03:00"), DEFAULT_BUSINESS_HOURS, holidays)).toBe(false);
    expect(isWithinBusinessHours(new Date("2026-12-15T17:30:00-03:00"), DEFAULT_BUSINESS_HOURS, holidays)).toBe(false);
    expect(isWithinBusinessHours(new Date("2026-12-19T10:00:00-03:00"), DEFAULT_BUSINESS_HOURS, holidays)).toBe(false); // sábado
    expect(isWithinBusinessHours(CHRISTMAS, DEFAULT_BUSINESS_HOURS, holidays)).toBe(false);
  });
});

describe("reconhecimento da opção", () => {
  const options = [
    { key: "1", keywords: ["1", "um"] },
    { key: "4", keywords: ["4", "quatro", "guincho", "sinistro"] },
    { key: "6", keywords: ["6", "seis", "renovação"] },
  ];
  it("aceita número, emoji e palavra", () => {
    expect(matchBotOption(options, "1")?.key).toBe("1");
    expect(matchBotOption(options, " 4️⃣ ")?.key).toBe("4");
    expect(matchBotOption(options, "Quatro!")?.key).toBe("4");
    expect(matchBotOption(options, "preciso de GUINCHO urgente")?.key).toBe("4");
    expect(matchBotOption(options, "quero a renovacao")?.key).toBe("6");
  });
  it("não confunde número dentro de frase", () => {
    expect(matchBotOption(options, "meu carro é 2020, placa ABC1D23")).toBeNull();
    expect(matchBotOption(options, "tenho 1 dúvida")).toBeNull();
    expect(normalizeBotText("Olá, Bom DIA!")).toBe("ola bom dia");
  });
});

describe("robô de triagem", () => {
  it("fora do expediente, manda o menu na primeira mensagem e cai no departamento padrão", async () => {
    await receive("Oi, boa noite");
    const conv = await conversation();
    expect(conv.department?.name).toBe("RECEPÇÃO / TRIAGEM");
    expect(phone.sent).toHaveLength(1);
    expect((phone.sent[0]!.content as { text: string }).text).toContain("escolha uma opção");
    const bot = await ctx.prisma.message.findFirstOrThrow({ where: { isBot: true } });
    expect(bot).toMatchObject({ direction: "OUT", authorId: null, status: "SENT" });
  });

  it("opção escolhida: responde, aplica a tag e transfere o departamento", async () => {
    await receive("Oi");
    await receive("1");
    const conv = await conversation();
    expect(phone.sent).toHaveLength(2);
    expect((phone.sent[1]!.content as { text: string }).text).toContain("Seguro Auto/Moto");
    expect(conv.department?.name).toBe("SEGURO NOVO");
    expect(conv.contact.tags.map((t) => t.tag.name)).toEqual(["Lead - Auto"]);
    expect(conv.assignedToId).toBeNull();

    const events = await ctx.prisma.event.findMany({ where: { entityId: conv.id, type: "DEPARTMENT_CHANGED" } });
    expect(events[0]!.data).toMatchObject({ actorName: "Robô", fromName: "RECEPÇÃO / TRIAGEM", toName: "SEGURO NOVO" });
  });

  it("depois do menu, mensagens comuns não recebem resposta; 'menu' mostra de novo", async () => {
    await receive("Oi");
    await receive("meu carro é um Corolla 2022");
    expect(phone.sent).toHaveLength(1);
    // Passa o intervalo mínimo entre menus.
    ctx.app.bot.now = () => new Date(NIGHT.getTime() + 2 * 60 * 1000);
    await receive("menu");
    expect(phone.sent).toHaveLength(2);
  });

  it("cliente que conversou de dia recebe o menu ao escrever à noite", async () => {
    ctx.app.bot.now = () => DAY;
    await receive("Bom dia");
    expect(phone.sent).toHaveLength(0);
    ctx.app.bot.now = () => NIGHT;
    await receive("Oi de novo");
    expect(phone.sent).toHaveLength(1);
    // Mais tarde, na mesma noite, não repete sozinho.
    ctx.app.bot.now = () => new Date(NIGHT.getTime() + 60 * 60 * 1000);
    await receive("alguém aí?");
    expect(phone.sent).toHaveLength(1);
    // No dia seguinte à noite, manda de novo.
    ctx.app.bot.now = () => new Date(NIGHT.getTime() + 24 * 60 * 60 * 1000);
    await receive("Oi");
    expect(phone.sent).toHaveLength(2);
  });

  it("não manda o menu duas vezes seguidas (proteção contra loop)", async () => {
    await receive("Oi");
    await receive("0");
    expect(phone.sent).toHaveLength(1);
  });

  it("no expediente fica quieto", async () => {
    ctx.app.bot.now = () => DAY;
    await receive("Oi");
    await receive("1");
    expect(phone.sent).toHaveLength(0);
    expect((await conversation()).department?.name).toBe("RECEPÇÃO / TRIAGEM");
  });

  it("em feriado responde mesmo no horário comercial", async () => {
    ctx.app.bot.now = () => CHRISTMAS;
    await receive("Oi");
    expect(phone.sent).toHaveLength(1);
  });

  it("não responde conversa que já tem atendente", async () => {
    await receive("Oi");
    const conv = await conversation();
    await ctx.prisma.conversation.update({ where: { id: conv.id }, data: { assignedToId: agent.id } });
    await receive("2");
    expect(phone.sent).toHaveLength(1);
  });

  it("desligado no número, não responde", async () => {
    await ctx.prisma.connection.update({ where: { id: connectionId }, data: { botEnabled: false } });
    await receive("Oi");
    expect(phone.sent).toHaveLength(0);
  });

  it("ignora mensagens enviadas pelo próprio celular", async () => {
    await receive("Oi, aqui é a Quadrata", { fromMe: true });
    expect(phone.sent).toHaveLength(0);
  });
});

describe("configuração", () => {
  it("só admin vê e altera o robô e o expediente", async () => {
    expect((await req("GET", "/bot", undefined, agent.cookie)).statusCode).toBe(403);
    expect((await req("PUT", "/business-hours", DEFAULT_BUSINESS_HOURS, agent.cookie)).statusCode).toBe(403);
    expect((await req("POST", "/departments", { name: "Vistoria" }, agent.cookie)).statusCode).toBe(403);
    // Departamentos são visíveis a todos (filtro e transferência).
    expect((await req("GET", "/departments", undefined, agent.cookie)).json().departments).toHaveLength(7);
  });

  it("texto editado pelo admin passa a valer", async () => {
    const { config } = (await req("GET", "/bot")).json();
    config.welcome = "Menu novo";
    config.options[0].keywords.push("carro");
    expect((await req("PUT", "/bot", config)).statusCode).toBe(200);
    await receive("Oi");
    expect((phone.sent[0]!.content as { text: string }).text).toBe("Menu novo");
    await receive("quero seguro do carro");
    expect((await conversation()).department?.name).toBe("SEGURO NOVO");
  });

  it("restaurar volta aos textos padrão, com o link do app", async () => {
    await req("PUT", "/bot", { welcome: "Menu novo", options: [] });
    const restored = (await req("DELETE", "/bot")).json().config;
    expect(restored.welcome).toContain("https://app.quadratadigital.com.br/app");
    expect(restored.options).toHaveLength(7);
    expect((await req("DELETE", "/bot", undefined, agent.cookie)).statusCode).toBe(403);
  });

  it("expediente editado muda a decisão do robô", async () => {
    ctx.app.bot.now = () => DAY;
    const hours = structuredClone(DEFAULT_BUSINESS_HOURS);
    hours.days[2] = { open: null, close: null }; // terça fechada
    expect((await req("PUT", "/business-hours", hours)).json().openNow).toBe(false);
    await receive("Oi");
    expect(phone.sent).toHaveLength(1);
    expect((await req("PUT", "/business-hours", { days: [] })).statusCode).toBe(400);
  });

  it("transferir de departamento registra no histórico", async () => {
    ctx.app.bot.now = () => DAY;
    await receive("Oi");
    const conv = await conversation();
    const depts = (await req("GET", "/departments")).json().departments as { id: string; name: string }[];
    const health = depts.find((d) => d.name === "PLANOS DE SAÚDE")!;
    const res = await req("POST", `/conversations/${conv.id}/department`, { departmentId: health.id }, agent.cookie);
    expect(res.json().conversation.department.name).toBe("PLANOS DE SAÚDE");
    const list = await req("GET", `/conversations?department=${health.id}`, undefined, agent.cookie);
    expect(list.json().conversations).toHaveLength(1);
  });

  it("feriado: admin cadastra e não duplica", async () => {
    const created = await req("POST", "/holidays", { date: "2027-12-31", name: "Véspera de Ano Novo" });
    expect(created.statusCode).toBe(201);
    expect((await req("POST", "/holidays", { date: "2027-12-31", name: "Outro" })).statusCode).toBe(409);
    expect((await req("DELETE", `/holidays/${created.json().holiday.id}`)).statusCode).toBe(200);
  });
});
