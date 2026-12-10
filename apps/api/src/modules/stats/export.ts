import writeXlsxFile from "write-excel-file/node";
import { formatDuration, type StatsSummary, type StatsTicketRow } from "@wq/shared";

const SP_DATE_TIME = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const dateTime = (iso: string | null) => (iso ? SP_DATE_TIME.format(new Date(iso)).replace(",", "") : "");
const minutes = (ms: number | null) => (ms == null ? null : Math.round(ms / 6000) / 10);

type Value = string | number | null;

const COLUMNS: { title: string; width: number; value: (r: StatsTicketRow) => Value }[] = [
  { title: "Protocolo", width: 14, value: (r) => r.protocol },
  { title: "Situação", width: 10, value: (r) => (r.closedAt ? "Fechado" : "Aberto") },
  { title: "Aberto em", width: 17, value: (r) => dateTime(r.openedAt) },
  { title: "Fechado em", width: 17, value: (r) => dateTime(r.closedAt) },
  { title: "Cliente", width: 28, value: (r) => r.contactName },
  { title: "Telefone", width: 16, value: (r) => r.contactPhone ?? "" },
  { title: "Número", width: 18, value: (r) => r.connectionName },
  { title: "Departamento", width: 18, value: (r) => r.departmentName ?? "" },
  { title: "Atendente", width: 18, value: (r) => r.assigneeName ?? "" },
  { title: "Origem", width: 10, value: (r) => (r.origin === "agent" ? "Atendente" : "Cliente") },
  { title: "Tags", width: 24, value: (r) => r.tags.join(", ") },
  { title: "Mensagens recebidas no período", width: 12, value: (r) => r.received },
  { title: "Mensagens enviadas no período", width: 12, value: (r) => r.sent },
  { title: "1º tempo de espera", width: 12, value: (r) => (r.firstWaitMs == null ? "" : formatDuration(r.firstWaitMs)) },
  { title: "1º tempo de espera (min)", width: 12, value: (r) => minutes(r.firstWaitMs) },
  { title: "1º tempo após o robô", width: 12, value: (r) => (r.firstWaitAfterBotMs == null ? "" : formatDuration(r.firstWaitAfterBotMs)) },
  { title: "1º tempo após o robô (min)", width: 12, value: (r) => minutes(r.firstWaitAfterBotMs) },
  { title: "Tempo médio de espera", width: 12, value: (r) => (r.waitMeanMs == null ? "" : formatDuration(r.waitMeanMs)) },
  { title: "Tempo médio de espera (min)", width: 12, value: (r) => minutes(r.waitMeanMs) },
  { title: "Tempo de atendimento", width: 12, value: (r) => (r.handleMs == null ? "" : formatDuration(r.handleMs)) },
  { title: "Tempo de atendimento (min)", width: 12, value: (r) => minutes(r.handleMs) },
];

/** Planilhas abrem "=..." como fórmula: texto vindo do WhatsApp nunca pode virar fórmula. */
function safeText(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

/** CSV com ";" e BOM, do jeito que o Excel em português abre direto. */
export function toCsv(rows: StatsTicketRow[]): string {
  const cell = (v: Value) => {
    if (v == null) return "";
    if (typeof v === "number") return String(v).replace(".", ",");
    const s = safeText(v);
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [COLUMNS.map((c) => cell(c.title)).join(";")];
  for (const r of rows) lines.push(COLUMNS.map((c) => cell(c.value(r))).join(";"));
  return `﻿${lines.join("\r\n")}\r\n`;
}

export async function toXlsx(rows: StatsTicketRow[], summary: StatsSummary): Promise<Buffer> {
  const header = COLUMNS.map((c) => ({ value: c.title, fontWeight: "bold" as const }));
  const data = rows.map((r) =>
    COLUMNS.map((c) => {
      const v = c.value(r);
      if (v == null || v === "") return null;
      return typeof v === "number" ? { value: v, type: Number } : { value: safeText(v), type: String };
    }),
  );
  const d = (label: string, s: { mean: number | null; median: number | null; count: number }) => [
    { value: label },
    { value: formatDuration(s.mean) },
    { value: formatDuration(s.median) },
    { value: s.count, type: Number },
  ];
  const bold = (v: string) => ({ value: v, fontWeight: "bold" as const });
  const resumo = [
    [bold(`Estatísticas de ${summary.from.split("-").reverse().join("/")} a ${summary.to.split("-").reverse().join("/")}`)],
    [],
    [bold("Chamados abertos"), { value: summary.opened, type: Number }],
    [bold("Chamados fechados"), { value: summary.closed, type: Number }],
    [bold("Contatos únicos"), { value: summary.contacts, type: Number }],
    [bold("Mensagens"), { value: summary.messages.total, type: Number }],
    [bold("Enviadas"), { value: summary.messages.sent, type: Number }],
    [bold("Recebidas"), { value: summary.messages.received, type: Number }],
    [],
    [bold("Tempo"), bold("Média"), bold("Mediana"), bold("Casos")],
    d("1º tempo de espera", summary.firstWait),
    d("1º tempo de espera após o robô", summary.firstWaitAfterBot),
    d("Tempo médio de espera", summary.wait),
    d("Tempo médio de atendimento (TMA)", summary.handle),
    [],
    [bold("Departamento"), bold("Abertos"), bold("Fechados"), bold("Mensagens"), bold("1ª espera (média)"), bold("1ª espera (mediana)"), bold("TMA (média)"), bold("TMA (mediana)")],
    ...summary.departments.map((g) => [
      { value: g.name },
      { value: g.opened, type: Number },
      { value: g.closed, type: Number },
      { value: g.messages, type: Number },
      { value: formatDuration(g.firstWait.mean) },
      { value: formatDuration(g.firstWait.median) },
      { value: formatDuration(g.handle.mean) },
      { value: formatDuration(g.handle.median) },
    ]),
  ];
  return writeXlsxFile([
    {
      sheet: "Chamados",
      data: [header, ...data],
      columns: COLUMNS.map((c) => ({ width: c.width })),
      stickyRowsCount: 1,
    },
    { sheet: "Resumo", data: resumo as never, columns: [{ width: 34 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 16 }, { width: 18 }, { width: 14 }, { width: 14 }] },
  ]).toBuffer();
}
