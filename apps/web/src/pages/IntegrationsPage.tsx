import { useCallback, useEffect, useState, type FormEvent } from "react";
import { INTEGRATION_LIMITS, type IntegrationKeyItem } from "@wq/shared";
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
      <h1 className="mb-2 text-2xl font-semibold">Integrações</h1>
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
