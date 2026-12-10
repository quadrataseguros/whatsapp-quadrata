import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  WEEKDAY_LABELS,
  type BotConfig,
  type BotOption,
  type BusinessHours,
  type Department,
  type Holiday,
} from "@wq/shared";
import { api } from "../lib/api";

const box = "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none";
const btn = "rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50";

type Tab = "robo" | "horarios" | "departamentos";

export function BotPage() {
  const [tab, setTab] = useState<Tab>("robo");
  const [departments, setDepartments] = useState<Department[]>([]);

  const loadDepartments = useCallback(async () => {
    const r = await api<{ departments: Department[] }>("/departments");
    setDepartments(r.departments);
  }, []);

  useEffect(() => {
    void loadDepartments();
  }, [loadDepartments]);

  const tabs: [Tab, string][] = [
    ["robo", "Robô de triagem"],
    ["horarios", "Expediente e feriados"],
    ["departamentos", "Departamentos"],
  ];

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="mb-1 text-2xl font-semibold">Robô e horários</h1>
      <p className="mb-4 text-sm text-slate-600">
        Fora do expediente e em feriados, o robô manda o menu, entende a opção do cliente, aplica a tag e encaminha para o
        departamento. No expediente ele fica quieto e a conversa cai no departamento padrão.
      </p>
      <div className="mb-6 flex gap-1 border-b border-slate-200">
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
      {tab === "robo" && <BotTab departments={departments} />}
      {tab === "horarios" && <HoursTab />}
      {tab === "departamentos" && <DepartmentsTab departments={departments} reload={loadDepartments} />}
    </div>
  );
}

// ---------------------------------------------------------------- robô

