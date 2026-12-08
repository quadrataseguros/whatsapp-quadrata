import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type {
  ProviderEvents,
  ProviderFactory,
  ProviderState,
  WhatsAppProvider,
} from "../src/modules/whatsapp/provider.js";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";

/** Provider de mentira: simula o celular sem rede. */
class FakeProvider implements WhatsAppProvider {
  state: ProviderState = { status: "DISCONNECTED" };
  started = 0;
  stopped = 0;
  loggedOut = 0;
  constructor(
    readonly connectionId: string,
    readonly events: ProviderEvents,
  ) {}
  async emit(state: ProviderState) {
    this.state = state;
    await this.events.onState(state);
  }
  async start() {
    this.started++;
    await this.emit({ status: "QR_PENDING", qr: "2@codigo-de-teste" });
  }
  async stop() {
    this.stopped++;
  }
  async logout() {
    this.loggedOut++;
    await this.emit({ status: "DISCONNECTED" });
  }
}

const fakes = new Map<string, FakeProvider>();
const factory: ProviderFactory = (id, events) => {
  const p = new FakeProvider(id, events);
  fakes.set(id, p);
  return p;
};

let ctx: Ctx;
let admin: string;

beforeAll(async () => {
  ctx = await setupApp({ providerFactory: factory });
  await ctx.app.whatsapp.boot();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  fakes.clear();
  await resetDb(ctx.prisma);
  await createUser(ctx.prisma, { email: "admin@quadrata.com", role: "ADMIN" });
  admin = await login(ctx.app, "admin@quadrata.com");
});

async function createConnection(name = "Quadrata Digital") {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/api/connections",
    headers: { cookie: admin },
    payload: { name },
  });
  expect(res.statusCode).toBe(201);
  return res.json().connection as { id: string; status: string };
}

describe("conexões", () => {
  it("administrador cria uma conexão, que começa desconectada", async () => {
    const c = await createConnection();
    expect(c.status).toBe("DISCONNECTED");
    const list = await ctx.app.inject({ method: "GET", url: "/api/connections", headers: { cookie: admin } });
    expect(list.json().connections).toHaveLength(1);
  });

  it("valida o nome", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/connections",
      headers: { cookie: admin },
      payload: { name: "" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("conectar mostra o QR Code como imagem", async () => {
    const c = await createConnection();
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/connections/${c.id}/connect`,
      headers: { cookie: admin },
    });
    expect(res.statusCode).toBe(200);
    const conn = res.json().connection;
    expect(conn.status).toBe("QR_PENDING");
    expect(conn.qr).toMatch(/^data:image\/png;base64,/);
    // O QR Code nunca vai para o banco.
    const row = await ctx.prisma.connection.findUniqueOrThrow({ where: { id: c.id } });
    expect(JSON.stringify(row)).not.toContain("codigo-de-teste");
  });

  it("quando o celular lê o QR Code, status e número aparecem e são salvos", async () => {
    const c = await createConnection();
    await ctx.app.inject({ method: "POST", url: `/api/connections/${c.id}/connect`, headers: { cookie: admin } });
    await fakes.get(c.id)!.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });

    const res = await ctx.app.inject({ method: "GET", url: `/api/connections/${c.id}`, headers: { cookie: admin } });
    expect(res.json().connection).toMatchObject({ status: "CONNECTED", phoneNumber: "5511938035700", qr: null });
    const row = await ctx.prisma.connection.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.status).toBe("CONNECTED");
    expect(row.connectedAt).not.toBeNull();
  });

  it("não reconecta um número já conectado", async () => {
    const c = await createConnection();
    await ctx.app.inject({ method: "POST", url: `/api/connections/${c.id}/connect`, headers: { cookie: admin } });
    await fakes.get(c.id)!.emit({ status: "CONNECTED", phoneNumber: "5511938035700" });
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/connections/${c.id}/connect`,
      headers: { cookie: admin },
    });
    expect(res.statusCode).toBe(400);
  });

  it("desconectar desvincula o aparelho e apaga a sessão", async () => {
    const c = await createConnection();
    await ctx.app.inject({ method: "POST", url: `/api/connections/${c.id}/connect`, headers: { cookie: admin } });
    await ctx.app.whatsapp.authStore(c.id).write("creds", { me: { id: "x" } });
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/connections/${c.id}/disconnect`,
      headers: { cookie: admin },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().connection.status).toBe("DISCONNECTED");
    expect(fakes.get(c.id)!.loggedOut).toBe(1);
    expect(await ctx.prisma.whatsAppAuth.count({ where: { connectionId: c.id } })).toBe(0);
  });

  it("remover apaga a conexão", async () => {
    const c = await createConnection();
    const res = await ctx.app.inject({ method: "DELETE", url: `/api/connections/${c.id}`, headers: { cookie: admin } });
    expect(res.statusCode).toBe(200);
    expect(await ctx.prisma.connection.count()).toBe(0);
  });

  it("conexão inexistente devolve 404", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/connections/00000000-0000-0000-0000-000000000000/connect`,
      headers: { cookie: admin },
    });
    expect(res.statusCode).toBe(404);
  });

  it("atendente não acessa as conexões", async () => {
    await createUser(ctx.prisma, { email: "ana@quadrata.com" });
    const cookie = await login(ctx.app, "ana@quadrata.com");
    const list = await ctx.app.inject({ method: "GET", url: "/api/connections", headers: { cookie } });
    const create = await ctx.app.inject({
      method: "POST",
      url: "/api/connections",
      headers: { cookie },
      payload: { name: "X" },
    });
    expect(list.statusCode).toBe(403);
    expect(create.statusCode).toBe(403);
  });

  it("sem login, recusa", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/connections" });
    expect(res.statusCode).toBe(401);
  });
});

