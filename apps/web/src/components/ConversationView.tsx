import { createPortal } from "react-dom";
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
import { useNavigate, useSearchParams } from "react-router";
import { ArrowLeft, EllipsisVertical, IdCard, X } from "lucide-react";
import { useIsMobile, useMediaQuery } from "../lib/useMediaQuery";
import { ForwardModal, InfoModal, MessageMenu, Modal, ShareModal, Toast, type MessageAction } from "./MessageActions";
import { EmojiButton } from "./EmojiPicker";
import { MicButton, VoiceRecorder, canRecordAudio } from "./VoiceRecorder";

type Item = { kind: "message"; at: string; m: ChatMessage } | { kind: "event"; at: string; e: ConversationEvent };

export function ConversationView({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { user } = useAuth();
  const [conv, setConv] = useState<ConversationListItem | null>(null);
  const [protocol, setProtocol] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [events, setEvents] = useState<ConversationEvent[]>([]);
  const [team, setTeam] = useState<PersonRef[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const lastIncoming = useRef<string | null>(null);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [menuUp, setMenuUp] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [forwarding, setForwarding] = useState<ChatMessage | null>(null);
  const [sharing, setSharing] = useState<ChatMessage | null>(null);
  const [infoFor, setInfoFor] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flash = (text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1800);
  };

  // Link compartilhado (?msg=...): rola até a mensagem e destaca.
  const target = params.get("msg");
  useEffect(() => {
    if (!target || !messages.some((x) => x.id === target)) return;
    stickToBottom.current = false;
    document.getElementById(`msg-${target}`)?.scrollIntoView({ block: "center" });
    setHighlight(target);
    setSelected(target);
    const next = new URLSearchParams(params);
    next.delete("msg");
    setParams(next, { replace: true });
    const t = setTimeout(() => setHighlight(null), 2500);
    return () => clearTimeout(t);
  }, [target, messages, params, setParams]);

  // Atalhos: R responde, F encaminha, Ctrl+C copia a mensagem selecionada, Esc fecha.
  useEffect(() => {
    function onKey(e: globalThis.KeyboardEvent) {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "Escape") {
        setMenuFor(null);
        setSelected(null);
        return;
      }
      const m = messages.find((x) => x.id === selected);
      if (!m) return;
      const typing = e.metaKey || e.ctrlKey || e.altKey;
      if (!typing && (e.key === "r" || e.key === "R") && m.canReact) {
        e.preventDefault();
        setReplyTo(m);
      } else if (!typing && (e.key === "f" || e.key === "F") && !m.isNote) {
        e.preventDefault();
        setForwarding(m);
      } else if ((e.ctrlKey || e.metaKey) && e.key === "c" && !window.getSelection()?.toString()) {
        e.preventDefault();
        void navigator.clipboard.writeText(m.text ?? "").then(() => flash("Copiado"));
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [messages, selected]);
  const isMobile = useIsMobile();
  const [panelPref, setPanelPref] = useState(() => localStorage.getItem("inbox.panel") !== "0");
  // No celular a ficha abre por cima da conversa, só quando pedida.
  const [mobilePanel, setMobilePanel] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const panelOpen = isMobile ? mobilePanel : panelPref;
  const togglePanel = () => {
    if (isMobile) return setMobilePanel((v) => !v);
    setPanelPref((v) => {
      localStorage.setItem("inbox.panel", v ? "0" : "1");
      return !v;
    });
  };

  const load = useCallback(async () => {
    try {
      const [c, m] = await Promise.all([
        api<{ conversation: ConversationListItem; protocol: string | null }>(`/conversations/${id}`),
        api<{ messages: ChatMessage[]; events: ConversationEvent[] }>(`/conversations/${id}/messages`),
      ]);
      setConv(c.conversation);
      setProtocol(c.protocol);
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

  const byId = (mid: string | null) => (mid ? messages.find((x) => x.id === mid) : undefined);

  async function react(m: ChatMessage, emoji: string) {
    setMenuFor(null);
    try {
      const r = await api<{ message: ChatMessage }>(`/messages/${m.id}/react`, { method: "POST", body: { emoji } });
      setMessages((list) => list.map((x) => (x.id === m.id ? r.message : x)));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function action(m: ChatMessage, a: MessageAction) {
    setMenuFor(null);
    setSelected(m.id);
    if (a === "reply") {
      if (m.canReact) setReplyTo(m);
    } else if (a === "copy") {
      const value = m.text ?? (m.media ? `${window.location.origin}/api/media/${m.media.id}` : "");
      void navigator.clipboard.writeText(value).then(() => flash("Copiado"));
    } else if (a === "forward") {
      if (!m.isNote) setForwarding(m);
    } else if (a === "share") {
      setSharing(m);
    } else if (a === "download") {
      if (m.media) window.location.href = `/api/media/${m.media.id}?download=1`;
    } else if (a === "info") {
      setInfoFor(m.id);
    }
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
      <header className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-2 pb-2 pt-[calc(env(safe-area-inset-top)+0.5rem)] md:flex-wrap md:gap-3 md:px-5 md:py-3">
        <div className="flex min-w-0 items-center gap-2 md:gap-3">
          <button
            onClick={() => navigate("/")}
            className="rounded-full p-2 text-slate-600 active:bg-slate-100 md:hidden"
            aria-label="Voltar para a lista"
          >
            <ArrowLeft size={22} aria-hidden />
          </button>
          <button onClick={() => isMobile && togglePanel()} className="shrink-0 md:cursor-default" tabIndex={isMobile ? 0 : -1}>
            <Avatar name={conv.contact.displayName} url={conv.contact.avatarUrl} size={isMobile ? 38 : 44} />
          </button>
          <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-base font-semibold md:text-lg">{conv.contact.displayName}</h2>
          </div>
          <div className="truncate text-xs text-slate-500 md:whitespace-normal md:text-sm">
            {phone && phone !== conv.contact.displayName ? `${phone} · ` : ""}
            {conv.connection.name}
            {conv.status === "ARCHIVED" && " · Atendimento encerrado"}
            {protocol && (
              <span title="Protocolo do atendimento" className="ml-1 font-mono text-xs text-slate-400">
                · Protocolo {protocol}
              </span>
            )}
          </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center md:hidden">
          {!mine && (
            <button
              onClick={() => void act("assign", { userId: user!.id })}
              className="mr-1 rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white active:bg-brand-700"
            >
              Assumir
            </button>
          )}
          <button onClick={() => togglePanel()} className="rounded-full p-2 text-slate-600 active:bg-slate-100" aria-label="Ficha do contato">
            <IdCard size={22} aria-hidden />
          </button>
          <button onClick={() => setActionsOpen(true)} className="rounded-full p-2 text-slate-600 active:bg-slate-100" aria-label="Mais ações">
            <EllipsisVertical size={22} aria-hidden />
          </button>
        </div>
        <div className="hidden flex-wrap items-center gap-2 md:flex">
          <button
            onClick={() => togglePanel()}
            className={`rounded-md border px-3 py-1.5 text-sm ${panelOpen ? "border-brand-600 bg-brand-50 text-brand-800" : "border-slate-300 bg-white hover:bg-slate-50"}`}
            title="Dados, tags e negócios do contato"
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
              className="rounded-md bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700"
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
              onClick={() => setClosing(true)}
              className="rounded-md border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
              title="Fecha o protocolo e move a conversa para Arquivadas"
            >
              Encerrar atendimento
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

      {actionsOpen && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/40 md:hidden" onClick={() => setActionsOpen(false)}>
          <div
            className="w-full space-y-4 rounded-t-2xl bg-white px-5 pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-2 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto h-1 w-10 rounded-full bg-slate-300" />
            {protocol && <div className="text-xs text-slate-500">Protocolo <span className="font-mono">{protocol}</span></div>}
            <label className="block text-sm text-slate-600">
              Atendente
              <select
                value={conv.assignedTo?.id ?? ""}
                onChange={(e) => {
                  setActionsOpen(false);
                  void act("assign", { userId: e.target.value || null });
                }}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-2"
              >
                <option value="">Não atribuída</option>
                {team.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.id === user?.id ? `${u.name} (você)` : u.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm text-slate-600">
              Departamento
              <select
                value={conv.department?.id ?? ""}
                onChange={(e) => {
                  setActionsOpen(false);
                  void act("department", { departmentId: e.target.value || null });
                }}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-2"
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
            </label>
            <button
              onClick={() => {
                setActionsOpen(false);
                if (conv.status === "OPEN") setClosing(true);
                else void act("reopen");
              }}
              className={`w-full rounded-md border bg-white py-2.5 font-medium active:bg-slate-50 ${conv.status === "OPEN" ? "border-red-300 text-red-700" : "border-slate-300 text-slate-800"}`}
            >
              {conv.status === "OPEN" ? "Encerrar atendimento" : "Reabrir conversa"}
            </button>
          </div>
        </div>
      )}

      {error && <div className="bg-red-50 px-5 py-2 text-sm text-red-700">{error}</div>}

      <div ref={scroller} onScroll={onScroll} className="flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 py-3 md:px-5 md:py-4">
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
              {it.kind === "event" ? (
                <EventLine e={it.e} />
              ) : (
                <Bubble
                  m={it.m}
                  selected={selected === it.m.id}
                  highlight={highlight === it.m.id}
                  menu={
                    menuFor === it.m.id ? (
                      <MessageMenu
                        m={it.m}
                        align={it.m.direction === "OUT" ? "right" : "left"}
                        up={menuUp}
                        onReact={(e) => void react(it.m, e)}
                        onAction={(a) => action(it.m, a)}
                        onClose={() => setMenuFor(null)}
                        sheet={isMobile}
                      />
                    ) : null
                  }
                  onMenu={(y) => {
                    setMenuUp(y > window.innerHeight * 0.55);
                    setSelected(it.m.id);
                    setMenuFor(menuFor === it.m.id ? null : it.m.id);
                  }}
                  onSelect={() => setSelected(it.m.id)}
                  onQuoteClick={(qid) => {
                    stickToBottom.current = false;
                    document.getElementById(`msg-${qid}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
                    setHighlight(qid);
                    setTimeout(() => setHighlight(null), 2000);
                  }}
                  onEditedClick={() => setInfoFor(it.m.id)}
                />
              )}
            </div>
          );
        })}
      </div>

      <Composer
        conversationId={id}
        contactName={conv.contact.name ?? conv.contact.pushName}
        replyTo={replyTo && !byId(replyTo.id)?.isNote ? replyTo : null}
        contactDisplayName={conv.contact.displayName}
        onClearReply={() => setReplyTo(null)}
        onSent={async () => {
          stickToBottom.current = true;
          setReplyTo(null);
          await load();
          onChanged();
        }}
      />
      {forwarding && (
        <ForwardModal
          m={forwarding}
          currentConversationId={id}
          onClose={() => setForwarding(null)}
          onDone={(t) => {
            setForwarding(null);
            flash(t);
            onChanged();
          }}
        />
      )}
      {sharing && (
        <ShareModal
          m={sharing}
          conversationId={id}
          contactName={conv.contact.displayName}
          onClose={() => setSharing(null)}
          onDone={(t) => {
            setSharing(null);
            flash(t);
          }}
        />
      )}
      {infoFor && <InfoModal messageId={infoFor} onClose={() => setInfoFor(null)} />}
      {closing &&
        // No body, para a janela ficar por cima do menu do topo.
        createPortal(
        <Modal title="Encerrar atendimento" onClose={() => setClosing(false)}>
          <p className="text-slate-700">
            Encerrar o atendimento de <strong>{conv.contact.displayName}</strong>
            {protocol ? (
              <>
                {" "}
                (protocolo <span className="font-mono">{protocol}</span>)
              </>
            ) : null}
            ?
          </p>
          <p className="mt-2 text-slate-500">
            A conversa vai para Arquivadas. Se o cliente escrever de novo, ela volta para a fila com um protocolo novo.
            Nada é enviado ao cliente.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              onClick={() => setClosing(false)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              autoFocus
              onClick={() => {
                setClosing(false);
                void act("archive");
              }}
              className="rounded-md bg-red-600 px-3 py-1.5 font-medium text-white hover:bg-red-700"
            >
              Encerrar atendimento
            </button>
          </div>
        </Modal>,
        document.body,
      )}
      <Toast text={toast} />
    </div>
    {panelOpen && (
      <aside className="fixed inset-0 z-40 overflow-y-auto bg-white pb-[env(safe-area-inset-bottom)] md:static md:z-auto md:w-80 md:shrink-0 md:border-l md:border-slate-200 md:pb-0">
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-slate-200 bg-white px-2 pb-2 pt-[calc(env(safe-area-inset-top)+0.5rem)] md:hidden">
          <button onClick={() => setMobilePanel(false)} className="rounded-full p-2 text-slate-600 active:bg-slate-100" aria-label="Fechar ficha">
            <X size={22} aria-hidden />
          </button>
          <span className="font-semibold">Ficha do contato</span>
        </div>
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
    ARCHIVED: e.protocol ? `${who} encerrou o atendimento · Protocolo ${e.protocol}` : `${who} encerrou o atendimento`,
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

function Bubble({
  m,
  selected,
  highlight,
  menu,
  onMenu,
  onSelect,
  onQuoteClick,
  onEditedClick,
}: {
  m: ChatMessage;
  selected: boolean;
  highlight: boolean;
  menu: React.ReactNode;
  onMenu: (y: number) => void;
  onSelect: () => void;
  onQuoteClick: (id: string) => void;
  onEditedClick: () => void;
}) {
  const out = m.direction === "OUT";
  const deleted = !!m.deletedAt;
  const style = m.isNote
    ? "bg-amber-100 border border-amber-300"
    : m.isBot
      ? "bg-sky-50 border border-sky-200"
      : out
        ? "bg-brand-100"
        : "bg-white";
  const ring = highlight ? "ring-2 ring-amber-400" : selected ? "ring-1 ring-brand-400" : "";
  const longPress = useLongPress((el) => onMenu(el.getBoundingClientRect().top));
  return (
    <div id={`msg-${m.id}`} className={`flex ${out ? "justify-end" : "justify-start"} ${m.reactions.length ? "mb-4" : ""}`}>
      <div
        onClick={onSelect}
        {...longPress}
        className={`no-callout group relative max-w-[85%] rounded-lg md:max-w-[70%] px-3 py-2 text-sm shadow-sm transition ${style} ${ring} ${deleted ? "border border-dashed border-red-300 opacity-80" : ""}`}
      >
        <button
          onClick={(e) => {
            e.stopPropagation();
            onMenu(e.currentTarget.getBoundingClientRect().top);
          }}
          className="absolute right-1 top-1 hidden rounded-full bg-white/80 px-1.5 text-xs text-slate-500 shadow group-hover:block hover:text-slate-800"
          title="Ações da mensagem"
        >
          ▾
        </button>
        {menu}
        {m.isNote && <div className="mb-1 text-xs font-semibold text-amber-800">Nota interna · {m.author?.name ?? m.importedAuthor}</div>}
        {!m.isNote && out && (
          <div className="mb-1 text-sm font-bold italic text-slate-900">{m.isBot ? "🤖 Robô" : (m.author?.name ?? m.importedAuthor ?? (m.imported ? "Equipe" : "Pelo celular"))}</div>
        )}
        {m.forwarded && <div className="mb-1 text-xs italic text-slate-500">↪ Encaminhada</div>}
        {m.quoted && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onQuoteClick(m.quoted!.id);
            }}
            className="mb-1 block w-full rounded border-l-4 border-brand-500 bg-black/5 px-2 py-1 text-left text-xs hover:bg-black/10"
          >
            <div className="font-medium text-brand-800">
              {m.quoted.direction === "IN" ? "Cliente" : (m.quoted.authorName ?? "Empresa")}
            </div>
            <div className={`line-clamp-2 text-slate-600 ${m.quoted.deleted ? "line-through" : ""}`}>
              {m.quoted.text ?? (m.quoted.type === "TEXT" ? "" : "📎 Arquivo")}
            </div>
          </button>
        )}
        <div className={deleted ? "opacity-60" : ""}>
          <MediaBlock m={m} />
          {m.text && <div className={`whitespace-pre-wrap break-words ${deleted ? "text-slate-500 line-through" : ""}`}>{m.text}</div>}
        </div>
        {m.type === "OTHER" && !m.text && <div className="italic text-slate-500">Mensagem não suportada (veja no celular)</div>}
        {deleted && (
          <div className="mt-1 inline-block rounded bg-red-50 px-1.5 py-0.5 text-xs font-medium text-red-700">
            🚫 Apagada {out ? "pelo celular" : "pelo cliente"} às {formatTime(m.deletedAt!)}
          </div>
        )}
        {m.error && <div className="mt-1 text-xs text-red-600">{m.status === "FAILED" ? "Não enviada: " : ""}{m.error}</div>}
        <div className="mt-1 flex justify-end gap-1 text-[11px] text-slate-500">
          {m.editedAt && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onEditedClick();
              }}
              className="underline decoration-dotted hover:text-slate-800"
              title="Ver versões anteriores"
            >
              Editada
            </button>
          )}
          {m.imported && (
            <span className="rounded bg-slate-200/70 px-1 text-[10px] font-medium text-slate-600" title="Histórico importado do Digisac">
              Digisac
            </span>
          )}
          {formatTime(m.createdAt)}
          {out && !m.isNote && !m.imported && m.status !== "FAILED" && TICKS[m.status] && (
            <span className={TICKS[m.status]!.className}>{TICKS[m.status]!.label}</span>
          )}
          {m.status === "FAILED" && <span className="text-red-600">falhou</span>}
        </div>
        {m.reactions.length > 0 && (
          <div className={`absolute -bottom-3 flex gap-0.5 rounded-full border border-slate-200 bg-white px-1 text-sm shadow-sm ${out ? "right-2" : "left-2"}`}>
            {m.reactions.map((r, i) => (
              <span key={i} title={r.by === "contact" ? "Cliente" : (r.userName ?? "Empresa")}>
                {r.emoji}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Toque longo (meio segundo) no celular abre o menu da mensagem, como no WhatsApp. */
function useLongPress(onLong: (el: HTMLElement) => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const fired = useRef(false);
  const touching = useRef(false);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  return {
    // Clique direito no computador; no Android o toque longo também gera este evento.
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      cancel();
      if (touching.current && fired.current) return;
      fired.current = true;
      onLong(e.currentTarget);
    },
    onTouchStart: (e: React.TouchEvent<HTMLElement>) => {
      fired.current = false;
      touching.current = true;
      const el = e.currentTarget;
      cancel();
      timer.current = setTimeout(() => {
        fired.current = true;
        navigator.vibrate?.(15);
        onLong(el);
      }, 500);
    },
    onTouchMove: cancel,
    onTouchEnd: (e: React.TouchEvent<HTMLElement>) => {
      cancel();
      touching.current = false;
      // Depois do toque longo, não deixa o toque virar clique (ex.: abrir imagem).
      if (fired.current) e.preventDefault();
    },
    onTouchCancel: () => {
      cancel();
      touching.current = false;
    },
  };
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
  contactDisplayName,
  replyTo,
  onClearReply,
  onSent,
}: {
  conversationId: string;
  contactName: string | null;
  contactDisplayName: string;
  replyTo: ChatMessage | null;
  onClearReply: () => void;
  onSent: () => Promise<void>;
}) {
  const { user } = useAuth();
  const isMobile = useIsMobile();
  const coarsePointer = useMediaQuery("(pointer: coarse)");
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

  useEffect(() => {
    if (replyTo) textarea.current?.focus();
  }, [replyTo]);

  // Ao abrir a conversa, a caixa de texto já fica pronta para digitar (no celular não, para não abrir o teclado).
  useEffect(() => {
    if (!coarsePointer) textarea.current?.focus();
  }, [conversationId, coarsePointer]);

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
  /** Coloca o emoji onde está o cursor (ou no lugar do texto selecionado). */
  function insertEmoji(emoji: string) {
    const el = textarea.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    setText(text.slice(0, start) + emoji + text.slice(end));
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const at = start + emoji.length;
      el.setSelectionRange(at, at);
    });
  }
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [recording, setRecording] = useState(false);

  async function sendVoice(audio: Blob) {
    if (audio.size > 16 * 1024 * 1024) throw new Error("Áudio maior que 16 MB");
    const ext = audio.type.includes("mp4") ? "m4a" : audio.type.includes("ogg") ? "ogg" : "webm";
    const form = new FormData();
    if (replyTo) form.append("quotedMessageId", replyTo.id);
    form.append("file", audio, `gravacao.${ext}`);
    await apiUpload(`/conversations/${conversationId}/voice`, form);
    await onSent();
  }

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
        if (replyTo) form.append("quotedMessageId", replyTo.id);
        form.append("file", file);
        await apiUpload(`/conversations/${conversationId}/files`, form);
      } else {
        await api(`/conversations/${conversationId}/messages`, {
          method: "POST",
          body: { text, ...(replyTo ? { quotedMessageId: replyTo.id } : {}) },
        });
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
    // No celular o Enter quebra a linha (como no WhatsApp); envia pelo botão.
    if (e.key === "Enter" && !e.shiftKey && !coarsePointer) {
      e.preventDefault();
      void submit();
    }
  }

  const note = mode === "note";
  return (
    <div className={`border-t border-slate-200 p-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] md:p-3 ${note ? "bg-amber-50" : "bg-white"}`}>
      <div className="mb-2 flex gap-1 text-xs">
        <button
          onClick={() => setMode("message")}
          className={`rounded-full px-3 py-1 ${!note ? "bg-brand-700 text-white" : "bg-slate-100 text-slate-700"}`}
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
        {note && <span className="hidden self-center pl-2 text-amber-700 sm:inline">Só a equipe vê. Não é enviada ao cliente.</span>}
      </div>
      {error && <div className="mb-2 text-sm text-red-600">{error}</div>}
      {replyTo && !note && (
        <div className="mb-2 flex items-start gap-2 rounded-md border-l-4 border-brand-500 bg-slate-100 px-3 py-2 text-xs">
          <div className="min-w-0 flex-1">
            <div className="font-medium text-brand-800">
              Respondendo a {replyTo.direction === "IN" ? contactDisplayName : replyTo.isBot ? "Robô" : (replyTo.author?.name ?? "Empresa")}
            </div>
            <div className="truncate text-slate-600">{replyTo.text ?? "📎 Arquivo"}</div>
          </div>
          <button onClick={onClearReply} className="text-slate-400 hover:text-slate-700" title="Cancelar resposta">
            ✕
          </button>
        </div>
      )}
      {pickerOpen && (
        <div className="mb-2 max-h-72 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg">
          {matches.length === 0 ? (
            <div className="px-3 py-2 text-sm text-slate-500">
              {replies.length === 0 ? (
                <>
                  Nenhuma resposta rápida cadastrada.{" "}
                  <a href="/respostas-rapidas" className="text-brand-700 underline">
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
                className={`block w-full px-3 py-2 text-left ${i === Math.min(pickIndex, matches.length - 1) ? "bg-brand-50" : ""}`}
              >
                <span className="font-mono text-sm font-semibold text-brand-700">/{r.shortcut}</span>
                <span className="ml-2 line-clamp-1 text-sm text-slate-600">
                  {fillQuickReply(r.text, { contactName, agentName: user?.name })}
                </span>
              </button>
            ))
          )}
          <div className="hidden border-t border-slate-100 px-3 py-1 text-xs text-slate-400 md:block">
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
          <span className="hidden text-xs text-slate-400 sm:inline">O texto abaixo vai como legenda.</span>
        </div>
      )}
      {recording ? (
        <VoiceRecorder onSend={sendVoice} onClose={() => setRecording(false)} />
      ) : (
        <div className="flex items-end gap-2">
          <EmojiButton onPick={insertEmoji} />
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
            rows={isMobile ? 1 : 2}
            placeholder={
              note
                ? isMobile
                  ? "Nota só para a equipe…"
                  : "Escreva uma nota para a equipe…"
                : isMobile
                  ? "Mensagem (/ para respostas)"
                  : "Escreva uma mensagem… (/ para respostas rápidas · Enter envia · Shift+Enter quebra linha)"
            }
            className="max-h-32 min-w-0 flex-1 resize-none rounded-md border border-slate-300 px-3 py-2 text-sm [field-sizing:content] focus:border-brand-500 focus:outline-none md:[field-sizing:fixed]"
          />
          {!note && !busy && !text.trim() && !file && canRecordAudio() ? (
            <MicButton
              onClick={() => {
                setError(null);
                setRecording(true);
              }}
            />
          ) : (
            <button
              onClick={() => void submit()}
              disabled={busy || (!text.trim() && !file)}
              className={`rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${note ? "bg-amber-500 hover:bg-amber-600" : "bg-brand-600 hover:bg-brand-700"}`}
            >
              {busy ? "Enviando…" : note ? "Salvar nota" : "Enviar"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
