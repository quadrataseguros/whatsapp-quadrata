import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DigisacJob } from "@wq/shared";
import { normalizeDigisacUrl, type FetchLike } from "../src/modules/digisac/client.js";
import { phoneFromDigisac, shortcutFrom } from "../src/modules/digisac/importer.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

let ctx: Ctx;
let admin: string;
let agent: string;
const TOKEN = "token-secreto-do-digisac-123";

/** Digisac de mentira: 3 páginas de contatos, tags e respostas rápidas. */
function fakeDigisac(opts: { status?: number } = {}) {
  const calls: string[] = [];
  const contacts = [
    { id: "c1", name: "Carlos WhatsApp", internalName: "Carlos Silva", data: { number: "5511999990001" }, tags: [{ id: "t1", label: "Lead - Auto" }] },
    { id: "c2", name: "Bia", data: { number: "5511999990002" }, tagIds: ["t2"] },
    { id: "c3", name: "Bia de novo", data: { number: "5511999990002" }, tags: [{ id: "t1", label: "Lead - Auto" }] }, // duplicado
    { id: "c4", name: "Grupo família", data: { number: "120363025@g.us" } },
    { id: "c5", name: "Já existe", internalName: "Nome do Digisac", data: { number: "5511988887777", email: "ja@existe.com" }, tags: [{ id: "t2", label: "Renovação" }] },
  ];
  const pages = [contacts.slice(0, 2), contacts.slice(2, 4), contacts.slice(4)];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push(url);
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    if (opts.status) return { ok: false, status: opts.status, json: async () => ({}) };
    const u = new URL(url);
    const page = Number(u.searchParams.get("page"));
    let body: unknown;
    if (u.pathname.endsWith("/tags")) body = { data: [{ id: "t1", label: "Lead - Auto", color: "#FF0000" }, { id: "t2", label: "Renovação", color: "#00ff00" }], lastPage: 1 };
    else if (u.pathname.endsWith("/quick-replies"))
      body = { data: [{ title: "Dados Pix", text: "Nossa chave PIX é o CNPJ." }, { title: "Bom dia", text: "Bom dia, {nome}! Aqui é {atendente} da Quadrata Seguros. Em que posso ajudar?" }], lastPage: 1 };
    else body = { data: pages[page - 1] ?? [], lastPage: 3, currentPage: page };
    return { ok: true, status: 200, json: async () => body };
  };
  return { fetchImpl, calls };
}

beforeAll(async () => {
  ctx = await setupApp();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await createUser(ctx.prisma, { email: "admin@quadrata.com", role: "ADMIN" });
  await createUser(ctx.prisma, { email: "ana@quadrata.com" });
  admin = await login(ctx.app, "admin@quadrata.com");
  agent = await login(ctx.app, "ana@quadrata.com");
});

const req = (method: "GET" | "POST", url: string, payload?: object, cookie = admin) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });

async function run(fake = fakeDigisac()) {
  ctx.app.digisac.fetchImpl = fake.fetchImpl;
  const res = await req("POST", "/digisac/import", { baseUrl: "quadrataseguros.digisac.chat", token: TOKEN });
  expect(res.statusCode).toBe(202);
  const id = res.json<{ job: DigisacJob }>().job.id;
  await ctx.app.digisac.settle(id);
  return { id, job: (await req("GET", `/digisac/import/${id}`)).json<{ job: DigisacJob }>().job };
}
async function apply(id: string) {
  expect((await req("POST", `/digisac/import/${id}/apply`)).statusCode).toBe(200);
  await ctx.app.digisac.settle(id);
  return (await req("GET", `/digisac/import/${id}`)).json<{ job: DigisacJob }>().job;
}

describe("regras", () => {
  it("só aceita endereço de conta Digisac em https", () => {
    expect(normalizeDigisacUrl("quadrataseguros.digisac.chat")).toBe("https://quadrataseguros.digisac.chat");
    expect(normalizeDigisacUrl("https://quadrataseguros.digisac.chat/api/v1")).toBe("https://quadrataseguros.digisac.chat");
    expect(normalizeDigisacUrl("http://quadrataseguros.digisac.chat")).toBeNull();
    expect(normalizeDigisacUrl("https://evil.com/?x=digisac.chat")).toBeNull();
    expect(normalizeDigisacUrl("https://digisac.chat.evil.com")).toBeNull();
    expect(normalizeDigisacUrl("https://localhost:5432")).toBeNull();
  });

  it("padroniza telefone e descarta grupos", () => {
    expect(phoneFromDigisac("5511999990001")).toBe("5511999990001");
    expect(phoneFromDigisac("11 99999-0001")).toBe("5511999990001");
    expect(phoneFromDigisac("120363025@g.us")).toBeNull();
    expect(phoneFromDigisac("123")).toBeNull();
  });

  it("gera atalho de resposta rápida", () => {
    expect(shortcutFrom("Dados Pix")).toBe("dados-pix");
    expect(shortcutFrom("Cobrança - Boleto")).toBe("cobranca-boleto");
    expect(shortcutFrom("SUHAI - Opções resumidas")).toBe("suhai-opcoes-resumidas");
  });
});

