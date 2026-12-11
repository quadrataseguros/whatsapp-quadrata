import { useCallback, useEffect, useState, type FormEvent } from "react";
import { INTEGRATION_LIMITS, type ArenaStatus, type IntegrationKeyItem } from "@wq/shared";
import { api } from "../lib/api";
import { Alert, Button, Field, Input } from "../components/ui";
import { formatDateTime } from "../lib/format";

/** Chaves para outros sistemas da Quadrata (ex.: APP QUADRATA / Caixa Mágica) enviarem avisos por aqui. */
export function IntegrationsPage() {
  const [keys, setKeys] = useState<IntegrationKeyItem[]>([]);
  const [name, setName] = useState("APP QUADRATA");
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setKeys((await api<{ keys: IntegrationKeyItem[] }>("/integrations/keys")).keys);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ name: string; key: string }>("/integrations/keys", { method: "POST", body: { name } });
      setCreated(res);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(k: IntegrationKeyItem) {
    if (!window.confirm(`Revogar a chave "${k.name}"? O sistema que usa esta chave para de enviar na hora.`)) return;
    try {
      await api(`/integrations/keys/${k.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="max-w-4xl">
      <h1 className="mb-6 text-2xl font-semibold">Integrações</h1>
      <ArenaSection />
      <h2 className="mb-2 text-lg font-semibold">Chaves para outros sistemas</h2>
      <p className="mb-6 text-sm text-slate-500">
        Chaves para outros sistemas da Quadrata enviarem avisos pontuais por este WhatsApp (ex.: boas-vindas da Caixa
        Mágica). Limite de {INTEGRATION_LIMITS.perMinute} mensagens por minuto e {INTEGRATION_LIMITS.perDay} por dia em
        cada chave: não serve para disparo em massa. As mensagens aparecem na conversa do cliente com uma nota interna.
      </p>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {created && (
        <div className="mb-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">
          <p className="mb-2 font-medium">Copie a chave agora: ela não aparece de novo.</p>
          <code className="block break-all rounded bg-white p-2 font-mono text-xs">{created.key}</code>
          <div className="mt-3 flex gap-3">
            <Button onClick={() => void navigator.clipboard.writeText(created.key)}>Copiar</Button>
            <button className="text-slate-600 hover:underline" onClick={() => setCreated(null)}>
              Já guardei
            </button>
          </div>
        </div>
      )}
      <form onSubmit={onCreate} className="mb-6 flex items-end gap-3 rounded-lg bg-white p-4 shadow-sm">
        <div className="flex-1">
          <Field label="Nome do sistema">
            <Input required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <Button type="submit" disabled={busy}>
          Criar chave
        </Button>
      </form>
      <div className="space-y-2">
        {keys.length === 0 && (
          <div className="rounded-lg bg-white p-6 text-center text-sm text-slate-500 shadow-sm">Nenhuma chave ainda.</div>
        )}
        {keys.map((k) => (
          <div key={k.id} className="flex items-center justify-between gap-4 rounded-lg bg-white p-4 shadow-sm">
            <div className="min-w-0 text-sm">
              <div className="font-medium">
                {k.name} <span className="font-mono text-xs text-slate-400">wqk_{k.prefix}_…</span>
              </div>
              <div className="text-xs text-slate-500">
                Criada em {formatDateTime(k.createdAt)} · último uso {k.lastUsedAt ? formatDateTime(k.lastUsedAt) : "nunca"} ·{" "}
                {k.sentLast24h} envio(s) em 24 h
              </div>
            </div>
            {k.revokedAt ? (
              <span className="shrink-0 text-xs text-red-600">Revogada</span>
            ) : (
              <button className="shrink-0 text-sm text-red-600 hover:underline" onClick={() => void revoke(k)}>
                Revogar
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Arena (painel de metas): interruptor e fila das vendas do funil. */
function ArenaSection() {
  const [status, setStatus] = useState<ArenaStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await api<ArenaStatus>("/integrations/arena"));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15000);
    return () => clearInterval(t);
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const toggle = (enabled: boolean) =>
    run(async () => setStatus(await api<ArenaStatus>("/integrations/arena", { method: "PUT", body: { enabled } })));
  const retry = (dealId?: string) => run(() => api("/integrations/arena/retry", { method: "POST", body: dealId ? { dealId } : {} }));

  return (
    <section className="mb-8 rounded-lg bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">Arena (painel de metas)</h2>
          <p className="text-sm text-slate-500">
            Quando o cartão do funil entra em "Proposta enviada", a venda vai para a Arena no nome da vendedora
            responsável. Em "Recusada", sai. A Arena recebe só nome do cliente, seguradora, produto e valores.
          </p>
        </div>
        {status && (
          <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="h-5 w-5 accent-brand-600"
              checked={status.enabled}
              disabled={busy}
              onChange={(e) => void toggle(e.target.checked)}
            />
            {status.enabled ? "Ligada" : "Desligada"}
          </label>
        )}
      </div>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {status && !status.configured && (
        <div className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-800">
          Falta configurar o servidor: defina ARENA_URL e ARENA_INTEGRATION_KEY (a INTEGRACAO_KEY da Arena) no Render.
          Enquanto isso, as vendas ficam guardadas na fila.
        </div>
      )}
      {status && (
        <>
          <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-600">
            {status.host && <span>Endereço: {status.host}</span>}
            <span>Enviadas: {status.counts.sent}</span>
            <span>Na fila: {status.counts.pending}</span>
            <span className={status.counts.failed ? "font-medium text-red-700" : ""}>Com erro: {status.counts.failed}</span>
            {!status.enabled && status.counts.pending > 0 && (
              <span className="text-amber-700">As da fila vão quando a integração for ligada.</span>
            )}
          </div>
          {status.items.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 rounded-md border border-slate-200 text-sm">
              {status.items.map((i) => (
                <li key={i.dealId} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">
                      {i.dealTitle ?? "Cartão excluído"}{" "}
                      <span className="font-normal text-slate-500">· {i.action === "UPSERT" ? "entrar na Arena" : "sair da Arena"}</span>
                    </div>
                    <div className={`text-xs ${i.status === "FAILED" ? "text-red-700" : "text-slate-500"}`}>
                      {i.status === "FAILED" ? "Com erro" : i.attempts > 0 ? `Tentativa ${i.attempts}, vai de novo em breve` : "Na fila"}
                      {i.error ? ` · ${i.error}` : ""} · {formatDateTime(i.updatedAt)}
                    </div>
                  </div>
                  {i.status === "FAILED" && (
                    <button className="shrink-0 text-brand-700 hover:underline" disabled={busy} onClick={() => void retry(i.dealId)}>
                      Reenviar
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {status.counts.failed > 1 && (
            <button className="mt-2 text-sm text-brand-700 hover:underline" disabled={busy} onClick={() => void retry()}>
              Reenviar todas com erro
            </button>
          )}
        </>
      )}
    </section>
  );
}
