import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { Plus, Search, UserPlus, X } from "lucide-react";
import {
  CONTACT_SEARCH_STATUS_LABELS,
  foldText,
  formatPhone,
  isSearchable,
  type ContactSearchResponse,
  type ContactSearchResult,
} from "@wq/shared";
import { api } from "../lib/api";
import { formatListTime } from "../lib/format";
import { Avatar } from "./Avatar";
import { TagChip } from "./ContactPanel";
import { formatBrPhone, useNewConversation } from "./NewConversation";

const STATUS_STYLE = {
  open: "bg-emerald-100 text-emerald-800",
  queue: "bg-amber-100 text-amber-800",
  closed: "bg-slate-100 text-slate-600",
} as const;

type Option =
  | { kind: "contact"; contact: ContactSearchResult }
  | { kind: "start"; phone: string }
  | { kind: "new"; name: string }
  | { kind: "all"; total: number };

/**
 * Campo de busca no topo de todas as telas (RQ-BUS-06 a 13 e 16 a 18).
 * Ctrl+K ou "/" para focar; os contatos aparecem enquanto a pessoa digita.
 */
export function GlobalSearch({ onDone, autoFocus }: { onDone?: () => void; autoFocus?: boolean }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { openNewConversation, startWithPhone } = useNewConversation();
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<(ContactSearchResponse & { q: string }) | null>(null);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);

  // Atalhos Ctrl+K e "/" (fora de campos de texto).
  useEffect(() => {
    function onKey(e: globalThis.KeyboardEvent) {
      const typing = (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]");
      if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        if (!input.current || input.current.offsetParent === null) return; // campo escondido (celular)
        e.preventDefault();
        input.current.focus();
        input.current.select();
        setOpen(true);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Fecha ao clicar fora e ao trocar de tela.
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  useEffect(() => setOpen(false), [pathname]);

  // Busca enquanto digita, com espera de 250 ms entre teclas.
  useEffect(() => {
    const term = q.trim();
    if (!isSearchable(term)) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    let cancelled = false;
    const t = setTimeout(() => {
      api<ContactSearchResponse>(`/contacts/search?q=${encodeURIComponent(term)}`)
        .then((r) => {
          if (cancelled) return;
          setData({ ...r, q: term });
          setActive(0);
        })
        .catch(() => undefined)
        .finally(() => !cancelled && setLoading(false));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [q]);

  const term = q.trim();
  const isNumber = /^[\d\s()+\-.]+$/.test(term);
  const options: Option[] = [];
  if (data && data.q === term) {
    if (data.newPhone) options.push({ kind: "start", phone: data.newPhone });
    for (const c of data.results) options.push({ kind: "contact", contact: c });
    if (data.results.length === 0 && !data.newPhone && !isNumber) options.push({ kind: "new", name: term });
    if (data.total > data.results.length) options.push({ kind: "all", total: data.total });
  }

  function finish() {
    setOpen(false);
    setQ("");
    setData(null);
    input.current?.blur();
    onDone?.();
  }

  function choose(o: Option, newTab = false) {
    if (o.kind === "contact") {
      const to = o.contact.conversationId ? `/conversas/${o.contact.conversationId}` : `/abrir/${o.contact.id}`;
      if (newTab) window.open(to, "_blank");
      else navigate(to);
    } else if (o.kind === "start") {
      void startWithPhone(o.phone);
    } else if (o.kind === "new") {
      openNewConversation({ name: o.name });
    } else {
      navigate(`/contatos?q=${encodeURIComponent(term)}`);
    }
    finish();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      if (q) setQ("");
      else finish();
      setOpen(false);
      return;
    }
    if (!options.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (i + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i - 1 + options.length) % options.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const o = options[Math.min(active, options.length - 1)];
      if (o) choose(o, e.ctrlKey || e.metaKey);
    }
  }

  const showList = open && isSearchable(term);

  return (
    <div ref={box} className="relative w-full">
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
        <input
          ref={input}
          autoFocus={autoFocus}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Buscar contato: nome, número, e-mail, tag…"
          aria-label="Buscar contato"
          role="combobox"
          aria-expanded={showList}
          aria-controls="global-search-list"
          className="w-full rounded-lg border border-transparent bg-white/95 py-1.5 pl-9 pr-16 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-300/50"
        />
        {q ? (
          <button
            type="button"
            onClick={() => (setQ(""), input.current?.focus())}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
            aria-label="Limpar busca"
          >
            <X size={16} />
          </button>
        ) : (
          <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border border-slate-200 bg-slate-50 px-1.5 text-[10px] text-slate-400 md:block">
            Ctrl K
          </kbd>
        )}
      </div>

      {showList && (
        <div
          id="global-search-list"
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-[min(70vh,560px)] overflow-y-auto rounded-lg border border-slate-200 bg-white text-slate-800 shadow-xl md:min-w-[26rem]"
        >
          {loading && !data && <div className="px-4 py-3 text-sm text-slate-500">Buscando…</div>}
          {data && data.q === term && data.results.length === 0 && !data.newPhone && (
            <div className="px-4 py-3 text-sm text-slate-500">Nenhum contato encontrado.</div>
          )}
          {options.map((o, i) => (
            <OptionRow key={o.kind === "contact" ? o.contact.id : o.kind} active={i === active} onHover={() => setActive(i)} onChoose={(newTab) => choose(o, newTab)}>
              {o.kind === "contact" ? (
                <ContactRow c={o.contact} q={term} />
              ) : o.kind === "start" ? (
                <span className="flex items-center gap-3 font-medium text-brand-700">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-100">
                    <Plus size={18} aria-hidden />
                  </span>
                  Iniciar conversa com {formatBrPhone(o.phone) ?? formatPhone(o.phone)}
                </span>
              ) : o.kind === "new" ? (
                <span className="flex items-center gap-3 font-medium text-brand-700">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-100">
                    <UserPlus size={18} aria-hidden />
                  </span>
                  Novo contato “{o.name}”
                </span>
              ) : (
                <span className="block text-center text-sm font-medium text-brand-700">Ver todos ({o.total})</span>
              )}
            </OptionRow>
          ))}
        </div>
      )}
    </div>
  );
}

function OptionRow({
  active,
  onHover,
  onChoose,
  children,
}: {
  active: boolean;
  onHover: () => void;
  onChoose: (newTab: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <div
      ref={ref}
      role="option"
      aria-selected={active}
      onMouseMove={onHover}
      onMouseDown={(e) => {
        // Botão do meio abre em nova aba; o esquerdo abre aqui (Ctrl/Cmd também em nova aba).
        if (e.button === 1 || e.button === 0) {
          e.preventDefault();
          onChoose(e.button === 1 || e.ctrlKey || e.metaKey);
        }
      }}
      className={`cursor-pointer border-b border-slate-100 px-3 py-2 last:border-b-0 ${active ? "bg-brand-50" : ""}`}
    >
      {children}
    </div>
  );
}

function ContactRow({ c, q }: { c: ContactSearchResult; q: string }) {
  const phone = c.phone ? (formatBrPhone(c.phone) ?? formatPhone(c.phone)) : null;
  const showPush = c.pushName && c.name && foldText(c.pushName) !== foldText(c.name);
  return (
    <div className="flex gap-3">
      <Avatar name={c.displayName} url={c.avatarUrl} size={40} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-sm">
            <Highlight text={c.displayName} q={q} />
            {showPush && (
              <span className="text-slate-500">
                {" "}
                (<Highlight text={c.pushName!} q={q} />)
              </span>
            )}
          </span>
          {c.lastMessageAt && <span className="shrink-0 text-xs text-slate-400">{formatListTime(c.lastMessageAt)}</span>}
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
          <span className="truncate">{phone && <HighlightDigits text={phone} q={q} />}</span>
          {c.status && (
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[c.status]}`}>
              {CONTACT_SEARCH_STATUS_LABELS[c.status]}
              {c.status === "open" && c.assignedTo ? ` · ${c.assignedTo.name}` : ""}
            </span>
          )}
        </div>
        {c.lastMessagePreview && <div className="truncate text-xs text-slate-400">{c.lastMessagePreview}</div>}
        {c.tags.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {c.tags.slice(0, 4).map((t) => (
              <TagChip key={t.id} tag={t} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Põe em negrito as palavras digitadas, ignorando acentos e maiúsculas. */
function Highlight({ text, q }: { text: string; q: string }) {
  const tokens = foldText(q).split(/\s+/).filter((t) => t.length > 0);
  // Texto "dobrado" com o mesmo tamanho do original (letra a letra), para achar as posições.
  const folded = [...text].map((ch) => foldText(ch).slice(0, 1) || ch).join("");
  const marks = new Array<boolean>(folded.length).fill(false);
  for (const t of tokens) {
    let from = 0;
    for (let i = folded.indexOf(t, from); i >= 0; i = folded.indexOf(t, from)) {
      for (let k = i; k < i + t.length; k++) marks[k] = true;
      from = i + t.length;
    }
  }
  return <>{segments([...text], marks)}</>;
}

/** Destaca no número formatado os dígitos digitados (ignorando a formatação). */
function HighlightDigits({ text, q }: { text: string; q: string }) {
  const typed = q.replace(/\D/g, "");
  const chars = [...text];
  const marks = new Array<boolean>(chars.length).fill(false);
  if (typed.length >= 3) {
    const positions: number[] = [];
    chars.forEach((ch, i) => /\d/.test(ch) && positions.push(i));
    const digits = positions.map((i) => chars[i]).join("");
    // Número completo digitado com DDI: compara só o final.
    const needle = digits.includes(typed) ? typed : typed.slice(-Math.min(typed.length, digits.length));
    const at = digits.indexOf(needle);
    if (at >= 0) for (let k = at; k < at + needle.length; k++) marks[positions[k]!] = true;
  }
  return <>{segments(chars, marks)}</>;
}

function segments(chars: string[], marks: boolean[]) {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < chars.length) {
    const on = marks[i];
    let j = i;
    while (j < chars.length && marks[j] === on) j++;
    const s = chars.slice(i, j).join("");
    out.push(on ? <strong key={i} className="font-semibold text-slate-900">{s}</strong> : <span key={i}>{s}</span>);
    i = j;
  }
  return out;
}
