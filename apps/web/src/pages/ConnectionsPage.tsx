import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CONNECTION_STATUS_LABELS, type ConnectionStatus, type PublicConnection } from "@wq/shared";
import { Link } from "react-router";
import { api } from "../lib/api";
import { Alert, Button, Field, Input } from "../components/ui";

const statusStyle: Record<ConnectionStatus, string> = {
  CONNECTED: "bg-emerald-100 text-emerald-800",
  CONNECTING: "bg-amber-100 text-amber-800",
  QR_PENDING: "bg-sky-100 text-sky-800",
  DISCONNECTED: "bg-slate-100 text-slate-600",
  ERROR: "bg-red-100 text-red-700",
};

function formatPhone(e164: string | null) {
  if (!e164) return null;
  const m = e164.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return m ? `+55 ${m[1]} ${m[2]}-${m[3]}` : `+${e164}`;
}

export function ConnectionsPage() {
  const [connections, setConnections] = useState<PublicConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ connections: PublicConnection[] }>("/connections");
      setConnections(r.connections);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  // Atualiza sozinho: rápido enquanto há QR Code na tela ou conexão em andamento.
  const waiting = connections.some((c) => c.status === "QR_PENDING" || c.status === "CONNECTING");
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), waiting ? 2000 : 10000);
    return () => clearInterval(t);
  }, [load, waiting]);

  async function action(c: PublicConnection, kind: "connect" | "disconnect" | "remove") {
    const confirmText = {
      connect: null,
      disconnect: `Desconectar ${c.name}? O aparelho será desvinculado do celular e será preciso ler o QR Code de novo.`,
      remove: `Remover a conexão ${c.name}? Esta ação não pode ser desfeita.`,
    }[kind];
    if (confirmText && !window.confirm(confirmText)) return;
    setBusyId(c.id);
    setError(null);
    try {
      if (kind === "remove") await api(`/connections/${c.id}`, { method: "DELETE" });
      else await api(`/connections/${c.id}/${kind}`, { method: "POST" });
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="max-w-4xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Conexões</h1>
          <p className="text-sm text-slate-500">Números de WhatsApp conectados ao sistema.</p>
        </div>
        <div className="flex items-center gap-3">
          <Link to="/integracoes" className="text-sm text-brand-700 hover:underline">
            Integrações
          </Link>
          <Button onClick={() => setCreating(true)}>Nova conexão</Button>
        </div>
      </div>

      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}

      {creating && (
        <NewConnectionForm
          onClose={() => setCreating(false)}
          onCreated={async () => {
            setCreating(false);
            await load();
          }}
        />
      )}

      {loading && <p className="text-slate-500">Carregando…</p>}
      {!loading && connections.length === 0 && !creating && (
        <div className="rounded-lg bg-white p-8 text-center text-slate-500 shadow-sm">
          Nenhuma conexão ainda. Clique em <strong>Nova conexão</strong> para conectar um número.
        </div>
      )}

      <div className="space-y-4">
        {connections.map((c) => (
          <div key={c.id} className="rounded-lg bg-white p-6 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="text-lg font-medium">{c.name}</div>
                <div className="text-sm text-slate-500">{formatPhone(c.phoneNumber) ?? "Número aparece depois de conectar"}</div>
                <span className={`mt-2 inline-block rounded-full px-2 py-0.5 text-xs ${statusStyle[c.status]}`}>
                  {CONNECTION_STATUS_LABELS[c.status]}
                </span>
                {c.lastError && c.status !== "CONNECTED" && <p className="mt-2 text-sm text-slate-600">{c.lastError}</p>}
              </div>
              <div className="flex gap-2">
                {(c.status === "DISCONNECTED" || c.status === "ERROR") && (
                  <Button disabled={busyId === c.id} onClick={() => void action(c, "connect")}>
                    {busyId === c.id ? "Gerando QR Code…" : "Conectar"}
                  </Button>
                )}
                {c.status !== "DISCONNECTED" && (
                  <Button variant="secondary" disabled={busyId === c.id} onClick={() => void action(c, "disconnect")}>
                    {c.status === "QR_PENDING" ? "Cancelar" : "Desconectar"}
                  </Button>
                )}
                {c.status === "DISCONNECTED" && (
                  <Button variant="danger" disabled={busyId === c.id} onClick={() => void action(c, "remove")}>
                    Remover
                  </Button>
                )}
              </div>
            </div>

            {c.status === "QR_PENDING" && c.qr && (
              <div className="mt-6 flex flex-wrap items-center gap-8 border-t border-slate-200 pt-6">
                <img src={c.qr} alt="QR Code para conectar o WhatsApp" className="h-64 w-64 rounded border border-slate-200" />
                <ol className="max-w-sm list-decimal space-y-2 pl-5 text-sm text-slate-700">
                  <li>No celular, abra o <strong>WhatsApp Business</strong>.</li>
                  <li>
                    Toque em <strong>⋮</strong> (Android) ou <strong>Configurações</strong> (iPhone) e depois em{" "}
                    <strong>Aparelhos conectados</strong>.
                  </li>
                  <li>
                    Toque em <strong>Conectar aparelho</strong> e aponte a câmera para este QR Code.
                  </li>
                  <li className="text-slate-500">O QR Code muda a cada poucos segundos; a tela atualiza sozinha.</li>
                </ol>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function NewConnectionForm({ onClose, onCreated }: { onClose: () => void; onCreated: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/connections", { method: "POST", body: { name } });
      await onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mb-6 space-y-4 rounded-lg bg-white p-6 shadow-sm">
      <h2 className="font-medium">Nova conexão</h2>
      {error && <Alert>{error}</Alert>}
      <Field label="Nome (ex.: Quadrata Digital)">
        <Input required value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Salvando…" : "Criar"}
        </Button>
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
