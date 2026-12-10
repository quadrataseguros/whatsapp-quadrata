import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { formatDuration, type StatsSummary, type StatsTicketRow } from "@wq/shared";
import type { IncomingMessage } from "../src/modules/whatsapp/provider.js";
import { durationStat, spDay, ticketTimes } from "../src/modules/stats/metrics.js";
import { protocolOf } from "../src/modules/stats/tickets.js";
import { fakeFactory, type FakeProvider } from "./fake-provider.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

const { fakes, factory } = fakeFactory();
let ctx: Ctx;
let admin: { id: string; cookie: string };
let agent: { id: string; cookie: string };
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
  const a = await createUser(ctx.prisma, { email: "admin@quadrata.com", name: "Admin", role: "ADMIN" });
  const b = await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  admin = { id: a.id, cookie: await login(ctx.app, "admin@quadrata.com") };
  agent = { id: b.id, cookie: await login(ctx.app, "ana@quadrata.com") };
  const c = await ctx.prisma.connection.create({ data: { name: "Quadrata Digital" } });
  connectionId = c.id;
  await ctx.app.whatsapp.connect(c.id);
  phone = fakes.get(c.id)!;
  await phone.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });
});

let seq = 0;
function msg(text: string, over: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    externalId: `ST-${++seq}`,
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
const receive = (text: string, over: Partial<IncomingMessage> = {}) => ctx.app.inbox.recordIncoming(connectionId, msg(text, over));
const req = (method: "GET" | "POST" | "PUT", url: string, payload?: object, cookie = admin.cookie) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });

const at = (s: string) => new Date(`${s}-03:00`);
const MIN = 60_000;

describe("cálculo dos tempos", () => {
  const m = (time: string, direction: "IN" | "OUT", isBot = false) => ({ createdAt: at(time), direction, isBot });

  it("1ª espera, espera após o robô, esperas e TMA ignoram o robô", () => {
    const times = ticketTimes(
      { openedAt: at("2026-12-01T22:00:00"), closedAt: at("2026-12-02T10:00:00"), botHandoffAt: at("2026-12-01T22:01:00") },
      [
        m("2026-12-01T22:00:00", "IN"),
        m("2026-12-01T22:00:05", "OUT", true), // menu
        m("2026-12-01T22:01:00", "IN"),
        m("2026-12-01T22:01:00", "OUT", true), // opção escolhida
        m("2026-12-02T08:31:00", "OUT"), // 1ª resposta humana
        m("2026-12-02T09:00:00", "IN"),
        m("2026-12-02T09:05:00", "IN"),
        m("2026-12-02T09:10:00", "OUT"),
      ],
    );
    expect(times.firstWaitMs).toBe((10 * 60 + 31) * MIN);
    expect(times.firstWaitAfterBotMs).toBe((10 * 60 + 30) * MIN);
    // Duas esperas: 22:00 → 08:31 e 09:00 → 09:10 (a mensagem das 09:05 não reinicia a espera).
    expect(times.waits.map((w) => w.ms)).toEqual([(10 * 60 + 31) * MIN, 10 * MIN]);
    expect(times.handleMs).toBe(12 * 60 * MIN);
  });

  it("chamado sem resposta não tem 1ª espera; aberto não tem TMA", () => {
    const times = ticketTimes({ openedAt: at("2026-12-01T10:00:00"), closedAt: null, botHandoffAt: null }, [m("2026-12-01T10:00:00", "IN")]);
    expect(times.firstWaitMs).toBeNull();
    expect(times.firstWaitAfterBotMs).toBeNull();
    expect(times.waits).toEqual([]);
    expect(times.handleMs).toBeNull();
  });

  it("média e mediana", () => {
    expect(durationStat([])).toEqual({ mean: null, median: null, count: 0 });
    expect(durationStat([1, 2, 100])).toEqual({ mean: 34, median: 2, count: 3 });
    expect(durationStat([4, 1, 3, 2])).toEqual({ mean: 3, median: 3, count: 4 });
  });

  it("formato Xh Ym e dia no fuso de São Paulo", () => {
    expect(formatDuration((9 * 60 + 22) * MIN + 18_000)).toBe("9h 22m");
    expect(formatDuration(52 * MIN)).toBe("52m");
    expect(formatDuration(30 * 60 * MIN)).toBe("30h 0m");
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(null)).toBe("—");
    expect(spDay(new Date("2026-12-02T02:30:00Z"))).toBe("2026-12-01");
  });
});