describe("importação", () => {
  it("prévia não grava nada; depois importa contatos, tags e respostas sem sobrescrever o que a equipe editou", async () => {
    await ctx.prisma.contact.create({ data: { waId: "5511988887777", phone: "5511988887777", name: "Nome da equipe" } });
    await ctx.prisma.quickReply.create({ data: { shortcut: "bomdia", text: "Bom dia, {nome}! Aqui é {atendente} da Quadrata Seguros. Em que posso ajudar?" } });

    const { id, job } = await run();
    expect(job.status).toBe("ready");
    expect(job.preview!.contacts).toEqual({ remote: 5, new: 2, update: 1, unchanged: 0, duplicates: 1, invalid: 1 });
    expect(job.preview!.tags.new.sort()).toEqual(["Lead - Auto", "Renovação"]);
    expect(job.preview!.quickReplies).toEqual({ remote: 2, new: [{ shortcut: "dados-pix", title: "Dados Pix" }], skipped: 1 });
    expect(await ctx.prisma.contact.count()).toBe(1); // nada gravado ainda

    const done = await apply(id);
    expect(done.status).toBe("done");
    expect(done.result).toMatchObject({ contactsCreated: 2, contactsUpdated: 1, tagsCreated: 2, quickRepliesCreated: 1 });

    const carlos = await ctx.prisma.contact.findUniqueOrThrow({ where: { waId: "5511999990001" }, include: { tags: { include: { tag: true } } } });
    expect(carlos).toMatchObject({ name: "Carlos Silva", pushName: "Carlos WhatsApp", optIn: false });
    expect(carlos.tags.map((t) => t.tag.name)).toEqual(["Lead - Auto"]);
    const bia = await ctx.prisma.contact.findUniqueOrThrow({ where: { waId: "5511999990002" }, include: { tags: { include: { tag: true } } } });
    expect(bia.tags.map((t) => t.tag.name).sort()).toEqual(["Lead - Auto", "Renovação"]);
    const existing = await ctx.prisma.contact.findUniqueOrThrow({ where: { waId: "5511988887777" }, include: { tags: { include: { tag: true } } } });
    expect(existing).toMatchObject({ name: "Nome da equipe", email: "ja@existe.com" }); // nome da equipe mantido; e-mail vazio preenchido
    expect(existing.tags.map((t) => t.tag.name)).toEqual(["Renovação"]);
    expect((await ctx.prisma.tag.findFirstOrThrow({ where: { name: "Lead - Auto" } })).color).toBe("#ff0000");
    expect(await ctx.prisma.quickReply.findUnique({ where: { shortcut: "dados-pix" } })).not.toBeNull();
  });

  it("rodar de novo não duplica nada", async () => {
    const first = await run();
    await apply(first.id);
    const counts = async () => [await ctx.prisma.contact.count(), await ctx.prisma.tag.count(), await ctx.prisma.contactTag.count(), await ctx.prisma.quickReply.count()];
    const before = await counts();
    const second = await run();
    expect(second.job.preview!.contacts).toMatchObject({ new: 0, update: 0, unchanged: 3 });
    await apply(second.id);
    expect(await counts()).toEqual(before);
  });

  it("token recusado vira mensagem clara, sem o token na resposta", async () => {
    const { job } = await run(fakeDigisac({ status: 401 }));
    expect(job.status).toBe("error");
    expect(job.error).toContain("token");
    expect(JSON.stringify(job)).not.toContain(TOKEN);
  });

  it("endereço que não é do Digisac é recusado antes de qualquer chamada", async () => {
    const fake = fakeDigisac();
    ctx.app.digisac.fetchImpl = fake.fetchImpl;
    const res = await req("POST", "/digisac/import", { baseUrl: "https://example.com", token: TOKEN });
    expect(res.statusCode).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });

  it("só administradores", async () => {
    expect((await req("POST", "/digisac/import", { baseUrl: "x.digisac.chat", token: TOKEN }, agent)).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "POST", url: "/api/digisac/import", payload: {} })).statusCode).toBe(401);
  });
});
