import type { Logger } from "pino";
import { isCreditProduct, isSaleStage, type ArenaQueueItem, type ArenaStatus, type DealArenaState, type StageKind } from "@wq/shared";
import type { PrismaClient } from "../../lib/prisma.js";

/** Depois disso, o item fica "com erro" e só volta com "Reenviar" no painel. */
const MAX_ATTEMPTS = 12;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 60 * 60_000;
/** A Arena no Render pode estar acordando: espera até 60 s. */
const REQUEST_TIMEOUT_MS = 60_000;
const SETTING_KEY = "arena";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ArenaConfig {
  url?: string;
  key?: string;
}

/** Erro que não adianta repetir (dado inválido, chave errada): para de tentar. */
class PermanentError extends Error {}

/** Data no fuso de São Paulo (AAAA-MM-DD), como a Arena guarda. */
export function saoPauloDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
}

export const arenaOrigin = (dealId: string) => `wq-${dealId}`;

/**
 * Envia as vendas do funil para a Arena (painel de metas).
 *
 * - Regra: a venda existe na Arena enquanto o cartão está em uma etapa de venda
 *   (Proposta enviada ou Apólice emitida). Fora delas, sai.
 * - Cada mudança grava o estado desejado numa fila no banco (uma linha por cartão).
 *   O envio tenta de novo com espera crescente se a Arena estiver fora do ar.
 * - A Arena identifica a venda pelo id do cartão: repetir nunca duplica.
 * - O interruptor (Integrações) só pausa o envio; a fila continua registrando.
 */
