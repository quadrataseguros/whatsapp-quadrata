import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { QuickReply } from "@wq/shared";
import { api, ApiRequestError } from "../lib/api";
import { Alert, Button, Field, Input } from "../components/ui";

export function QuickRepliesPage() {
  const [items, setItems] = useState<QuickReply[]>([]);
  const [editing, setEditing] = useState<QuickReply | "new" | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ quickReplies: QuickReply[] }>("/quick-replies")).quickReplies);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function remove(q: QuickReply) {
    if (!window.confirm(`Apagar a resposta /${q.shortcut}?`)) return;
    try {
      await api(`/quick-replies/${q.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const f = filter.trim().toLowerCase();
  const shown = f ? items.filter((q) => q.shortcut.includes(f) || q.text.toLowerCase().includes(f)) : items;

  return (
    <div className="max-w-4xl">
      <div className="mb-2 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Respostas rápidas</h1>
        <Button onClick={() => setEditing("new")}>Nova resposta</Button>
      </div>
      <p className="mb-6 text-sm text-slate-500">
        Na conversa, digite <strong>/</strong> no início do campo de mensagem para escolher uma destas frases. Use{" "}
        <code className="rounded bg-slate-200 px-1">{"{nome}"}</code> para o primeiro nome do cliente e{" "}
        <code className="rounded bg-slate-200 px-1">{"{atendente}"}</code> para o seu nome.
      </p>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {editing && (
        <QuickReplyForm
          item={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
      <div className="mb-3 max-w-xs">
        <Input placeholder="Filtrar…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="space-y-2">
        {shown.length === 0 && (
          <div className="rounded-lg bg-white p-6 text-center text-sm text-slate-500 shadow-sm">
            {items.length === 0 ? "Nenhuma resposta rápida ainda." : "Nada encontrado."}
          </div>
        )}
        {shown.map((q) => (
          <div key={q.id} className="flex items-start justify-between gap-4 rounded-lg bg-white p-4 shadow-sm">
            <div className="min-w-0">
              <div className="font-mono text-sm font-semibold text-emerald-700">/{q.shortcut}</div>
              <div className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{q.text}</div>
              {q.createdBy && <div className="mt-1 text-xs text-slate-400">Criada por {q.createdBy}</div>}
            </div>
            <div className="flex shrink-0 gap-3 text-sm">
              <button className="text-emerald-700 hover:underline" onClick={() => setEditing(q)}>
                Editar
              </button>
              <button className="text-red-600 hover:underline" onClick={() => void remove(q)}>
                Apagar
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function QuickReplyForm({
  item,
  onClose,
  onSaved,
}: {
  item: QuickReply | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [shortcut, setShortcut] = useState(item?.shortcut ?? "");
  const [text, setText] = useState(item?.text ?? "");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      await api(item ? `/quick-replies/${item.id}` : "/quick-replies", {
        method: item ? "PUT" : "POST",
        body: { shortcut, text },
      });
      await onSaved();
    } catch (err) {
      setError((err as Error).message);
      if (err instanceof ApiRequestError) setErrors(err.details ?? {});
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mb-6 space-y-4 rounded-lg bg-white p-6 shadow-sm">
      <h2 className="font-medium">{item ? `Editar /${item.shortcut}` : "Nova resposta rápida"}</h2>
      {error && <Alert>{error}</Alert>}
      <Field label="Atalho (sem espaços, ex.: bomdia)" error={errors.shortcut?.[0]}>
        <Input required value={shortcut} onChange={(e) => setShortcut(e.target.value)} placeholder="bomdia" />
      </Field>
      <Field label="Texto" error={errors.text?.[0]}>
        <textarea
          required
          rows={5}
          spellCheck
          lang="pt-BR"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Bom dia, {nome}! Aqui é {atendente} da Quadrata Seguros. Em que posso ajudar?"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
        />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Salvando…" : "Salvar"}
        </Button>
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
