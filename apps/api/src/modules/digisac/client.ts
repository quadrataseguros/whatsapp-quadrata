import { badRequest } from "../../lib/errors.js";

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/**
 * Aceita só o endereço de uma conta Digisac em https (ex.: quadrataseguros.digisac.chat),
 * para o servidor nunca ser usado para chamar outros endereços.
 */
export function normalizeDigisacUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!/^[a-z0-9-]+(-api)?\.digisac\.[a-z.]{2,12}$/i.test(url.hostname)) return null;
  return `https://${url.hostname.toLowerCase()}`;
}

const PER_PAGE = 100;

export interface ListOptions {
  include?: string[];
  where?: Record<string, unknown>;
  order?: [string, "ASC" | "DESC"][];
  maxPages?: number;
  onPage?: (page: number, lastPage: number) => void;
  stop?: (page: unknown[]) => boolean;
  /** Recebe cada página; com isto, os itens não ficam acumulados na memória. */
  onData?: (page: unknown[]) => void;
}
const MAX_PAGES = 500;

/** { a: { b: 1 } } → a[b]=1 (formato de consulta usado pela API do Digisac). */
export function flatten(params: URLSearchParams, prefix: string, value: unknown) {
  if (value === undefined || value === null) return;
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) flatten(params, `${prefix}[${k}]`, v);
    return;
  }
  params.append(prefix, String(value));
}

/** Leitura da API do Digisac (só GET). O token nunca vai para o log. */
export class DigisacClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: FetchLike,
  ) {}

  private async get(path: string, page: number, opts: ListOptions) {
    const extra = { ...(opts.include ? { include: opts.include } : {}), ...(opts.where ? { where: opts.where } : {}), ...(opts.order ? { order: opts.order } : {}) };
    const query = JSON.stringify({ page, perPage: PER_PAGE, ...extra });
    // O filtro vai nos dois formatos que a API do Digisac aceita: `query` em JSON e
    // parâmetros no estilo where[campo][$gte]=…&order[0][0]=campo.
    const params = new URLSearchParams({ page: String(page), perPage: String(PER_PAGE), query });
    flatten(params, "where", opts.where);
    flatten(params, "order", opts.order);
    flatten(params, "include", opts.include);
    const url = `${this.baseUrl}/api/v1/${path}?${params.toString()}`;
    const res = await this.fetchImpl(url, {
      headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status === 401) throw badRequest("O Digisac recusou o token. Confira se ele foi copiado inteiro e ainda existe.");
    if (res.status === 403) throw badRequest("O usuário dono do token não tem permissão para ler esses dados no Digisac.");
    if (!res.ok) throw badRequest(`O Digisac respondeu com erro ${res.status} ao ler ${path}.`);
    return res.json();
  }

  /** Lê todas as páginas de uma lista. */
  async list(path: string, opts: ListOptions = {}) {
    return (await this.listAll(path, opts)).items;
  }

  /**
   * Lê as páginas até o fim, até o limite de páginas ou até `stop` pedir para parar
   * (ex.: lista em ordem decrescente de data que já passou do período).
   */
  async listAll(path: string, opts: ListOptions = {}): Promise<{ items: unknown[]; truncated: boolean }> {
    const all: unknown[] = [];
    const maxPages = opts.maxPages ?? MAX_PAGES;
    for (let page = 1; page <= maxPages; page++) {
      const body = await this.get(path, page, opts);
      if (Array.isArray(body)) return { items: body, truncated: false }; // lista sem paginação
      const b = body as { data?: unknown[]; lastPage?: number; last_page?: number };
      const data = Array.isArray(b.data) ? b.data : [];
      if (opts.onData) opts.onData(data);
      else all.push(...data);
      const lastPage = Number(b.lastPage ?? b.last_page ?? page);
      opts.onPage?.(page, lastPage);
      if (data.length === 0 || page >= lastPage) return { items: all, truncated: false };
      if (opts.stop?.(data)) return { items: all, truncated: false };
    }
    return { items: all, truncated: true };
  }
}
