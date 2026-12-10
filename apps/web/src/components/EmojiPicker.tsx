import { useEffect, useRef, useState } from "react";

/** Emojis por grupo. Lista fixa e curta, sem biblioteca externa. */
const GROUPS: { label: string; icon: string; emojis: string[] }[] = [
  {
    label: "Carinhas",
    icon: "😀",
    emojis: [
      "😀", "😃", "😄", "😁", "😆", "😅", "😂", "🤣", "😊", "😇", "🙂", "🙃", "😉", "😌", "😍", "🥰",
      "😘", "😗", "😙", "😚", "😋", "😛", "😜", "🤪", "😝", "🤗", "🤭", "🤫", "🤔", "🤐", "🤨", "😐",
      "😑", "😶", "😏", "😒", "🙄", "😬", "😮‍💨", "🤥", "😔", "😪", "🤤", "😴", "😷", "🤒", "🤕", "🤢",
      "🥵", "🥶", "🥴", "😵", "🤯", "🤠", "🥳", "😎", "🤓", "🧐", "😕", "😟", "🙁", "😮", "😯", "😲",
      "😳", "🥺", "😦", "😧", "😨", "😰", "😥", "😢", "😭", "😱", "😖", "😣", "😞", "😓", "😩", "😫",
      "🥱", "😤", "😡", "😠", "🤬",
    ],
  },
  {
    label: "Gestos",
    icon: "👍",
    emojis: [
      "👍", "👎", "👌", "🤌", "✌️", "🤞", "🤟", "🤘", "🤙", "👈", "👉", "👆", "👇", "☝️", "✋", "🤚",
      "🖐️", "🖖", "👋", "👏", "🙌", "👐", "🤲", "🤝", "🙏", "✍️", "💪", "🫶", "👀", "🧠", "🙋", "🙋‍♂️",
      "🙋‍♀️", "🤷", "🤷‍♂️", "🤷‍♀️", "🙆", "🙅", "💁", "🤦",
    ],
  },
  {
    label: "Corações e símbolos",
    icon: "❤️",
    emojis: [
      "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🤎", "💔", "❣️", "💕", "💖", "💗", "💯", "✅",
      "☑️", "✔️", "❌", "❎", "⚠️", "❗", "❓", "‼️", "⭐", "🌟", "✨", "⚡", "🔥", "💥", "🎉", "🎊",
      "🎁", "🏆", "🥇", "📌", "📍", "🔔", "🆗", "🆕", "🔝", "➡️", "⬅️", "⬆️", "⬇️", "🔄", "⏳", "⌛",
    ],
  },
  {
    label: "Objetos",
    icon: "📄",
    emojis: [
      "📄", "📃", "📑", "📋", "📝", "✏️", "🖊️", "📎", "🖇️", "📁", "📂", "🗂️", "📅", "📆", "🗓️", "⏰",
      "🕐", "📞", "☎️", "📱", "💻", "🖥️", "🖨️", "📧", "✉️", "📩", "📬", "💰", "💵", "💳", "🧾", "🏦",
      "🔑", "🔒", "🔓", "🛡️", "🩺", "💊", "🏥", "🚑", "🧳", "📷", "🔍", "💡", "📊", "📈", "📉", "🎯",
    ],
  },
  {
    label: "Lugares e transporte",
    icon: "🚗",
    emojis: [
      "🚗", "🚙", "🛻", "🚕", "🚌", "🚚", "🚛", "🏍️", "🛵", "🚲", "🛴", "✈️", "🚁", "🚢", "⛽", "🚧",
      "🚦", "🛞", "🏠", "🏡", "🏢", "🏬", "🏭", "🏗️", "⛪", "🌎", "🗺️", "🏖️", "⛰️", "🌧️", "⛈️", "🌊",
      "☀️", "🌤️", "🌙", "🌈", "☔", "❄️", "🌳", "🌻", "🐶", "🐱",
    ],
  },
  {
    label: "Comida e festa",
    icon: "☕",
    emojis: [
      "☕", "🍵", "🥤", "🍺", "🍷", "🥂", "🍾", "🍕", "🍔", "🍟", "🌭", "🥪", "🍰", "🎂", "🧁", "🍫",
      "🍪", "🍎", "🍓", "🍉", "🍇", "🎈", "🎄", "🎅", "🎆", "🎇", "🪅", "🎶", "⚽", "🏀",
    ],
  },
];

const RECENT_KEY = "wq.recentEmojis";
const RECENT_MAX = 16;

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Botão 😊 que abre a caixinha de emojis acima do campo de envio. */
export function EmojiButton({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState(0);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function choose(emoji: string) {
    onPick(emoji);
    const next = [emoji, ...recent.filter((x) => x !== emoji)].slice(0, RECENT_MAX);
    setRecent(next);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      // Sem localStorage (modo privado): segue sem guardar os recentes.
    }
  }

  const tabs = [...(recent.length ? [{ label: "Usados por último", icon: "🕘", emojis: recent }] : []), ...GROUPS];
  const current = tabs[Math.min(group, tabs.length - 1)]!;

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        // Não tira o foco do campo de texto, para o emoji entrar onde está o cursor.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((v) => !v)}
        className={`rounded-md border px-3 py-2 text-sm ${open ? "border-brand-600 bg-brand-50" : "border-slate-300 bg-white hover:bg-slate-50"}`}
        title="Emojis"
        aria-label="Emojis"
        aria-expanded={open}
      >
        😊
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Escolher emoji"
          className="absolute bottom-full left-0 z-30 mb-2 w-80 max-w-[calc(100vw-1.5rem)] rounded-lg border border-slate-200 bg-white shadow-xl"
        >
          <div className="flex border-b border-slate-100 px-1 pt-1">
            {tabs.map((t, i) => (
              <button
                key={t.label}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setGroup(i)}
                title={t.label}
                aria-label={t.label}
                className={`flex-1 rounded-t-md py-1.5 text-lg ${t === current ? "bg-brand-50" : "hover:bg-slate-50"}`}
              >
                {t.icon}
              </button>
            ))}
          </div>
          <div className="px-2 pt-1.5 text-xs font-medium text-slate-500">{current.label}</div>
          <div className="grid max-h-56 grid-cols-8 gap-0.5 overflow-y-auto p-2">
            {current.emojis.map((e) => (
              <button
                key={e}
                type="button"
                onMouseDown={(ev) => ev.preventDefault()}
                onClick={() => choose(e)}
                className="rounded p-1 text-xl leading-none hover:bg-slate-100"
                title={e}
              >
                {e}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