describe("chamados", () => {
  it("abre quando o cliente escreve, fecha no arquivamento e reabre com novo protocolo", async () => {
    await receive("Oi");
    await receive("Quero cotar");
    const tickets = await ctx.prisma.ticket.findMany();
    expect(tickets).toHaveLength(1);
    const first = tickets[0]!;
    expect(first.origin).toBe("client");
    expect(protocolOf(first)).toMatch(/^\d{4}-000001$/);
    expect(await ctx.prisma.message.count({ where: { ticketId: first.id } })).toBe(2);

    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    const sent = await req("POST", `/conversations/${conv.id}/messages`, { text: "Olá!" }, agent.cookie);
    expect(sent.statusCode).toBe(201);
    const reply = await ctx.prisma.message.findFirstOrThrow({ where: { direction: "OUT" } });
    expect(reply.ticketId).toBe(first.id);
    expect((await ctx.prisma.ticket.findUniqueOrThrow({ where: { id: first.id } })).assignedToId).toBe(agent.id);

    // A conversa mostra o protocolo.
    const detail = await req("GET", `/conversations/${conv.id}`, undefined, agent.cookie);
    expect(detail.json().protocol).toBe(protocolOf(first));

    expect((await req("POST", `/conversations/${conv.id}/archive`, undefined, agent.cookie)).statusCode).toBe(200);
    const closed = await ctx.prisma.ticket.findUniqueOrThrow({ where: { id: first.id } });
    expect(closed.closedAt).not.toBeNull();
    expect(closed.closedById).toBe(agent.id);

    // Encerrar atendimento: o registro na conversa traz o protocolo fechado.
    const history = await req("GET", `/conversations/${conv.id}/messages`, undefined, agent.cookie);
    const ended = history.json().events.find((e: { type: string }) => e.type === "ARCHIVED");
    expect(ended.protocol).toBe(protocolOf(first));

    await receive("Voltei");
    const all = await ctx.prisma.ticket.findMany({ orderBy: { number: "asc" } });
    expect(all).toHaveLength(2);
    expect(all[1]!.closedAt).toBeNull();
    expect(all[1]!.number).toBe(first.number + 1);
  });

  it("atendente que inicia a conversa abre chamado de origem atendente", async () => {
    await receive("Oi");
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    await req("POST", `/conversations/${conv.id}/archive`);
    await req("POST", `/conversations/${conv.id}/messages`, { text: "Bom dia, tudo bem?" }, agent.cookie);
    const open = await ctx.prisma.ticket.findFirstOrThrow({ where: { closedAt: null } });
    expect(open.origin).toBe("agent");
  });

  it("nota interna e mensagem do celular não abrem chamado", async () => {
    await receive("Oi");
    const conv = await ctx.prisma.conversation.findFirstOrThrow();
    await req("POST", `/conversations/${conv.id}/archive`);
    await req("POST", `/conversations/${conv.id}/notes`, { text: "cliente pediu retorno" });
    await receive("Mandei do celular", { fromMe: true });
    expect(await ctx.prisma.ticket.count({ where: { closedAt: null } })).toBe(0);
  });

  it("guarda o departamento e marca quando o robô passou o cliente para a equipe", async () => {
    await ctx.prisma.connection.update({ where: { id: connectionId }, data: { botEnabled: true } });
    ctx.app.bot.now = () => at("2026-12-15T22:00:00");
    await receive("Oi");
    const ticket = await ctx.prisma.ticket.findFirstOrThrow();
    expect(ticket.botHandoffAt).toBeNull(); // só o menu
    await receive("4");
    const after = await ctx.prisma.ticket.findFirstOrThrow({ include: { department: true } });
    expect(after.botHandoffAt).not.toBeNull();
    expect(after.department?.name).toBe("ASSISTÊNCIA/GUINCHO/SINISTRO");
    ctx.app.bot.now = () => new Date();
  });

  it("reconstrói o histórico antigo a partir das mensagens e dos arquivamentos", async () => {
    const contact = await ctx.prisma.contact.create({ data: { waId: "5511988887777", phone: "5511988887777", pushName: "Bia" } });
    const conv = await ctx.prisma.conversation.create({
      data: { connectionId, contactId: contact.id, chatJid: "5511988887777@s.whatsapp.net", assignedToId: agent.id },
    });
    const add = (time: string, direction: "IN" | "OUT", extra: object = {}) =>
      ctx.prisma.message.create({
        data: { conversationId: conv.id, direction, type: "TEXT", text: "x", status: direction === "IN" ? "RECEIVED" : "SENT", createdAt: at(time), ...extra },
      });
    await add("2026-11-20T10:00:00", "IN");
    await add("2026-11-20T10:05:00", "OUT", { authorId: agent.id });
    await ctx.prisma.event.create({
      data: { type: "ARCHIVED", entity: "conversation", entityId: conv.id, authorId: agent.id, createdAt: at("2026-11-20T11:00:00") },
    });
    await add("2026-11-27T09:00:00", "IN");

    expect(await ctx.app.inbox.tickets.backfillIfEmpty()).toBe(2);
    const tickets = await ctx.prisma.ticket.findMany({ orderBy: { number: "asc" }, include: { messages: true } });
    expect(tickets[0]!.closedAt?.toISOString()).toBe(at("2026-11-20T11:00:00").toISOString());
    expect(tickets[0]!.messages).toHaveLength(2);
    expect(tickets[1]!.closedAt).toBeNull();
    expect(tickets[1]!.assignedToId).toBe(agent.id);
    // Só roda uma vez.
    expect(await ctx.app.inbox.tickets.backfillIfEmpty()).toBe(0);
  });
});

