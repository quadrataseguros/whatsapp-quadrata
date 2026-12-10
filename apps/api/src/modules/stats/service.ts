import {
  DEFAULT_STATS_SETTINGS,
  statsSettingsSchema,
  type StatsGroupRow,
  type StatsMetric,
  type StatsNow,
  type StatsQuery,
  type StatsSettings,
  type StatsSummary,
  type StatsTicketRow,
} from "@wq/shared";
import type { PrismaClient } from "../../lib/prisma.js";
import { displayName } from "../contacts/mappers.js";
import { daysBetween, durationStat, spDay, spStartOfDay, ticketTimes, type TicketTimes } from "./metrics.js";
import { protocolOf } from "./tickets.js";

/** Online = pediu algo ao servidor nos últimos 2 minutos (o painel consulta a cada poucos segundos). */
export const ONLINE_WINDOW_MS = 2 * 60 * 1000;

const ticketInclude = {
  conversation: {
    include: {
      contact: { include: { tags: { include: { tag: { select: { name: true } } } } } },
      connection: { select: { name: true } },
    },
  },
  assignedTo: { select: { name: true } },
  department: { select: { name: true } },
} as const;

interface Scoped {
  ticket: {
    id: string;
    number: number;
    origin: string;
    openedAt: Date;
    closedAt: Date | null;
    botHandoffAt: Date | null;
    assignedToId: string | null;
    departmentId: string | null;
    conversationId: string;
    conversation: {
      contactId: string;
      contact: { name: string | null; pushName: string | null; phone: string | null; waId: string; tags: { tag: { name: string } }[] };
      connection: { name: string };
    };
    assignedTo: { name: string } | null;
    department: { name: string } | null;
  };
  times: TicketTimes;
  openedIn: boolean;
  closedIn: boolean;
  /** Mensagens do chamado dentro do período. */
  received: number;
  sent: number;
  /** Esperas que começaram dentro do período. */
  waitsIn: number[];
}

/** Estatísticas de atendimento (RQ-EST): sempre calculadas a partir dos chamados. */
export class StatsService {
  constructor(private readonly prisma: PrismaClient) {}

  private range(q: StatsQuery) {
    const start = spStartOfDay(q.from);
    const end = new Date(spStartOfDay(q.to).getTime() + 24 * 3600 * 1000);
    return { start, end };
  }

  /** Chamados que estiveram abertos em algum momento do período, com os filtros aplicados. */
  private async load(q: StatsQuery): Promise<Scoped[]> {
    const { start, end } = this.range(q);
    const tickets = await this.prisma.ticket.findMany({
      where: {
        openedAt: { lt: end },
        OR: [{ closedAt: null }, { closedAt: { gte: start } }],
        ...(q.userId ? { assignedToId: q.userId } : {}),
        ...(q.departmentId ? { departmentId: q.departmentId } : {}),
        conversation: {
          ...(q.connectionId ? { connectionId: q.connectionId } : {}),
          ...(q.tagId ? { contact: { tags: { some: { tagId: q.tagId } } } } : {}),
        },
      },
      include: ticketInclude,
      orderBy: { openedAt: "desc" },
    });
    if (tickets.length === 0) return [];

    const byTicket = new Map<string, { createdAt: Date; direction: "IN" | "OUT"; isBot: boolean }[]>();
    const ids = tickets.map((t) => t.id);
    for (let i = 0; i < ids.length; i += 2000) {
      const msgs = await this.prisma.message.findMany({
        where: { ticketId: { in: ids.slice(i, i + 2000) }, isNote: false },
        select: { ticketId: true, createdAt: true, direction: true, isBot: true },
        orderBy: { createdAt: "asc" },
      });
      for (const m of msgs) {
        const list = byTicket.get(m.ticketId!) ?? [];
        list.push(m);
        byTicket.set(m.ticketId!, list);
      }
    }

    const inRange = (d: Date | null) => !!d && d >= start && d < end;
    return tickets.map((ticket) => {
      const msgs = byTicket.get(ticket.id) ?? [];
      const times = ticketTimes(ticket, msgs);
      let received = 0;
      let sent = 0;
      for (const m of msgs) {
        if (!inRange(m.createdAt)) continue;
        if (m.direction === "IN") received++;
        else sent++;
      }
      return {
        ticket,
        times,
        openedIn: inRange(ticket.openedAt),
        closedIn: inRange(ticket.closedAt),
        received,
        sent,
        waitsIn: times.waits.filter((w) => inRange(w.start)).map((w) => w.ms),
      };
    });
  }

