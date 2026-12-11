import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser, login, resetDb, setupApp, type Ctx } from "./helpers.js";
import { generateKey } from "../src/modules/integrations/keys.js";

type Call = { url: string; headers: Record<string, string>; body: Buffer };
const calls: Call[] = [];
let caixa: { status: number; body?: object } | "network" = { status: 200, body: { id: "imp-1", repetido: false } };

async function fakeCaixa(url: string, init: RequestInit): Promise<Response> {
  if (caixa === "network") throw new TypeError("fetch failed");
  calls.push({ url, headers: init.headers as Record<string, string>, body: Buffer.from(init.body as Uint8Array) });
  return new Response(JSON.stringify(caixa.body ?? {}), { status: caixa.status });
}

const pdf = (marker: string) => Buffer.from(`%PDF-1.4\n${marker}\n%%EOF`);

let ctx: Ctx;
let admin: string;
let ana: { id: string; cookie: string };
let integrationKey: string;
let stageProposal: string;

const STAGES = [
  ["Lead", "LEAD"],
  ["Cotação", "QUOTE"],
  ["Proposta enviada", "PROPOSAL"],
  ["Apólice emitida", "ISSUED"],
  ["Recusada", "REFUSED"],
] as const;

beforeAll(async () => {
  process.env.CAIXA_MAGICA_URL = "https://app.exemplo.com.br/";
  process.env.CAIXA_MAGICA_TOKEN = "token-caixa-teste";
  ctx = await setupApp({ caixaMagicaFetch: fakeCaixa, arenaFetch: async () => new Response("{}", { status: 200 }) });
});
afterAll(async () => {
  delete process.env.CAIXA_MAGICA_URL;
  delete process.env.CAIXA_MAGICA_TOKEN;
  await ctx.app.close();
  await ctx.prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb(ctx.prisma);
  calls.length = 0;
  caixa = { status: 200, body: { id: "imp-1", repetido: false } };
  await ctx.prisma.pipelineStage.deleteMany();
  for (const [i, [name, kind]] of STAGES.entries()) {
    const s = await ctx.prisma.pipelineStage.create({ data: { name, kind, position: i + 1 } });
    if (kind === "PROPOSAL") stageProposal = s.id;
  }
  await createUser(ctx.prisma, { email: "admin@quadrata.com", name: "Admin", role: "ADMIN" });
  const a = await createUser(ctx.prisma, { email: "ana@quadrata.com", name: "Ana" });
  await ctx.prisma.user.update({ where: { id: a.id }, data: { arenaSeller: "anaclara" } });
  admin = await login(ctx.app, "admin@quadrata.com");
  ana = { id: a.id, cookie: await login(ctx.app, "ana@quadrata.com") };
  const { key, prefix, hash } = await generateKey();
  await ctx.prisma.integrationKey.create({ data: { name: "APP QUADRATA", prefix, keyHash: hash } });
  integrationKey = key;
});

