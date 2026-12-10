import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatPhone, type DigisacJob } from "@wq/shared";
import { api } from "../lib/api";
import { Alert, Button, Field, Input } from "../components/ui";

export function DigisacImportPage() {
  const [baseUrl, setBaseUrl] = useState("https://quadrataseguros.digisac.chat");
  const [token, setToken] = useState("");
  const [job, setJob] = useState<DigisacJob | null>(null);
  const [error, setError] = useState<string | null>(null);

  const running = job?.status === "fetching" || job?.status === "applying";
  useEffect(() => {
    if (!job || !running) return;
    const t = setInterval(() => {
      api<{ job: DigisacJob }>(`/digisac/import/${job.id}`)
        .then((r) => setJob(r.job))
        .catch((e: Error) => setError(e.message));
    }, 1500);
    return () => clearInterval(t);
  }, [job, running]);

  async function start(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ job: DigisacJob }>("/digisac/import", { method: "POST", body: { baseUrl, token } });
      setToken(""); // o token não fica nem na tela
      setJob(r.job);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function confirm() {
    if (!job) return;
    try {
      setJob((await api<{ job: DigisacJob }>(`/digisac/import/${job.id}/apply`, { method: "POST" })).job);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const p = job?.preview;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div>
        <Link to="/contatos" className="text-sm text-brand-700 hover:underline">
          ← Contatos
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">Importar do Digisac</h1>
        <p className="mt-1 text-sm text-slate-600">
          Traz os contatos, as tags e as respostas rápidas. Nada é alterado no Digisac: o sistema só lê. Primeiro sai uma prévia,
          e só depois da sua confirmação os dados são gravados. Pode rodar de novo sem duplicar.
        </p>
      </div>
      {error && <Alert>{error}</Alert>}

      {(!job || job.status === "error" || job.status === "done") && (
        <form onSubmit={(e) => void start(e)} className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
          <Field label="Endereço da conta">
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} required />
          </Field>
          <Field label="Token de acesso pessoal">
            <Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} required />
          </Field>
          <p className="text-xs text-slate-500">
            No Digisac: Conta › API › Tokens de acesso pessoal › criar. O token é usado só nesta leitura e não fica salvo. Depois
            da importação, você pode apagá-lo no Digisac.
          </p>
          <Button type="submit">Ler dados e gerar prévia</Button>
        </form>
      )}

      {job && (
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2 text-sm">
            {running && <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-brand-500 border-t-transparent" />}
            <span className={job.status === "error" ? "text-red-700" : "text-slate-700"}>{job.error ?? job.progress}</span>
          </div>

          {p && job.status !== "done" && (
            <div className="mt-4 space-y-4">
              <Summary
                rows={[
                  ["Contatos no Digisac", p.contacts.remote],
                  ["Novos aqui", p.contacts.new],
                  ["Já existem e ganham dados ou tags", p.contacts.update],
                  ["Já existem, sem mudança", p.contacts.unchanged],
                  ["Duplicados no Digisac (juntados)", p.contacts.duplicates],
                  ["Sem telefone válido (ficam de fora)", p.contacts.invalid],
                ]}
              />
              <div className="text-sm text-slate-700">
                <b>Tags:</b> {p.tags.new.length ? `${p.tags.new.length} novas (${p.tags.new.join(", ")})` : "nenhuma nova"}
                {p.tags.existing > 0 && `, ${p.tags.existing} já existem`}.
              </div>
              <div className="text-sm text-slate-700">
                <b>Respostas rápidas:</b>{" "}
                {p.quickReplies.new.length ? p.quickReplies.new.map((q) => `/${q.shortcut}`).join(", ") : "nenhuma nova"}
                {p.quickReplies.skipped > 0 && ` (${p.quickReplies.skipped} já existem com o mesmo texto)`}.
              </div>
              {p.samples.length > 0 && (
                <div>
                  <div className="mb-1 text-xs font-medium uppercase text-slate-500">Alguns contatos novos</div>
                  <ul className="divide-y divide-slate-100 rounded-md border border-slate-200 text-sm">
                    {p.samples.map((s) => (
                      <li key={s.phone} className="flex justify-between gap-3 px-3 py-1.5">
                        <span>{s.name || "Sem nome"}</span>
                        <span className="text-slate-500">
                          {formatPhone(s.phone)}
                          {s.tags.length > 0 && ` · ${s.tags.join(", ")}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-xs text-slate-500">
                Os contatos importados entram sem opt-in: a equipe só conversa quando o cliente escrever, como hoje. Nada que a
                equipe já editou aqui é sobrescrito.
              </p>
              {job.status === "ready" && (
                <div className="flex gap-2">
                  <Button onClick={() => void confirm()}>Confirmar importação</Button>
                  <Button variant="secondary" onClick={() => setJob(null)}>
                    Cancelar
                  </Button>
                </div>
              )}
            </div>
          )}

          {job.result && (
            <div className="mt-4">
              <Alert kind="success">Importação concluída.</Alert>
              <Summary
                rows={[
                  ["Contatos criados", job.result.contactsCreated],
                  ["Contatos atualizados", job.result.contactsUpdated],
                  ["Tags criadas", job.result.tagsCreated],
                  ["Tags aplicadas em contatos", job.result.contactTagsAdded],
                  ["Respostas rápidas criadas", job.result.quickRepliesCreated],
                ]}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Summary({ rows }: { rows: [string, number][] }) {
  return (
    <table className="mt-2 w-full text-sm">
      <tbody>
        {rows.map(([label, n]) => (
          <tr key={label} className="border-t border-slate-100 first:border-t-0">
            <td className="py-1.5 text-slate-600">{label}</td>
            <td className="py-1.5 text-right font-semibold tabular-nums">{n.toLocaleString("pt-BR")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
