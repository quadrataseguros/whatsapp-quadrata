import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  REACTION_EMOJIS,
  type ChatMessage,
  type ConversationListItem,
  type MessageInfo,
} from "@wq/shared";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { Avatar } from "./Avatar";

const MORE_EMOJIS = ["😀", "😊", "😍", "🥰", "😉", "🤝", "👏", "🙌", "💪", "✅", "👌", "🎉", "🚗", "🏠", "💙", "🔥", "😅", "🤔", "😔", "🙂"];

export type MessageAction = "reply" | "copy" | "forward" | "share" | "download" | "info";

/** Menu da mensagem, no estilo do WhatsApp Web: reações em cima e ações embaixo. */
export function MessageMenu({
  m,
  align,
  up,
  onReact,
  onAction,
  onClose,
  sheet,
}: {
  m: ChatMessage;
  align: "left" | "right";
  /** Abre para cima (mensagem perto do fim da tela). */
  up?: boolean;
  onReact: (emoji: string) => void;
  onAction: (a: MessageAction) => void;
  onClose: () => void;
  /** Celular: abre como painel na parte de baixo da tela. */
  sheet?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const mine = m.reactions.find((r) => r.by === "company")?.emoji;

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const items: { id: MessageAction; label: string; icon: string; show: boolean; hint?: string }[] = [
    { id: "reply", label: "Responder", icon: "↩️", show: m.canReact && !m.isNote, hint: "R" },
    { id: "copy", label: "Copiar", icon: "📋", show: !!m.text || !!m.media, hint: "Ctrl+C" },
    { id: "forward", label: "Encaminhar", icon: "↪️", show: !m.isNote && (!!m.text || !!m.media), hint: "F" },
    { id: "share", label: "Compartilhar", icon: "🔗", show: true },
    { id: "download", label: "Baixar", icon: "⬇️", show: !!m.media },
    { id: "info", label: "Informações", icon: "ℹ️", show: true },
  ];

  const menu = (
    <div
      ref={ref}
      onClick={(e) => e.stopPropagation()}
      className={
        sheet
          ? "w-full rounded-t-2xl bg-white pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pt-2 text-base shadow-xl"
          : `absolute z-30 ${up ? "bottom-6" : "top-6"} w-56 rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-xl ${align === "right" ? "right-0" : "left-0"}`
      }
    >
      {sheet && <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-slate-300" />}
      {m.canReact && (
        <div className="border-b border-slate-100 px-2 pb-1">
          <div className="flex items-center justify-between">
            {REACTION_EMOJIS.map((e) => (
              <button
                key={e}
                onClick={() => onReact(mine === e ? "" : e)}
                className={`rounded-full p-1 text-xl hover:bg-slate-100 ${sheet ? "text-2xl" : ""} ${mine === e ? "bg-brand-100" : ""}`}
                title={mine === e ? "Remover reação" : "Reagir"}
              >
                {e}
              </button>
            ))}
            <button onClick={() => setMore((v) => !v)} className="rounded-full px-2 py-1 text-lg text-slate-500 hover:bg-slate-100" title="Mais emojis">
              +
            </button>
          </div>
          {more && (
            <div className="grid grid-cols-7 gap-0.5 pt-1">
              {MORE_EMOJIS.map((e) => (
                <button key={e} onClick={() => onReact(e)} className="rounded p-0.5 text-lg hover:bg-slate-100">
                  {e}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {items
        .filter((i) => i.show)
        .map((i) => (
          <button
            key={i.id}
            onClick={() => onAction(i.id)}
            className={`flex w-full items-center gap-3 text-left hover:bg-slate-100 active:bg-slate-100 ${sheet ? "px-5 py-3" : "px-3 py-1.5"}`}
          >
            <span className="w-5 text-center">{i.icon}</span>
            <span className="flex-1">{i.label}</span>
            {i.hint && !sheet && <span className="text-xs text-slate-400">{i.hint}</span>}
          </button>
        ))}
    </div>
  );
  if (!sheet) return menu;
  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/40" onClick={(e) => e.stopPropagation()}>
      {menu}
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/30 p-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:p-8" onMouseDown={onClose}>
      <div className="max-h-full w-full max-w-md overflow-y-auto rounded-lg bg-white shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 className="font-semibold">{title}</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700">
            ✕
          </button>
        </div>
        <div className="p-5 text-sm">{children}</div>
      </div>
    </div>
  );
}

/** Encaminhar para uma ou mais conversas, com busca. */
export function ForwardModal({ m, currentConversationId, onClose, onDone }: {
  m: ChatMessage;
  currentConversationId: string;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<ConversationListItem[]>([]);
  const [selected, setSelected] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams({ filter: "all" });
      if (q.trim()) p.set("q", q.trim());
      api<{ conversations: ConversationListItem[] }>(`/conversations?${p}`)
        .then((r) => setItems(r.conversations.filter((c) => c.id !== currentConversationId).slice(0, 30)))
        .catch(() => undefined);
    }, 200);
    return () => clearTimeout(t);
  }, [q, currentConversationId]);

  function toggle(c: ConversationListItem) {
    const next = new Map(selected);
    if (next.has(c.id)) next.delete(c.id);
    else next.set(c.id, c.contact.displayName);
    setSelected(next);
  }

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ sent: number; failed: number }>(`/messages/${m.id}/forward`, {
        method: "POST",
        body: { conversationIds: [...selected.keys()] },
      });
      onDone(r.failed ? `Encaminhada para ${r.sent - r.failed}; ${r.failed} falharam` : `Encaminhada para ${r.sent} conversa${r.sent > 1 ? "s" : ""}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Encaminhar mensagem" onClose={onClose}>
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Buscar conversa por nome ou número"
        className="mb-2 w-full rounded-md border border-slate-300 px-3 py-2 focus:border-brand-500 focus:outline-none"
      />
      <ul className="max-h-72 overflow-y-auto rounded-md border border-slate-200">
        {items.map((c) => (
          <li key={c.id}>
            <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-slate-50">
              <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c)} />
              <Avatar name={c.contact.displayName} url={c.contact.avatarUrl} size={28} />
              <span className="flex-1 truncate">{c.contact.displayName}</span>
              <span className="text-xs text-slate-400">{c.connection.name}</span>
            </label>
          </li>
        ))}
        {items.length === 0 && <li className="px-3 py-2 text-slate-400">Nenhuma conversa encontrada.</li>}
      </ul>
      {selected.size > 0 && <div className="mt-2 text-xs text-slate-600">Para: {[...selected.values()].join(", ")}</div>}
      {error && <div className="mt-2 text-red-700">{error}</div>}
      <button
        disabled={busy || selected.size === 0}
        onClick={() => void send()}
        className="mt-3 rounded-md bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700 disabled:opacity-50"
      >
        Encaminhar{selected.size > 1 ? ` (${selected.size})` : ""}
      </button>
    </Modal>
  );
}

export function InfoModal({ messageId, onClose }: { messageId: string; onClose: () => void }) {
  const [info, setInfo] = useState<MessageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ info: MessageInfo }>(`/messages/${messageId}/info`)
      .then((r) => setInfo(r.info))
      .catch((err: Error) => setError(err.message));
  }, [messageId]);

  const row = (label: string, value: string | null) =>
    value && (
      <div className="flex justify-between gap-4 py-1">
        <span className="text-slate-500">{label}</span>
        <span className="text-right">{value}</span>
      </div>
    );

  return (
    <Modal title="Informações da mensagem" onClose={onClose}>
      {!info ? (
        <p className="text-slate-500">{error ?? "Carregando…"}</p>
      ) : (
        <div className="divide-y divide-slate-100">
          {row(info.direction === "IN" ? "Recebida de" : "Enviada por", info.sentBy)}
          {row("Número", info.connectionName)}
          {row(info.direction === "IN" ? "Recebida em" : "Enviada em", formatDateTime(info.createdAt))}
          {info.direction === "OUT" && row("Entregue em", info.deliveredAt ? formatDateTime(info.deliveredAt) : "—")}
          {info.direction === "OUT" && row("Lida em", info.readAt ? formatDateTime(info.readAt) : "—")}
          {info.status === "FAILED" && row("Situação", "Não enviada")}
          {info.forwarded && row("Encaminhada", "Sim")}
          {info.deletedAt && row("Apagada no WhatsApp em", formatDateTime(info.deletedAt))}
          {info.editedAt && row("Última edição em", formatDateTime(info.editedAt))}
          {info.versions.length > 0 && (
            <div className="pt-2">
              <div className="mb-1 text-slate-500">Versões anteriores</div>
              <ol className="space-y-1">
                {info.versions.map((v, i) => (
                  <li key={i} className="rounded bg-slate-50 px-2 py-1">
                    <div className="text-xs text-slate-400">{formatDateTime(v.at)}</div>
                    <div className="whitespace-pre-wrap">{v.text ?? "(sem texto)"}</div>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export function ShareModal({ m, conversationId, contactName, onClose, onDone }: {
  m: ChatMessage;
  conversationId: string;
  contactName: string;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const link = `${window.location.origin}/conversas/${conversationId}?msg=${m.id}`;
  const canNativeShare = typeof navigator.share === "function";
  return (
    <Modal title="Compartilhar mensagem" onClose={onClose}>
      <p className="mb-3 text-slate-600">Para mandar a um colega da equipe. O link só abre para quem tem login no painel.</p>
      <div className="space-y-2">
        <button
          onClick={() => {
            void navigator.clipboard.writeText(link).then(() => onDone("Link copiado"));
          }}
          className="flex w-full items-center gap-3 rounded-md border border-slate-300 px-3 py-2 text-left hover:bg-slate-50"
        >
          🔗 Copiar link interno
        </button>
        <a
          href={`/api/messages/${m.id}/export`}
          onClick={() => onDone("Download iniciado")}
          className="flex w-full items-center gap-3 rounded-md border border-slate-300 px-3 py-2 hover:bg-slate-50"
        >
          ⬇️ Baixar com o contexto (cliente, data e conversa)
        </a>
        {canNativeShare && (
          <button
            onClick={() => {
              void navigator
                .share({ title: `Mensagem de ${contactName}`, text: m.text ?? undefined, url: link })
                .then(() => onDone("Compartilhado"))
                .catch(() => undefined);
            }}
            className="flex w-full items-center gap-3 rounded-md border border-slate-300 px-3 py-2 text-left hover:bg-slate-50"
          >
            📱 Compartilhar pelo aparelho
          </button>
        )}
      </div>
    </Modal>
  );
}

/** Aviso rápido no rodapé ("Copiado"). */
export function Toast({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="pointer-events-none fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full bg-slate-800 px-4 py-2 text-sm text-white shadow-lg">
      {text}
    </div>
  );
}
