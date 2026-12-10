import { useState } from "react";

export interface BarSeries {
  key: string;
  label: string;
  color: string;
}

/** Barras agrupadas por dia, com legenda, dica ao passar o mouse e tabela opcional. */
export function BarChart({
  title,
  rows,
  series,
}: {
  title: string;
  rows: ({ date: string } & Record<string, number | string>)[];
  series: BarSeries[];
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640;
  const H = 200;
  const pad = { top: 12, right: 8, bottom: 24, left: 36 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const max = Math.max(1, ...rows.flatMap((r) => series.map((s) => Number(r[s.key]) || 0)));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const slot = plotW / Math.max(1, rows.length);
  const gap = 2;
  const barW = Math.max(2, Math.min(18, (slot * 0.7 - gap * (series.length - 1)) / series.length));
  const groupW = barW * series.length + gap * (series.length - 1);
  const y = (v: number) => pad.top + plotH - (v / top) * plotH;
  const labelEvery = Math.ceil(rows.length / 10);
  const day = (iso: string) => iso.slice(8, 10) + "/" + iso.slice(5, 7);
  const hovered = hover != null ? rows[hover] : null;

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
        <div className="flex gap-3 text-xs text-slate-600">
          {series.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={title} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.left} x2={W - pad.right} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeWidth={1} />
              <text x={pad.left - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill="#64748b">
                {t}
              </text>
            </g>
          ))}
          {rows.map((r, i) => {
            const x0 = pad.left + i * slot + (slot - groupW) / 2;
            return (
              <g key={r.date}>
                {hover === i && <rect x={pad.left + i * slot} y={pad.top} width={slot} height={plotH} fill="#f1f5f9" />}
                {series.map((s, j) => {
                  const v = Number(r[s.key]) || 0;
                  if (v === 0) return null;
                  const h = Math.max(1, (v / top) * plotH);
                  const x = x0 + j * (barW + gap);
                  const by = pad.top + plotH - h;
                  const rad = Math.min(4, barW / 2, h);
                  // Cantos arredondados só em cima; a base fica reta, presa no eixo.
                  return (
                    <path
                      key={s.key}
                      d={`M${x},${by + h} V${by + rad} Q${x},${by} ${x + rad},${by} H${x + barW - rad} Q${x + barW},${by} ${x + barW},${by + rad} V${by + h} Z`}
                      fill={s.color}
                    />
                  );
                })}
                {i % labelEvery === 0 && (
                  <text x={pad.left + i * slot + slot / 2} y={H - 8} textAnchor="middle" fontSize={10} fill="#64748b">
                    {day(r.date)}
                  </text>
                )}
                <rect
                  x={pad.left + i * slot}
                  y={pad.top}
                  width={slot}
                  height={plotH}
                  fill="transparent"
                  onMouseEnter={() => setHover(i)}
                />
              </g>
            );
          })}
          <line x1={pad.left} x2={W - pad.right} y1={pad.top + plotH} y2={pad.top + plotH} stroke="#94a3b8" strokeWidth={1} />
        </svg>
        {hovered && hover != null && (
          <div
            className="pointer-events-none absolute top-1 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs shadow-md"
            style={{
              left: `${((pad.left + hover * slot + slot / 2) / W) * 100}%`,
              transform: hover > rows.length / 2 ? "translateX(calc(-100% - 8px))" : "translateX(8px)",
            }}
          >
            <div className="mb-1 font-medium text-slate-800">{day(hovered.date)}</div>
            {series.map((s) => (
              <div key={s.key} className="flex items-center gap-1.5 text-slate-700">
                <span className="inline-block h-2 w-2 rounded-sm" style={{ background: s.color }} />
                {s.label}: <span className="font-semibold">{hovered[s.key]}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <details className="mt-2 text-xs text-slate-600">
        <summary className="cursor-pointer select-none">Ver em tabela</summary>
        <table className="mt-2 w-full text-left">
          <thead>
            <tr className="text-slate-500">
              <th className="py-1 font-medium">Dia</th>
              {series.map((s) => (
                <th key={s.key} className="py-1 text-right font-medium">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.date} className="border-t border-slate-100">
                <td className="py-1">{day(r.date)}</td>
                {series.map((s) => (
                  <td key={s.key} className="py-1 text-right tabular-nums">
                    {r[s.key]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function niceStep(max: number) {
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  for (const m of [1, 2, 5, 10]) if (raw <= m * mag) return Math.max(1, m * mag);
  return Math.max(1, 10 * mag);
}
