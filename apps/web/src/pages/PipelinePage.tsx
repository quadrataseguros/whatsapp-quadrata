import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import {
  formatMoney,
  parseMoney,
  type ContactSummary,
  type DealCard,
  type DealEvent,
  type PersonRef,
  type PipelineStage,
} from "@wq/shared";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import { Avatar } from "../components/Avatar";
import { ContactLink } from "../components/ContactLink";

const box = "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none";

type Board = { stages: PipelineStage[]; deals: DealCard[] };

export function PipelinePage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const [params, setParams] = useSearchParams();
  const openDealId = params.get("negocio");
  const [board, setBoard] = useState<Board | null>(null);
  const [owner, setOwner] = useState(() => localStorage.getItem("pipeline.owner") ?? "");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [editStages, setEditStages] = useState(false);
  const [creating, setCreating] = useState(false);
  const dragging = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ stageId: string; index: number } | null>(null);

  const load = useCallback(async () => {
    if (dragging.current) return;
    try {
      const p = new URLSearchParams();
      if (owner) p.set("owner", owner);
      if (q.trim()) p.set("q", q.trim());
      setBoard(await api<Board>(`/pipeline?${p}`));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [owner, q]);

  useEffect(() => {
    localStorage.setItem("pipeline.owner", owner);
  }, [owner]);

  useEffect(() => {
    const first = setTimeout(() => void load(), q ? 250 : 0);
    const t = setInterval(() => void load(), 10000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load, q]);

  const openDeal = (id: string | null) => setParams(id ? { negocio: id } : {});

  // ---------------------------------------------------------------- arrastar

  function onDragStart(e: DragEvent, id: string) {
    dragging.current = id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
  }

  function onDragOverCard(e: DragEvent, stageId: string, index: number) {
    e.preventDefault();
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    const target = { stageId, index: index + (after ? 1 : 0) };
    if (drop?.stageId !== target.stageId || drop.index !== target.index) setDrop(target);
  }

  function onDragOverColumn(e: DragEvent, stageId: string, count: number) {
    e.preventDefault();
    if (drop?.stageId !== stageId) setDrop({ stageId, index: count });
  }

  async function onDrop(e: DragEvent) {
    e.preventDefault();
    const id = dragging.current;
    const target = drop;
    dragging.current = null;
    setDrop(null);
    if (!id || !target || !board) return;

    // Índice na coluna sem o próprio cartão (o servidor reordena assim).
    const column = board.deals.filter((d) => d.stageId === target.stageId);
    const from = column.findIndex((d) => d.id === id);
    const index = from >= 0 && from < target.index ? target.index - 1 : target.index;

    // Atualiza a tela na hora; o servidor confirma em seguida.
    const moving = board.deals.find((d) => d.id === id)!;
    const rest = board.deals.filter((d) => d.id !== id);
    const targetCol = rest.filter((d) => d.stageId === target.stageId);
    targetCol.splice(index, 0, { ...moving, stageId: target.stageId });
    setBoard({ ...board, deals: [...rest.filter((d) => d.stageId !== target.stageId), ...targetCol] });

    try {
      await api(`/deals/${id}/move`, { method: "POST", body: { stageId: target.stageId, index } });
    } catch (err) {
      setError((err as Error).message);
    }
    await load();
  }

  /** Celular: "Mover para…" no cartão, no lugar de arrastar. Vai para o fim da etapa escolhida. */
  async function moveTo(id: string, stageId: string) {
    if (!board) return;
    const index = board.deals.filter((d) => d.stageId === stageId && d.id !== id).length;
    setBoard({ ...board, deals: [...board.deals.filter((d) => d.id !== id), { ...board.deals.find((d) => d.id === id)!, stageId }] });
    try {
      await api(`/deals/${id}/move`, { method: "POST", body: { stageId, index } });
    } catch (err) {
      setError((err as Error).message);
    }
    await load();
  }

  function onDragEnd() {
    dragging.current = null;
    setDrop(null);
  }

  // ---------------------------------------------------------------- etapas (admin)

  async function stageAction(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function moveStage(i: number, dir: -1 | 1) {
    if (!board) return;
    const ids = board.stages.map((s) => s.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void stageAction(() => api("/pipeline/stages/order", { method: "PUT", body: { ids } }));
  }

  if (!board) return <div className="p-8 text-slate-500">{error ?? "Carregando…"}</div>;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white p-3 md:p-4">
        <h1 className="mr-4 hidden text-xl font-semibold md:block">Funil de vendas</h1>
        <select value={owner} onChange={(e) => setOwner(e.target.value)} className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm md:flex-none">
          <option value="">Todos os negócios</option>
          <option value="me">Meus negócios</option>
        </select>
        <input
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none md:w-60"
          placeholder="Buscar negócio ou cliente"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="flex w-full gap-2 md:ml-auto md:w-auto [&>button]:flex-1 md:[&>button]:flex-none">
          {isAdmin && (
            <button
              onClick={() => setEditStages((v) => !v)}
              className={`rounded-md border px-4 py-2 text-sm ${editStages ? "border-brand-600 bg-brand-50" : "border-slate-300 bg-white hover:bg-slate-50"}`}
            >
              {editStages ? "Concluir etapas" : "Editar etapas"}
            </button>
          )}
          <button
            onClick={() => setCreating(true)}
            className="rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
          >
            Novo negócio
          </button>
        </div>
      </div>
      {error && <div className="bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>}

      <div className="flex flex-1 snap-x snap-mandatory gap-3 overflow-x-auto bg-slate-100 p-3 md:snap-none md:p-4">
        {board.stages.map((stage, i) => {
          const deals = board.deals.filter((d) => d.stageId === stage.id);
          const total = deals.reduce((sum, d) => sum + (d.valueCents ?? 0), 0);
          return (
            <div
              key={stage.id}
              onDragOver={(e) => onDragOverColumn(e, stage.id, deals.length)}
              onDrop={(e) => void onDrop(e)}
              className={`flex w-[85vw] max-w-72 shrink-0 snap-center flex-col rounded-lg bg-slate-200/70 md:w-72 ${drop?.stageId === stage.id ? "ring-2 ring-brand-400" : ""}`}
            >
              <div className="px-3 pb-2 pt-3">
                {editStages ? (
                  <StageEditor
                    stage={stage}
                    canLeft={i > 0}
                    canRight={i < board.stages.length - 1}
                    onMove={(d) => moveStage(i, d)}
                    onRename={(name) => void stageAction(() => api(`/pipeline/stages/${stage.id}`, { method: "PUT", body: { name } }))}
                    onDelete={() => {
                      if (window.confirm(`Excluir a etapa "${stage.name}"?`)) {
                        void stageAction(() => api(`/pipeline/stages/${stage.id}`, { method: "DELETE" }));
                      }
                    }}
                  />
                ) : (
                  <div className="flex items-baseline justify-between">
                    <h2 className="font-semibold text-slate-800">{stage.name}</h2>
                    <span className="text-xs text-slate-500">{deals.length}</span>
                  </div>
                )}
                {total > 0 && <div className="text-xs text-slate-500">{formatMoney(total)}</div>}
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-3">
                {deals.map((d, idx) => (
                  <div key={d.id}>
                    {drop?.stageId === stage.id && drop.index === idx && <DropLine />}
                    <div
                      draggable
                      onDragStart={(e) => onDragStart(e, d.id)}
                      onDragEnd={onDragEnd}
                      onDragOver={(e) => onDragOverCard(e, stage.id, idx)}
                      onClick={() => openDeal(d.id)}
                      className="cursor-grab rounded-md bg-white p-3 shadow-sm hover:shadow active:cursor-grabbing"
                    >
                      <div className="text-sm font-medium">{d.title}</div>
                      <div className="mt-2 flex items-center gap-2">
                        <ContactLink contactId={d.contact.id} conversationId={d.conversationId} className="flex min-w-0 items-center gap-2">
                          <Avatar name={d.contact.displayName} url={d.contact.avatarUrl} size={22} />
                          <span className="truncate text-xs text-slate-600">{d.contact.displayName}</span>
                        </ContactLink>
                      </div>
                      <div className="mt-2 flex justify-between text-xs text-slate-500">
                        <span>{d.owner?.name ?? "Sem responsável"}</span>
                        <span className="font-medium text-slate-700">{formatMoney(d.valueCents)}</span>
                      </div>
                      <select
                        value=""
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => e.target.value && void moveTo(d.id, e.target.value)}
                        className="mt-2 w-full rounded-md border border-slate-300 bg-slate-50 px-2 py-1.5 text-slate-700 md:hidden"
                        aria-label="Mover para outra etapa"
                      >
                        <option value="">Mover para…</option>
                        {board.stages
                          .filter((st) => st.id !== stage.id)
                          .map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>
                ))}
                {drop?.stageId === stage.id && drop.index >= deals.length && <DropLine />}
                {deals.length === 0 && !drop && <div className="py-6 text-center text-xs text-slate-400">
                    <span className="hidden md:inline">Arraste negócios para cá</span>
                    <span className="md:hidden">Nenhum negócio nesta etapa</span>
                  </div>}
              </div>
            </div>
          );
        })}
        {editStages && <NewStage onCreate={(name) => stageAction(() => api("/pipeline/stages", { method: "POST", body: { name } }))} />}
      </div>

      {creating && (
        <NewDealModal
          stages={board.stages}
          onClose={() => setCreating(false)}
          onCreated={async () => {
            setCreating(false);
            await load();
          }}
        />
      )}
      {openDealId && (
        <DealModal
          dealId={openDealId}
          stages={board.stages}
          onClose={() => openDeal(null)}
          onChanged={() => void load()}
        />
      )}
    </div>
  );
}

function DropLine() {
  return <div className="my-1 h-1 rounded bg-brand-500" />;
}

function StageEditor({
  stage,
  canLeft,
  canRight,
  onMove,
  onRename,
  onDelete,
}: {
  stage: PipelineStage;
  canLeft: boolean;
  canRight: boolean;
  onMove: (dir: -1 | 1) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(stage.name);
  useEffect(() => setName(stage.name), [stage.name]);
  return (
    <div className="space-y-1">
      <input
        className="w-full rounded border border-slate-300 px-2 py-1 text-sm font-semibold"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name !== stage.name && onRename(name.trim())}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
      <div className="flex gap-2 text-xs">
        <button disabled={!canLeft} onClick={() => onMove(-1)} className="disabled:opacity-30">
          ← mover
        </button>
        <button disabled={!canRight} onClick={() => onMove(1)} className="disabled:opacity-30">
          mover →
        </button>
        <button onClick={onDelete} className="ml-auto text-red-700">
          excluir
        </button>
      </div>
    </div>
  );
}

function NewStage({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void onCreate(name.trim()).then(() => setName(""));
      }}
      className="w-60 shrink-0 space-y-2 rounded-lg border-2 border-dashed border-slate-300 p-3"
    >
      <input className={box} placeholder="Nova etapa" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white">Adicionar etapa</button>
    </form>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/30 p-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:p-8" onMouseDown={onClose}>
      <div className="max-h-full w-full max-w-lg overflow-y-auto rounded-lg bg-white shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 className="font-semibold">{title}</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700">
            ✕
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

function NewDealModal({
  stages,
  onClose,
  onCreated,
}: {
  stages: PipelineStage[];
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<ContactSummary[]>([]);
  const [contact, setContact] = useState<ContactSummary | null>(null);
  const [form, setForm] = useState({ title: "", value: "", stageId: stages[0]?.id ?? "" });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (contact) return;
    const t = setTimeout(() => {
      const p = new URLSearchParams();
      if (search.trim()) p.set("q", search.trim());
      api<{ contacts: ContactSummary[] }>(`/contacts?${p}`)
        .then((r) => setResults(r.contacts.slice(0, 8)))
        .catch(() => undefined);
    }, 250);
    return () => clearTimeout(t);
  }, [search, contact]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!contact) return setError("Escolha o cliente");
    try {
      await api("/deals", {
        method: "POST",
        body: {
          title: form.title,
          contactId: contact.id,
          stageId: form.stageId,
          valueCents: form.value.trim() ? parseMoney(form.value) : null,
        },
      });
      await onCreated();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal title="Novo negócio" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3 text-sm">
        <div>
          <span className="mb-1 block font-medium text-slate-700">Cliente</span>
          {contact ? (
            <div className="flex items-center gap-2">
              <Avatar name={contact.displayName} url={contact.avatarUrl} size={28} />
              <span className="font-medium">{contact.displayName}</span>
              <button type="button" onClick={() => setContact(null)} className="ml-auto text-xs text-brand-700 hover:underline">
                trocar
              </button>
            </div>
          ) : (
            <>
              <input className={box} autoFocus placeholder="Buscar contato" value={search} onChange={(e) => setSearch(e.target.value)} />
              <ul className="mt-1 max-h-48 overflow-y-auto rounded-md border border-slate-200">
                {results.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setContact(c)}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-slate-50"
                    >
                      <Avatar name={c.displayName} url={c.avatarUrl} size={24} />
                      {c.displayName}
                    </button>
                  </li>
                ))}
                {results.length === 0 && <li className="px-3 py-2 text-slate-400">Nenhum contato. Cadastre em Contatos.</li>}
              </ul>
            </>
          )}
        </div>
        <label className="block">
          <span className="mb-1 block font-medium text-slate-700">Título</span>
          <input
            className={box}
            placeholder="Ex.: Seguro auto Corolla 2022"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
          />
        </label>
        <div className="flex gap-3">
          <label className="block flex-1">
            <span className="mb-1 block font-medium text-slate-700">Valor (opcional)</span>
            <input
              className={box}
              inputMode="decimal"
              placeholder="R$"
              value={form.value}
              onChange={(e) => setForm({ ...form, value: e.target.value })}
            />
          </label>
          <label className="block flex-1">
            <span className="mb-1 block font-medium text-slate-700">Etapa</span>
            <select className={box} value={form.stageId} onChange={(e) => setForm({ ...form, stageId: e.target.value })}>
              {stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {error && <div className="text-red-700">{error}</div>}
        <button className="rounded-md bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700">Criar negócio</button>
      </form>
    </Modal>
  );
}

function DealModal({
  dealId,
  stages,
  onClose,
  onChanged,
}: {
  dealId: string;
  stages: PipelineStage[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const [deal, setDeal] = useState<DealCard | null>(null);
  const [events, setEvents] = useState<DealEvent[]>([]);
  const [team, setTeam] = useState<PersonRef[]>([]);
  const [form, setForm] = useState({ title: "", value: "", ownerId: "" });
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [b, ev] = await Promise.all([
        api<{ deal: DealCard }>(`/deals/${dealId}`),
        api<{ events: DealEvent[] }>(`/deals/${dealId}/events`),
      ]);
      const d = b.deal;
      setDeal(d);
      setEvents(ev.events);
      if (d) {
        setForm({
          title: d.title,
          value: d.valueCents != null ? (d.valueCents / 100).toFixed(2).replace(".", ",") : "",
          ownerId: d.owner?.id ?? "",
        });
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }, [dealId]);

  useEffect(() => {
    void load();
    api<{ users: PersonRef[] }>("/team").then((r) => setTeam(r.users)).catch(() => undefined);
  }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api(`/deals/${dealId}`, {
        method: "PATCH",
        body: {
          title: form.title,
          ownerId: form.ownerId || null,
          valueCents: form.value.trim() ? parseMoney(form.value) : null,
        },
      });
      onChanged();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove() {
    if (!window.confirm("Excluir este negócio?")) return;
    try {
      await api(`/deals/${dealId}`, { method: "DELETE" });
      onChanged();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const stageName = (id: string) => stages.find((s) => s.id === id)?.name ?? "";
  const canDelete = user?.role === "ADMIN" || deal?.owner?.id === user?.id;

  return (
    <Modal title={deal?.title ?? "Negócio"} onClose={onClose}>
      {!deal ? (
        <p className="text-sm text-slate-500">{error ?? "Carregando…"}</p>
      ) : (
        <div className="space-y-4 text-sm">
          <div className="flex items-center gap-2">
            <ContactLink contactId={deal.contact.id} conversationId={deal.conversationId}>
              <Avatar name={deal.contact.displayName} url={deal.contact.avatarUrl} size={32} />
            </ContactLink>
            <div>
              <ContactLink contactId={deal.contact.id} conversationId={deal.conversationId} className="font-medium text-brand-700">
                {deal.contact.displayName}
              </ContactLink>
              <Link to={`/contatos?id=${deal.contact.id}`} className="ml-2 text-xs text-slate-500 hover:underline">
                ver ficha
              </Link>
              <div className="text-xs text-slate-500">Etapa: {stageName(deal.stageId)}</div>
            </div>
            {deal.conversationId && (
              <Link
                to={`/conversas/${deal.conversationId}`}
                className="ml-auto rounded-md border border-slate-300 px-3 py-1.5 hover:bg-slate-50"
              >
                Abrir conversa
              </Link>
            )}
          </div>

          <form onSubmit={(e) => void save(e)} className="space-y-3">
            <input className={box} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            <div className="flex gap-3">
              <input
                className={box}
                inputMode="decimal"
                placeholder="Valor (R$)"
                value={form.value}
                onChange={(e) => setForm({ ...form, value: e.target.value })}
              />
              <select className={box} value={form.ownerId} onChange={(e) => setForm({ ...form, ownerId: e.target.value })}>
                <option value="">Sem responsável</option>
                {team.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            </div>
            {error && <div className="text-red-700">{error}</div>}
            <div className="flex items-center gap-3">
              <button className="rounded-md bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700">Salvar</button>
              {canDelete && (
                <button type="button" onClick={() => void remove()} className="ml-auto text-red-700 hover:underline">
                  Excluir negócio
                </button>
              )}
            </div>
          </form>

          <div>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Histórico</h3>
            <ul className="space-y-1 text-xs text-slate-600">
              {events.map((e) => (
                <li key={e.id}>
                  <span className="text-slate-400">{formatDateTime(e.createdAt)}</span> ·{" "}
                  {e.type === "DEAL_CREATED"
                    ? `${e.actorName ?? "Alguém"} criou em ${e.toStage}`
                    : e.type === "STAGE_CHANGED"
                      ? `${e.actorName ?? "Alguém"} moveu de ${e.fromStage} para ${e.toStage}`
                      : `${e.actorName ?? "Alguém"} editou`}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Modal>
  );
}
