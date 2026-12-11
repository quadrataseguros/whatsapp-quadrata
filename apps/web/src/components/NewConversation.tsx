import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { Department, TagRef } from "@wq/shared";
import { ApiRequestError, api } from "../lib/api";
import { Modal } from "./MessageActions";
import { TagChip } from "./ContactPanel";

type Prefill = { phone?: string; name?: string };
type Number_ = { id: string; name: string; connected: boolean };

interface Ctx {
  /** Abre a janela rápida de nova conversa (botão "+"). */
  openNewConversation: (prefill?: Prefill) => void;
  /** Abre direto a conversa com um número; só mostra a janela se precisar escolher o número da empresa. */
  startWithPhone: (phone: string) => Promise<void>;
}

const NewConversationContext = createContext<Ctx>({
  openNewConversation: () => undefined,
  startWithPhone: async () => undefined,
});

export const useNewConversation = () => useContext(NewConversationContext);

export function NewConversationProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [prefill, setPrefill] = useState<Prefill | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const openNewConversation = useCallback((p: Prefill = {}) => setPrefill(p), []);

  const startWithPhone = useCallback(
    async (phone: string) => {
      try {
        const r = await api<{ conversationId: string }>("/contacts/start", { method: "POST", body: { phone } });
        navigate(`/conversas/${r.conversationId}`);
      } catch (err) {
        // Mais de um número da empresa (ou outro problema): a janela mostra a escolha e o erro.
        if (err instanceof ApiRequestError && err.code !== "CHOOSE_CONNECTION") setNotice(err.message);
        setPrefill({ phone });
      }
    },
    [navigate],
  );

  return (
    <NewConversationContext.Provider value={{ openNewConversation, startWithPhone }}>
      {children}
      {prefill && (
        <NewConversationModal
          prefill={prefill}
          notice={notice}
          onClose={() => {
            setPrefill(null);
            setNotice(null);
          }}
          onStarted={(id) => {
            setPrefill(null);
            setNotice(null);
            navigate(`/conversas/${id}`);
          }}
        />
      )}
    </NewConversationContext.Provider>
  );
}

const box = "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none";

function NewConversationModal({
  prefill,
  notice,
  onClose,
  onStarted,
}: {
  prefill: Prefill;
  notice: string | null;
  onClose: () => void;
  onStarted: (conversationId: string) => void;
}) {
  const [phone, setPhone] = useState(prefill.phone ? formatTyped(prefill.phone) : "");
  const [name, setName] = useState(prefill.name ?? "");
  const [numbers, setNumbers] = useState<Number_[]>([]);
  const [connectionId, setConnectionId] = useState("");
  const [departments, setDepartments] = useState<Department[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const [tags, setTags] = useState<TagRef[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(notice);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ numbers: Number_[] }>("/numbers")
      .then((r) => {
        setNumbers(r.numbers);
        const first = r.numbers.find((n) => n.connected) ?? r.numbers[0];
        if (first) setConnectionId(first.id);
      })
      .catch(() => undefined);
    api<{ departments: Department[] }>("/departments")
      .then((r) => {
        const active = r.departments.filter((d) => d.active);
        setDepartments(active);
        setDepartmentId(active.find((d) => d.isDefault)?.id ?? "");
      })
      .catch(() => undefined);
    api<{ tags: TagRef[] }>("/tags")
      .then((r) => setTags(r.tags))
      .catch(() => undefined);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ conversationId: string }>("/contacts/start", {
        method: "POST",
        body: {
          phone,
          name: name.trim() || undefined,
          connectionId: connectionId || undefined,
          departmentId: departmentId || undefined,
          tagIds: tagIds.length ? tagIds : undefined,
        },
      });
      onStarted(r.conversationId);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const toggleTag = (id: string) => setTagIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  return (
    <Modal title="Nova conversa" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        <label className="block">
          <span className="mb-1 block font-medium text-slate-700">Número com DDD</span>
          <input
            className={box}
            autoFocus={!prefill.phone}
            inputMode="tel"
            placeholder="(11) 91234-5678"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
          />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium text-slate-700">Nome (opcional)</span>
          <input className={box} placeholder="Nome do cliente" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {numbers.length > 1 && (
          <label className="block">
            <span className="mb-1 block font-medium text-slate-700">Enviar pelo número</span>
            <select className={box} value={connectionId} onChange={(e) => setConnectionId(e.target.value)} autoFocus={!!prefill.phone}>
              {numbers.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                  {n.connected ? "" : " (desconectado)"}
                </option>
              ))}
            </select>
          </label>
        )}
        {departments.length > 0 && (
          <label className="block">
            <span className="mb-1 block font-medium text-slate-700">Departamento</span>
            <select className={box} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">Sem departamento</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {tags.length > 0 && (
          <div>
            <span className="mb-1 block font-medium text-slate-700">Tags</span>
            <div className="flex flex-wrap gap-1">
              {tags.map((t) => (
                <TagChip key={t.id} tag={t} muted={!tagIds.includes(t.id)} onClick={() => toggleTag(t.id)} />
              ))}
            </div>
          </div>
        )}
        <p className="text-xs text-slate-500">
          Se o número já estiver cadastrado, abrimos a conversa do contato existente. O chamado só abre quando você enviar a primeira mensagem.
        </p>
        {error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded-md border border-slate-300 bg-white px-3 py-2 hover:bg-slate-50">
            Cancelar
          </button>
          <button
            disabled={busy || !phone.trim()}
            autoFocus={!!prefill.phone && numbers.length <= 1}
            className="rounded-md bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {busy ? "Abrindo…" : "Iniciar conversa"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** "5511912345678" vira "(11) 91234-5678" para mostrar no campo. */
function formatTyped(p: string) {
  return formatBrPhone(p) ?? p;
}

/** Número E.164 brasileiro no formato "(11) 91234-5678"; null se não for brasileiro. */
export function formatBrPhone(e164: string): string | null {
  const m = e164.replace(/\D/g, "").match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : null;
}
