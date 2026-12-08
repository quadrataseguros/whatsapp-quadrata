import { useState } from "react";

const COLORS = ["bg-emerald-600", "bg-sky-600", "bg-violet-600", "bg-amber-600", "bg-rose-600", "bg-teal-600", "bg-indigo-600"];

function initials(name: string) {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (/^\d/.test(words[0]!)) return "#";
  return ((words[0]![0] ?? "") + (words.length > 1 ? (words[words.length - 1]![0] ?? "") : "")).toUpperCase();
}

/** Foto do contato em círculo; sem foto, mostra as iniciais. */
export function Avatar({ name, url, size = 40 }: { name: string; url: string | null; size?: number }) {
  const [failed, setFailed] = useState(false);
  const color = COLORS[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  const style = { width: size, height: size, fontSize: Math.round(size * 0.38) };
  if (url && !failed) {
    return (
      <img
        src={url}
        alt=""
        style={style}
        onError={() => setFailed(true)}
        className="shrink-0 rounded-full bg-slate-200 object-cover"
      />
    );
  }
  return (
    <span style={style} className={`flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${color}`}>
      {initials(name)}
    </span>
  );
}
