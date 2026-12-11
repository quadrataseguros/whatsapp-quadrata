import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { useAuth } from "../lib/auth";
import { formatPhone, type ContactDetail, type ContactSummary, type TagRef } from "@wq/shared";
import { api } from "../lib/api";
import { formatListTime } from "../lib/format";
import { Avatar } from "../components/Avatar";
import { ContactLink } from "../components/ContactLink";
import { ContactPanel, TagChip } from "../components/ContactPanel";

const box = "rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none";

export function ContactsPage() {
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const selected = params.get("id");
  const [q, setQ] = useState(() => params.get("q") ?? "");
  const [tag, setTag] = useState("");
  const [page, setPage] = useState(1);
  const [tags, setTags] = useState<TagRef[]>([]);
  const [list, setList] = useState<{ contacts: ContactSummary[]; total: number; pageSize: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ phone: "", name: "", email: "" });
  const [formError, setFormError] = useState<string | null>(null);

  const select = (id: string | null) => setParams(id ? { id } : {});

  // "Ver todos" da busca do topo chega com ?q=.
  const urlQ = params.get("q");
  useEffect(() => {
    if (urlQ !== null) {
      setQ(urlQ);
      setPage(1);
    }
  }, [urlQ]);

  const load = useCallback(async () => {
    try {
      const p = new URLSearchParams({ page: String(page) });
      if (q.trim()) p.set("q", q.trim());
      if (tag) p.set("tag", tag);
      setList(await api(`/contacts?${p}`));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [q, tag, page]);

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  useEffect(() => {
    api<{ tags: TagRef[] }>("/tags").then((r) => setTags(r.tags)).catch(() => undefined);
  }, [selected]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    try {
      const r = await api<{ contact: ContactDetail }>("/contacts", {
        method: "POST",
        body: { phone: form.phone, name: form.name.trim() || undefined, email: form.email.trim() || undefined },
      });
      setCreating(false);
      setForm({ phone: "", name: "", email: "" });
      await load();
      select(r.contact.id);
    } catch (err) {
      setFormError((err as Error).message);
    }
  }

  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;

  return (
    <div className="flex h-full">
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white p-3 md:p-4">
          <h1 className="mr-4 hidden text-xl font-semibold md:block">Contatos</h1>
          <input
            className={`${box} w-full md:w-64`}
            placeholder="Buscar nome, telefone ou e-mail"
            value={q}
            onChange={(e) => (setQ(e.target.value), setPage(1))}
          />
          <select className={`${box} min-w-0 flex-1 md:flex-none`} value={tag} onChange={(e) => (setTag(e.target.value), setPage(1))}>
            <option value="">Todas as tags</option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {user?.role === "ADMIN" && (
            <Link to="/importar-digisac" className="ml-auto hidden rounded-md border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 md:block">
              Importar do Digisac
            </Link>
          )}
          <button
            onClick={() => setCreating((v) => !v)}
            className={`${user?.role === "ADMIN" ? "" : "ml-auto "}rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700`}
          >
            Novo contato
          </button>
        </div>

        {creating && (
          <form onSubmit={(e) => void create(e)} className="flex flex-wrap items-start gap-2 border-b border-slate-200 bg-brand-50 p-3 md:p-4 [&>input]:w-full md:[&>input]:w-56">
            <input
              className={`${box} w-48`}
              autoFocus
              placeholder="Telefone com DDD"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
            />
            <input className={`${box} w-56`} placeholder="Nome" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input
              className={`${box} w-56`}
              placeholder="E-mail (opcional)"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
            <button className="rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">Salvar</button>
            <button type="button" onClick={() => setCreating(false)} className="px-2 py-2 text-sm text-slate-500 hover:underline">
              Cancelar
            </button>
            {formError && <div className="w-full text-sm text-red-700">{formError}</div>}
          </form>
        )}

        <div className="flex-1 overflow-y-auto bg-white">
          {error && <p className="p-4 text-sm text-red-600">{error}</p>}
          {list && list.contacts.length === 0 && (
            <p className="p-8 text-center text-sm text-slate-500">Nenhum contato encontrado.</p>
          )}
          <table className="w-full text-sm">
            <tbody>
              {list?.contacts.map((c) => (
                <tr
                  key={c.id}
                  onClick={() => select(c.id)}
                  className={`cursor-pointer border-b border-slate-100 hover:bg-slate-50 ${selected === c.id ? "bg-brand-50" : ""}`}
                >
                  <td className="w-14 py-2 pl-4">
                    <ContactLink contactId={c.id} className="block">
                      <Avatar name={c.displayName} url={c.avatarUrl} size={36} />
                    </ContactLink>
                  </td>
                  <td className="py-2">
                    <div className="font-medium">
                      <ContactLink contactId={c.id} className="hover:text-brand-700">
                        {c.displayName}
                      </ContactLink>
                    </div>
                    <div className="text-xs text-slate-500">{formatPhone(c.phone)}</div>
                    {c.tags.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1 sm:hidden">
                        {c.tags.map((t) => (
                          <TagChip key={t.id} tag={t} />
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="hidden py-2 sm:table-cell">
                    <div className="flex flex-wrap gap-1">
                      {c.tags.map((t) => (
                        <TagChip key={t.id} tag={t} />
                      ))}
                    </div>
                  </td>
                  <td className="py-2 pr-4 text-right text-xs text-slate-400">
                    {c.lastMessageAt ? formatListTime(c.lastMessageAt) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {list && pages > 1 && (
          <div className="flex items-center justify-center gap-3 border-t border-slate-200 bg-white p-2 text-sm">
            <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="disabled:opacity-40">
              ← Anterior
            </button>
            <span className="text-slate-500">
              Página {page} de {pages} · {list.total} contatos
            </span>
            <button disabled={page >= pages} onClick={() => setPage(page + 1)} className="disabled:opacity-40">
              Próxima →
            </button>
          </div>
        )}
      </section>

      {selected && (
        <aside className="fixed inset-0 z-40 overflow-y-auto bg-white pt-[env(safe-area-inset-top)] md:relative md:inset-auto md:z-auto md:w-96 md:shrink-0 md:border-l md:border-slate-200 md:pt-0">
          <button
            onClick={() => select(null)}
            className="absolute right-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-10 p-1 text-xl text-slate-400 hover:text-slate-700 md:top-3 md:p-0 md:text-base"
            title="Fechar"
          >
            ✕
          </button>
          <ContactPanel
            key={selected}
            contactId={selected}
            showConversations
            onChanged={() => void load()}
            onDeleted={() => {
              select(null);
              void load();
            }}
          />
        </aside>
      )}
    </div>
  );
}
