import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ApiRequestError, api } from "../lib/api";

type Number_ = { id: string; name: string; connected: boolean };

/** /abrir/:contactId — acha (ou cria) a conversa do contato e vai para ela. */
export function OpenContactPage() {
  const { contactId } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [numbers, setNumbers] = useState<Number_[] | null>(null);

  async function open(connectionId?: string) {
    setError(null);
    try {
      const r = await api<{ conversationId: string }>(`/contacts/${contactId}/open`, {
        method: "POST",
        body: connectionId ? { connectionId } : {},
      });
      navigate(`/conversas/${r.conversationId}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "CHOOSE_CONNECTION") {
        const r = await api<{ numbers: Number_[] }>("/numbers");
        setNumbers(r.numbers);
        return;
      }
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactId]);

  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-lg bg-white p-6 text-center shadow">
        {error ? (
          <>
            <p className="text-red-700">{error}</p>
            <Link to="/" className="mt-4 inline-block text-sm text-brand-700 hover:underline">
              Voltar para Conversas
            </Link>
          </>
        ) : numbers ? (
          <>
            <p className="mb-4 font-medium">Por qual número falar com o contato?</p>
            <div className="space-y-2">
              {numbers.map((n) => (
                <button
                  key={n.id}
                  onClick={() => void open(n.id)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-left text-sm hover:bg-brand-50"
                >
                  {n.name}
                  {!n.connected && <span className="text-slate-400"> (desconectado)</span>}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p className="text-slate-500">Abrindo conversa…</p>
        )}
      </div>
    </div>
  );
}
