import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import type { DigisacJob } from "@wq/shared";
import type { PrismaClient } from "../../lib/prisma.js";
import { HttpError, badRequest, conflict, notFound } from "../../lib/errors.js";
import { DigisacClient, normalizeDigisacUrl, type FetchLike } from "./client.js";
import { applyPlan, buildPlan, readContact, readQuickReply, readTag, type ImportPlan } from "./importer.js";

interface Job extends DigisacJob {
  userId: string;
  plan: ImportPlan | null;
}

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

  start(userId: string, input: { baseUrl: string; token: string }): DigisacJob {
    this.cleanup();
    const baseUrl = normalizeDigisacUrl(input.baseUrl);
    if (!baseUrl) throw badRequest("Use o endereço da conta do Digisac, por exemplo https://quadrataseguros.digisac.chat");
    if (this.busy()) throw conflict("Já existe uma importação em andamento. Aguarde terminar.");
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
    };
    this.jobs.set(job.id, job);
    const client = new DigisacClient(baseUrl, input.token, this.fetchImpl);
    void this.fetchAll(job, client);
    return publicJob(job);
  }

  private async fetchAll(job: Job, client: DigisacClient) {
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
          job.progress = `Lendo contatos: página ${page} de ${last}…`;
        },
      });
      const contacts = rawContacts.map((c) => readContact(c, tagsById));
      job.progress = "Comparando com os contatos daqui…";
      job.plan = await buildPlan(this.prisma, { tags, contacts, quickReplies });
      job.preview = job.plan.preview;
      job.status = "ready";
      job.progress = "Prévia pronta. Confira e confirme a importação.";
    } catch (err) {
      job.status = "error";
      job.error = err instanceof HttpError ? err.message : "Não foi possível ler os dados do Digisac. Confira o endereço e tente de novo.";
      // Sem token e sem dados no log: só o tipo do erro.
      this.logger.warn({ jobId: job.id, error: err instanceof Error ? err.name : "erro" }, "falha na leitura do Digisac");
    }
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
    void applyPlan(this.prisma, plan, job.userId, (t) => (job.progress = t))
      .then((result) => {
        job.result = result;
        job.status = "done";
        job.progress = "Importação concluída.";
        job.plan = null;
      })
      .catch((err) => {
        job.status = "error";
        job.error = "A importação parou no meio. O que já foi gravado fica; pode rodar de novo, sem duplicar.";
        this.logger.error({ jobId: job.id, error: err instanceof Error ? err.message : "erro" }, "falha ao gravar a importação do Digisac");
      });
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