export class ArenaSync {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly config: ArenaConfig,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    /** Envia logo após cada mudança (desligado nos testes, que chamam processDue). */
    private readonly autoFlush = true,
  ) {}

  get configured(): boolean {
    return !!this.config.url && !!this.config.key;
  }

  /** Endereço da Arena sem barra final e sem caminho. */
  get baseUrl(): string | null {
    return this.config.url ? new URL(this.config.url).origin : null;
  }

  async isEnabled(): Promise<boolean> {
    const row = await this.prisma.setting.findUnique({ where: { key: SETTING_KEY } });
    return (row?.value as { enabled?: boolean } | null)?.enabled === true;
  }

  async setEnabled(enabled: boolean): Promise<void> {
    const value = { enabled };
    await this.prisma.setting.upsert({ where: { key: SETTING_KEY }, create: { key: SETTING_KEY, value }, update: { value } });
    if (enabled) this.kick();
  }

  start(intervalMs = 15_000) {
    if (this.timer) return;
    this.timer = setInterval(() => this.kick(), intervalMs);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  private kick() {
    if (!this.autoFlush || this.running) return;
    this.running = this.processDue()
      .then(() => undefined)
      .catch((err) => this.logger.error({ err }, "arena: falha ao processar a fila"))
      .finally(() => {
        this.running = null;
      });
  }

  // ------------------------------------------------------------------ fila

  /** Registra o estado desejado do cartão depois de uma mudança (etapa, valores, responsável ou exclusão). */
  async sync(dealId: string, stageKind: StageKind | null | undefined, opts: { deleted?: boolean } = {}) {
    const inArena = !opts.deleted && isSaleStage(stageKind);
    const current = await this.prisma.arenaOutbox.findUnique({ where: { dealId } });
    if (!inArena) {
      // Nunca foi pedido para entrar: nada a retirar.
      if (!current || (current.action === "REMOVE" && current.status !== "FAILED")) return;
      // Ainda não foi tentado nem está sendo enviado agora: basta esquecer.
      const forgotten = await this.prisma.arenaOutbox.deleteMany({
        where: {
          dealId,
          action: "UPSERT",
          status: "PENDING",
          attempts: 0,
          sentAt: null,
          OR: [{ lockedUntil: null }, { lockedUntil: { lt: new Date() } }],
        },
      });
      if (forgotten.count > 0) return;
    }
    const action = inArena ? "UPSERT" : "REMOVE";
    const data = { action, status: "PENDING", attempts: 0, nextAttemptAt: new Date(), lockedUntil: null, lastError: null };
    await this.prisma.arenaOutbox.upsert({
      where: { dealId },
      create: { dealId, ...data },
      update: { ...data, version: { increment: 1 } },
    });
    this.kick();
  }

  /** Volta para a fila os itens com erro (todos, ou só os cartões de um responsável). */
  async retryFailed(filter: { ownerId?: string; dealId?: string } = {}) {
    let dealIds: string[] | undefined;
    if (filter.ownerId) {
      dealIds = (await this.prisma.deal.findMany({ where: { ownerId: filter.ownerId }, select: { id: true } })).map((d) => d.id);
    }
    if (filter.dealId) dealIds = [filter.dealId];
    const res = await this.prisma.arenaOutbox.updateMany({
      where: { status: "FAILED", ...(dealIds ? { dealId: { in: dealIds } } : {}) },
      data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), lockedUntil: null, version: { increment: 1 } },
    });
    if (res.count > 0) this.kick();
    return res.count;
  }

  async states(dealIds: string[]): Promise<Map<string, DealArenaState>> {
    if (dealIds.length === 0) return new Map();
    const rows = await this.prisma.arenaOutbox.findMany({ where: { dealId: { in: dealIds } } });
    return new Map(
      rows.map((r) => [
        r.dealId,
        {
          action: r.action as DealArenaState["action"],
          status: r.status as DealArenaState["status"],
          error: r.lastError,
          updatedAt: r.updatedAt.toISOString(),
        },
      ]),
    );
  }

  async status(): Promise<ArenaStatus> {
    const [enabled, grouped, rows] = await Promise.all([
      this.isEnabled(),
      this.prisma.arenaOutbox.groupBy({ by: ["status"], _count: { _all: true } }),
      this.prisma.arenaOutbox.findMany({
        where: { status: { in: ["PENDING", "FAILED"] } },
        orderBy: { updatedAt: "desc" },
        take: 50,
      }),
    ]);
    const count = (s: string) => grouped.find((g) => g.status === s)?._count._all ?? 0;
    const titles = new Map(
      (
        await this.prisma.deal.findMany({ where: { id: { in: rows.map((r) => r.dealId) } }, select: { id: true, title: true } })
      ).map((d) => [d.id, d.title]),
    );
    const items: ArenaQueueItem[] = rows.map((r) => ({
      dealId: r.dealId,
      dealTitle: titles.get(r.dealId) ?? null,
      action: r.action as ArenaQueueItem["action"],
      status: r.status as ArenaQueueItem["status"],
      attempts: r.attempts,
      error: r.lastError,
      updatedAt: r.updatedAt.toISOString(),
    }));
    let host: string | null = null;
    try {
      host = this.config.url ? new URL(this.config.url).host : null;
    } catch {
      host = null;
    }
    return {
      enabled,
      configured: this.configured,
      host,
      counts: { pending: count("PENDING"), sent: count("SENT"), failed: count("FAILED") },
      items,
    };
  }

  // ------------------------------------------------------------------ envio

  /** Envia o que está vencido na fila. Devolve quantos itens foram processados. */
  async processDue(limit = 10): Promise<number> {
    if (!this.configured || !(await this.isEnabled())) return 0;
    // Reserva os itens (vários processos não pegam o mesmo ao mesmo tempo).
    const claimed = await this.prisma.$queryRaw<{ deal_id: string; action: string; version: number; attempts: number }[]>`
      UPDATE "arena_outbox" SET "locked_until" = now() + interval '2 minutes'
      WHERE "deal_id" IN (
        SELECT "deal_id" FROM "arena_outbox"
        WHERE "status" = 'PENDING' AND "next_attempt_at" <= now() AND ("locked_until" IS NULL OR "locked_until" < now())
        ORDER BY "next_attempt_at" LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "deal_id", "action", "version", "attempts"`;

    for (const item of claimed) {
      const where = { dealId: item.deal_id, version: item.version };
      try {
        await this.send(item.deal_id, item.action);
        await this.prisma.arenaOutbox.updateMany({
          where,
          data: { status: "SENT", sentAt: new Date(), lastError: null, lockedUntil: null, attempts: item.attempts + 1 },
        });
        this.logger.info({ dealId: item.deal_id, action: item.action }, "arena: venda sincronizada");
      } catch (err) {
        const attempts = item.attempts + 1;
        const permanent = err instanceof PermanentError || attempts >= MAX_ATTEMPTS;
        const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempts - 1));
        const message = (err as Error).message.slice(0, 300);
        await this.prisma.arenaOutbox.updateMany({
          where,
          data: {
            status: permanent ? "FAILED" : "PENDING",
            attempts,
            lastError: message,
            lockedUntil: null,
            nextAttemptAt: new Date(Date.now() + delay),
          },
        });
        this.logger.warn({ dealId: item.deal_id, action: item.action, attempts, permanent, error: message }, "arena: envio falhou");
      }
    }
    // Item que mudou durante o envio não bate a versão: fica pendente e vai na próxima rodada.
    return claimed.length;
  }

  private async send(dealId: string, action: string) {
    const url = `${this.config.url!.replace(/\/+$/, "")}/api/integracao/vendas/${arenaOrigin(dealId)}`;
    if (action === "REMOVE") return this.request(url, "DELETE");

    const deal = await this.prisma.deal.findUnique({
      where: { id: dealId },
      include: { stage: true, owner: true, contact: { select: { name: true, pushName: true } } },
    });
    // Cartão excluído ou já fora da etapa de venda: retira.
    if (!deal || !isSaleStage(deal.stage.kind)) return this.request(url, "DELETE");
    return this.request(url, "PUT", this.payload(deal));
  }

  private payload(deal: {
    title: string;
    insurer: string | null;
    product: string | null;
    saleType: string | null;
    netPremiumCents: number | null;
    creditCents: number | null;
    commissionBp: number | null;
    proposalAt: Date | null;
    updatedAt: Date;
    owner: { arenaSeller: string | null } | null;
    contact: { name: string | null; pushName: string | null };
  }) {
    if (!deal.owner) throw new PermanentError("O cartão está sem responsável.");
    if (!deal.owner.arenaSeller) {
      throw new PermanentError("O responsável pelo cartão não está ligado a uma vendedora da Arena (veja Atendentes).");
    }
    if (!deal.product) throw new PermanentError("Cartão sem produto.");
    const credit = isCreditProduct(deal.product);
    // Só o nome do cliente: telefone e CPF não saem daqui. Sem nome salvo, vale o título do cartão.
    const cliente = (deal.contact.name || deal.contact.pushName || deal.title).trim().slice(0, 80);
    return {
      vendedora: deal.owner.arenaSeller,
      produto: deal.product,
      seguradora: credit ? "PORTO" : deal.insurer,
      data: saoPauloDate(deal.proposalAt ?? deal.updatedAt),
      tipo: deal.saleType === "RENEWAL" ? "renovacao" : "novo",
      cliente,
      valor: credit ? 0 : (deal.netPremiumCents ?? 0) / 100,
      percentual: deal.commissionBp != null ? deal.commissionBp / 100 : null,
      credito: credit ? (deal.creditCents ?? 0) / 100 : null,
    };
  }

  /**
   * Pede à Arena uma sessão curta (12 h) para o painel embutido no Dashboard.
   * A chave de integração fica no servidor: o navegador só recebe o token da sessão.
   */
  async embedSession(who: { role: "master" | "equipe" | "monitor"; vendedora?: string }): Promise<string> {
    if (!this.configured) throw new Error("Arena não configurada");
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.config.url!.replace(/\/+$/, "")}/api/integracao/sessao`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.config.key}`, "content-type": "application/json" },
        body: JSON.stringify(who),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new Error("Arena fora do ar ou sem resposta");
    }
    if (!res.ok) throw new Error(`Arena respondeu ${res.status} ao abrir a sessão`);
    const data = (await res.json().catch(() => ({}))) as { token?: string };
    if (!data.token) throw new Error("Arena não devolveu a sessão");
    return data.token;
  }

  private async request(url: string, method: "PUT" | "DELETE", body?: object) {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: { authorization: `Bearer ${this.config.key}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(`Arena fora do ar ou sem resposta (${(err as Error).name === "TimeoutError" ? "tempo esgotado" : "falha de rede"})`);
    }
    if (res.ok) return;
    let detail = "";
    try {
      detail = ((await res.json()) as { erro?: string }).erro ?? "";
    } catch {
      detail = "";
    }
    const message = `Arena respondeu ${res.status}${detail ? `: ${detail}` : ""}`;
    // 408 e 429 e 5xx: tenta de novo. Outros 4xx: dado ou chave errada, não adianta repetir.
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new PermanentError(message);
    throw new Error(message);
  }
}
