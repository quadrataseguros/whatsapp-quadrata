import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fillQuickReply } from "@wq/shared";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

let ctx: Ctx;
let cookie: string;

beforeAll(async () => {
  ctx = await setupApp();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  cookie = await login(ctx.app, "ana@quadrata.com");
});

const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });

describe("convite do app", () => {
  it("fica bem com e sem nome do cliente", () => {
    const t = "Olá, {nome}! Convido você";
    expect(fillQuickReply(t, { contactName: "Maria Lima" })).toBe("Olá, Maria! Convido você");
    expect(fillQuickReply(t, { contactName: null })).toBe("Olá! Convido você");
  });
});

describe("respostas rápidas", () => {
  it("atendente cria, lista, edita e apaga", async () => {
    const created = await req("POST", "/quick-replies", { shortcut: "/BomDia", text: "Bom dia, {nome}! Em que posso ajudar?" });
    expect(created.statusCode).toBe(201);
    expect(created.json().quickReply).toMatchObject({ shortcut: "bomdia", createdBy: "Ana" });

    const id = created.json().quickReply.id;
    const edited = await req("PUT", `/quick-replies/${id}`, { shortcut: "bomdia", text: "Bom dia!" });
    expect(edited.json().quickReply.text).toBe("Bom dia!");

    expect((await req("GET", "/quick-replies")).json().quickReplies).toHaveLength(1);
    expect((await req("DELETE", `/quick-replies/${id}`)).statusCode).toBe(200);
    expect((await req("GET", "/quick-replies")).json().quickReplies).toHaveLength(0);
  });

  it("não aceita atalho repetido nem com espaço", async () => {
    await req("POST", "/quick-replies", { shortcut: "pix", text: "Chave PIX: ..." });
    expect((await req("POST", "/quick-replies", { shortcut: "PIX", text: "x" })).statusCode).toBe(409);
    const bad = await req("POST", "/quick-replies", { shortcut: "bom dia", text: "x" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/sem espaços/);
  });

  it("exige login", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/api/quick-replies" })).statusCode).toBe(401);
  });

  it("troca {nome} pelo primeiro nome do cliente e {atendente} pelo atendente", () => {
    const t = "Olá {nome}, aqui é {atendente} da Quadrata!";
    expect(fillQuickReply(t, { contactName: "Carlos Mendes", agentName: "Fabricio" })).toBe(
      "Olá Carlos, aqui é Fabricio da Quadrata!",
    );
    // Contato só com número: não coloca o número no lugar do nome.
    expect(fillQuickReply("Olá {nome}, tudo bem?", { contactName: "+55 11 99999-0000" })).toBe("Olá, tudo bem?");
  });
});
