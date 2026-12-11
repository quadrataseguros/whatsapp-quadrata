import { useEffect, useState } from "react";
import type { ArenaEmbed as ArenaEmbedInfo } from "@wq/shared";
import { ChevronDown, ChevronUp, Trophy } from "lucide-react";
import { api, ApiRequestError } from "../lib/api";
import { useMediaQuery } from "../lib/useMediaQuery";

const ROLE_LABEL = { master: "visão completa", equipe: "visão da vendedora", monitor: "só o placar" } as const;

/**
 * Arena (painel de metas) dentro do Dashboard. O servidor pede uma sessão curta à Arena
 * e devolve o endereço do quadro; a chave de integração nunca chega ao navegador.
 * No celular começa fechada, para não pesar a tela.
 */
export function ArenaEmbed() {
  const isPhone = useMediaQuery("(max-width: 767px)");
  const [open, setOpen] = useState<boolean | null>(null);
  const [info, setInfo] = useState<ArenaEmbedInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const expanded = open ?? !isPhone;

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    setError(null);
    api<ArenaEmbedInfo>("/arena/embed")
      .then((r) => !cancelled && setInfo(r))
      .catch((e) => !cancelled && setError(e instanceof ApiRequestError ? e.message : "Não consegui abrir a Arena."));
    return () => {
      cancelled = true;
    };
  }, [expanded]);

  if (info && !info.available) return null;

  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <button
        type="button"
        onClick={() => setOpen(!expanded)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-50"
        aria-expanded={expanded}
      >
        <Trophy className="h-4 w-4 text-amber-500" />
        <span>Arena</span>
        {info?.available && <span className="text-xs font-normal text-slate-500">({ROLE_LABEL[info.role]})</span>}
        <span className="ml-auto text-slate-400">{expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}</span>
      </button>
      {expanded && (
        <div className="border-t border-slate-200">
          {error ? (
            <p className="p-4 text-sm text-red-600">{error}</p>
          ) : info?.available ? (
            <iframe
              title="Arena de metas"
              src={info.url}
              className="h-[70vh] min-h-[420px] w-full border-0"
              referrerPolicy="no-referrer"
              allow="fullscreen"
            />
          ) : (
            <p className="p-4 text-sm text-slate-500">Abrindo a Arena…</p>
          )}
        </div>
      )}
    </section>
  );
}
