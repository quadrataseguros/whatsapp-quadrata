import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

/** Arena falsa: guarda as vendas pela origem, como a de verdade. */
type Call = { method: string; origin: string; body: Record<string, unknown> | null };
const calls: Call[] = [];
const arenaSales = new Map<string, Record<string, unknown>>();
let failNext: { status: number; erro?: string } | "network" | null = null;

async function fakeArena(url: string, init: RequestInit): Promise<Response> {
  if (failNext === "network") {
    failNext = null;
    throw new TypeError("fetch failed");
  }
  if (failNext) {
    const f = failNext;
    failNext = null;
    return new Response(JSON.stringify({ erro: f.erro ?? "erro" }), { status: f.status });
  }
  expect((init.headers as Record<string, string>).authorization).toBe("Bearer chave-arena-teste");
  const origin = url.split("/api/integracao/vendas/")[1]!;
  const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
  calls.push({ method: String(init.method), origin, body });
  if (init.method === "PUT") arenaSales.set(origin, body!);
  if (init.method === "DELETE") arenaSales.delete(origin);
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}

let ctx: Ctx;
let admin: string;
let ana: { id: string; cookie: string };
let contactId: string;
let stage: Record<"LEAD" | "QUOTE" | "PROPOSAL" | "ISSUED" | "REFUSED", string>;

const STAGES = [
  ["Lead", "LEAD"],
  ["Cotação", "QUOTE"],
  ["Proposta enviada", "PROPOSAL"],
  ["Apólice emitida", "ISSUED"],
  ["Recusada", "REFUSED"],
] as const;

const SALE = { insurer: "PORTO", product: "auto", saleType: "NEW", netPremiumCents: 213455, commissionPct: 15.5 };

beforeAll(async () => {
  process.env.ARENA_URL = "https://arena.exemplo.com.br/";
  process.env.ARENA_INTEGRATION_KEY = "chave-arena-teste";
  ctx = await setupApp({ arenaFetch: fakeArena });
});
afterAll(async () => {
  delete process.env.ARENA_URL;
  delete process.env.ARENA_INTEGRATION_KEY;
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  calls.length = 0;
  arenaSales.clear();
  failNext = null;
  await ctx.prisma.pipelineStage.deleteMany();
  for (const [i, [name, kind]] of STAGES.entries()) {
    await ctx.prisma.pipelineStage.create({ data: { name, kind, position: i + 1 } });
  }
  stage = Object.fromEntries((await ctx.prisma.pipelineStage.findMany()).map((s) => [s.kind, s.id])) as typeof stage;
  const adm = await createUser(ctx.prisma, { email: "admin@quadrata.com", name: "Admin", role: "ADMIN" });
  const a = await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  await ctx.prisma.user.update({ where: { id: a.id }, data: { arenaSeller: "anaclara" } });
  void adm;
  admin = await login(ctx.app, "admin@quadrata.com");
  ana = { id: a.id, cookie: await login(ctx.app, "ana@quadrata.com") };
  contactId = (await ctx.prisma.contact.create({ data: { waId: "5511988887777", phone: "5511988887777", name: "Maria Souza" } })).id;
  await ctx.app.inject({ method: "PUT", url: "/api/integrations/arena", headers: { cookie: admin }, payload: { enabled: true } });
});

const req = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, cookie = ana.cookie) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });

async function newDeal(extra: object = {}) {
  const res = await req("POST", "/deals", { title: "Seguro auto Corolla", contactId, ...extra });
  expect(res.statusCode).toBe(201);
  return res.json().deal as { id: string };
}
const move = (id: string, stageId: string) => req("POST", `/deals/${id}/move`, { stageId, index: 0 });
const outbox = (id: string) => ctx.prisma.arenaOutbox.findUnique({ where: { dealId: id } });

