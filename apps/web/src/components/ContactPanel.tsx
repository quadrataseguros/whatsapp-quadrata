import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import {
  formatMoney,
  formatPhone,
  parseMoney,
  TAG_COLORS,
  type ContactDetail,
  type PipelineStage,
  type TagRef,
} from "@wq/shared";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime, formatListTime } from "../lib/format";
import { Avatar } from "./Avatar";

const box = "w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-emerald-500 focus:outline-none";

export function TagChip({ tag, onClick, muted }: { tag: TagRef; onClick?: () => void; muted?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      style={muted ? { borderColor: tag.color, color: tag.color } : { backgroundColor: tag.color, borderColor: tag.color }}
      className={`rounded-full border px-2 py-0.5 text-xs font-medium ${muted ? "bg-white" : "text-white"} ${onClick ? "hover:opacity-80" : "cursor-default"}`}
    >
      {tag.name}
    </button>
  );
}

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="border-b border-slate-200 px-4 py-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * Ficha do contato: dados, tags, opt-in, negócios e histórico.
 * Usada ao lado da conversa e na tela de Contatos.
 */
export function ContactPanel({
  contactId,
  onChanged,
  onDeleted,
  showConversations = false,
}: {
  contactId: string;
  onChanged?: () => void;
  onDeleted?: () => void;
  showConversations?: boolean;
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [c, setC] = useState<ContactDetail | null>(null);
  const [tags, setTags] = useState<TagRef[]>([]);
  const [stages, setStages] = useState<PipelineStage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", email: "", notes: "" });
  const [dirty, setDirty] = useState(false);
  const [editingTags, setEditingTags] = useState(false);
  const [newTag, setNewTag] = useState("");
  const [optInSource, setOptInSource] = useState("");
  const [showOptIn, setShowOptIn] = useState(false);
  const [dealForm, setDealForm] = useState<{ title: string; value: string; stageId: string } | null>(null);
  const [numbers, setNumbers] = useState<{ id: string; name: string; connected: boolean }[] | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ contact: ContactDetail }>(`/contacts/${contactId}`);
      setC(r.contact);
      setForm({ name: r.contact.name ?? "", email: r.contact.email ?? "", notes: r.contact.notes ?? "" });
      setDirty(false);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [contactId]);

  useEffect(() => {
    void load();
    api<{ tags: TagRef[] }>("/tags").then((r) => setTags(r.tags)).catch(() => undefined);
    api<{ stages: PipelineStage[] }>("/pipeline/stages").then((r) => setStages(r.stages)).catch(() => undefined);
  }, [load]);

  async function run(fn: () => Promise<{ contact?: ContactDetail } | unknown>) {
    setError(null);
    try {
      const r = (await fn()) as { contact?: ContactDetail };
      if (r?.contact) {
        setC(r.contact);
        setForm({ name: r.contact.name ?? "", email: r.contact.email ?? "", notes: r.contact.notes ?? "" });
        setDirty(false);
      } else {
        await load();
      }
      onChanged?.();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  }

  if (!c) return <div className="p-4 text-sm text-slate-500">{error ?? "Carregando…"}</div>;

  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(() =>
      api(`/contacts/${c.id}`, {
        method: "PATCH",
        body: { name: form.name.trim() || null, email: form.email.trim() || null, notes: form.notes.trim() || null },
      }),
    );
  };

  const toggleTag = (id: string) => {
    const current = c.tags.map((t) => t.id);
    const tagIds = current.includes(id) ? current.filter((t) => t !== id) : [...current, id];
    void run(() => api(`/contacts/${c.id}/tags`, { method: "PUT", body: { tagIds } }));
  };

  async function createTag(e: FormEvent) {
    e.preventDefault();
    if (!newTag.trim()) return;
    const color = TAG_COLORS[tags.length % TAG_COLORS.length];
    await run(async () => {
      const r = await api<{ tag: TagRef }>("/tags", { method: "POST", body: { name: newTag.trim(), color } });
      setTags((t) => [...t, r.tag].sort((a, b) => a.name.localeCompare(b.name)));
      setNewTag("");
      return api(`/contacts/${c!.id}/tags`, { method: "PUT", body: { tagIds: [...c!.tags.map((t) => t.id), r.tag.id] } });
    });
  }

  async function registerOptIn(e: FormEvent) {
    e.preventDefault();
    const ok = await run(() => api(`/contacts/${c!.id}/opt-in`, { method: "POST", body: { source: optInSource } }));
    if (ok) {
      setShowOptIn(false);
      setOptInSource("");
    }
  }

  async function createDeal(e: FormEvent) {
    e.preventDefault();
    if (!dealForm) return;
    const ok = await run(() =>
      api("/deals", {
        method: "POST",
        body: {
          title: dealForm.title,
          contactId: c!.id,
          stageId: dealForm.stageId || undefined,
          valueCents: dealForm.value.trim() ? parseMoney(dealForm.value) : null,
        },
      }),
    );
    if (ok) setDealForm(null);
  }

  async function startConversation(connectionId: string) {
    setError(null);
    try {
      const r = await api<{ conversationId: string }>(`/contacts/${c!.id}/conversations`, {
        method: "POST",
        body: { connectionId },
      });
      navigate(`/conversas/${r.conversationId}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function openStart() {
    try {
      const r = await api<{ numbers: { id: string; name: string; connected: boolean }[] }>("/numbers");
      const online = r.numbers.filter((n) => n.connected);
      if (online.length === 1) return void startConversation(online[0]!.id);
      setNumbers(r.numbers);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove() {
    if (!window.confirm(`Excluir ${c!.displayName} e todo o histórico de conversas? Esta ação não pode ser desfeita.`)) return;
    try {
      await api(`/contacts/${c!.id}`, { method: "DELETE" });
      onDeleted?.();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const stageName = (id: string) => stages.find((s) => s.id === id)?.name ?? "";
  const phone = formatPhone(c.phone);

  return (
    <div className="text-sm">
      <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-4">
        <Avatar name={c.displayName} url={c.avatarUrl} size={48} />
        <div className="min-w-0">
          <div className="truncate font-semibold">{c.displayName}</div>
          {phone && <div className="text-slate-500">{phone}</div>}
          {c.pushName && c.pushName !== c.displayName && (
            <div className="truncate text-xs text-slate-400">No WhatsApp: {c.pushName}</div>
          )}
        </div>
      </div>

      {error && <div className="bg-red-50 px-4 py-2 text-red-700">{error}</div>}

      {showConversations && (
        <Section title="Conversar">
          {numbers ? (
            <div className="space-y-1">
              {numbers.length === 0 && <p className="text-slate-500">Nenhum número cadastrado.</p>}
              {numbers.map((n) => (
                <button
                  key={n.id}
                  disabled={!n.connected}
                  onClick={() => void startConversation(n.id)}
                  className="block w-full rounded-md border border-slate-300 px-3 py-1.5 text-left hover:bg-slate-50 disabled:opacity-50"
                >
                  {n.name} {!n.connected && "(desconectado)"}
                </button>
              ))}
            </div>
          ) : (
            <button
              onClick={() => void openStart()}
              className="w-full rounded-md bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700"
            >
              Abrir conversa
            </button>
          )}
          {c.conversations.length > 0 && (
            <ul className="mt-2 space-y-1">
              {c.conversations.map((v) => (
                <li key={v.id}>
                  <Link to={`/conversas/${v.id}`} className="flex justify-between text-emerald-700 hover:underline">
                    <span>
                      {v.connectionName}
                      {v.status === "ARCHIVED" ? " (arquivada)" : ""}
                    </span>
                    <span className="text-xs text-slate-400">{formatListTime(v.lastMessageAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      <Section title="Dados">
        <form onSubmit={save} className="space-y-2">
          <input
            className={box}
            placeholder={c.pushName ? `Nome (no WhatsApp: ${c.pushName})` : "Nome"}
            value={form.name}
            onChange={(e) => (setForm({ ...form, name: e.target.value }), setDirty(true))}
          />
          <input
            className={box}
            placeholder="E-mail"
            type="email"
            value={form.email}
            onChange={(e) => (setForm({ ...form, email: e.target.value }), setDirty(true))}
          />
          <textarea
            className={`${box} min-h-20`}
            placeholder="Observações (ex.: veículo, renovação, preferências)"
            spellCheck
            lang="pt-BR"
            value={form.notes}
            onChange={(e) => (setForm({ ...form, notes: e.target.value }), setDirty(true))}
          />
          {dirty && (
            <button className="rounded-md bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700">Salvar</button>
          )}
        </form>
      </Section>

      <Section
        title="Tags"
        action={
          <button onClick={() => setEditingTags((v) => !v)} className="text-xs text-emerald-700 hover:underline">
            {editingTags ? "Pronto" : "Editar"}
          </button>
        }
      >
        <div className="flex flex-wrap gap-1">
          {!editingTags && c.tags.length === 0 && <span className="text-slate-400">Sem tags</span>}
          {!editingTags && c.tags.map((t) => <TagChip key={t.id} tag={t} />)}
          {editingTags &&
            tags.map((t) => (
              <TagChip key={t.id} tag={t} muted={!c.tags.some((x) => x.id === t.id)} onClick={() => toggleTag(t.id)} />
            ))}
        </div>
        {editingTags && (
          <form onSubmit={(e) => void createTag(e)} className="mt-2 flex gap-1">
            <input className={box} placeholder="Nova tag" value={newTag} onChange={(e) => setNewTag(e.target.value)} />
            <button className="rounded-md border border-slate-300 px-2 hover:bg-slate-50">+</button>
          </form>
        )}
      </Section>

      <Section title="Opt-in (LGPD)">
        {c.optIn ? (
          <div>
            <div className="font-medium text-emerald-700">✓ Autorizou receber mensagens</div>
            <div className="text-xs text-slate-500">
              {c.optInSource} · {c.optInAt && formatDateTime(c.optInAt)}
            </div>
            <button
              onClick={() => {
                if (window.confirm("Registrar que o cliente retirou a autorização?")) {
                  void run(() => api(`/contacts/${c.id}/opt-in`, { method: "DELETE" }));
                }
              }}
              className="mt-1 text-xs text-red-700 hover:underline"
            >
              Retirar opt-in
            </button>
          </div>
        ) : showOptIn ? (
          <form onSubmit={(e) => void registerOptIn(e)} className="space-y-2">
            <input
              className={box}
              autoFocus
              placeholder="Como autorizou? Ex.: pediu pelo WhatsApp, formulário do site"
              value={optInSource}
              onChange={(e) => setOptInSource(e.target.value)}
            />
            <div className="flex gap-2">
              <button className="rounded-md bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700">
                Registrar
              </button>
              <button type="button" onClick={() => setShowOptIn(false)} className="text-slate-500 hover:underline">
                Cancelar
              </button>
            </div>
          </form>
        ) : (
          <div>
            <div className="text-slate-500">Sem opt-in registrado.</div>
            <button onClick={() => setShowOptIn(true)} className="mt-1 text-xs text-emerald-700 hover:underline">
              Registrar opt-in
            </button>
          </div>
        )}
      </Section>

      <Section
        title="Negócios"
        action={
          !dealForm && (
            <button
              onClick={() => setDealForm({ title: "", value: "", stageId: stages[0]?.id ?? "" })}
              className="text-xs text-emerald-700 hover:underline"
            >
              + Novo negócio
            </button>
          )
        }
      >
        {dealForm && (
          <form onSubmit={(e) => void createDeal(e)} className="mb-3 space-y-2 rounded-md bg-slate-50 p-2">
            <input
              className={box}
              autoFocus
              placeholder="Ex.: Seguro auto Corolla 2022"
              value={dealForm.title}
              onChange={(e) => setDealForm({ ...dealForm, title: e.target.value })}
            />
            <div className="flex gap-2">
              <input
                className={box}
                placeholder="Valor (R$)"
                inputMode="decimal"
                value={dealForm.value}
                onChange={(e) => setDealForm({ ...dealForm, value: e.target.value })}
              />
              <select
                className={box}
                value={dealForm.stageId}
                onChange={(e) => setDealForm({ ...dealForm, stageId: e.target.value })}
              >
                {stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex gap-2">
              <button className="rounded-md bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700">Criar</button>
              <button type="button" onClick={() => setDealForm(null)} className="text-slate-500 hover:underline">
                Cancelar
              </button>
            </div>
          </form>
        )}
        {c.deals.length === 0 && !dealForm && <span className="text-slate-400">Nenhum negócio.</span>}
        <ul className="space-y-1">
          {c.deals.map((d) => (
            <li key={d.id}>
              <Link to={`/funil?negocio=${d.id}`} className="block rounded-md border border-slate-200 px-2 py-1.5 hover:bg-slate-50">
                <div className="font-medium">{d.title}</div>
                <div className="flex justify-between text-xs text-slate-500">
                  <span>{stageName(d.stageId)}</span>
                  <span>{formatMoney(d.valueCents)}</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Dados pessoais">
        <div className="flex flex-wrap gap-3 text-xs">
          <a href={`/api/contacts/${c.id}/export`} className="text-emerald-700 hover:underline">
            Exportar dados (JSON)
          </a>
          {user?.role === "ADMIN" && (
            <button onClick={() => void remove()} className="text-red-700 hover:underline">
              Excluir contato
            </button>
          )}
        </div>
        <div className="mt-2 text-xs text-slate-400">Cadastrado em {formatDateTime(c.createdAt)}</div>
      </Section>
    </div>
  );
}
