import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

/** Arena falsa: só a rota de sessão do painel embutido. */
const sessions: Array<{ auth: string; body: Record<string, string> }> = [];
let mode: "ok" | "down" | "refused" = "ok";

async function fakeArena(url: string, init: RequestInit): Promise<Response> {
  expect(url).toBe("https://arena.exemplo.com.br/api/integracao/sessao");
  if (mode === "down") throw new TypeError("fetch failed");
  if (mode === "refused") return new Response("{}", { status: 401 });
  const body = JSON.parse(String(init.body)) as Record<string, string>;
  sessions.push({ auth: (init.headers as Record<string, string>).authorization!, body });
  return new Response(JSON.stringify({ token: `tok-${body.role}-${body.vendedora ?? "x"}` }), { status: 200 });
}

let ctx: Ctx;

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
  sessions.length = 0;
  mode = "ok";
});

const embed = (cookie?: string) => ctx.app.inject({ method: "GET", url: "/api/arena/embed", headers: cookie ? { cookie } : {} });

describe("Arena embutida no Dashboard", () => {
  it("exige login", async () => {
    expect((await embed()).statusCode).toBe(401);
    expect(sessions).toHaveLength(0);
  });

  it("administrador entra como master", async () => {
    await createUser(ctx.prisma, { email: "admin@quadrata.com", name: "Admin", role: "ADMIN" });
    const res = await embed(await login(ctx.app, "admin@quadrata.com"));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ available: true, role: "master", url: "https://arena.exemplo.com.br/embed#t=tok-master-x" });
    expect(sessions[0]!.body).toEqual({ role: "master" });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("atendente ligada a uma vendedora entra como ela", async () => {
    const u = await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
    await ctx.prisma.user.update({ where: { id: u.id }, data: { arenaSeller: "anaclara" } });
    const res = await embed(await login(ctx.app, "ana@quadrata.com"));
    expect(res.json()).toMatchObject({ available: true, role: "equipe" });
    expect(sessions[0]!.body).toEqual({ role: "equipe", vendedora: "anaclara" });
  });

  it("atendente sem vínculo vê só o placar (monitor)", async () => {
    await createUser(ctx.prisma, { email: "bia@quadrata.com", name: "Bia" });
    const res = await embed(await login(ctx.app, "bia@quadrata.com"));
    expect(res.json()).toMatchObject({ available: true, role: "monitor" });
    expect(sessions[0]!.body).toEqual({ role: "monitor" });
  });

  it("a chave de integração nunca vai para o navegador", async () => {
    await createUser(ctx.prisma, { email: "admin@quadrata.com", name: "Admin", role: "ADMIN" });
    const res = await embed(await login(ctx.app, "admin@quadrata.com"));
    expect(res.body).not.toContain("chave-arena-teste");
    expect(sessions[0]!.auth).toBe("Bearer chave-arena-teste");
  });

  it("Arena fora do ar ou recusando: erro claro, sem token", async () => {
    await createUser(ctx.prisma, { email: "admin@quadrata.com", name: "Admin", role: "ADMIN" });
    const cookie = await login(ctx.app, "admin@quadrata.com");
    for (const m of ["down", "refused"] as const) {
      mode = m;
      const res = await embed(cookie);
      expect(res.statusCode).toBe(502);
      expect(res.json().error).toContain("Arena");
    }
  });

  it("libera o endereço da Arena para o quadro (CSP frame-src)", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/health" });
    expect(String(res.headers["content-security-policy"])).toContain("frame-src 'self' https://arena.exemplo.com.br");
  });
});
