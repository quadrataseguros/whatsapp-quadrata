import { createHash } from "node:crypto";
import type { Logger } from "pino";
import {
  prefillFromReading,
  proposalReadingSchema,
  type ProposalItem,
  type ProposalReading,
  type ProposalStatus,
} from "@wq/shared";
import type { Encryptor } from "../../lib/crypto.js";
import type { PrismaClient } from "../../lib/prisma.js";

/** Depois disso o envio fica "com erro" e só volta com "Tentar de novo". */
const MAX_ATTEMPTS = 12;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 30 * 60_000;
/** O APP QUADRATA pode estar acordando (Railway): espera até 60 s. */
const REQUEST_TIMEOUT_MS = 60_000;
/** A leitura costuma levar segundos; depois disso o painel avisa que está demorando. */
export const READING_SLOW_AFTER_MS = 15 * 60_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export interface CaixaMagicaConfig {
  url?: string;
  token?: string;
}

/** Erro que não adianta repetir (PDF recusado, chave errada): para de tentar. */
class PermanentError extends Error {}

export function pdfDigest(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

type Row = {
  id: string;
  fileName: string;
  status: string;
  lastError: string | null;
  reading: unknown;
  readAt: Date | null;
  dealId: string | null;
  createdAt: Date;
  user: { id: string; name: string } | null;
};

export function toProposalItem(r: Row): ProposalItem {
  const parsed = r.reading ? proposalReadingSchema.safeParse(r.reading) : null;
  const reading: ProposalReading | null = parsed?.success ? parsed.data : null;
  return {
    id: r.id,
    fileName: r.fileName,
    status: r.status as ProposalStatus,
    uploadedBy: r.user,
    error: r.lastError ?? (reading?.estado === "erro" ? (reading.motivos[0] ?? "Não foi possível ler o PDF.") : null),
    reasons: reading?.estado === "lida" ? reading.motivos : [],
    outcome: reading?.estado === "lida" ? reading.resultado : null,
    whatsapp: reading?.whatsapp ?? null,
    prefill: prefillFromReading(reading),
    dealId: r.dealId,
    createdAt: r.createdAt.toISOString(),
    readAt: r.readAt?.toISOString() ?? null,
  };
}

export const proposalInclude = { user: { select: { id: true, name: true } } } as const;

/**
 * Entrega os PDFs arrastados no Dashboard à Caixa Mágica (APP QUADRATA).
 *
 * - O PDF fica criptografado no banco só até a Caixa Mágica receber; depois é apagado.
 * - Se o APP QUADRATA estiver fora do ar, tenta de novo com espera crescente.
 * - A Caixa Mágica não duplica: o mesmo conteúdo (sha256) nunca vira duas importações.
 * - A leitura volta pelo aviso `POST /api/integrations/proposals/:id/reading` (chave de integração).
 */
export class ProposalSync {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly encryptor: Encryptor,
    private readonly logger: Logger,
    private readonly config: CaixaMagicaConfig,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    /** Envia logo depois de cada PDF (desligado nos testes, que chamam processDue). */
    private readonly autoFlush = true,
  ) {}

  get configured(): boolean {
    return !!this.config.url && !!this.config.token;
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

  kick() {
    if (!this.autoFlush || this.running) return;
    this.running = this.processDue()
      .then(() => undefined)
      .catch((err) => this.logger.error({ err }, "caixa mágica: falha ao processar a fila"))
      .finally(() => {
        this.running = null;
      });
  }

  /** Guarda o PDF (criptografado) na fila de envio. */
  async enqueue(userId: string, fileName: string, data: Buffer) {
    const row = await this.prisma.proposalUpload.create({
      data: {
        userId,
        fileName: fileName.slice(0, 200),
        sha256: pdfDigest(data),
        pdf: new Uint8Array(this.encryptor.encryptBuffer(data)),
      },
      include: proposalInclude,
    });
    this.kick();
    return row;
  }

  /** Volta para a fila um envio com erro. */
  async retry(id: string) {
    const res = await this.prisma.proposalUpload.updateMany({
      where: { id, status: "FAILED", pdf: { not: null } },
      data: { status: "QUEUED", attempts: 0, nextAttemptAt: new Date(), lockedUntil: null, lastError: null },
    });
    if (res.count > 0) this.kick();
    return res.count > 0;
  }

  /** Envia o que está vencido na fila. Devolve quantos itens foram processados. */
  async processDue(limit = 5): Promise<number> {
    if (!this.configured) return 0;
    const claimed = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE "proposal_uploads" SET "locked_until" = now() + interval '2 minutes'
      WHERE "id" IN (
        SELECT "id" FROM "proposal_uploads"
        WHERE "status" = 'QUEUED' AND "next_attempt_at" <= now() AND ("locked_until" IS NULL OR "locked_until" < now())
        ORDER BY "next_attempt_at" LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"`;
    for (const { id } of claimed) await this.deliver(id);
    return claimed.length;
  }

  private async deliver(id: string) {
    const row = await this.prisma.proposalUpload.findUnique({ where: { id } });
    if (!row || row.status !== "QUEUED") return;
    try {
      if (!row.pdf) throw new PermanentError("O PDF não está mais guardado: arraste de novo.");
      const data = this.encryptor.decryptBuffer(Buffer.from(row.pdf));
      const result = await this.send(row.id, row.fileName, data);
      await this.prisma.proposalUpload.update({
        where: { id },
        data: {
          status: result.repeated ? "DUPLICATE" : "SENT",
          pdf: null,
          lockedUntil: null,
          lastError: null,
          attempts: row.attempts + 1,
        },
      });
      this.logger.info({ proposalId: id, repeated: result.repeated }, "caixa mágica: PDF entregue");
    } catch (err) {
      const attempts = row.attempts + 1;
      const permanent = err instanceof PermanentError || attempts >= MAX_ATTEMPTS;
      const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempts - 1));
      const message = (err as Error).message.slice(0, 300);
      await this.prisma.proposalUpload.update({
        where: { id },
        data: {
          status: permanent ? "FAILED" : "QUEUED",
          attempts,
          lastError: message,
          lockedUntil: null,
          nextAttemptAt: new Date(Date.now() + delay),
          // PDF recusado de vez: não guarda um arquivo que não vai a lugar nenhum.
          ...(err instanceof PermanentError && /recusou o arquivo/.test(message) ? { pdf: null } : {}),
        },
      });
      this.logger.warn({ proposalId: id, attempts, permanent, error: message }, "caixa mágica: envio falhou");
    }
  }

  private async send(id: string, fileName: string, data: Buffer): Promise<{ repeated: boolean }> {
    const url = `${this.config.url!.replace(/\/+$/, "")}/api/caixa-magica`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.token}`,
          "content-type": "application/pdf",
          "x-nome-arquivo": encodeURIComponent(fileName),
          "x-ref-externa": id,
        },
        body: new Uint8Array(data),
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(`Caixa Mágica fora do ar ou sem resposta (${(err as Error).name === "TimeoutError" ? "tempo esgotado" : "falha de rede"})`);
    }
    if (res.ok) {
      try {
        const body = (await res.json()) as { repetido?: boolean };
        return { repeated: body.repetido === true };
      } catch {
        return { repeated: false };
      }
    }
    let detail = "";
    try {
      detail = ((await res.json()) as { erro?: string }).erro ?? "";
    } catch {
      detail = "";
    }
    if (res.status === 401 || res.status === 403) {
      throw new PermanentError("A Caixa Mágica recusou a chave (CAIXA_MAGICA_TOKEN). Confira no Render e no Railway.");
    }
    if (res.status === 400) {
      throw new PermanentError(`A Caixa Mágica recusou o arquivo${detail ? `: ${detail}` : "."}`);
    }
    // 5xx, 408, 429 e outros: tenta de novo.
    throw new Error(`Caixa Mágica respondeu ${res.status}${detail ? `: ${detail}` : ""}`);
  }
}
