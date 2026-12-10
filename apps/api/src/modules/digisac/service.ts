import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import type { DigisacJob } from "@wq/shared";
import type { PrismaClient } from "../../lib/prisma.js";
import { HttpError, badRequest, conflict, notFound } from "../../lib/errors.js";
import { DigisacClient, normalizeDigisacUrl, type FetchLike } from "./client.js";
import { applyPlan, buildPlan, readContact, readQuickReply, readTag, type ImportPlan } from "./importer.js";
import { buildMessagesPlan, pastPeriod, readMessage, readUser, type RemoteMessage } from "./history.js";

/** Até 300 mil mensagens por rodada; acima disso, peça um período menor. */
const MESSAGE_MAX_PAGES = 3000;

export function periodStart(months: number, now = new Date()): Date | null {
  if (months <= 0) return null;
  const d = new Date(now);
  d.setMonth(d.getMonth() - months);
  return d;
}

interface Job extends DigisacJob {
  userId: string;
  plan: ImportPlan | null;
  stopRequested: boolean;
}

/** Pedido de parada do administrador, checado entre páginas e entre lotes. */
class StopRequested extends Error {}

const JOB_TTL_MS = 60 * 60 * 1000;

/**
 * Importação do Digisac em segundo plano: lê tudo (prévia) e só grava depois
 * da confirmação. O token fica só na memória enquanto a leitura acontece.
 */
