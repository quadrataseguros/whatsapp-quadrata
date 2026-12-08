import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

let ctx: Ctx;
let admin: string;
let ana: { id: string; cookie: string };
let contactId: string;
const DEFAULT_STAGES = ["Novo lead", "Em cotação", "Proposta enviada", "Fechado", "Perdido"];

beforeAll(async () => {
  ctx = await setupApp();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await ctx.prisma.pipelineStage.deleteMany();
  await ctx.prisma.pipelineStage.createMany({ data: DEFAULT_STAGES.map((name, i) => ({ name, position: i + 1 })) });
  await createUser(ctx.prisma, { email: "admin@quadrata.com", name: "Admin", role: "ADMIN" });
  const a = await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  admin = await login(ctx.app, "admin@quadrata.com");
  ana = { id: a.id, cookie: await login(ctx.app, "ana@quadrata.com") };
  contactId = (await ctx.prisma.contact.create({ data: { waId: "5511988887777", phone: "5511988887777", name: "Maria" } })).id;
});

const req = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, cookie = ana.cookie) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });

async function board() {
  return (await req("GET", "/pipeline")).json() as {
    stages: { id: string; name: string }[];
    deals: { id: string; title: string; stageId: string }[];
  };
}

async function newDeal(title: string, extra: object = {}) {
  const res = await req("POST", "/deals", { title, contactId, ...extra });
  expect(res.statusCode).toBe(201);
  return res.json().deal as { id: string; stageId: string; owner: { id: string } | null; valueCents: number | null };
}

describe("funil", () => {
  it("vem com as etapas padrão e cria negócio na primeira etapa, com o criador como responsável", async () => {
    const { stages } = await board();
    expect(stages.map((s) => s.name)).toEqual(DEFAULT_STAGES);
    const d = await newDeal("Seguro auto Corolla", { valueCents: 250000 });
    expect(d.stageId).toBe(stages[0]!.id);
    expect(d.owner?.id).toBe(ana.id);
    expect(d.valueCents).toBe(250000);
  });

  it("arrastar muda de etapa, ordena a coluna e registra no histórico", async () => {
    const { stages } = await board();
    const a = await newDeal("Negócio A");
    const b = await newDeal("Negócio B");
    const c = await newDeal("Negócio C");
    const quoting = stages[1]!.id;

    await req("POST", `/deals/${b.id}/move`, { stageId: quoting, index: 0 });
    await req("POST", `/deals/${c.id}/move`, { stageId: quoting, index: 0 });
    // Reordena dentro da mesma coluna: A vai para o topo de "Novo lead" (já está sozinho).
    await req("POST", `/deals/${a.id}/move`, { stageId: quoting, index: 1 });

    const after = await board();
    const column = after.deals.filter((d) => d.stageId === quoting).map((d) => d.title);
    expect(column).toEqual(["Negócio C", "Negócio A", "Negócio B"]);

    const events = (await req("GET", `/deals/${a.id}/events`)).json().events;
    expect(events.map((e: { type: string }) => e.type)).toEqual(["DEAL_CREATED", "STAGE_CHANGED"]);
    expect(events[1]).toMatchObject({ fromStage: "Novo lead", toStage: "Em cotação", actorName: "Ana" });

    // Mover dentro da mesma etapa não gera evento de mudança de etapa.
    await req("POST", `/deals/${a.id}/move`, { stageId: quoting, index: 0 });
    expect((await req("GET", `/deals/${a.id}/events`)).json().events).toHaveLength(2);
  });

  it("filtra meus negócios", async () => {
    await newDeal("Meu");
    await newDeal("Sem dono", { ownerId: null });
    expect((await req("GET", "/pipeline?owner=me")).json().deals.map((d: { title: string }) => d.title)).toEqual(["Meu"]);
  });

  it("só o responsável ou admin exclui o negócio", async () => {
    const d = await newDeal("Do admin", { ownerId: null });
    expect((await req("DELETE", `/deals/${d.id}`)).statusCode).toBe(403);
    expect((await req("DELETE", `/deals/${d.id}`, undefined, admin)).statusCode).toBe(200);
  });
});

describe("etapas", () => {
  it("atendente não mexe nas etapas", async () => {
    expect((await req("POST", "/pipeline/stages", { name: "Vistoria" })).statusCode).toBe(403);
  });

  it("admin cria, renomeia, reordena e exclui etapa vazia", async () => {
    const created = await req("POST", "/pipeline/stages", { name: "Vistoria" }, admin);
    expect(created.statusCode).toBe(201);
    const vistoria = created.json().stage.id;
    await req("PUT", `/pipeline/stages/${vistoria}`, { name: "Vistoria agendada" }, admin);

    const { stages } = await board();
    const ids = stages.map((s) => s.id);
    const reordered = [ids[0]!, vistoria, ...ids.slice(1).filter((id) => id !== vistoria)];
    const res = await req("PUT", "/pipeline/stages/order", { ids: reordered }, admin);
    expect(res.json().stages.map((s: { name: string }) => s.name)[1]).toBe("Vistoria agendada");
    expect((await req("PUT", "/pipeline/stages/order", { ids: ids.slice(1) }, admin)).statusCode).toBe(400);

    expect((await req("DELETE", `/pipeline/stages/${vistoria}`, undefined, admin)).statusCode).toBe(200);
  });

  it("não exclui etapa com negócios", async () => {
    const d = await newDeal("Preso");
    const res = await req("DELETE", `/pipeline/stages/${d.stageId}`, undefined, admin);
    expect(res.statusCode).toBe(409);
  });
});