function upload(data: Buffer, fileName = "proposta.pdf", cookie = ana.cookie) {
  const boundary = "----teste";
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/pdf\r\n\r\n`;
  const payload = Buffer.concat([Buffer.from(head), data, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return ctx.app.inject({
    method: "POST",
    url: "/api/proposals",
    headers: { cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload,
  });
}
const req = (method: "GET" | "POST" | "DELETE", url: string, payload?: object, cookie = ana.cookie) =>
  ctx.app.inject({ method, url: `/api${url}`, headers: { cookie }, payload });
const reading = (id: string, body: object, key = integrationKey) =>
  ctx.app.inject({
    method: "POST",
    url: `/api/integrations/proposals/${id}/reading`,
    headers: { authorization: `Bearer ${key}` },
    payload: body,
  });

const READ_OK = {
  estado: "lida",
  resultado: "proposta",
  motivos: [],
  seguradora: "Porto",
  ramo: "AUTO",
  ramoNome: "Auto",
  numeroProposta: "PROP-1",
  premioTotal: 2400,
  premioLiquido: 2134.55,
  segurado: { nome: "Maria Souza", telefone: "11988887777" },
  whatsapp: "enviado",
};

async function sent(marker = "a") {
  const res = await upload(pdf(marker));
  expect(res.statusCode).toBe(201);
  const id = res.json().item.id as string;
  expect(await ctx.app.proposals.processDue()).toBe(1);
  return id;
}

describe("caixa de PDF do Dashboard", () => {
  it("guarda o PDF criptografado, entrega à Caixa Mágica com o id do pedido e apaga o arquivo", async () => {
    const res = await upload(pdf("conteudo-secreto"), "proposta Maria.pdf");
    expect(res.statusCode).toBe(201);
    const id = res.json().item.id as string;
    expect(res.json().item).toMatchObject({ status: "QUEUED", uploadedBy: { name: "Ana" } });

    const raw = await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id } });
    expect(Buffer.from(raw.pdf!).toString("latin1")).not.toContain("conteudo-secreto");
    expect(Buffer.from(raw.pdf!).toString("latin1")).not.toContain("%PDF-");

    await ctx.app.proposals.processDue();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://app.exemplo.com.br/api/caixa-magica");
    expect(calls[0]!.headers).toMatchObject({
      authorization: "Bearer token-caixa-teste",
      "x-ref-externa": id,
      "x-nome-arquivo": encodeURIComponent("proposta Maria.pdf"),
    });
    expect(calls[0]!.body.toString()).toContain("conteudo-secreto");
    expect(await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "SENT", pdf: null });
  });

  it("recusa o que não é PDF e o mesmo PDF duas vezes", async () => {
    expect((await upload(Buffer.from("isto não é pdf"), "x.pdf")).statusCode).toBe(400);
    expect((await upload(pdf("igual"))).statusCode).toBe(201);
    const again = await upload(pdf("igual"), "outro-nome.pdf", admin);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toContain("Ana");
  });

  it("Caixa Mágica fora do ar: fica na fila e entrega depois", async () => {
    caixa = "network";
    const id = (await upload(pdf("fila"))).json().item.id as string;
    await ctx.app.proposals.processDue();
    let row = await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: "QUEUED", attempts: 1 });
    expect(row.lastError).toContain("fora do ar");
    expect(row.pdf).not.toBeNull();
    expect(await ctx.app.proposals.processDue()).toBe(0); // antes da hora
    await ctx.prisma.proposalUpload.update({ where: { id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    caixa = { status: 200, body: { id: "x", repetido: false } };
    await ctx.app.proposals.processDue();
    row = await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: "SENT", lastError: null, pdf: null });
  });

  it("erro permanente para na hora; chave recusada orienta a conferir o token", async () => {
    caixa = { status: 400, body: { erro: "O PDF passa de 25 MB." } };
    const id = (await upload(pdf("recusado"))).json().item.id as string;
    await ctx.app.proposals.processDue();
    expect(await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "FAILED",
      pdf: null,
      lastError: "A Caixa Mágica recusou o arquivo: O PDF passa de 25 MB.",
    });

    caixa = { status: 401 };
    const id2 = (await upload(pdf("chave"))).json().item.id as string;
    await ctx.app.proposals.processDue();
    const row = await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id: id2 } });
    expect(row.status).toBe("FAILED");
    expect(row.lastError).toContain("CAIXA_MAGICA_TOKEN");
    expect(row.pdf).not.toBeNull(); // dá para tentar de novo depois de arrumar a chave
    caixa = { status: 200, body: { id: "z", repetido: false } };
    expect((await req("POST", `/proposals/${id2}/retry`)).statusCode).toBe(200);
    await ctx.app.proposals.processDue();
    expect((await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id: id2 } })).status).toBe("SENT");
  });

  it("PDF que a Caixa Mágica já tinha recebido vira DUPLICATE (lançar à mão)", async () => {
    caixa = { status: 200, body: { id: "velho", repetido: true } };
    const id = (await upload(pdf("ja-existia"))).json().item.id as string;
    await ctx.app.proposals.processDue();
    expect((await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id } })).status).toBe("DUPLICATE");
  });

  it("sem CAIXA_MAGICA_URL e TOKEN a caixa avisa que está desligada", async () => {
    const saved = [process.env.CAIXA_MAGICA_URL, process.env.CAIXA_MAGICA_TOKEN];
    delete process.env.CAIXA_MAGICA_URL;
    delete process.env.CAIXA_MAGICA_TOKEN;
    const off = await setupApp();
    try {
      const cookie = await login(off.app, "ana@quadrata.com");
      const res = await off.app.inject({
        method: "POST",
        url: "/api/proposals",
        headers: { cookie, "content-type": "multipart/form-data; boundary=x" },
        payload: `--x\r\nContent-Disposition: form-data; name="file"; filename="a.pdf"\r\n\r\n%PDF-1\r\n--x--\r\n`,
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toContain("CAIXA_MAGICA_URL");
      expect((await off.app.inject({ method: "GET", url: "/api/proposals", headers: { cookie } })).json().configured).toBe(false);
    } finally {
      await off.app.close();
      await off.prisma.$disconnect();
      [process.env.CAIXA_MAGICA_URL, process.env.CAIXA_MAGICA_TOKEN] = saved;
    }
  });
});

describe("leitura devolvida pela Caixa Mágica", () => {
  it("exige a chave de integração e guarda a leitura com sugestões para o formulário", async () => {
    const id = await sent("leitura");
    expect((await reading(id, READ_OK, "wqk_0000000000_" + "x".repeat(43))).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: "POST", url: `/api/integrations/proposals/${id}/reading`, payload: READ_OK })).statusCode).toBe(401);

    const ok = await reading(id, READ_OK);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true, ignored: false });
    // Repetir só atualiza.
    expect((await reading(id, READ_OK)).json().ignored).toBe(false);

    const list = (await req("GET", "/proposals")).json();
    expect(list.configured).toBe(true);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id,
      status: "READ",
      outcome: "proposta",
      whatsapp: "enviado",
      prefill: { product: "auto", insurer: "PORTO", netPremiumCents: 213455, clientName: "Maria Souza", phone: "5511988887777" },
    });
  });

  it("leitura com erro mostra o motivo; pedido desconhecido é aceito sem guardar", async () => {
    const id = await sent("erro");
    await reading(id, { estado: "erro", motivos: ["A IA está com limite de uso (429)."] });
    const item = (await req("GET", "/proposals")).json().items[0];
    expect(item).toMatchObject({ status: "FAILED", error: "A IA está com limite de uso (429)." });
    const unknown = await reading("00000000-0000-4000-8000-000000000000", READ_OK);
    expect(unknown.json()).toEqual({ ok: true, ignored: true });
    expect((await reading("nao-e-uuid", READ_OK)).statusCode).toBe(400);
  });

  it("só o total, sem prêmio líquido: não sugere o prêmio (a vendedora informa)", async () => {
    const id = await sent("total");
    await reading(id, { ...READ_OK, premioLiquido: null });
    expect((await req("GET", "/proposals")).json().items[0].prefill.netPremiumCents).toBeNull();
  });
});

describe("conferir e lançar a venda", () => {
  const SALE = { insurer: "PORTO", product: "auto", saleType: "NEW", netPremiumCents: 213455, commissionPct: 15.5 };

  it("cria o contato pelo telefone lido, o cartão em Proposta enviada no nome de quem arrastou, e manda para a Arena", async () => {
    const id = await sent("lancar");
    await reading(id, READ_OK);
    const res = await req("POST", `/proposals/${id}/launch`, SALE, admin); // quem lança é o admin, o dono é a Ana
    expect(res.statusCode).toBe(201);
    const deal = await ctx.prisma.deal.findUniqueOrThrow({
      where: { id: res.json().dealId },
      include: { contact: true, stage: true },
    });
    expect(deal).toMatchObject({ ownerId: ana.id, stageId: stageProposal, insurer: "PORTO", product: "auto", netPremiumCents: 213455, commissionBp: 1550 });
    expect(deal.contact).toMatchObject({ phone: "5511988887777", name: "Maria Souza" });
    expect(deal.title).toBe("Automóvel PORTO - Maria Souza");
    expect(deal.proposalAt).not.toBeNull();
    expect(await ctx.prisma.arenaOutbox.findUnique({ where: { dealId: deal.id } })).toMatchObject({ action: "UPSERT", status: "PENDING" });

    // Depois de lançada, não guarda mais nome e telefone, e sai da lista.
    const row = await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: "LAUNCHED", reading: null, pdf: null, dealId: deal.id });
    expect((await req("GET", "/proposals")).json().items).toHaveLength(0);
    // Não lança duas vezes.
    expect((await req("POST", `/proposals/${id}/launch`, SALE)).statusCode).toBe(409);
  });

  it("usa o contato que já existe com esse telefone (com ou sem o 9º dígito)", async () => {
    const c = await ctx.prisma.contact.create({ data: { waId: "551188887777", phone: "551188887777", name: "Maria (já existia)" } });
    const id = await sent("existente");
    await reading(id, READ_OK);
    const res = await req("POST", `/proposals/${id}/launch`, SALE);
    const deal = await ctx.prisma.deal.findUniqueOrThrow({ where: { id: res.json().dealId } });
    expect(deal.contactId).toBe(c.id);
    expect(await ctx.prisma.contact.count()).toBe(1);
  });

  it("falta dado da venda: não lança e a proposta continua na lista", async () => {
    const id = await sent("faltando");
    await reading(id, READ_OK);
    const res = await req("POST", `/proposals/${id}/launch`, { product: "auto", insurer: "PORTO" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("prêmio líquido");
    expect(res.json().error).toContain("% de comissão");
    expect((await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id } })).status).toBe("READ");
    expect(await ctx.prisma.deal.count()).toBe(0);
  });

  it("sem telefone no PDF é preciso escolher o cliente; com contactId lança", async () => {
    const id = await sent("sem-telefone");
    await reading(id, { ...READ_OK, segurado: { nome: "Maria Souza", telefone: null } });
    const res = await req("POST", `/proposals/${id}/launch`, SALE);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("Escolha o cliente");
    const c = await ctx.prisma.contact.create({ data: { waId: "5511900001111", phone: "5511900001111", name: "Cliente escolhido" } });
    const ok = await req("POST", `/proposals/${id}/launch`, { ...SALE, contactId: c.id });
    expect(ok.statusCode).toBe(201);
  });

  it("leitura falhou ou PDF repetido: dá para lançar à mão pelo telefone digitado", async () => {
    const id = await sent("manual");
    await reading(id, { estado: "erro", motivos: ["Leitura incompleta da IA."] });
    const res = await req("POST", `/proposals/${id}/launch`, { ...SALE, phone: "(11) 97777-6666", clientName: "João Manual" });
    expect(res.statusCode).toBe(201);
    const deal = await ctx.prisma.deal.findUniqueOrThrow({ where: { id: res.json().dealId }, include: { contact: true } });
    expect(deal.contact).toMatchObject({ phone: "5511977776666", name: "João Manual" });
  });

  it("sem etapa marcada como Proposta enviada, explica o que fazer", async () => {
    await ctx.prisma.pipelineStage.update({ where: { id: stageProposal }, data: { kind: null } });
    const id = await sent("sem-etapa");
    await reading(id, READ_OK);
    const res = await req("POST", `/proposals/${id}/launch`, SALE);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain("Proposta enviada");
  });

  it("descartar apaga o PDF e a leitura; ainda enfileirada não pode ser lançada", async () => {
    const id = await sent("descartar");
    const queued = (await upload(pdf("na-fila"))).json().item.id as string;
    expect((await req("POST", `/proposals/${queued}/launch`, SALE)).statusCode).toBe(409);
    await reading(id, READ_OK);
    expect((await req("DELETE", `/proposals/${id}`)).statusCode).toBe(200);
    expect(await ctx.prisma.proposalUpload.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "DISCARDED", pdf: null, reading: null });
    // Descartada, o mesmo PDF pode ser arrastado de novo.
    expect((await upload(pdf("descartar"))).statusCode).toBe(201);
  });

  it("exige login", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/api/proposals" })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: "POST", url: "/api/proposals/x/launch", payload: {} })).statusCode).toBe(401);
  });
});