export class DigisacImportService {
  fetchImpl: FetchLike = (url, init) => fetch(url, init);
  private jobs = new Map<string, Job>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
  ) {}

  private cleanup() {
    const now = Date.now();
    for (const [id, j] of this.jobs) if (now - Date.parse(j.createdAt) > JOB_TTL_MS) this.jobs.delete(id);
  }

  private busy() {
    return [...this.jobs.values()].some((j) => j.status === "fetching" || j.status === "applying");
  }

  async start(
    userId: string,
    input: { baseUrl: string; token: string; messages?: { connectionId: string; months: number } | null },
  ): Promise<DigisacJob> {
    this.cleanup();
    const baseUrl = normalizeDigisacUrl(input.baseUrl);
    if (!baseUrl) throw badRequest("Use o endereço da conta do Digisac, por exemplo https://quadrataseguros.digisac.chat");
    if (this.busy()) throw conflict("Já existe uma importação em andamento. Aguarde terminar.");
    if (input.messages) {
      const conn = await this.prisma.connection.findUnique({ where: { id: input.messages.connectionId }, select: { id: true } });
      if (!conn) throw badRequest("Conexão não encontrada");
    }
    const job: Job = {
      id: randomUUID(),
      status: "fetching",
      progress: "Conectando ao Digisac…",
      preview: null,
      result: null,
      error: null,
      createdAt: new Date().toISOString(),
      userId,
      plan: null,
      stopRequested: false,
    };
    this.jobs.set(job.id, job);
    const client = new DigisacClient(baseUrl, input.token, this.fetchImpl);
    void this.fetchAll(job, client, input.messages ?? null);
    return publicJob(job);
  }

  private async fetchAll(job: Job, client: DigisacClient, history: { connectionId: string; months: number } | null) {
    try {
      job.progress = "Lendo tags…";
      const tags = (await client.list("tags")).map(readTag).filter((t) => t !== null);
      const tagsById = new Map(tags.map((t) => [t.id, t.label]));
      job.progress = "Lendo respostas rápidas…";
      const quickReplies = (await client.list("quick-replies")).map(readQuickReply).filter((q) => q !== null);
      job.progress = "Lendo contatos…";
      const rawContacts = await client.list("contacts", {
        include: ["tags"],
        onPage: (page, last) => {
          if (job.stopRequested) throw new StopRequested();
          job.progress = `Lendo contatos: página ${page} de ${last}…`;
        },
      });
      const contacts = rawContacts.map((c) => readContact(c, tagsById));
      job.progress = "Comparando com os contatos daqui…";
      const plan = await buildPlan(this.prisma, { tags, contacts, quickReplies });

      if (history) {
        job.progress = "Lendo atendentes…";
        // Sem permissão para ler os atendentes: as mensagens entram sem o nome de quem respondeu.
        const users = await client
          .list("users")
          .then((rows) => rows.map(readUser).filter((u) => u !== null))
          .catch(() => []);
        const since = periodStart(history.months);
        const messages: RemoteMessage[] = [];
        const read = (filtered: boolean) =>
          client.listAll("messages", {
            where: filtered && since ? { timestamp: { $gte: since.toISOString() } } : undefined,
            order: filtered ? [["timestamp", "DESC"]] : undefined,
            maxPages: MESSAGE_MAX_PAGES,
            onPage: (page, last) => {
              if (job.stopRequested) throw new StopRequested();
              job.progress = `Lendo mensagens: página ${page} de ${last} (${messages.length.toLocaleString("pt-BR")} no período)…`;
            },
            onData: (rows) => {
              for (const r of rows) {
                const m = readMessage(r);
                if (m && (!since || m.at >= since)) messages.push(m);
              }
            },
            stop: (rows) => pastPeriod(rows, since),
          });
        let truncated: boolean;
        try {
          ({ truncated } = await read(true));
        } catch (err) {
          // Filtro de data recusado pelo Digisac: lê sem filtro e filtra aqui.
          if (messages.length > 0 || !(err instanceof HttpError) || err.message.includes("token") || err.message.includes("permissão")) throw err;
          ({ truncated } = await read(false));
        }
        job.progress = "Comparando com as mensagens daqui…";
        plan.messages = await buildMessagesPlan(this.prisma, { connectionId: history.connectionId, messages, contacts, users, truncated });
        plan.preview.messages = plan.messages.preview;
      }

      if (job.stopRequested) return;
      job.plan = plan;
      job.preview = plan.preview;
      job.status = "ready";
      job.progress = "Prévia pronta. Confira e confirme a importação.";
    } catch (err) {
      if (job.stopRequested) return; // já marcada como parada
      job.status = "error";
      job.error = err instanceof HttpError ? err.message : "Não foi possível ler os dados do Digisac. Confira o endereço e tente de novo.";
      // Sem token e sem dados no log: só o tipo do erro.
      this.logger.warn({ jobId: job.id, error: err instanceof Error ? err.name : "erro" }, "falha na leitura do Digisac");
    }
  }

  /** A importação mais recente (para a tela retomar quando o administrador volta a ela). */
  latest(): DigisacJob | null {
    this.cleanup();
    let last: Job | null = null;
    for (const j of this.jobs.values()) if (!last || j.createdAt >= last.createdAt) last = j;
    return last ? publicJob(last) : null;
  }

  get(id: string): DigisacJob {
    const job = this.jobs.get(id);
    if (!job) throw notFound("Importação não encontrada. Comece de novo.");
    return publicJob(job);
  }

  apply(id: string): DigisacJob {
    const job = this.jobs.get(id);
    if (!job) throw notFound("Importação não encontrada. Comece de novo.");
    if (job.status !== "ready" || !job.plan) throw badRequest("A prévia ainda não está pronta.");
    job.status = "applying";
    job.progress = "Importando…";
    const plan = job.plan;
    void applyPlan(this.prisma, plan, job.userId, (t) => {
      if (job.stopRequested) throw new StopRequested();
      job.progress = t;
    })
      .then((result) => {
        job.result = result;
        job.status = "done";
        job.progress = "Importação concluída.";
        job.plan = null;
      })
      .catch((err) => {
        job.plan = null;
        if (err instanceof StopRequested) {
          job.status = "error";
          job.error = "Importação parada. O que já foi gravado fica; rodar de novo continua de onde parou, sem duplicar.";
          job.progress = "Parada.";
          return;
        }
        job.status = "error";
        job.error = "A importação parou no meio. O que já foi gravado fica; pode rodar de novo, sem duplicar.";
        this.logger.error({ jobId: job.id, error: err instanceof Error ? err.message : "erro" }, "falha ao gravar a importação do Digisac");
      });
    return publicJob(job);
  }

  /**
   * Para a importação. Na leitura ou na prévia nada foi gravado; na gravação,
   * para entre um lote e outro e o que já entrou fica.
   */
  stop(id: string): DigisacJob {
    const job = this.jobs.get(id);
    if (!job) throw notFound("Importação não encontrada.");
    if (job.status === "fetching" || job.status === "ready") {
      job.stopRequested = true;
      job.status = "error";
      job.plan = null;
      job.preview = null;
      job.error = "Importação parada. Nada foi gravado.";
      job.progress = "Parada.";
    } else if (job.status === "applying") {
      job.stopRequested = true;
      job.progress = "Parando depois do lote atual…";
    }
    return publicJob(job);
  }

  /** Para os testes: espera a tarefa sair de "lendo" ou "importando". */
  async settle(id: string) {
    for (let i = 0; i < 500; i++) {
      const j = this.jobs.get(id);
      if (!j || (j.status !== "fetching" && j.status !== "applying")) return;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

function publicJob(j: Job): DigisacJob {
  return { id: j.id, status: j.status, progress: j.progress, preview: j.preview, result: j.result, error: j.error, createdAt: j.createdAt };
}
