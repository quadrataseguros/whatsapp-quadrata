import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import {
  INSURERS,
  MAX_PROPOSAL_PDF_BYTES,
  PRODUCT_IDS,
  PRODUCT_LABELS,
  SALE_TYPES,
  SALE_TYPE_LABELS,
  formatMoney,
  isCreditProduct,
  parseMoney,
  parsePercent,
  type Insurer,
  type ProductId,
  type ProposalItem,
  type ProposalStatusInfo,
  type SaleType,
} from "@wq/shared";
import { FileText, UploadCloud } from "lucide-react";
import { api, apiUpload } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { Modal } from "../pages/PipelinePage";

const box = "w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none";
/** A leitura costuma levar segundos; depois disso o aviso muda. */
const SLOW_AFTER_MS = 15 * 60_000;

type List = ProposalStatusInfo & { items: ProposalItem[] };

/**
 * Caixa de PDF: arrastar a proposta manda o PDF para a Caixa Mágica (lê, cadastra o cliente e manda as
 * boas-vindas). Quando a leitura volta, a vendedora confere e lança a venda, que segue para a Arena.
 */
export function ProposalBox({ onLaunched }: { onLaunched: () => void }) {
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [launching, setLaunching] = useState<ProposalItem | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setList(await api<List>("/proposals"));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const waiting = list?.items.some((i) => i.status === "QUEUED" || i.status === "SENT") ?? false;
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), waiting ? 4000 : 15000);
    return () => clearInterval(t);
  }, [load, waiting]);

  async function send(files: File[]) {
    setError(null);
    setNotice(null);
    const pdfs = files.filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
    if (pdfs.length === 0) return setError("Solte um arquivo PDF.");
    setBusy(true);
    const problems: string[] = [];
    for (const f of pdfs) {
      if (f.size > MAX_PROPOSAL_PDF_BYTES) {
        problems.push(`"${f.name}" passa de 16 MB.`);
        continue;
      }
      try {
        const form = new FormData();
        form.append("file", f, f.name);
        await apiUpload("/proposals", form);
      } catch (err) {
        problems.push(`"${f.name}": ${(err as Error).message}`);
      }
    }
    if (problems.length) setError(problems.join(" "));
    if (problems.length < pdfs.length) setNotice("PDF enviado. Quando a leitura terminar, confira e lance a venda.");
    setBusy(false);
    await load();
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    void send([...e.dataTransfer.files]);
  }

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section className="rounded-lg bg-white p-4 shadow-sm">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        onClick={() => input.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        className={`flex cursor-pointer flex-col items-center gap-1 rounded-lg border-2 border-dashed px-4 py-6 text-center transition ${
          over ? "border-brand-500 bg-brand-50" : "border-slate-300 bg-slate-50 hover:bg-slate-100"
        }`}
      >
        <UploadCloud size={28} className="text-brand-600" aria-hidden />
        <div className="font-medium text-slate-800">{busy ? "Enviando…" : "Arraste aqui o PDF da proposta"}</div>
        <div className="text-xs text-slate-500">
          ou toque para escolher. A Caixa Mágica lê, cadastra o cliente e manda as boas-vindas; depois você confere e lança a venda.
        </div>
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          onChange={(e) => {
            void send([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>

      {list && !list.configured && (
        <div className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-800">
          A caixa de PDF ainda não está ligada: falta definir CAIXA_MAGICA_URL e CAIXA_MAGICA_TOKEN no servidor (Render).
        </div>
      )}
      {error && <div className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && !error && <div className="mt-3 rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

      {list && list.items.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-100 rounded-md border border-slate-200 text-sm">
          {list.items.map((i) => (
            <Row
              key={i.id}
              item={i}
              onLaunch={() => setLaunching(i)}
              onRetry={() => void act(() => api(`/proposals/${i.id}/retry`, { method: "POST" }))}
              onDiscard={() => {
                if (window.confirm(`Descartar "${i.fileName}"? O PDF e os dados lidos são apagados.`)) {
                  void act(() => api(`/proposals/${i.id}`, { method: "DELETE" }));
                }
              }}
            />
          ))}
        </ul>
      )}

      {launching && (
        <LaunchModal
          item={launching}
          onClose={() => setLaunching(null)}
          onLaunched={async () => {
            setLaunching(null);
            setNotice("Venda lançada: o cartão está em Proposta enviada e a venda segue para a Arena.");
            await load();
            onLaunched();
          }}
        />
      )}
    </section>
  );
}

function statusText(i: ProposalItem): { text: string; tone: "info" | "ok" | "warn" | "bad" } {
  const slow = Date.now() - new Date(i.createdAt).getTime() > SLOW_AFTER_MS;
  switch (i.status) {
    case "QUEUED":
      return { text: i.error ? `Aguardando para enviar à Caixa Mágica (${i.error})` : "Enviando para a Caixa Mágica…", tone: i.error ? "warn" : "info" };
    case "SENT":
      return { text: slow ? "A leitura está demorando. Você pode lançar a venda à mão." : "Lendo a proposta…", tone: slow ? "warn" : "info" };
    case "READ":
      if (i.outcome === "revisar") {
        return { text: `Lida. A Caixa Mágica deixou em revisão${i.reasons.length ? `: ${i.reasons.join(" ")}` : ""}`, tone: "warn" };
      }
      return {
        text: `Lida. Cliente cadastrado${i.whatsapp ? `; boas-vindas: ${i.whatsapp}` : ""}. Confira e lance a venda.`,
        tone: "ok",
      };
    case "DUPLICATE":
      return { text: "A Caixa Mágica já tinha recebido este PDF. Lance a venda à mão.", tone: "warn" };
    case "FAILED":
      return { text: i.error ?? "Não foi possível processar este PDF.", tone: "bad" };
    default:
      return { text: "", tone: "info" };
  }
}

function Row({ item, onLaunch, onRetry, onDiscard }: { item: ProposalItem; onLaunch: () => void; onRetry: () => void; onDiscard: () => void }) {
  const { text, tone } = statusText(item);
  const color = { info: "text-slate-500", ok: "text-emerald-700", warn: "text-amber-700", bad: "text-red-700" }[tone];
  const canLaunch = item.status !== "QUEUED";
  // Erro de envio que ainda guarda o PDF: dá para tentar de novo.
  const canRetry = item.status === "FAILED" && !item.readAt;
  return (
    <li className="flex flex-wrap items-center gap-3 px-3 py-2">
      <FileText size={18} className="shrink-0 text-slate-400" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">
          {item.prefill.clientName ?? item.fileName}
          {item.prefill.clientName && <span className="ml-2 font-normal text-slate-400">{item.fileName}</span>}
        </div>
        <div className={`text-xs ${color}`}>
          {text} <span className="text-slate-400">· {item.uploadedBy?.name ?? "—"} · {formatDateTime(item.createdAt)}</span>
        </div>
      </div>
      <div className="flex shrink-0 gap-3">
        {canRetry && (
          <button onClick={onRetry} className="text-brand-700 hover:underline">
            Tentar de novo
          </button>
        )}
        {canLaunch && (
          <button onClick={onLaunch} className="rounded-md bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700">
            {item.status === "READ" ? "Conferir e lançar" : "Lançar à mão"}
          </button>
        )}
        <button onClick={onDiscard} className="text-slate-500 hover:text-red-700 hover:underline">
          Descartar
        </button>
      </div>
    </li>
  );
}

const centsText = (c: number | null) => (c != null ? (c / 100).toFixed(2).replace(".", ",") : "");

function LaunchModal({ item, onClose, onLaunched }: { item: ProposalItem; onClose: () => void; onLaunched: () => Promise<void> }) {
  const p = item.prefill;
  const [form, setForm] = useState({
    product: (p.product ?? "") as ProductId | "",
    insurer: (p.insurer ?? "") as Insurer | "",
    saleType: "" as SaleType | "",
    premium: centsText(p.netPremiumCents),
    credit: centsText(p.creditCents),
    commission: "",
    clientName: p.clientName ?? "",
    phone: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const credit = isCreditProduct(form.product);
  const needsPhone = !p.phone;
  const premiumCents = form.premium.trim() ? parseMoney(form.premium) : null;
  const pct = form.commission.trim() ? parsePercent(form.commission) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/proposals/${item.id}/launch`, {
        method: "POST",
        body: {
          product: form.product || null,
          insurer: credit ? "PORTO" : form.insurer || null,
          saleType: form.saleType || null,
          netPremiumCents: !credit ? premiumCents || null : null,
          creditCents: credit && form.credit.trim() ? parseMoney(form.credit) || null : null,
          commissionPct: !credit ? pct || null : null,
          clientName: form.clientName.trim() || null,
          phone: needsPhone && form.phone.trim() ? form.phone : null,
        },
      });
      await onLaunched();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Conferir e lançar a venda" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3 text-sm">
        <div className="rounded-md bg-slate-50 p-3 text-xs text-slate-600">
          PDF: <b>{item.fileName}</b>
          {item.uploadedBy && <> · a venda sai no nome de <b>{item.uploadedBy.name}</b></>}
          {item.reasons.length > 0 && <div className="mt-1 text-amber-700">Atenção: {item.reasons.join(" ")}</div>}
          {item.status === "FAILED" && item.error && <div className="mt-1 text-red-700">{item.error}</div>}
        </div>

        <div className="flex gap-3">
          <label className="block flex-1">
            <span className="mb-1 block font-medium text-slate-700">Cliente</span>
            <input className={box} value={form.clientName} onChange={(e) => set("clientName", e.target.value)} placeholder="Nome do cliente" />
          </label>
          {needsPhone && (
            <label className="block flex-1">
              <span className="mb-1 block font-medium text-slate-700">Telefone</span>
              <input className={box} inputMode="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} placeholder="(11) 90000-0000" />
            </label>
          )}
        </div>
        {needsPhone && <p className="-mt-2 text-xs text-slate-500">O PDF não trouxe um telefone válido: informe para achar ou criar o contato.</p>}

        <div className="flex gap-3">
          <select className={box} aria-label="Produto" value={form.product} onChange={(e) => set("product", e.target.value as ProductId | "")}>
            <option value="">Produto</option>
            {PRODUCT_IDS.map((id) => (
              <option key={id} value={id}>
                {PRODUCT_LABELS[id]}
              </option>
            ))}
          </select>
          <select
            className={box}
            aria-label="Seguradora"
            value={credit ? "PORTO" : form.insurer}
            disabled={credit}
            onChange={(e) => set("insurer", e.target.value as Insurer | "")}
          >
            <option value="">Seguradora</option>
            {INSURERS.map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </div>
        {!credit && !p.insurer && item.status === "READ" && (
          <p className="-mt-2 text-xs text-amber-700">Não reconheci a seguradora do PDF entre as da Arena: escolha na lista.</p>
        )}

        <div className="flex gap-3">
          {credit ? (
            <input
              className={box}
              inputMode="decimal"
              aria-label="Valor do crédito"
              placeholder="Valor do crédito (R$)"
              value={form.credit}
              onChange={(e) => set("credit", e.target.value)}
            />
          ) : (
            <>
              <input
                className={box}
                inputMode="decimal"
                aria-label="Prêmio líquido"
                placeholder="Prêmio líquido (ex.: 2.134,55)"
                value={form.premium}
                onChange={(e) => set("premium", e.target.value)}
              />
              <input
                className={`${box} max-w-32`}
                inputMode="decimal"
                aria-label="Percentual de comissão"
                placeholder="% comissão"
                value={form.commission}
                onChange={(e) => set("commission", e.target.value)}
              />
            </>
          )}
        </div>
        {!credit && p.netPremiumCents == null && item.status === "READ" && (
          <p className="-mt-2 text-xs text-slate-500">O PDF não trouxe o prêmio líquido: informe o valor sem IOF e taxas.</p>
        )}
        <div className="flex gap-4">
          {SALE_TYPES.map((t) => (
            <label key={t} className="flex items-center gap-1.5">
              <input type="radio" name="saleType" checked={form.saleType === t} onChange={() => set("saleType", t)} />
              {SALE_TYPE_LABELS[t]}
            </label>
          ))}
        </div>
        {!credit && premiumCents && pct && (
          <div className="text-xs text-slate-500">Comissão: {formatMoney(Math.round((premiumCents * pct) / 100))}</div>
        )}

        {error && <div className="text-red-700">{error}</div>}
        <div className="flex items-center gap-3">
          <button disabled={busy} className="rounded-md bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700 disabled:opacity-50">
            {busy ? "Lançando…" : "Lançar venda"}
          </button>
          <button type="button" onClick={onClose} className="text-slate-600 hover:underline">
            Cancelar
          </button>
        </div>
      </form>
    </Modal>
  );
}