  private group(rows: Scoped[], key: (s: Scoped) => { id: string | null; name: string }): StatsGroupRow[] {
    const groups = new Map<string, { id: string | null; name: string; rows: Scoped[] }>();
    for (const r of rows) {
      const k = key(r);
      const g = groups.get(k.id ?? "") ?? { ...k, rows: [] };
      g.rows.push(r);
      groups.set(k.id ?? "", g);
    }
    return [...groups.values()]
      .map((g) => ({
        id: g.id,
        name: g.name,
        opened: g.rows.filter((r) => r.openedIn).length,
        closed: g.rows.filter((r) => r.closedIn).length,
        messages: g.rows.reduce((s, r) => s + r.received + r.sent, 0),
        firstWait: durationStat(g.rows.filter((r) => r.openedIn && r.times.firstWaitMs != null).map((r) => r.times.firstWaitMs!)),
        wait: durationStat(g.rows.flatMap((r) => r.waitsIn)),
        handle: durationStat(g.rows.filter((r) => r.closedIn).map((r) => r.times.handleMs!)),
      }))
      .filter((g) => g.opened + g.closed + g.messages > 0)
      .sort((a, b) => b.opened - a.opened || a.name.localeCompare(b.name, "pt-BR"));
  }

  async summary(q: StatsQuery): Promise<StatsSummary> {
    const rows = await this.load(q);
    const opened = rows.filter((r) => r.openedIn);
    const closed = rows.filter((r) => r.closedIn);
    const withMessages = rows.filter((r) => r.received + r.sent > 0);

    const daily = new Map(daysBetween(q.from, q.to).map((d) => [d, { date: d, opened: 0, closed: 0, sent: 0, received: 0 }]));
    const { start, end } = this.range(q);
    for (const r of opened) daily.get(spDay(r.ticket.openedAt))!.opened++;
    for (const r of closed) daily.get(spDay(r.ticket.closedAt!))!.closed++;
    // Mensagens por dia: conta direto no banco, pelos mesmos chamados.
    const ids = withMessages.map((r) => r.ticket.id);
    for (let i = 0; i < ids.length; i += 2000) {
      const msgs = await this.prisma.message.findMany({
        where: { ticketId: { in: ids.slice(i, i + 2000) }, isNote: false, createdAt: { gte: start, lt: end } },
        select: { createdAt: true, direction: true },
      });
      for (const m of msgs) {
        const d = daily.get(spDay(m.createdAt));
        if (!d) continue;
        if (m.direction === "IN") d.received++;
        else d.sent++;
      }
    }

    const sent = rows.reduce((s, r) => s + r.sent, 0);
    const received = rows.reduce((s, r) => s + r.received, 0);
    return {
      from: q.from,
      to: q.to,
      opened: opened.length,
      closed: closed.length,
      contacts: new Set(withMessages.map((r) => r.ticket.conversation.contactId)).size,
      messages: { total: sent + received, sent, received },
      firstWait: durationStat(opened.filter((r) => r.times.firstWaitMs != null).map((r) => r.times.firstWaitMs!)),
      firstWaitAfterBot: durationStat(
        opened.filter((r) => r.times.firstWaitAfterBotMs != null).map((r) => r.times.firstWaitAfterBotMs!),
      ),
      wait: durationStat(rows.flatMap((r) => r.waitsIn)),
      handle: durationStat(closed.map((r) => r.times.handleMs!)),
      daily: [...daily.values()],
      departments: this.group(rows, (r) => ({
        id: r.ticket.departmentId,
        name: r.ticket.department?.name ?? "Sem departamento",
      })),
      agents: this.group(rows, (r) => ({ id: r.ticket.assignedToId, name: r.ticket.assignedTo?.name ?? "Sem atendente" })),
    };
  }

  /** Chamados que formam um número da tela. */
  async list(q: StatsQuery, metric: StatsMetric): Promise<StatsTicketRow[]> {
    const rows = await this.load(q);
    const pick: Record<StatsMetric, (r: Scoped) => boolean> = {
      opened: (r) => r.openedIn,
      closed: (r) => r.closedIn,
      contacts: (r) => r.received + r.sent > 0,
      messages: (r) => r.received + r.sent > 0,
      firstWait: (r) => r.openedIn && r.times.firstWaitMs != null,
      firstWaitAfterBot: (r) => r.openedIn && r.times.firstWaitAfterBotMs != null,
      wait: (r) => r.waitsIn.length > 0,
      handle: (r) => r.closedIn,
    };
    return rows.filter(pick[metric]).map(toRow);
  }

  /** Exportação: um chamado por linha, todos os que estiveram abertos no período. */
  async exportRows(q: StatsQuery): Promise<StatsTicketRow[]> {
    return (await this.load(q)).map(toRow);
  }

  // ------------------------------------------------------------ agora e parados

  async getSettings(): Promise<StatsSettings> {
    const row = await this.prisma.setting.findUnique({ where: { key: "stats" } });
    const parsed = statsSettingsSchema.safeParse(row?.value);
    return parsed.success ? parsed.data : DEFAULT_STATS_SETTINGS;
  }

