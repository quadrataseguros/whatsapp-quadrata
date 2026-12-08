import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

let ctx: Ctx;
let adminCookie: string;
let adminId: string;

beforeAll(async () => {
  ctx = await setupApp();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  const admin = await createUser(ctx.prisma, { email: "admin@quadrata.com", role: "ADMIN", name: "Admin" });
  adminId = admin.id;
  adminCookie = await login(ctx.app, "admin@quadrata.com");
});

const newAgent = { name: "Bruno Lima", email: "bruno@quadrata.com", password: "senha-bruno-1" };

describe("cadastro de atendentes", () => {
  it("administrador cadastra atendente, que consegue entrar", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/users",
      headers: { cookie: adminCookie },
      payload: newAgent,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().user).toMatchObject({ name: "Bruno Lima", role: "AGENT", active: true });
    await login(ctx.app, "bruno@quadrata.com", "senha-bruno-1");
  });

  it("lista usuários sem expor hash de senha", async () => {
    await createUser(ctx.prisma, { email: "carla@quadrata.com" });
    const res = await ctx.app.inject({ method: "GET", url: "/api/users", headers: { cookie: adminCookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().users).toHaveLength(2);
    expect(res.body).not.toContain("argon2");
  });

  it("recusa e-mail duplicado", async () => {
    await createUser(ctx.prisma, { email: "bruno@quadrata.com" });
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/users",
      headers: { cookie: adminCookie },
      payload: { ...newAgent, email: "BRUNO@quadrata.com" },
    });
    expect(res.statusCode).toBe(409);
  });

  it("valida os campos e responde em português", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/users",
      headers: { cookie: adminCookie },
      payload: { name: "B", email: "invalido", password: "123" },
    });
    expect(res.statusCode).toBe(400);
    const { details } = res.json();
    expect(details.email).toContain("E-mail inválido");
    expect(details.password[0]).toMatch(/8 caracteres/);
  });

  it("atendente não pode listar nem cadastrar usuários", async () => {
    await createUser(ctx.prisma, { email: "carla@quadrata.com" });
    const cookie = await login(ctx.app, "carla@quadrata.com");
    const list = await ctx.app.inject({ method: "GET", url: "/api/users", headers: { cookie } });
    const create = await ctx.app.inject({ method: "POST", url: "/api/users", headers: { cookie }, payload: newAgent });
    expect(list.statusCode).toBe(403);
    expect(create.statusCode).toBe(403);
  });

  it("sem login, recusa", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/users" });
    expect(res.statusCode).toBe(401);
  });
});

describe("edição de usuários", () => {
  it("desativar derruba a sessão aberta do atendente na hora", async () => {
    const carla = await createUser(ctx.prisma, { email: "carla@quadrata.com" });
    const carlaCookie = await login(ctx.app, "carla@quadrata.com");
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `/api/users/${carla.id}`,
      headers: { cookie: adminCookie },
      payload: { active: false },
    });
    expect(res.statusCode).toBe(200);
    const me = await ctx.app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: carlaCookie } });
    expect(me.statusCode).toBe(401);
  });

  it("redefinir senha do atendente", async () => {
    const carla = await createUser(ctx.prisma, { email: "carla@quadrata.com" });
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `/api/users/${carla.id}`,
      headers: { cookie: adminCookie },
      payload: { password: "outra-senha-9" },
    });
    expect(res.statusCode).toBe(200);
    await login(ctx.app, "carla@quadrata.com", "outra-senha-9");
  });

  it("promover atendente a administrador", async () => {
    const carla = await createUser(ctx.prisma, { email: "carla@quadrata.com" });
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `/api/users/${carla.id}`,
      headers: { cookie: adminCookie },
      payload: { role: "ADMIN" },
    });
    expect(res.json().user.role).toBe("ADMIN");
  });

  it("administrador não pode se desativar nem tirar o próprio perfil", async () => {
    const off = await ctx.app.inject({
      method: "PATCH",
      url: `/api/users/${adminId}`,
      headers: { cookie: adminCookie },
      payload: { active: false },
    });
    const demote = await ctx.app.inject({
      method: "PATCH",
      url: `/api/users/${adminId}`,
      headers: { cookie: adminCookie },
      payload: { role: "AGENT" },
    });
    expect(off.statusCode).toBe(400);
    expect(demote.statusCode).toBe(400);
  });

  it("mantém pelo menos um administrador ativo", async () => {
    // Outro admin tenta rebaixar o único admin restante depois de ser o único.
    const second = await createUser(ctx.prisma, { email: "dani@quadrata.com", role: "ADMIN" });
    const daniCookie = await login(ctx.app, "dani@quadrata.com");
    const first = await ctx.app.inject({
      method: "PATCH",
      url: `/api/users/${adminId}`,
      headers: { cookie: daniCookie },
      payload: { active: false },
    });
    expect(first.statusCode).toBe(200);
    // Agora só Dani é admin ativo; ninguém pode desativá-la (nem ela mesma).
    const self = await ctx.app.inject({
      method: "PATCH",
      url: `/api/users/${second.id}`,
      headers: { cookie: daniCookie },
      payload: { active: false },
    });
    expect(self.statusCode).toBe(400);
  });

  it("usuário inexistente devolve 404", async () => {
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `/api/users/00000000-0000-0000-0000-000000000000`,
      headers: { cookie: adminCookie },
      payload: { name: "Fulano" },
    });
    expect(res.statusCode).toBe(404);
  });
});