function BotTab({ departments }: { departments: Department[] }) {
  const [config, setConfig] = useState<BotConfig | null>(null);
  const [numbers, setNumbers] = useState<{ id: string; name: string; botEnabled: boolean }[]>([]);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<{ config: BotConfig; numbers: typeof numbers }>("/bot")
      .then((r) => {
        setConfig(r.config);
        setNumbers(r.numbers);
      })
      .catch((err: Error) => setMsg({ kind: "error", text: err.message }));
  }, []);

  async function toggle(id: string, enabled: boolean) {
    try {
      await api(`/bot/numbers/${id}`, { method: "PUT", body: { enabled } });
      setNumbers((ns) => ns.map((n) => (n.id === id ? { ...n, botEnabled: enabled } : n)));
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!config) return;
    setSaving(true);
    setMsg(null);
    try {
      await api("/bot", { method: "PUT", body: config });
      setMsg({ kind: "ok", text: "Robô salvo. Já vale para as próximas mensagens." });
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function restore() {
    if (!window.confirm("Trocar todos os textos e opções pelos textos padrão? O que foi editado aqui será perdido.")) return;
    try {
      const r = await api<{ config: BotConfig }>("/bot", { method: "DELETE" });
      setConfig(r.config);
      setMsg({ kind: "ok", text: "Textos padrão restaurados." });
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    }
  }

  if (!config) return <p className="text-sm text-slate-500">{msg?.text ?? "Carregando…"}</p>;

  const setOption = (i: number, patch: Partial<BotOption>) =>
    setConfig({ ...config, options: config.options.map((o, j) => (j === i ? { ...o, ...patch } : o)) });

  return (
    <div className="space-y-6">
      <section className="rounded-lg bg-white p-4 shadow-sm">
        <h2 className="mb-2 font-semibold">Ligado em</h2>
        {numbers.length === 0 && <p className="text-sm text-slate-500">Nenhum número cadastrado em Conexões.</p>}
        {numbers.map((n) => (
          <label key={n.id} className="flex items-center gap-2 py-1 text-sm">
            <input type="checkbox" checked={n.botEnabled} onChange={(e) => void toggle(n.id, e.target.checked)} />
            {n.name}
          </label>
        ))}
      </section>

      <form onSubmit={(e) => void save(e)} className="space-y-6">
        <section className="rounded-lg bg-white p-4 shadow-sm">
          <h2 className="mb-1 font-semibold">Boas-vindas com o menu</h2>
          <p className="mb-2 text-xs text-slate-500">
            Enviada na primeira mensagem fora do expediente ou quando o cliente digita 0, "menu" ou "voltar". *texto* fica em
            negrito no WhatsApp.
          </p>
          <textarea
            className={`${box} min-h-64 font-mono`}
            value={config.welcome}
            onChange={(e) => setConfig({ ...config, welcome: e.target.value })}
          />
        </section>

        <section className="space-y-3">
          <h2 className="font-semibold">Opções</h2>
          {config.options.map((o, i) => (
            <div key={i} className="space-y-2 rounded-lg bg-white p-4 shadow-sm">
              <div className="flex gap-2">
                <input
                  className={`${box} w-16 text-center font-semibold`}
                  value={o.key}
                  onChange={(e) => setOption(i, { key: e.target.value })}
                  title="Número da opção"
                />
                <input className={box} value={o.label} onChange={(e) => setOption(i, { label: e.target.value })} placeholder="Nome da opção" />
                <button
                  type="button"
                  onClick={() => setConfig({ ...config, options: config.options.filter((_, j) => j !== i) })}
                  className="px-2 text-sm text-red-700 hover:underline"
                >
                  remover
                </button>
              </div>
              <label className="block text-xs text-slate-600">
                Palavras que escolhem esta opção (separadas por vírgula)
                <input
                  className={box}
                  value={o.keywords.join(", ")}
                  onChange={(e) =>
                    setOption(i, { keywords: e.target.value.split(",").map((k) => k.trim()).filter(Boolean) })
                  }
                />
              </label>
              <label className="block text-xs text-slate-600">
                Resposta do robô
                <textarea className={`${box} min-h-20`} value={o.reply} onChange={(e) => setOption(i, { reply: e.target.value })} />
              </label>
              <div className="flex gap-2">
                <label className="block flex-1 text-xs text-slate-600">
                  Tag aplicada no contato
                  <input
                    className={box}
                    value={o.tagName ?? ""}
                    placeholder="Nenhuma"
                    onChange={(e) => setOption(i, { tagName: e.target.value.trim() ? e.target.value : null })}
                  />
                </label>
                <label className="block flex-1 text-xs text-slate-600">
                  Encaminhar para
                  <select
                    className={box}
                    value={o.departmentId ?? ""}
                    onChange={(e) => setOption(i, { departmentId: e.target.value || null })}
                  >
                    <option value="">Não mudar o departamento</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setConfig({
                ...config,
                options: [
                  ...config.options,
                  { key: String(config.options.length + 1), label: "", keywords: [String(config.options.length + 1)], reply: "", tagName: null, departmentId: null },
                ],
              })
            }
            className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-50"
          >
            + Adicionar opção
          </button>
        </section>

        <div className="sticky bottom-0 flex items-center gap-3 border-t border-slate-200 bg-slate-50 py-3">
          <button className={btn} disabled={saving}>
            Salvar robô
          </button>
          <button
            type="button"
            onClick={() => void restore()}
            className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-50"
          >
            Restaurar textos padrão
          </button>
          {msg && <span className={`text-sm ${msg.kind === "ok" ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</span>}
        </div>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------- expediente

function HoursTab() {
  const [hours, setHours] = useState<BusinessHours | null>(null);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [openNow, setOpenNow] = useState<boolean | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [newHoliday, setNewHoliday] = useState({ date: "", name: "" });

  const load = useCallback(async () => {
    const r = await api<{ hours: BusinessHours; holidays: Holiday[]; openNow: boolean }>("/business-hours");
    setHours(r.hours);
    setHolidays(r.holidays);
    setOpenNow(r.openNow);
  }, []);

  useEffect(() => {
    load().catch((err: Error) => setMsg({ kind: "error", text: err.message }));
  }, [load]);

  async function save() {
    setMsg(null);
    try {
      const r = await api<{ openNow: boolean }>("/business-hours", { method: "PUT", body: hours });
      setOpenNow(r.openNow);
      setMsg({ kind: "ok", text: "Expediente salvo." });
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    }
  }

  async function addHoliday(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      await api("/holidays", { method: "POST", body: newHoliday });
      setNewHoliday({ date: "", name: "" });
      await load();
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    }
  }

  async function removeHoliday(id: string) {
    await api(`/holidays/${id}`, { method: "DELETE" });
    await load();
  }

  if (!hours) return <p className="text-sm text-slate-500">{msg?.text ?? "Carregando…"}</p>;

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-6">
      <section className="rounded-lg bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Expediente (horário de Brasília)</h2>
          {openNow !== null && (
            <span className={`rounded-full px-3 py-1 text-xs font-medium ${openNow ? "bg-brand-100 text-brand-800" : "bg-slate-200 text-slate-700"}`}>
              Agora: {openNow ? "dentro do expediente (robô quieto)" : "fora do expediente (robô atende)"}
            </span>
          )}
        </div>
        <div className="space-y-2">
          {hours.days.map((d, i) => (
            <div key={i} className="flex items-center gap-2 text-sm md:gap-3">
              <label className="flex w-24 shrink-0 items-center gap-2 md:w-32">
                <input
                  type="checkbox"
                  checked={!!d.open}
                  onChange={(e) => {
                    const days = [...hours.days];
                    days[i] = e.target.checked ? { open: "08:30", close: "17:30" } : { open: null, close: null };
                    setHours({ days });
                  }}
                />
                {WEEKDAY_LABELS[i]}
              </label>
              {d.open ? (
                <>
                  <input
                    type="time"
                    className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 md:flex-none"
                    value={d.open}
                    onChange={(e) => {
                      const days = [...hours.days];
                      days[i] = { ...d, open: e.target.value };
                      setHours({ days });
                    }}
                  />
                  às
                  <input
                    type="time"
                    className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 md:flex-none"
                    value={d.close ?? ""}
                    onChange={(e) => {
                      const days = [...hours.days];
                      days[i] = { ...d, close: e.target.value };
                      setHours({ days });
                    }}
                  />
                </>
              ) : (
                <span className="text-slate-400">Fechado</span>
              )}
            </div>
          ))}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button onClick={() => void save()} className={btn}>
            Salvar expediente
          </button>
          {msg && <span className={`text-sm ${msg.kind === "ok" ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</span>}
        </div>
      </section>

      <section className="rounded-lg bg-white p-4 shadow-sm">
        <h2 className="mb-3 font-semibold">Feriados</h2>
        <form onSubmit={(e) => void addHoliday(e)} className="mb-3 flex gap-2">
          <input
            type="date"
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            value={newHoliday.date}
            onChange={(e) => setNewHoliday({ ...newHoliday, date: e.target.value })}
          />
          <input
            className={box}
            placeholder="Nome do feriado"
            value={newHoliday.name}
            onChange={(e) => setNewHoliday({ ...newHoliday, name: e.target.value })}
          />
          <button className={btn}>Adicionar</button>
        </form>
        <ul className="divide-y divide-slate-100 text-sm">
          {holidays.map((h) => (
            <li key={h.id} className={`flex items-center justify-between py-1.5 ${h.date < today ? "text-slate-400" : ""}`}>
              <span>
                <span className="inline-block w-28 tabular-nums">{h.date.split("-").reverse().join("/")}</span>
                {h.name}
              </span>
              <button onClick={() => void removeHoliday(h.id)} className="text-xs text-red-700 hover:underline">
                excluir
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- departamentos

function DepartmentsTab({ departments, reload }: { departments: Department[]; reload: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="space-y-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api("/departments", { method: "POST", body: { name } })).then(() => setName(""));
        }}
        className="flex gap-2"
      >
        <input className={box} placeholder="Novo departamento" value={name} onChange={(e) => setName(e.target.value)} />
        <button className={btn}>Adicionar</button>
      </form>
      {error && <div className="text-sm text-red-700">{error}</div>}
      <ul className="divide-y divide-slate-100 rounded-lg bg-white shadow-sm">
        {departments.map((d) => (
          <DepartmentRow key={d.id} d={d} run={run} />
        ))}
      </ul>
    </div>
  );
}

function DepartmentRow({ d, run }: { d: Department; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [name, setName] = useState(d.name);
  useEffect(() => setName(d.name), [d.name]);
  const update = (patch: Partial<Department>) =>
    run(() => api(`/departments/${d.id}`, { method: "PUT", body: { name: d.name, ...patch } }));
  return (
    <li className={`flex items-center gap-3 px-4 py-2 text-sm ${d.active ? "" : "opacity-60"}`}>
      <input
        className="flex-1 rounded border border-transparent px-2 py-1 hover:border-slate-300 focus:border-brand-500 focus:outline-none"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name !== d.name && void update({ name: name.trim() })}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
      {d.isDefault ? (
        <span className="rounded-full bg-brand-100 px-2 py-0.5 text-xs text-brand-800">padrão</span>
      ) : (
        <>
          <button onClick={() => void update({ isDefault: true })} className="text-xs text-brand-700 hover:underline">
            tornar padrão
          </button>
          <button onClick={() => void update({ active: !d.active })} className="text-xs text-slate-600 hover:underline">
            {d.active ? "desativar" : "ativar"}
          </button>
          <button
            onClick={() => {
              if (window.confirm(`Excluir o departamento ${d.name}? As conversas dele ficam sem departamento.`)) {
                void run(() => api(`/departments/${d.id}`, { method: "DELETE" }));
              }
            }}
            className="text-xs text-red-700 hover:underline"
          >
            excluir
          </button>
        </>
      )}
    </li>
  );
}