  async setSettings(value: StatsSettings): Promise<StatsSettings> {
    await this.prisma.setting.upsert({ where: { key: "stats" }, create: { key: "stats", value }, update: { value } });
    return value;
  }

  private async agedCutoff() {
    const { agedHours } = await this.getSettings();
    return { agedHours, cutoff: new Date(Date.now() - agedHours * 3600 * 1000) };
  }

  async agedCount(): Promise<number> {
    const { cutoff } = await this.agedCutoff();
    return this.prisma.ticket.count({ where: { closedAt: null, openedAt: { lt: cutoff } } });
  }

  /** RQ-EST-13: chamados abertos há mais de X horas, mais antigos primeiro. */
  async aged(): Promise<{ agedHours: number; tickets: StatsTicketRow[] }> {
    const { agedHours, cutoff } = await this.agedCutoff();
    const tickets = await this.prisma.ticket.findMany({
      where: { closedAt: null, openedAt: { lt: cutoff } },
      include: ticketInclude,
      orderBy: { openedAt: "asc" },
      take: 500,
    });
    const msgs = await this.prisma.message.findMany({
      where: { ticketId: { in: tickets.map((t) => t.id) }, isNote: false },
      select: { ticketId: true, createdAt: true, direction: true, isBot: true },
      orderBy: { createdAt: "asc" },
    });
    return {
      agedHours,
      tickets: tickets.map((ticket) => {
        const own = msgs.filter((m) => m.ticketId === ticket.id);
        const times = ticketTimes(ticket, own);
        return toRow({
          ticket,
          times,
          openedIn: true,
          closedIn: false,
          received: own.filter((m) => m.direction === "IN").length,
          sent: own.filter((m) => m.direction === "OUT").length,
          waitsIn: [],
        });
      }),
    };
  }

  /** RQ-EST-08: painel "Agora". */
  async now(): Promise<StatsNow> {
    const { agedHours, cutoff } = await this.agedCutoff();
    const [users, open] = await Promise.all([
      this.prisma.user.findMany({ where: { active: true }, select: { id: true, name: true, lastSeenAt: true }, orderBy: { name: "asc" } }),
      this.prisma.ticket.findMany({
        where: { closedAt: null },
        select: { openedAt: true, assignedToId: true, departmentId: true, department: { select: { name: true } } },
      }),
    ]);
    const now = Date.now();
    const agents = users.map((u) => {
      const mine = open.filter((t) => t.assignedToId === u.id);
      const oldest = mine.reduce<Date | null>((o, t) => (!o || t.openedAt < o ? t.openedAt : o), null);
      return {
        id: u.id,
        name: u.name,
        online: !!u.lastSeenAt && now - u.lastSeenAt.getTime() < ONLINE_WINDOW_MS,
        lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
        openTickets: mine.length,
        oldestOpenedAt: oldest?.toISOString() ?? null,
      };
    });
    agents.sort((a, b) => Number(b.online) - Number(a.online) || b.openTickets - a.openTickets || a.name.localeCompare(b.name, "pt-BR"));

    const queue = new Map<string, { departmentId: string | null; name: string; count: number }>();
    for (const t of open.filter((t) => !t.assignedToId)) {
      const k = t.departmentId ?? "";
      const q = queue.get(k) ?? { departmentId: t.departmentId, name: t.department?.name ?? "Sem departamento", count: 0 };
      q.count++;
      queue.set(k, q);
    }
    return {
      agents,
      queue: [...queue.values()].sort((a, b) => b.count - a.count),
      openTotal: open.length,
      unassignedTotal: open.filter((t) => !t.assignedToId).length,
      agedTotal: open.filter((t) => t.openedAt < cutoff).length,
      agedHours,
    };
  }
}

function toRow(r: Scoped): StatsTicketRow {
  const t = r.ticket;
  const waits = r.times.waits.map((w) => w.ms);
  return {
    id: t.id,
    protocol: protocolOf(t),
    conversationId: t.conversationId,
    contactName: displayName(t.conversation.contact),
    contactPhone: t.conversation.contact.phone,
    connectionName: t.conversation.connection.name,
    departmentName: t.department?.name ?? null,
    assigneeName: t.assignedTo?.name ?? null,
    origin: t.origin === "agent" ? "agent" : "client",
    openedAt: t.openedAt.toISOString(),
    closedAt: t.closedAt?.toISOString() ?? null,
    firstWaitMs: r.times.firstWaitMs,
    firstWaitAfterBotMs: r.times.firstWaitAfterBotMs,
    waitMeanMs: waits.length ? Math.round(waits.reduce((s, v) => s + v, 0) / waits.length) : null,
    handleMs: r.times.handleMs,
    received: r.received,
    sent: r.sent,
    tags: t.conversation.contact.tags.map((ct) => ct.tag.name),
  };
}
