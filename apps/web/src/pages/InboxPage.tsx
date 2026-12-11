import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import {
  CONVERSATION_FILTER_LABELS,
  CONVERSATION_FILTERS,
  type ConversationFilter,
  type ConversationListItem,
  type Department,
} from "@wq/shared";
import { api } from "../lib/api";
import { formatListTime } from "../lib/format";
import { ConversationView } from "../components/ConversationView";
import { Avatar } from "../components/Avatar";
import { useNewConversation } from "../components/NewConversation";
import { Plus } from "lucide-react";

type Counts = { mine: number; unassigned: number; all: number };

export function InboxPage() {
  const { id: selectedId } = useParams();
  const { openNewConversation } = useNewConversation();
  const [filter, setFilter] = useState<ConversationFilter>(
    () => (localStorage.getItem("inbox.filter") as ConversationFilter) || "all",
  );
  const [q, setQ] = useState("");
  const [department, setDepartment] = useState(() => localStorage.getItem("inbox.department") ?? "");
  const [departments, setDepartments] = useState<Department[]>([]);
  const [items, setItems] = useState<ConversationListItem[]>([]);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ filter });
      if (q.trim()) params.set("q", q.trim());
      if (department) params.set("department", department);
      const r = await api<{ conversations: ConversationListItem[]; counts: Counts }>(`/conversations?${params}`);
      setItems(r.conversations);
      setCounts(r.counts);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [filter, q, department]);

  useEffect(() => {
    localStorage.setItem("inbox.filter", filter);
    localStorage.setItem("inbox.department", department);
  }, [filter, department]);

  useEffect(() => {
    api<{ departments: Department[] }>("/departments")
      .then((r) => setDepartments(r.departments))
      .catch(() => undefined);
  }, []);

  // Atualiza a lista a cada 3 segundos.
  useEffect(() => {
    const first = setTimeout(() => void load(), q ? 250 : 0);
    const t = setInterval(() => void load(), 3000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load, q]);

  return (
    <div className="flex h-full">
      <section
        className={`w-full shrink-0 flex-col border-r border-slate-200 bg-white md:flex md:w-80 lg:w-96 ${selectedId ? "hidden" : "flex"}`}
      >
        <div className="border-b border-slate-200 p-3">
          <div className="flex gap-2">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Buscar por nome ou número"
              className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
            />
            <button
              onClick={() => {
                const digits = q.replace(/\D/g, "");
                openNewConversation(digits.length >= 10 && /^[\d\s()+\-.]+$/.test(q.trim()) ? { phone: q.trim() } : q.trim() ? { name: q.trim() } : {});
              }}
              title="Nova conversa"
              aria-label="Nova conversa"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white shadow-sm hover:bg-brand-700"
            >
              <Plus size={20} aria-hidden />
            </button>
          </div>
          <select
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            className="mt-2 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
          >
            <option value="">Todos os departamentos</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <div className="mt-3 flex flex-wrap gap-1">
            {CONVERSATION_FILTERS.map((f) => {
              const n = f === "archived" ? null : counts?.[f];
              return (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  className={`rounded-full px-3 py-1 text-xs ${filter === f ? "bg-brand-700 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
                >
                  {CONVERSATION_FILTER_LABELS[f]}
                  {n != null && n > 0 ? ` (${n})` : ""}
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {error && <p className="p-4 text-sm text-red-600">{error}</p>}
          {loading && <p className="p-4 text-sm text-slate-500">Carregando…</p>}
          {!loading && items.length === 0 && (
            <p className="p-6 text-center text-sm text-slate-500">
              {q ? "Nenhuma conversa encontrada." : "Nenhuma conversa aqui."}
              {q.trim() && (
                <button
                  onClick={() => {
                    const digits = q.replace(/\D/g, "");
                    openNewConversation(digits.length >= 10 && /^[\d\s()+\-.]+$/.test(q.trim()) ? { phone: q.trim() } : { name: q.trim() });
                  }}
                  className="mt-3 flex w-full items-center justify-center gap-1 rounded-md border border-brand-200 bg-brand-50 px-3 py-2 font-medium text-brand-700 hover:bg-brand-100"
                >
                  <Plus size={16} aria-hidden /> Iniciar conversa
                </button>
              )}
            </p>
          )}
          {items.map((c) => (
            <Link
              key={c.id}
              to={`/conversas/${c.id}`}
              className={`flex gap-3 border-b border-slate-100 px-4 py-3 hover:bg-slate-50 active:bg-slate-100 ${c.id === selectedId ? "bg-brand-50" : ""}`}
            >
              <Avatar name={c.contact.displayName} url={c.contact.avatarUrl} size={44} />
              <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className={`truncate ${c.unreadCount ? "font-semibold" : "font-medium"}`}>{c.contact.displayName}</span>
                <span className={`shrink-0 text-xs ${c.unreadCount ? "text-brand-700" : "text-slate-400"}`}>
                  {formatListTime(c.lastMessageAt)}
                </span>
              </div>
              <div className="mt-0.5 flex items-center justify-between gap-2">
                <span className="truncate text-sm text-slate-500">{c.lastMessagePreview}</span>
                {c.unreadCount > 0 && (
                  <span className="shrink-0 rounded-full bg-brand-600 px-1.5 text-xs font-medium text-white">
                    {c.unreadCount}
                  </span>
                )}
              </div>
              <div className="mt-1 text-xs text-slate-400">
                {c.assignedTo ? `Com ${c.assignedTo.name}` : "Não atribuída"}
                {c.department ? ` · ${c.department.name}` : ""} · {c.connection.name}
              </div>
              </div>
            </Link>
          ))}
        </div>
      </section>

      <section className={`min-w-0 flex-1 bg-slate-100 ${selectedId ? "block" : "hidden md:block"}`}>
        {selectedId ? (
          <ConversationView key={selectedId} id={selectedId} onChanged={load} />
        ) : (
          <div className="flex h-full items-center justify-center text-slate-500">Escolha uma conversa na lista.</div>
        )}
      </section>
    </div>
  );
}
