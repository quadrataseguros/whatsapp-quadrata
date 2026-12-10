import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatPhone, type DigisacJob, type PublicConnection } from "@wq/shared";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { Alert, Button, Field, Input, Select } from "../components/ui";

const PERIODS = [
  { months: 3, label: "Últimos 3 meses" },
  { months: 6, label: "Últimos 6 meses" },
  { months: 12, label: "Último ano" },
  { months: 24, label: "Últimos 2 anos" },
  { months: 0, label: "Tudo" },
];

export function DigisacImportPage() {
  const [baseUrl, setBaseUrl] = useState("https://quadrataseguros.digisac.chat");
  const [token, setToken] = useState("");
  const [job, setJob] = useState<DigisacJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [withMessages, setWithMessages] = useState(false);
  const [connections, setConnections] = useState<PublicConnection[]>([]);
  const [connectionId, setConnectionId] = useState("");
  const [months, setMonths] = useState(6);

  // Voltou para a tela: retoma a importação que está lendo, aguardando confirmação ou gravando.
  useEffect(() => {
    api<{ job: DigisacJob | null }>("/digisac/import/current")
      .then((r) => {
        if (r.job && r.job.status !== "error") setJob((prev) => prev ?? r.job);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    api<{ connections: PublicConnection[] }>("/connections")
      .then((r) => {
        setConnections(r.connections);
        setConnectionId((prev) => prev || r.connections[0]?.id || "");
      })
      .catch(() => undefined);
  }, []);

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
      const r = await api<{ job: DigisacJob }>("/digisac/import", {
        method: "POST",
        body: { baseUrl, token, messages: withMessages ? { connectionId, months } : null },
      });
      setToken(""); // o token não fica nem na tela
      setJob(r.job);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function stop() {
    if (!job) return;
    try {
      setJob((await api<{ job: DigisacJob }>(`/digisac/import/${job.id}/stop`, { method: "POST" })).job);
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
          Traz os contatos, as tags, as respostas rápidas e, se quiser, o histórico das conversas (só textos). Nada é alterado no Digisac: o sistema só lê. Primeiro sai uma prévia,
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
          <div className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-3">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
              <input type="checkbox" checked={withMessages} onChange={(e) => setWithMessages(e.target.checked)} />
              Trazer também o histórico das conversas (só textos)
            </label>
            {withMessages && (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Conexão que recebe as conversas">
                    <Select value={connectionId} onChange={(e) => setConnectionId(e.target.value)} required>
                      {connections.length === 0 && <option value="">Nenhuma conexão cadastrada</option>}
                      {connections.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.phoneNumber ? ` (${formatPhone(c.phoneNumber)})` : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Período">
                    <Select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
                      {PERIODS.map((p) => (
                        <option key={p.months} value={p.months}>
                          {p.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <p className="text-xs text-slate-500">
                  Fotos, áudios e documentos aparecem como aviso, sem o arquivo. As conversas novas entram arquivadas, nada é
                  enviado pelo WhatsApp e o histórico fica fora das estatísticas.
                </p>
              </>
            )}
          </div>
          <Button type="submit" disabled={withMessages && !connectionId}>
            Ler dados e gerar prévia
          </Button>
        </form>
      )}

      {job && (
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2 text-sm">
            {running && <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-brand-500 border-t-transparent" />}
            <span className={job.status === "error" ? "text-red-700" : "text-slate-700"}>{job.error ?? job.progress}</span>
            {running && (
              <Button variant="secondary" className="ml-auto" onClick={() => void stop()}>
                Parar importação
              </Button>
            )}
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
              {p.messages && <MessagesPreview m={p.messages} />}
              <p className="text-xs text-slate-500">
                Nada que a equipe já editou aqui é sobrescrito.
              </p>
              {job.status === "ready" && (
                <div className="flex gap-2">
                  <Button onClick={() => void confirm()}>Confirmar importação</Button>
                  <Button variant="secondary" onClick={() => void stop()}>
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
                  ...(job.result.messagesCreated || job.result.conversationsCreated
                    ? ([
                        ["Mensagens importadas", job.result.messagesCreated],
                        ["Conversas novas (arquivadas)", job.result.conversationsCreated],
                      ] as [string, number][])
                    : []),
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

function MessagesPreview({ m }: { m: NonNullable<NonNullable<DigisacJob["preview"]>["messages"]> }) {
  return (
    <div className="space-y-2 rounded-md border border-slate-200 p-3">
      <div className="text-sm font-semibold text-slate-800">Histórico de conversas</div>
      {m.truncated && (
        <Alert>A leitura parou no limite de 300 mil mensagens. Importe esta parte e depois rode de novo com um período menor.</Alert>
      )}
      <Summary
        rows={[
          ["Mensagens lidas no período", m.remote],
          ["Novas aqui", m.new],
          ["Já importadas antes", m.existing],
          ["Conversas", m.conversations],
          ["Notas internas (só a equipe vê)", m.notes],
          ["Fotos, áudios e arquivos (entram como aviso)", m.media],
          ["De grupos ou contatos sem telefone (ficam de fora)", m.withoutContact],
        ]}
      />
      {m.oldest && m.newest && (
        <div className="text-sm text-slate-700">
          De {formatDateTime(m.oldest)} até {formatDateTime(m.newest)}.
        </div>
      )}
      {(m.authorsMatched.length > 0 || m.authorsUnmatched.length > 0) && (
        <div className="text-sm text-slate-700">
          {m.authorsMatched.length > 0 && <div>Atendentes reconhecidos: {m.authorsMatched.join(", ")}.</div>}
          {m.authorsUnmatched.length > 0 && (
            <div className="text-slate-500">Sem cadastro aqui (aparecem só com o nome): {m.authorsUnmatched.join(", ")}.</div>
          )}
        </div>
      )}
      {m.samples.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-medium uppercase text-slate-500">Mensagens mais recentes</div>
          <ul className="divide-y divide-slate-100 rounded-md border border-slate-200 text-sm">
            {m.samples.map((s, i) => (
              <li key={i} className="px-3 py-1.5">
                <div className="flex justify-between gap-3 text-xs text-slate-500">
                  <span>
                    {/^\d+$/.test(s.contact) ? formatPhone(s.contact) : s.contact} ·{" "}
                    {s.direction === "IN" ? "cliente" : (s.author ?? "equipe")}
                  </span>
                  <span>{formatDateTime(s.at)}</span>
                </div>
                <div className="whitespace-pre-wrap break-words text-slate-800">{s.text}</div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