describe("funil → Arena", () => {
  it("não deixa entrar em Proposta enviada sem os dados da venda", async () => {
    const d = await newDeal();
    const res = await move(d.id, stage.PROPOSAL);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("seguradora");
    expect(res.json().error).toContain("prêmio líquido");
    expect(await outbox(d.id)).toBeNull();
  });

  it("ao entrar em Proposta enviada, a venda vai para a Arena só com nome, seguradora, produto e valores", async () => {
    const d = await newDeal();
    expect((await req("PATCH", `/deals/${d.id}`, SALE)).statusCode).toBe(200);
    expect((await move(d.id, stage.QUOTE)).statusCode).toBe(200);
    expect(await outbox(d.id)).toBeNull(); // Cotação não conta
    expect((await move(d.id, stage.PROPOSAL)).statusCode).toBe(200);

    expect(await ctx.app.arena.processDue()).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("PUT");
    expect(calls[0]!.origin).toBe(`wq-${d.id}`);
    const body = calls[0]!.body!;
    expect(body).toMatchObject({
      vendedora: "anaclara",
      produto: "auto",
      seguradora: "PORTO",
      tipo: "novo",
      cliente: "Maria Souza",
      valor: 2134.55,
      percentual: 15.5,
      credito: null,
    });
    expect(body.data).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(JSON.stringify(body)).not.toContain("5511988887777");
    expect((await outbox(d.id))!.status).toBe("SENT");

    const card = (await req("GET", `/deals/${d.id}`)).json().deal;
    expect(card.arena).toMatchObject({ action: "UPSERT", status: "SENT" });
    expect(card.sale).toMatchObject({ insurer: "PORTO", product: "auto", netPremiumCents: 213455, commissionPct: 15.5 });
  });

  it("repetir o envio não duplica: editar valores atualiza a mesma venda", async () => {
    const d = await newDeal({ ...SALE, stageId: stage.PROPOSAL });
    await ctx.app.arena.processDue();
    await req("PATCH", `/deals/${d.id}`, { netPremiumCents: 300000 });
    await ctx.app.arena.processDue();
    await ctx.app.arena.retryFailed();
    expect(calls.map((c) => c.origin)).toEqual([`wq-${d.id}`, `wq-${d.id}`]);
    expect(arenaSales.size).toBe(1);
    expect(arenaSales.get(`wq-${d.id}`)!.valor).toBe(3000);
  });

  it("não deixa apagar os dados da venda enquanto ela está na Arena", async () => {
    const d = await newDeal({ ...SALE, stageId: stage.PROPOSAL });
    const res = await req("PATCH", `/deals/${d.id}`, { insurer: null });
    expect(res.statusCode).toBe(400);
  });

  it("ao ir para Recusada, a venda sai da Arena", async () => {
    const d = await newDeal({ ...SALE, stageId: stage.PROPOSAL });
    await ctx.app.arena.processDue();
    expect(arenaSales.size).toBe(1);
    await move(d.id, stage.REFUSED);
    await ctx.app.arena.processDue();
    expect(calls.at(-1)!.method).toBe("DELETE");
    expect(arenaSales.size).toBe(0);
    expect(await outbox(d.id)).toMatchObject({ action: "REMOVE", status: "SENT" });
  });

  it("saiu antes de ser enviada: não manda nada", async () => {
    const d = await newDeal({ ...SALE, stageId: stage.PROPOSAL });
    await move(d.id, stage.REFUSED);
    expect(await ctx.app.arena.processDue()).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("excluir o cartão também tira a venda da Arena", async () => {
    const d = await newDeal({ ...SALE, stageId: stage.PROPOSAL });
    await ctx.app.arena.processDue();
    expect((await req("DELETE", `/deals/${d.id}`)).statusCode).toBe(200);
    await ctx.app.arena.processDue();
    expect(arenaSales.size).toBe(0);
  });

  it("Arena fora do ar: fica na fila e tenta de novo depois", async () => {
    const d = await newDeal({ ...SALE, stageId: stage.PROPOSAL });
    failNext = "network";
    await ctx.app.arena.processDue();
    let row = await outbox(d.id);
    expect(row).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(row!.lastError).toContain("fora do ar");
    expect(row!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    // Antes da hora não tenta.
    expect(await ctx.app.arena.processDue()).toBe(0);
    await ctx.prisma.arenaOutbox.update({ where: { dealId: d.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    failNext = { status: 503 };
    await ctx.app.arena.processDue();
    expect((await outbox(d.id))!.attempts).toBe(2);
    await ctx.prisma.arenaOutbox.update({ where: { dealId: d.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await ctx.app.arena.processDue();
    row = await outbox(d.id);
    expect(row).toMatchObject({ status: "SENT", lastError: null });
    expect(arenaSales.size).toBe(1);
  });

  it("erro de dado na Arena não repete; responsável sem vendedora volta sozinho quando o admin liga", async () => {
    const bia = await createUser(ctx.prisma, { email: "bia@quadrata.com", name: "Bia" });
    const d = await newDeal({ ...SALE, stageId: stage.PROPOSAL, ownerId: bia.id });
    await ctx.app.arena.processDue();
    const row = await outbox(d.id);
    expect(row!.status).toBe("FAILED");
    expect(row!.lastError).toContain("vendedora da Arena");
    expect(calls).toHaveLength(0);

    const res = await req("PATCH", `/users/${bia.id}`, { arenaSeller: "alana" }, admin);
    expect(res.statusCode).toBe(200);
    expect(res.json().user.arenaSeller).toBe("alana");
    await ctx.app.arena.processDue();
    expect(arenaSales.get(`wq-${d.id}`)!.vendedora).toBe("alana");

    failNext = { status: 400, erro: "Seguradora inválida." };
    await req("PATCH", `/deals/${d.id}`, { insurer: "AZUL" });
    await ctx.app.arena.processDue();
    expect(await outbox(d.id)).toMatchObject({ status: "FAILED", lastError: "Arena respondeu 400: Seguradora inválida." });
  });

  it("consórcio vai pelo valor do crédito, na Porto", async () => {
    const d = await newDeal({ product: "consorcio", saleType: "NEW", creditCents: 10_000_000, stageId: stage.PROPOSAL });
    await ctx.app.arena.processDue();
    expect(arenaSales.get(`wq-${d.id}`)).toMatchObject({ produto: "consorcio", seguradora: "PORTO", valor: 0, credito: 100000 });
  });

  it("interruptor desligado: registra, mas não envia; ao ligar, envia", async () => {
    await req("PUT", "/integrations/arena", { enabled: false }, admin);
    const d = await newDeal({ ...SALE, stageId: stage.PROPOSAL });
    expect(await ctx.app.arena.processDue()).toBe(0);
    const status = (await req("GET", "/integrations/arena", undefined, admin)).json();
    expect(status).toMatchObject({ enabled: false, configured: true, host: "arena.exemplo.com.br", counts: { pending: 1 } });
    await req("PUT", "/integrations/arena", { enabled: true }, admin);
    await ctx.app.arena.processDue();
    expect(arenaSales.has(`wq-${d.id}`)).toBe(true);
  });

  it("só administrador vê e mexe no interruptor", async () => {
    expect((await req("GET", "/integrations/arena")).statusCode).toBe(403);
    expect((await req("PUT", "/integrations/arena", { enabled: false })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "GET", url: "/api/integrations/arena" })).statusCode).toBe(401);
  });

  it("cada papel fica em uma etapa só", async () => {
    const res = await req("PUT", `/pipeline/stages/${stage.LEAD}`, { name: "Lead novo", kind: "PROPOSAL" }, admin);
    expect(res.statusCode).toBe(200);
    const stages = await ctx.prisma.pipelineStage.findMany({ where: { kind: "PROPOSAL" } });
    expect(stages.map((s) => s.id)).toEqual([stage.LEAD]);
  });
});