describe("estatísticas", () => {
  /** Dois chamados em 01/12 (um fechado) e um em 02/12, departamentos diferentes. */
  async function seed() {
    const [renov, sinistro] = await Promise.all([
      ctx.prisma.department.findFirstOrThrow({ where: { name: "RENOVAÇÃO DE SEGURO" } }),
      ctx.prisma.department.findFirstOrThrow({ where: { name: "ASSISTÊNCIA/GUINCHO/SINISTRO" } }),
    ]);
    const tag = await ctx.prisma.tag.create({ data: { name: "VIP", color: "#000" } });
    const mk = async (phoneNumber: string, name: string) => {
      const contact = await ctx.prisma.contact.create({ data: { waId: phoneNumber, phone: phoneNumber, pushName: name } });
      return ctx.prisma.conversation.create({ data: { connectionId, contactId: contact.id, chatJid: `${phoneNumber}@s.whatsapp.net` } });
    };
    const c1 = await mk("5511900000001", "Carlos");
    const c2 = await mk("5511900000002", "=HYPERLINK(\"x\")");
    await ctx.prisma.contactTag.create({ data: { contactId: c1.contactId, tagId: tag.id } });

    const ticket = (conv: { id: string }, opened: string, closed: string | null, departmentId: string, assignedToId: string | null) =>
      ctx.prisma.ticket.create({
        data: { conversationId: conv.id, openedAt: at(opened), closedAt: closed ? at(closed) : null, departmentId, assignedToId },
      });
    const add = (t: { id: string; conversationId: string }, time: string, direction: "IN" | "OUT", extra: object = {}) =>
      ctx.prisma.message.create({
        data: {
          conversationId: t.conversationId,
          ticketId: t.id,
          direction,
          type: "TEXT",
          text: "x",
          status: direction === "IN" ? "RECEIVED" : "SENT",
          createdAt: at(time),
          ...extra,
        },
      });

    // Chamado A: 1ª espera 10 min, fechado em 2h.
    const a = await ticket(c1, "2026-12-01T09:00:00", "2026-12-01T11:00:00", renov.id, agent.id);
    await add(a, "2026-12-01T09:00:00", "IN");
    await add(a, "2026-12-01T09:10:00", "OUT", { authorId: agent.id });
    await add(a, "2026-12-01T09:20:00", "OUT", { isNote: true }); // nota não conta
    // Chamado B: 1ª espera 30 min, ainda aberto.
    const b = await ticket(c2, "2026-12-01T14:00:00", null, sinistro.id, null);
    await add(b, "2026-12-01T14:00:00", "IN");
    await add(b, "2026-12-01T14:00:01", "OUT", { isBot: true });
    await add(b, "2026-12-01T14:30:00", "OUT", { authorId: admin.id });
    // Chamado C (mesmo contato de A), 02/12: 1ª espera 50 min, fechado em 4h.
    const c = await ticket(c1, "2026-12-02T08:00:00", "2026-12-02T12:00:00", renov.id, agent.id);
    await add(c, "2026-12-02T08:00:00", "IN");
    await add(c, "2026-12-02T08:50:00", "OUT", { authorId: agent.id });
    // Fora do período.
    const old = await ticket(c1, "2026-11-01T08:00:00", "2026-11-01T09:00:00", renov.id, agent.id);
    await add(old, "2026-11-01T08:00:00", "IN");
    return { renov, sinistro, tag };
  }

  const period = "from=2026-12-01&to=2026-12-02";

  it("resume o período com média, mediana, dias e departamentos", async () => {
    await seed();
    const res = await req("GET", `/stats/summary?${period}`);
    expect(res.statusCode).toBe(200);
    const s = res.json<StatsSummary>();
    expect(s.opened).toBe(3);
    expect(s.closed).toBe(2);
    expect(s.contacts).toBe(2);
    expect(s.messages).toEqual({ total: 7, sent: 4, received: 3 });
    expect(s.firstWait).toEqual({ mean: 30 * MIN, median: 30 * MIN, count: 3 });
    expect(s.handle).toEqual({ mean: 3 * 60 * MIN, median: 3 * 60 * MIN, count: 2 });
    expect(s.daily).toEqual([
      { date: "2026-12-01", opened: 2, closed: 1, sent: 3, received: 2 },
      { date: "2026-12-02", opened: 1, closed: 1, sent: 1, received: 1 },
    ]);
    const renov = s.departments.find((d) => d.name === "RENOVAÇÃO DE SEGURO")!;
    expect(renov).toMatchObject({ opened: 2, closed: 2 });
    expect(renov.firstWait.mean).toBe(30 * MIN);
    expect(s.agents.find((a) => a.name === "Ana")).toMatchObject({ opened: 2, closed: 2 });
    expect(s.agents.find((a) => a.name === "Sem atendente")).toMatchObject({ opened: 1 });
  });

  it("filtra por departamento, atendente, tag e número", async () => {
    const { sinistro, tag } = await seed();
    const sum = async (q: string) => (await req("GET", `/stats/summary?${period}&${q}`)).json<StatsSummary>();
    expect((await sum(`departmentId=${sinistro.id}`)).opened).toBe(1);
    expect((await sum(`userId=${agent.id}`)).opened).toBe(2);
    expect((await sum(`tagId=${tag.id}`)).contacts).toBe(1);
    expect((await sum(`connectionId=${connectionId}`)).opened).toBe(3);
    const other = await ctx.prisma.connection.create({ data: { name: "Outro" } });
    expect((await sum(`connectionId=${other.id}`)).opened).toBe(0);
  });

  it("cada número abre a lista dos chamados que o formam", async () => {
    await seed();
    const list = async (metric: string) =>
      (await req("GET", `/stats/tickets?${period}&metric=${metric}`)).json<{ tickets: StatsTicketRow[] }>().tickets;
    expect(await list("opened")).toHaveLength(3);
    const closed = await list("closed");
    expect(closed).toHaveLength(2);
    expect(closed.every((t) => t.handleMs != null && t.closedAt)).toBe(true);
    expect((await list("firstWait")).map((t) => t.firstWaitMs).sort()).toEqual([10 * MIN, 30 * MIN, 50 * MIN].sort());
    expect((await req("GET", `/stats/tickets?${period}&metric=xyz`)).statusCode).toBe(400);
  });

  it("valida o período", async () => {
    expect((await req("GET", "/stats/summary?from=2026-12-05&to=2026-12-01")).statusCode).toBe(400);
    expect((await req("GET", "/stats/summary?from=ontem&to=2026-12-01")).statusCode).toBe(400);
  });

  it("exporta CSV e XLSX por chamado, sem virar fórmula", async () => {
    await seed();
    const csv = await req("GET", `/stats/export?${period}&format=csv`);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain("chamados_2026-12-01_a_2026-12-02.csv");
    const lines = csv.body.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines).toHaveLength(4); // cabeçalho + 3 chamados
    expect(lines[0]).toContain("Protocolo;Situação");
    expect(csv.body).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv.body).not.toMatch(/;=HYPERLINK/);

    const xlsx = await req("GET", `/stats/export?${period}&format=xlsx`);
    expect(xlsx.statusCode).toBe(200);
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe("PK");
    expect((await req("GET", `/stats/export?${period}&format=pdf`)).statusCode).toBe(400);
  });

  it("painel Agora: online, chamados por atendente e fila por departamento", async () => {
    await seed();
    await req("GET", "/conversations", undefined, agent.cookie); // Ana está com o painel aberto
    const now = (await req("GET", "/stats/now")).json();
    const ana = now.agents.find((a: { name: string }) => a.name === "Ana");
    expect(ana.online).toBe(true);
    expect(now.openTotal).toBe(1);
    expect(now.unassignedTotal).toBe(1);
    expect(now.queue).toEqual([{ departmentId: expect.any(String), name: "ASSISTÊNCIA/GUINCHO/SINISTRO", count: 1 }]);
  });

  it("chamados parados: lista, configuração e aviso para o administrador", async () => {
    await receive("Oi");
    const t = await ctx.prisma.ticket.findFirstOrThrow();
    await ctx.prisma.ticket.update({ where: { id: t.id }, data: { openedAt: new Date(Date.now() - 30 * 3600 * 1000) } });

    let aged = (await req("GET", "/stats/aged")).json();
    expect(aged.agedHours).toBe(24);
    expect(aged.tickets).toHaveLength(1);
    expect((await req("GET", "/notifications")).json().agedTickets).toBe(1);
    expect((await req("GET", "/notifications", undefined, agent.cookie)).json().agedTickets).toBeUndefined();

    expect((await req("PUT", "/stats/settings", { agedHours: 48 })).statusCode).toBe(200);
    aged = (await req("GET", "/stats/aged")).json();
    expect(aged.tickets).toHaveLength(0);
    expect((await req("PUT", "/stats/settings", { agedHours: 0 })).statusCode).toBe(400);
  });

  it("só administradores veem as estatísticas", async () => {
    for (const url of [`/stats/summary?${period}`, `/stats/tickets?${period}&metric=opened`, `/stats/export?${period}&format=csv`, "/stats/now", "/stats/aged", "/stats/settings"]) {
      expect((await req("GET", url, undefined, agent.cookie)).statusCode, url).toBe(403);
      expect((await ctx.app.inject({ method: "GET", url: `/api${url}` })).statusCode, url).toBe(401);
    }
    expect((await req("PUT", "/stats/settings", { agedHours: 5 }, agent.cookie)).statusCode).toBe(403);
  });
});
