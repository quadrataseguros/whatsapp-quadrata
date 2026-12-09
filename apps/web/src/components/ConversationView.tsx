import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  fillQuickReply,
  formatPhone,
  type QuickReply,
  type ChatMessage,
  type ConversationEvent,
  type ConversationListItem,
  type PersonRef,
  type Department,
} from "@wq/shared";
import { api, apiUpload } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDay, formatSize, formatTime } from "../lib/format";
import { Avatar } from "./Avatar";
import { ContactPanel } from "./ContactPanel";
import { useNavigate } from "react-router";

type Item = { kind: "message"; at: string; m: ChatMessage } | { kind: "event"; at: string; e: ConversationEvent };

export function ConversationView({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { user } = useAuth();
  const [conv, setConv] = useState<ConversationListItem | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [events, setEvents] = useState<ConversationEvent[]>([]);
  const [team, setTeam] = useState<PersonRef[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const lastIncoming = useRef<string | null>(null);
  const navigate = useNavigate();
  const [panelOpen, setPanelOpen] = useState(() => localStorage.getItem("inbox.panel") !== "0");
  const togglePanel = () =>
    setPanelOpen((v) => {
      localStorage.setItem("inbox.panel", v ? "0" : "1");
      return !v;
    });

  const load = useCallback(async () => {
    try {
      const [c, m] = await Promise.all([
        api<{ conversation: ConversationListItem }>(`/conversations/${id}`),
        api<{ messages: ChatMessage[]; events: ConversationEvent[] }>(`/conversations/${id}/messages`),
      ]);
      setConv(c.conversation);
      setMessages(m.messages);
      setEvents(m.events);
      setError(null);
      // Marca como lida quando chega mensagem nova com a conversa aberta.
      const newest = [...m.messages].reverse().find((x) => x.direction === "IN");
      if (c.conversation.unreadCount > 0 || (newest && newest.id !== lastIncoming.current)) {
        lastIncoming.current = newest?.id ?? null;
        if (c.conversation.unreadCount > 0) {
          await api(`/conversations/${id}/read`, { method: "POST" });
          onChanged();
        }
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }, [id, onChanged]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    api<{ departments: Department[] }>("/departments")
      .then((r) => setDepartments(r.departments))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    api<{ users: PersonRef[] }>("/team")
      .then((r) => setTeam(r.users))
      .catch(() => undefined);
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, events.length]);

  function onScroll() {
    const el = scroller.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }

  async function act(path: string, body?: unknown) {
    setError(null);
    try {
      const r = await api<{ conversation: ConversationListItem }>(`/conversations/${id}/${path}`, {
        method: "POST",
        body: body ?? {},
      });
      setConv(r.conversation);
      await load();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!conv) {
    return <div className="flex h-full items-center justify-center text-slate-500">{error ?? "Carregando…"}</div>;
  }

  const items: Item[] = [
    ...messages.map((m): Item => ({ kind: "message", at: m.createdAt, m })),
    ...events.map((e): Item => ({ kind: "event", at: e.createdAt, e })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const mine = conv.assignedTo?.id === user?.id;
  const phone = formatPhone(conv.contact.phone);

  return (
    <div className="flex h-full">
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={conv.contact.displayName} url={conv.contact.avatarUrl} size={44} />
          <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-lg font-semibold">{conv.contact.displayName}</h2>
          </div>
          <div className="text-sm text-slate-500">
            {phone && phone !== conv.contact.displayName ? `${phone} · ` : ""}
            {conv.connection.name}
            {conv.status === "ARCHIVED" && " · Arquivada"}
          </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => togglePanel()}
            className={`rounded-md border px-3 py-1.5 text-sm ${panelOpen ? "border-emerald-600 bg-emerald-50 text-emerald-800" : "border-slate-300 bg-white hover:bg-slate-50"}`}
            title="Dados, tags, opt-in e negócios do contato"
          >
            Ficha do contato
          </button>
          <select
            value={conv.department?.id ?? ""}
            onChange={(e) => void act("department", { departmentId: e.target.value || null })}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
            title="Departamento"
          >
            <option value="">Sem departamento</option>
            {departments
              .filter((d) => d.active || d.id === conv.department?.id)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </select>
          {!mine && (
            <button
              onClick={() => void act("assign", { userId: user!.id })}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700"
            >
              Assumir
            </button>
          )}
          <select
            value={conv.assignedTo?.id ?? ""}
            onChange={(e) => void act("assign", { userId: e.target.value || null })}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
            title="Transferir para"
          >
            <option value="">Não atribuída</option>
            {team.map((u) => (
              <option key={u.id} value={u.id}>
                {u.id === user?.id ? `${u.name} (você)` : u.name}
              </option>
            ))}
          </select>
          {conv.status === "OPEN" ? (
            <button
              onClick={() => void act("archive")}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50"
            >
              Arquivar
            </button>
          ) : (
            <button
              onClick={() => void act("reopen")}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50"
            >
              Reabrir
            </button>
          )}
        </div>
      </header>

      {error && <div className="bg-red-50 px-5 py-2 text-sm text-red-700">{error}</div>}

      <div ref={scroller} onScroll={onScroll} className="flex-1 space-y-2 overflow-y-auto px-5 py-4">
        {items.map((it, i) => {
          const prev = items[i - 1];
          const newDay = !prev || formatDay(prev.at) !== formatDay(it.at);
          return (
            <div key={it.kind === "message" ? it.m.id : it.e.id}>
              {newDay && (
                <div className="my-3 text-center text-xs text-slate-500">
                  <span className="rounded-full bg-white px-3 py-1 shadow-sm">{formatDay(it.at)}</span>
                </div>
              )}
              {it.kind === "event" ? <EventLine e={it.e} /> : <Bubble m={it.m} />}
            </div>
          );
        })}
      </div>

      <Composer conversationId={id} contactName={conv.contact.name ?? conv.contact.pushName} onSent={async () => {
        stickToBottom.current = true;
        await load();
        onChanged();
      }} />
    </div>
    {panelOpen && (
      <aside className="w-80 shrink-0 overflow-y-auto border-l border-slate-200 bg-white">
        <ContactPanel
          key={conv.contact.id}
          contactId={conv.contact.id}
          onChanged={() => {
            void load();
            onChanged();
          }}
          onDeleted={() => navigate("/")}
        />
      </aside>
    )}
    </div>
  );
}

function EventLine({ e }: { e: ConversationEvent }) {
  const who = e.actorName ?? "Alguém";
  const text = {
    ASSIGNED: e.actorName === e.toName ? `${who} assumiu a conversa` : `${who} atribuiu a conversa a ${e.toName}`,
    TRANSFERRED: `${who} transferiu de ${e.fromName} para ${e.toName}`,
    UNASSIGNED: `${who} deixou a conversa sem atendente`,
    ARCHIVED: `${who} arquivou a conversa`,
    REOPENED: `${who} reabriu a conversa`,
    DEPARTMENT_CHANGED: e.toName
      ? `${who} mudou o departamento para ${e.toName}`
      : `${who} tirou a conversa do departamento ${e.fromName ?? ""}`,
  }[e.type] ?? e.type;
  return (
    <div className="text-center text-xs text-slate-500">
      {text} · {formatTime(e.createdAt)}
    </div>
  );
}

const TICKS: Record<string, { label: string; className: string }> = {
  PENDING: { label: "🕓", className: "text-slate-400" },
  SENT: { label: "✓", className: "text-slate-400" },
  DELIVERED: { label: "✓✓", className: "text-slate-400" },
  READ: { label: "✓✓", className: "text-sky-500" },
};

function Bubble({ m }: { m: ChatMessage }) {
  const out = m.direction === "OUT";
  const style = m.isNote
    ? "bg-amber-100 border border-amber-300"
    : m.isBot
      ? "bg-sky-50 border border-sky-200"
      : out
      ? "bg-emerald-100"
      : "bg-white";
  return (
    <div className={`flex ${out ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[70%] rounded-lg px-3 py-2 text-sm shadow-sm ${style}`}>
        {m.isNote && <div className="mb-1 text-xs font-semibold text-amber-800">Nota interna · {m.author?.name}</div>}
        {!m.isNote && out && (
          <div className="mb-1 text-xs font-medium text-emerald-800">{m.isBot ? "🤖 Robô" : (m.author?.name ?? "Pelo celular")}</div>
        )}
        <MediaBlock m={m} />
        {m.text && <div className="whitespace-pre-wrap break-words">{m.text}</div>}
        {m.type === "OTHER" && !m.text && <div className="italic text-slate-500">Mensagem não suportada (veja no celular)</div>}
        {m.error && <div className="mt-1 text-xs text-red-600">{m.status === "FAILED" ? "Não enviada: " : ""}{m.error}</div>}
        <div className="mt-1 flex justify-end gap-1 text-[11px] text-slate-500">
          {formatTime(m.createdAt)}
          {out && !m.isNote && m.status !== "FAILED" && TICKS[m.status] && (
            <span className={TICKS[m.status]!.className}>{TICKS[m.status]!.label}</span>
          )}
          {m.status === "FAILED" && <span className="text-red-600">falhou</span>}
        </div>
      </div>
    </div>
  );
}

function MediaBlock({ m }: { m: ChatMessage }) {
  if (!m.media) return null;
  const url = `/api/media/${m.media.id}`;
  if (m.type === "IMAGE" || m.type === "STICKER") {
    return (
      <a href={url} target="_blank" rel="noreferrer">
        <img src={url} alt="Imagem" className="mb-1 max-h-72 rounded" />
      </a>
    );
  }
  if (m.type === "AUDIO") return <audio controls src={url} className="mb-1 max-w-full" />;
  if (m.type === "VIDEO") return <video controls src={url} className="mb-1 max-h-72 rounded" />;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="mb-1 flex items-center gap-2 rounded bg-black/5 px-3 py-2 hover:bg-black/10">
      <span>📄</span>
      <span className="truncate">{m.media.fileName ?? "Documento"}</span>
      <span className="shrink-0 text-xs text-slate-500">{formatSize(m.media.size)}</span>
    </a>
  );
}

function Composer({
  conversationId,
  contactName,
  onSent,
}: {
  conversationId: string;
  contactName: string | null;
  onSent: () => Promise<void>;
}) {
  const { user } = useAuth();
  const [mode, setMode] = useState<"message" | "note">("message");
  const [text, setText] = useState("");
  const [replies, setReplies] = useState<QuickReply[]>([]);
  const [pickIndex, setPickIndex] = useState(0);
  const [pickerClosed, setPickerClosed] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    api<{ quickReplies: QuickReply[] }>("/quick-replies")
      .then((r) => setReplies(r.quickReplies))
      .catch(() => undefined);
  }, []);

  // "/" no início do campo abre a lista de respostas rápidas.
  const slash = text.match(/^\/(\S*)$/);
  const query = slash?.[1]?.toLowerCase() ?? "";
  const matches = slash
    ? replies
        .filter((r) => r.shortcut.includes(query) || r.text.toLowerCase().includes(query))
        .sort((a, b) => Number(!a.shortcut.startsWith(query)) - Number(!b.shortcut.startsWith(query)))
        .slice(0, 8)
    : [];
  const pickerOpen = !!slash && !pickerClosed;

  function pick(r: QuickReply) {
    setText(fillQuickReply(r.text, { contactName, agentName: user?.name }));
    setPickerClosed(false);
    requestAnimationFrame(() => {
      const el = textarea.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  async function submit() {
    if (busy) return;
    if (!text.trim() && !file) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "note") {
        await api(`/conversations/${conversationId}/notes`, { method: "POST", body: { text } });
      } else if (file) {
        if (file.size > 16 * 1024 * 1024) throw new Error("Arquivo maior que 16 MB");
        const form = new FormData();
        if (text.trim()) form.append("caption", text.trim());
        form.append("file", file);
        await apiUpload(`/conversations/${conversationId}/files`, form);
      } else {
        await api(`/conversations/${conversationId}/messages`, { method: "POST", body: { text } });
      }
      setText("");
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      await onSent();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (pickerOpen && matches.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setPickIndex((i) => (i + 1) % matches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setPickIndex((i) => (i - 1 + matches.length) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(matches[Math.min(pickIndex, matches.length - 1)]!);
        return;
      }
    }
    if (pickerOpen && e.key === "Escape") {
      e.preventDefault();
      setPickerClosed(true);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  }

  const note = mode === "note";
  return (
    <div className={`border-t border-slate-200 p-3 ${note ? "bg-amber-50" : "bg-white"}`}>
      <div className="mb-2 flex gap-1 text-xs">
        <button
          onClick={() => setMode("message")}
          className={`rounded-full px-3 py-1 ${!note ? "bg-emerald-700 text-white" : "bg-slate-100 text-slate-700"}`}
        >
          Mensagem
        </button>
        <button
          onClick={() => {
            setMode("note");
            setFile(null);
          }}
          className={`rounded-full px-3 py-1 ${note ? "bg-amber-500 text-white" : "bg-slate-100 text-slate-700"}`}
        >
          Nota interna
        </button>
        {note && <span className="self-center pl-2 text-amber-700">Só a equipe vê. Não é enviada ao cliente.</span>}
      </div>
      {error && <div className="mb-2 text-sm text-red-600">{error}</div>}
      {pickerOpen && (
        <div className="mb-2 max-h-72 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg">
          {matches.length === 0 ? (
            <div className="px-3 py-2 text-sm text-slate-500">
              {replies.length === 0 ? (
                <>
                  Nenhuma resposta rápida cadastrada.{" "}
                  <a href="/respostas-rapidas" className="text-emerald-700 underline">
                    Cadastrar
                  </a>
                </>
              ) : (
                `Nenhuma resposta começa com /${query}`
              )}
            </div>
          ) : (
            matches.map((r, i) => (
              <button
                key={r.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(r);
                }}
                onMouseEnter={() => setPickIndex(i)}
                className={`block w-full px-3 py-2 text-left ${i === Math.min(pickIndex, matches.length - 1) ? "bg-emerald-50" : ""}`}
              >
                <span className="font-mono text-sm font-semibold text-emerald-700">/{r.shortcut}</span>
                <span className="ml-2 line-clamp-1 text-sm text-slate-600">
                  {fillQuickReply(r.text, { contactName, agentName: user?.name })}
                </span>
              </button>
            ))
          )}
          <div className="border-t border-slate-100 px-3 py-1 text-xs text-slate-400">
            ↑ ↓ para escolher · Enter para usar · Esc para fechar
          </div>
        </div>
      )}
      {file && (
        <div className="mb-2 flex items-center gap-2 text-sm text-slate-700">
          📎 {file.name} ({formatSize(file.size)})
          <button onClick={() => setFile(null)} className="text-xs text-red-600 hover:underline">
            remover
          </button>
          <span className="text-xs text-slate-400">O texto abaixo vai como legenda.</span>
        </div>
      )}
      <div className="flex items-end gap-2">
        {!note && (
          <>
            <input
              ref={fileInput}
              type="file"
              className="hidden"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <button
              onClick={() => fileInput.current?.click()}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50"
              title="Anexar imagem, áudio ou documento"
            >
              📎
            </button>
          </>
        )}
        <textarea
          ref={textarea}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setPickIndex(0);
            if (!e.target.value.startsWith("/")) setPickerClosed(false);
          }}
          onKeyDown={onKeyDown}
          spellCheck
          lang="pt-BR"
          autoCorrect="on"
          autoCapitalize="sentences"
          rows={2}
          placeholder={
            note
              ? "Escreva uma nota para a equipe…"
              : "Escreva uma mensagem… (/ para respostas rápidas · Enter envia · Shift+Enter quebra linha)"
          }
          className="flex-1 resize-none rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none"
        />
        <button
          onClick={() => void submit()}
          disabled={busy || (!text.trim() && !file)}
          className={`rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${note ? "bg-amber-500 hover:bg-amber-600" : "bg-emerald-600 hover:bg-emerald-700"}`}
        >
          {busy ? "Enviando…" : note ? "Salvar nota" : "Enviar"}
        </button>
      </div>
    </div>
  );
}
