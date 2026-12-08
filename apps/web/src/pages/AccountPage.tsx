import { useState, type FormEvent } from "react";
import { api, ApiRequestError } from "../lib/api";
import { Alert, Button, Field, Input } from "../components/ui";

export function AccountPage() {
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [confirm, setConfirm] = useState("");
  const [msg, setMsg] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (newPassword !== confirm) {
      setMsg({ kind: "error", text: "A confirmação não confere com a nova senha" });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      await api("/auth/password", { method: "POST", body: { currentPassword, newPassword } });
      setMsg({ kind: "success", text: "Senha alterada." });
      setCurrent("");
      setNew("");
      setConfirm("");
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof ApiRequestError ? err.message : "Erro ao alterar a senha" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-md">
      <h1 className="mb-6 text-2xl font-semibold">Minha conta</h1>
      <form onSubmit={onSubmit} className="space-y-4 rounded-lg bg-white p-6 shadow-sm">
        <h2 className="font-medium">Trocar senha</h2>
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        <Field label="Senha atual">
          <Input type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="Nova senha (mínimo 8 caracteres)">
          <Input type="password" autoComplete="new-password" required minLength={8} value={newPassword} onChange={(e) => setNew(e.target.value)} />
        </Field>
        <Field label="Confirmar nova senha">
          <Input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        <Button type="submit" disabled={busy}>
          {busy ? "Salvando…" : "Salvar"}
        </Button>
      </form>
    </div>
  );
}
