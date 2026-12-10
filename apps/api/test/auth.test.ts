import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";
import { bootstrapAdmin, bootstrapTeam, INITIAL_TEAM } from "../src/modules/users/service.js";

let ctx: Ctx;
beforeAll(async () => {
  ctx = await setupApp();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
});

describe("login", () => {
  it("entra com e-mail e senha corretos e devolve cookie httpOnly", async () => {
    await createUser(ctx.prisma, { email: "ana@quadrata.com" });
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "  ANA@quadrata.com ", password: "senha-segura-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe("ana@quadrata.com");
    expect(res.json().user.passwordHash).toBeUndefined();
    const cookie = res.cookies.find((c) => c.name === "wq_session");
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("Lax");
  });

  it("recusa senha errada e e-mail inexistente com a mesma mensagem", async () => {
    await createUser(ctx.prisma, { email: "ana@quadrata.com" });
    const wrong = await ctx.app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "ana@quadrata.com", password: "errada123" },
    });
    const missing = await ctx.app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "ninguem@quadrata.com", password: "errada123" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(missing.statusCode).toBe(401);
    expect(wrong.json().error).toBe(missing.json().error);
  });

  it("recusa usuário desativado", async () => {
    await createUser(ctx.prisma, { email: "ana@quadrata.com", active: false });
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "ana@quadrata.com", password: "senha-segura-1" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toMatch(/desativado/);
  });

  it("guarda a senha com hash argon2, nunca em texto", async () => {
    const u = await createUser(ctx.prisma, { email: "ana@quadrata.com" });
    expect(u.passwordHash).toMatch(/^\$argon2id\$/);
    expect(u.passwordHash).not.toContain("senha-segura-1");
  });
});

describe("sessão", () => {
  it("/auth/me exige login", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/auth/me" });
    expect(res.statusCode).toBe(401);
  });

  it("/auth/me devolve o usuário logado", async () => {
    await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
    const cookie = await login(ctx.app, "ana@quadrata.com");
    const res = await ctx.app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.name).toBe("Ana");
  });

  it("cookie adulterado é recusado", async () => {
    const res = await ctx.app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: "wq_session=abc.def.ghi" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("logout limpa o cookie", async () => {
    const res = await ctx.app.inject({ method: "POST", url: "/api/auth/logout" });
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.find((c) => c.name === "wq_session");
    expect(cookie?.value).toBe("");
  });

  it("trocar a própria senha exige a senha atual e derruba as outras sessões", async () => {
    await createUser(ctx.prisma, { email: "ana@quadrata.com" });
    const other = await login(ctx.app, "ana@quadrata.com");
    const cookie = await login(ctx.app, "ana@quadrata.com");

    const wrong = await ctx.app.inject({
      method: "POST",
      url: "/api/auth/password",
      headers: { cookie },
      payload: { currentPassword: "errada", newPassword: "nova-senha-123" },
    });
    expect(wrong.statusCode).toBe(400);

    const ok = await ctx.app.inject({
      method: "POST",
      url: "/api/auth/password",
      headers: { cookie },
      payload: { currentPassword: "senha-segura-1", newPassword: "nova-senha-123" },
    });
    expect(ok.statusCode).toBe(200);
    const renewed = ok.cookies.find((c) => c.name === "wq_session")!.value;

    const oldSession = await ctx.app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: other } });
    expect(oldSession.statusCode).toBe(401);
    const newSession = await ctx.app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `wq_session=${renewed}` },
    });
    expect(newSession.statusCode).toBe(200);
    await login(ctx.app, "ana@quadrata.com", "nova-senha-123");
  });
});

describe("primeiro administrador", () => {
  it("é criado quando o banco está vazio", async () => {
    const r = await bootstrapAdmin(ctx.prisma, { email: "Chefe@Quadrata.com", password: "admin12345", name: "Chefe" });
    expect(r).toBe("created");
    const u = await ctx.prisma.user.findUniqueOrThrow({ where: { email: "chefe@quadrata.com" } });
    expect(u.role).toBe("ADMIN");
  });

  it("não é recriado se já houver usuários", async () => {
    await createUser(ctx.prisma, { email: "ana@quadrata.com" });
    const r = await bootstrapAdmin(ctx.prisma, { email: "x@y.com", password: "admin12345", name: "X" });
    expect(r).toBe("skipped");
    expect(await ctx.prisma.user.count()).toBe(1);
  });
});

describe("equipe inicial", () => {
  const pass = "senha-da-equipe-1";

  it("cria como atendentes quem ainda não existe e eles entram com a senha inicial", async () => {
    await createUser(ctx.prisma, { email: "pamela@quadrataseguros.com", name: "Pamela", password: "senha-propria-1" });
    const created = await bootstrapTeam(ctx.prisma, pass);
    expect(created).toEqual(INITIAL_TEAM.filter((m) => !m.email.startsWith("pamela")).map((m) => m.name));
    const manu = await ctx.prisma.user.findUniqueOrThrow({ where: { email: "manuella@quadrataseguros.com" } });
    expect(manu).toMatchObject({ name: "Manuella", role: "AGENT", active: true });
    await login(ctx.app, "lillyan@quadrataseguros.com", pass);
    // Quem já existia mantém a própria senha.
    await login(ctx.app, "pamela@quadrataseguros.com", "senha-propria-1");
    // Segunda subida não muda nada.
    expect(await bootstrapTeam(ctx.prisma, pass)).toEqual([]);
  });

  it("sem a variável não faz nada; senha curta é recusada", async () => {
    expect(await bootstrapTeam(ctx.prisma, undefined)).toEqual([]);
    expect(await ctx.prisma.user.count()).toBe(0);
    await expect(bootstrapTeam(ctx.prisma, "curta")).rejects.toThrow();
  });
});

describe("proteção contra força bruta", () => {
  it("bloqueia depois do limite de tentativas por minuto", async () => {
    const { buildApp } = await import("../src/app.js");
    const { loadEnv } = await import("../src/env.js");
    const app = await buildApp(loadEnv({ ...process.env, LOGIN_RATE_LIMIT: "3" }), ctx.prisma);
    const attempt = () =>
      app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "a@b.com", password: "x" } });
    for (let i = 0; i < 3; i++) expect((await attempt()).statusCode).toBe(401);
    const blocked = await attempt();
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toMatch(/Muitas tentativas/);
    await app.close();
  });
});
