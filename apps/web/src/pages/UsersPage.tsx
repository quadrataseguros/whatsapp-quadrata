import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ROLE_LABELS, ROLES, type PublicUser, type Role } from "@wq/shared";
import { api, ApiRequestError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { Alert, Button, Field, Input, Select } from "../components/ui";

type FormState = { name: string; email: string; password: string; role: Role };
const emptyForm: FormState = { name: "", email: "", password: "", role: "AGENT" };

export function UsersPage() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<PublicUser | "new" | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ users: PublicUser[] }>("/users");
      setUsers(r.users);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleActive(u: PublicUser) {
    const action = u.active ? "desativar" : "reativar";
    if (!window.confirm(`Deseja ${action} ${u.name}?`)) return;
    try {
      await api(`/users/${u.id}`, { method: "PATCH", body: { active: !u.active } });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const activeCount = users.filter((u) => u.active).length;

  return (
    <div className="max-w-4xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Atendentes</h1>
          <p className="text-sm text-slate-500">
            {activeCount} {activeCount === 1 ? "usuário ativo" : "usuários ativos"}
          </p>
        </div>
        <Button onClick={() => setEditing("new")}>Novo atendente</Button>
      </div>

      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}

      {editing && (
        <UserForm
          user={editing === "new" ? null : editing}
          isSelf={editing !== "new" && editing.id === me?.id}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}

      <div className="overflow-hidden rounded-lg bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="px-4 py-3 font-medium">Nome</th>
              <th className="px-4 py-3 font-medium">E-mail</th>
              <th className="px-4 py-3 font-medium">Perfil</th>
              <th className="px-4 py-3 font-medium">Situação</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                  Carregando…
                </td>
              </tr>
            )}
            {users.map((u) => (
              <tr key={u.id} className={`border-b border-slate-200 last:border-0 ${u.active ? "" : "text-slate-400"}`}>
                <td className="px-4 py-3 font-medium">
                  {u.name} {u.id === me?.id && <span className="text-xs text-slate-400">(você)</span>}
                </td>
                <td className="px-4 py-3">{u.email}</td>
                <td className="px-4 py-3">{ROLE_LABELS[u.role]}</td>
                <td className="px-4 py-3">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs ${u.active ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-500"}`}
                  >
                    {u.active ? "Ativo" : "Desativado"}
                  </span>
                </td>
                <td className="space-x-2 whitespace-nowrap px-4 py-3 text-right">
                  <button className="text-emerald-700 hover:underline" onClick={() => setEditing(u)}>
                    Editar
                  </button>
                  {u.id !== me?.id && (
                    <button className="text-slate-600 hover:underline" onClick={() => void toggleActive(u)}>
                      {u.active ? "Desativar" : "Reativar"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function UserForm({
  user,
  isSelf,
  onClose,
  onSaved,
}: {
  user: PublicUser | null;
  isSelf: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [form, setForm] = useState<FormState>(
    user ? { name: user.name, email: user.email, password: "", role: user.role } : emptyForm,
  );
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      if (user) {
        const body: Partial<FormState> = { name: form.name, email: form.email, role: form.role };
        if (form.password) body.password = form.password;
        await api(`/users/${user.id}`, { method: "PATCH", body });
      } else {
        await api("/users", { method: "POST", body: form });
      }
      await onSaved();
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message);
        setErrors(err.details ?? {});
      } else {
        setError("Erro ao salvar");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mb-6 space-y-4 rounded-lg bg-white p-6 shadow-sm">
      <h2 className="font-medium">{user ? `Editar ${user.name}` : "Novo atendente"}</h2>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nome" error={errors.name?.[0]}>
          <Input required value={form.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <Field label="E-mail" error={errors.email?.[0]}>
          <Input type="email" required value={form.email} onChange={(e) => set("email", e.target.value)} />
        </Field>
        <Field
          label={user ? "Nova senha (deixe em branco para manter)" : "Senha inicial (mínimo 8 caracteres)"}
          error={errors.password?.[0]}
        >
          <Input
            type="password"
            autoComplete="new-password"
            required={!user}
            minLength={8}
            value={form.password}
            onChange={(e) => set("password", e.target.value)}
          />
        </Field>
        <Field label="Perfil" error={errors.role?.[0]}>
          <Select value={form.role} disabled={isSelf} onChange={(e) => set("role", e.target.value as Role)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Salvando…" : "Salvar"}
        </Button>
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
