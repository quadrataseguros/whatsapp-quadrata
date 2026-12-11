import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  formatDuration,
  type Department,
  type DurationStat,
  type StatsGroupRow,
  type StatsMetric,
  type StatsNow,
  type StatsSummary,
  type StatsTicketRow,
  type TagRef,
} from "@wq/shared";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { Alert, Button, Input, Select } from "../components/ui";
import { BarChart } from "../components/BarChart";

type Tab = "geral" | "agora" | "parados";
type Preset = "hoje" | "7d" | "30d" | "mes" | "custom";

const COLOR_A = "#1a6fe6";
const COLOR_B = "#d97706";

/** Dia de hoje (AAAA-MM-DD) em São Paulo. */
function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}
function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00-03:00`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function presetRange(p: Preset): { from: string; to: string } | null {
  const t = today();
  if (p === "hoje") return { from: t, to: t };
  if (p === "7d") return { from: addDays(t, -6), to: t };
  if (p === "30d") return { from: addDays(t, -29), to: t };
  if (p === "mes") return { from: `${t.slice(0, 8)}01`, to: t };
  return null;
}
const brDay = (d: string) => d.split("-").reverse().join("/");

const METRIC_LABEL: Record<StatsMetric, string> = {
  opened: "Chamados abertos",
  closed: "Chamados fechados",
  contacts: "Chamados dos contatos atendidos",
  messages: "Chamados com mensagens",
  firstWait: "1º tempo de espera",
  firstWaitAfterBot: "1º tempo de espera após o robô",
  wait: "Tempo médio de espera",
  handle: "Tempo médio de atendimento (TMA)",
};

export function StatsPage() {
  const [tab, setTab] = useState<Tab>("geral");
  const [aged, setAged] = useState<number | null>(null);
  const tabs: [Tab, string][] = [
    ["geral", "Visão geral"],
    ["agora", "Agora"],
    ["parados", aged ? `Parados (${aged})` : "Parados"],
  ];
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="mb-4 text-2xl font-semibold">Estatísticas de atendimento</h1>
      <div className="mb-5 flex border-b border-slate-200">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${tab === id ? "border-brand-600 font-medium text-brand-800" : "border-transparent text-slate-600 hover:text-slate-900"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "geral" && <OverviewTab />}
      {tab === "agora" && <NowTab onAged={setAged} />}
      {tab === "parados" && <AgedTab onAged={setAged} />}
    </div>
  );
}

// ------------------------------------------------------------ visão geral

function OverviewTab() {
  const [preset, setPreset] = useState<Preset>("7d");
  const [custom, setCustom] = useState(() => presetRange("7d")!);
  const [filters, setFilters] = useState({ userId: "", departmentId: "", connectionId: "", tagId: "" });
  const [options, setOptions] = useState<{
    users: { id: string; name: string }[];
    departments: Department[];
    numbers: { id: string; name: string }[];
    tags: TagRef[];
  }>({ users: [], departments: [], numbers: [], tags: [] });
  const [summary, setSummary] = useState<StatsSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [list, setList] = useState<{ metric: StatsMetric; title: string } | null>(null);

  const range = preset === "custom" ? custom : presetRange(preset)!;
  const query = useMemo(() => {
    const p = new URLSearchParams({ from: range.from, to: range.to });
    for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
    return p.toString();
  }, [range.from, range.to, filters]);

  useEffect(() => {
    void Promise.all([
      api<{ users: { id: string; name: string }[] }>("/team"),
      api<{ departments: Department[] }>("/departments"),
      api<{ numbers: { id: string; name: string }[] }>("/numbers"),
      api<{ tags: TagRef[] }>("/tags"),
    ])
      .then(([u, d, n, t]) => setOptions({ users: u.users, departments: d.departments, numbers: n.numbers, tags: t.tags }))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let stale = false;
    setLoading(true);
    api<StatsSummary>(`/stats/summary?${query}`)
      .then((s) => {
        if (stale) return;
        setSummary(s);
        setError(null);
      })
      .catch((e: Error) => !stale && setError(e.message))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [query]);

  const open = (metric: StatsMetric, title = METRIC_LABEL[metric]) => setList({ metric, title });
  const setFilter = (k: keyof typeof filters) => (e: { target: { value: string } }) =>
    setFilters((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-3">
        <FilterBox label="Período">
          <Select value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
            <option value="hoje">Hoje</option>
            <option value="7d">Últimos 7 dias</option>
            <option value="30d">Últimos 30 dias</option>
            <option value="mes">Este mês</option>
            <option value="custom">Personalizado</option>
          </Select>
        </FilterBox>
        {preset === "custom" && (
          <>
            <FilterBox label="De">
              <Input type="date" value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, from: e.target.value }))} />
            </FilterBox>
            <FilterBox label="Até">
              <Input type="date" value={custom.to} min={custom.from} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, to: e.target.value }))} />
            </FilterBox>
          </>
        )}
        <FilterBox label="Atendente">
          <Select value={filters.userId} onChange={setFilter("userId")}>
            <option value="">Todos</option>
            {options.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </FilterBox>
        <FilterBox label="Departamento">
          <Select value={filters.departmentId} onChange={setFilter("departmentId")}>
            <option value="">Todos</option>
            {options.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        </FilterBox>
        <FilterBox label="Número">
          <Select value={filters.connectionId} onChange={setFilter("connectionId")}>
            <option value="">Todos</option>
            {options.numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </Select>
        </FilterBox>
        <FilterBox label="Tag">
          <Select value={filters.tagId} onChange={setFilter("tagId")}>
            <option value="">Todas</option>
            {options.tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </FilterBox>
        <div className="ml-auto flex gap-2">
          <a href={`/api/stats/export?${query}&format=xlsx`}>
            <Button variant="secondary" type="button">
              Exportar XLSX
            </Button>
          </a>
          <a href={`/api/stats/export?${query}&format=csv`}>
            <Button variant="secondary" type="button">
              Exportar CSV
            </Button>
          </a>
        </div>
      </div>

      {error && <Alert>{error}</Alert>}
      {summary && (
        <div className={`space-y-5 transition-opacity ${loading ? "opacity-60" : ""}`}>
          <p className="text-sm text-slate-500">
            De {brDay(summary.from)} a {brDay(summary.to)}. Clique em um número para ver os chamados. Tempos corridos, no fuso de
            São Paulo.
          </p>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <CountTile label="Chamados abertos" value={summary.opened} onClick={() => open("opened")} />
            <CountTile label="Chamados fechados" value={summary.closed} onClick={() => open("closed")} />
            <CountTile label="Contatos únicos" value={summary.contacts} onClick={() => open("contacts")} />
            <CountTile
              label="Mensagens"
              value={summary.messages.total}
              hint={`${summary.messages.received} recebidas · ${summary.messages.sent} enviadas`}
              onClick={() => open("messages")}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <TimeTile label="1º tempo de espera" stat={summary.firstWait} onClick={() => open("firstWait")} />
            <TimeTile label="1º tempo de espera após o robô" stat={summary.firstWaitAfterBot} onClick={() => open("firstWaitAfterBot")} />
            <TimeTile label="Tempo médio de espera" stat={summary.wait} unit="esperas" onClick={() => open("wait")} />
            <TimeTile label="Tempo médio de atendimento (TMA)" stat={summary.handle} onClick={() => open("handle")} />
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <BarChart
              title="Chamados por dia"
              rows={summary.daily}
              series={[
                { key: "opened", label: "Abertos", color: COLOR_A },
                { key: "closed", label: "Fechados", color: COLOR_B },
              ]}
            />
            <BarChart
              title="Mensagens por dia"
              rows={summary.daily}
              series={[
                { key: "received", label: "Recebidas", color: COLOR_A },
                { key: "sent", label: "Enviadas", color: COLOR_B },
              ]}
            />
          </div>
          <GroupTable
            title="Por departamento"
            rows={summary.departments}
            onPick={(g) => g.id && setFilters((f) => ({ ...f, departmentId: g.id! }))}
          />
          <GroupTable title="Por atendente" rows={summary.agents} onPick={(g) => g.id && setFilters((f) => ({ ...f, userId: g.id! }))} />
        </div>
      )}
      {list && <TicketListModal title={list.title} url={`/stats/tickets?${query}&metric=${list.metric}`} metric={list.metric} onClose={() => setList(null)} />}
    </div>
  );
}

function FilterBox({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-36">
      <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
      {children}
    </label>
  );
}

function CountTile({ label, value, hint, onClick }: { label: string; value: number; hint?: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex flex-col items-start justify-start rounded-lg border border-slate-200 bg-white p-4 text-left hover:border-brand-400 hover:shadow-sm">
      <div className="text-sm text-slate-600">{label}</div>
      <div className="mt-1 text-3xl font-semibold tabular-nums text-slate-900">{value.toLocaleString("pt-BR")}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </button>
  );
}

function TimeTile({ label, stat, unit = "chamados", onClick }: { label: string; stat: DurationStat; unit?: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex flex-col items-start justify-start rounded-lg border border-slate-200 bg-white p-4 text-left hover:border-brand-400 hover:shadow-sm">
      <div className="text-sm text-slate-600">{label}</div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="text-2xl font-semibold tabular-nums text-slate-900">{formatDuration(stat.mean)}</span>
        <span className="text-xs text-slate-500">média</span>
      </div>
      <div className="mt-0.5 text-sm text-slate-700">
        <span className="font-medium tabular-nums">{formatDuration(stat.median)}</span> <span className="text-xs text-slate-500">mediana</span>
      </div>
      <div className="mt-1 text-xs text-slate-500">
        {stat.count} {unit}
      </div>
    </button>
  );
}

function GroupTable({ title, rows, onPick }: { title: string; rows: StatsGroupRow[]; onPick: (g: StatsGroupRow) => void }) {
  const both = (s: DurationStat) => (s.count ? `${formatDuration(s.mean)} / ${formatDuration(s.median)}` : "—");
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-2 text-sm font-semibold text-slate-800">{title}</div>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            <th className="px-4 py-2 font-medium">Nome</th>
            <th className="px-3 py-2 text-right font-medium">Abertos</th>
            <th className="px-3 py-2 text-right font-medium">Fechados</th>
            <th className="px-3 py-2 text-right font-medium">Mensagens</th>
            <th className="px-3 py-2 text-right font-medium">1ª espera (média / mediana)</th>
            <th className="px-3 py-2 text-right font-medium">Espera (média / mediana)</th>
            <th className="px-4 py-2 text-right font-medium">TMA (média / mediana)</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={7} className="px-4 py-4 text-center text-slate-500">
                Nenhum chamado no período.
              </td>
            </tr>
          )}
          {rows.map((g) => (
            <tr
              key={g.id ?? "none"}
              onClick={() => onPick(g)}
              title={g.id ? "Filtrar por esta linha" : undefined}
              className={`border-t border-slate-100 ${g.id ? "cursor-pointer hover:bg-brand-50/50" : ""}`}
            >
              <td className="px-4 py-2 font-medium text-slate-800">{g.name}</td>
              <td className="px-3 py-2 text-right tabular-nums">{g.opened}</td>
              <td className="px-3 py-2 text-right tabular-nums">{g.closed}</td>
              <td className="px-3 py-2 text-right tabular-nums">{g.messages}</td>
              <td className="px-3 py-2 text-right tabular-nums">{both(g.firstWait)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{both(g.wait)}</td>
              <td className="px-4 py-2 text-right tabular-nums">{both(g.handle)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function metricValue(t: StatsTicketRow, metric: StatsMetric): string {
  if (metric === "firstWait") return formatDuration(t.firstWaitMs);
  if (metric === "firstWaitAfterBot") return formatDuration(t.firstWaitAfterBotMs);
  if (metric === "wait") return formatDuration(t.waitMeanMs);
  if (metric === "handle") return formatDuration(t.handleMs);
  return `${t.received + t.sent}`;
}

function TicketListModal({ title, url, metric, onClose }: { title: string; url: string; metric?: StatsMetric; onClose: () => void }) {
  const [rows, setRows] = useState<StatsTicketRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ tickets: StatsTicketRow[] }>(url)
      .then((r) => setRows(r.tickets))
      .catch((e: Error) => setError(e.message));
  }, [url]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const valueLabel = metric && ["firstWait", "firstWaitAfterBot", "wait", "handle"].includes(metric) ? "Tempo" : "Mensagens no período";
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-2 md:p-6" onClick={onClose}>
      <div className="flex max-h-full w-full max-w-5xl flex-col rounded-lg bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 className="font-semibold">
            {title} {rows && <span className="font-normal text-slate-500">({rows.length})</span>}
          </h2>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-800" aria-label="Fechar">
            ✕
          </button>
        </div>
        <div className="overflow-auto">
          {error && <div className="p-4"><Alert>{error}</Alert></div>}
          {!rows && !error && <div className="p-6 text-center text-sm text-slate-500">Carregando…</div>}
          {rows && <TicketTable rows={rows} valueLabel={valueLabel} value={(t) => metricValue(t, metric ?? "messages")} />}
        </div>
      </div>
    </div>
  );
}

function TicketTable({ rows, valueLabel, value }: { rows: StatsTicketRow[]; valueLabel: string; value: (t: StatsTicketRow) => string }) {
  if (rows.length === 0) return <div className="p-6 text-center text-sm text-slate-500">Nenhum chamado.</div>;
  return (
    <table className="w-full whitespace-nowrap text-sm">
      <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
        <tr>
          <th className="px-4 py-2 font-medium">Protocolo</th>
          <th className="px-3 py-2 font-medium">Cliente</th>
          <th className="px-3 py-2 font-medium">Atendente</th>
          <th className="px-3 py-2 font-medium">Departamento</th>
          <th className="px-3 py-2 font-medium">Aberto em</th>
          <th className="px-3 py-2 font-medium">Fechado em</th>
          <th className="px-4 py-2 text-right font-medium">{valueLabel}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((t) => (
          <tr key={t.id} className="border-t border-slate-100 hover:bg-slate-50">
            <td className="px-4 py-2 font-mono text-xs">
              <Link to={`/conversas/${t.conversationId}`} className="text-brand-700 hover:underline">
                {t.protocol}
              </Link>
            </td>
            <td className="px-3 py-2">
              <Link to={`/conversas/${t.conversationId}`} title="Abrir conversa" className="hover:text-brand-700 hover:underline">
                {t.contactName}
              </Link>
            </td>
            <td className="px-3 py-2">{t.assigneeName ?? <span className="text-slate-400">Sem atendente</span>}</td>
            <td className="px-3 py-2">{t.departmentName ?? "—"}</td>
            <td className="px-3 py-2 tabular-nums">{formatDateTime(t.openedAt)}</td>
            <td className="px-3 py-2 tabular-nums">{t.closedAt ? formatDateTime(t.closedAt) : <span className="text-slate-400">Aberto</span>}</td>
            <td className="px-4 py-2 text-right tabular-nums">{value(t)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ------------------------------------------------------------ agora

function since(iso: string | null) {
  return iso ? formatDuration(Date.now() - new Date(iso).getTime()) : "—";
}

function NowTab({ onAged }: { onAged: (n: number) => void }) {
  const [now, setNow] = useState<StatsNow | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stopped = false;
    const load = () =>
      api<StatsNow>("/stats/now")
        .then((r) => {
          if (stopped) return;
          setNow(r);
          onAged(r.agedTotal);
          setError(null);
        })
        .catch((e: Error) => !stopped && setError(e.message));
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [onAged]);

  if (error) return <Alert>{error}</Alert>;
  if (!now) return <div className="text-sm text-slate-500">Carregando…</div>;
  const online = now.agents.filter((a) => a.online).length;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Chamados abertos" value={now.openTotal} />
        <Stat label="Na fila, sem atendente" value={now.unassignedTotal} />
        <Stat label={`Parados há mais de ${now.agedHours}h`} value={now.agedTotal} alert={now.agedTotal > 0} />
        <Stat label="Atendentes online" value={online} hint={`de ${now.agents.length}`} />
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white lg:col-span-2">
          <div className="border-b border-slate-200 px-4 py-2 text-sm font-semibold text-slate-800">Atendentes</div>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-4 py-2 font-medium">Atendente</th>
                <th className="px-3 py-2 font-medium">Situação</th>
                <th className="px-3 py-2 text-right font-medium">Chamados abertos</th>
                <th className="px-4 py-2 text-right font-medium">Mais antigo aberto há</th>
              </tr>
            </thead>
            <tbody>
              {now.agents.map((a) => (
                <tr key={a.id} className="border-t border-slate-100">
                  <td className="px-4 py-2 font-medium text-slate-800">{a.name}</td>
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-1.5">
                      <span className={`inline-block h-2 w-2 rounded-full ${a.online ? "bg-emerald-500" : "bg-slate-300"}`} />
                      {a.online ? "Online" : a.lastSeenAt ? `Offline · visto há ${since(a.lastSeenAt)}` : "Offline"}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{a.openTickets}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{a.oldestOpenedAt ? since(a.oldestOpenedAt) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-4 py-2 text-sm font-semibold text-slate-800">Fila por departamento</div>
          {now.queue.length === 0 ? (
            <div className="px-4 py-4 text-sm text-slate-500">Ninguém esperando atendente.</div>
          ) : (
            <ul>
              {now.queue.map((q) => (
                <li key={q.departmentId ?? "none"} className="flex justify-between border-t border-slate-100 px-4 py-2 text-sm first:border-t-0">
                  <span>{q.name}</span>
                  <span className="font-semibold tabular-nums">{q.count}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <p className="text-xs text-slate-500">Atualiza a cada 5 segundos. Online quer dizer que o painel ficou aberto nos últimos 2 minutos.</p>
    </div>
  );
}

function Stat({ label, value, hint, alert }: { label: string; value: number; hint?: string; alert?: boolean }) {
  return (
    <div className={`rounded-lg border bg-white p-4 ${alert ? "border-red-300" : "border-slate-200"}`}>
      <div className="text-sm text-slate-600">{label}</div>
      <div className={`mt-1 flex items-baseline gap-2 text-3xl font-semibold tabular-nums ${alert ? "text-red-700" : "text-slate-900"}`}>
        {alert && <span aria-hidden className="text-xl">⚠</span>}
        {value}
        {hint && <span className="text-sm font-normal text-slate-500">{hint}</span>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ parados

function AgedTab({ onAged }: { onAged: (n: number) => void }) {
  const [data, setData] = useState<{ agedHours: number; tickets: StatsTicketRow[] } | null>(null);
  const [hours, setHours] = useState("");
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ agedHours: number; tickets: StatsTicketRow[] }>("/stats/aged");
      setData(r);
      setHours(String(r.agedHours));
      onAged(r.tickets.length);
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }, [onAged]);
  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    try {
      await api("/stats/settings", { method: "PUT", body: { agedHours: Number(hours) } });
      setMsg({ kind: "success", text: "Limite salvo." });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  }

  const byAgent = useMemo(() => {
    const groups = new Map<string, StatsTicketRow[]>();
    for (const t of data?.tickets ?? []) {
      const k = t.assigneeName ?? "Sem atendente";
      groups.set(k, [...(groups.get(k) ?? []), t]);
    }
    return [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [data]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-3">
        <FilterBox label="Avisar quando o chamado está aberto há mais de (horas)">
          <Input type="number" min={1} value={hours} onChange={(e) => setHours(e.target.value)} />
        </FilterBox>
        <Button onClick={() => void save()}>Salvar</Button>
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      </div>
      {data && data.tickets.length === 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          Nenhum chamado aberto há mais de {data.agedHours}h. 🎉
        </div>
      )}
      {byAgent.map(([agent, tickets]) => (
        <div key={agent} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2 text-sm">
            <span className="font-semibold text-slate-800">{agent}</span>
            <span className="rounded-full bg-red-50 px-2 text-xs font-medium text-red-700">{tickets.length} parado(s)</span>
          </div>
          <TicketTable rows={tickets} valueLabel="Aberto há" value={(t) => since(t.openedAt)} />
        </div>
      ))}
    </div>
  );
}
