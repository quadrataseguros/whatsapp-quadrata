import type { DurationStat } from "@wq/shared";

/** Mensagem do chamado, sem notas internas. */
export interface MetricMessage {
  createdAt: Date;
  direction: "IN" | "OUT";
  isBot: boolean;
}

export interface TicketTimes {
  /** Primeira mensagem do cliente no chamado. */
  firstClientAt: Date | null;
  /** Primeira resposta humana depois da primeira mensagem do cliente. */
  firstHumanAt: Date | null;
  /** RQ-EST-04: da 1ª mensagem do cliente até a 1ª resposta humana. */
  firstWaitMs: number | null;
  /** RQ-EST-05: da passagem do robô até a 1ª resposta humana. */
  firstWaitAfterBotMs: number | null;
  /** RQ-EST-06: cada espera do cliente até a resposta da equipe. */
  waits: { start: Date; ms: number }[];
  /** RQ-EST-07: da abertura ao encerramento. */
  handleMs: number | null;
}

const isHuman = (m: MetricMessage) => m.direction === "OUT" && !m.isBot;

/**
 * Tempos de um chamado. Resposta da equipe é mensagem enviada por pessoa
 * (painel ou celular); robô e notas internas não contam.
 * As mensagens precisam vir em ordem de criação.
 */
export function ticketTimes(
  ticket: { openedAt: Date; closedAt: Date | null; botHandoffAt: Date | null },
  messages: MetricMessage[],
): TicketTimes {
  const firstClient = messages.find((m) => m.direction === "IN") ?? null;
  const firstHuman = firstClient ? (messages.find((m) => isHuman(m) && m.createdAt >= firstClient.createdAt) ?? null) : null;
  const afterBot = ticket.botHandoffAt
    ? (messages.find((m) => isHuman(m) && m.createdAt >= ticket.botHandoffAt!) ?? null)
    : null;

  const waits: { start: Date; ms: number }[] = [];
  let pending: Date | null = null;
  for (const m of messages) {
    if (m.direction === "IN") {
      pending ??= m.createdAt;
    } else if (isHuman(m) && pending) {
      waits.push({ start: pending, ms: m.createdAt.getTime() - pending.getTime() });
      pending = null;
    }
  }

  return {
    firstClientAt: firstClient?.createdAt ?? null,
    firstHumanAt: firstHuman?.createdAt ?? null,
    firstWaitMs: firstClient && firstHuman ? firstHuman.createdAt.getTime() - firstClient.createdAt.getTime() : null,
    firstWaitAfterBotMs:
      ticket.botHandoffAt && afterBot ? afterBot.createdAt.getTime() - ticket.botHandoffAt.getTime() : null,
    waits,
    handleMs: ticket.closedAt ? ticket.closedAt.getTime() - ticket.openedAt.getTime() : null,
  };
}

/** Média e mediana. */
export function durationStat(values: number[]): DurationStat {
  if (values.length === 0) return { mean: null, median: null, count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const mean = sorted.reduce((s, v) => s + v, 0) / sorted.length;
  return { mean: Math.round(mean), median: Math.round(median), count: sorted.length };
}

const SP_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Dia (AAAA-MM-DD) no fuso de São Paulo. */
export function spDay(d: Date): string {
  return SP_DAY.format(d);
}

/**
 * Início do dia em São Paulo. O Brasil não tem horário de verão desde 2019,
 * então o fuso é sempre -03:00.
 */
export function spStartOfDay(day: string): Date {
  return new Date(`${day}T00:00:00-03:00`);
}

/** Lista de dias entre "from" e "to", inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = spStartOfDay(from); spDay(d) <= to; d = new Date(d.getTime() + 24 * 3600 * 1000)) {
    out.push(spDay(d));
    if (out.length > 1000) break;
  }
  return out;
}