describe("reinício do servidor", () => {
  it("reabre sozinho só as conexões com sessão pareada", async () => {
    const paired = await ctx.prisma.connection.create({ data: { name: "Pareada", status: "CONNECTED" } });
    const unpaired = await ctx.prisma.connection.create({ data: { name: "Sem par", status: "QR_PENDING" } });
    const off = await ctx.prisma.connection.create({ data: { name: "Desligada", status: "DISCONNECTED" } });
    await ctx.app.whatsapp.authStore(paired.id).write("creds", { me: { id: "5511938035700:1@s.whatsapp.net" } });
    await ctx.app.whatsapp.authStore(unpaired.id).write("creds", { registered: false });

    // Simula um servidor novo subindo (o anterior já liberou a trava).
    const second = await setupApp({ providerFactory: factory });
    await ctx.app.whatsapp.shutdown();
    await second.app.whatsapp.boot();

    expect(fakes.get(paired.id)?.started).toBe(1);
    expect(fakes.has(unpaired.id)).toBe(false);
    expect(fakes.has(off.id)).toBe(false);
    const row = await ctx.prisma.connection.findUniqueOrThrow({ where: { id: unpaired.id } });
    expect(row.status).toBe("DISCONNECTED");

    await second.app.close();
    await second.prisma.$disconnect();
  });

  it("só um servidor por vez mantém as conexões", async () => {
    await ctx.app.whatsapp.shutdown();
    const first = await setupApp({ providerFactory: factory });
    const second = await setupApp({ providerFactory: factory });
    await first.app.whatsapp.boot();
    await second.app.whatsapp.boot();
    expect(first.app.whatsapp.active).toBe(true);
    expect(second.app.whatsapp.active).toBe(false);
    const c = await second.prisma.connection.create({ data: { name: "X" } });
    await expect(second.app.whatsapp.connect(c.id)).rejects.toThrow(/terminando de iniciar/);
    for (const x of [first, second]) {
      await x.app.close();
      await x.prisma.$disconnect();
    }
  });
});
