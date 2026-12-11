import { Prisma } from "../../generated/prisma/client.js";
import { foldText, normalizePhone, phoneVariants } from "@wq/shared";
import type { PrismaClient } from "../../lib/prisma.js";

/**
 * Busca de contatos (RQ-BUS-08 a 13).
 *
 * - Número: ignora a formatação, acha qualquer parte e considera o 9º dígito.
 * - Texto: ignora maiúsculas e acentos, aceita palavras em qualquer ordem e parte da palavra.
 *   Procura em nome, nome do WhatsApp, e-mail e tags.
 * - Ordem: igual ao digitado, depois começa com o digitado, depois conversa mais recente.
 */

const ACCENTED = "áàâãäåéèêëíìîïóòôõöúùûüçñýÿ";
const PLAIN = "aaaaaaeeeeiiiiooooouuuucnyy";

/** Mesmo efeito de foldText, em SQL (sem depender da extensão unaccent). */
const fold = (expr: Prisma.Sql) => Prisma.sql`translate(lower(${expr}), ${ACCENTED}, ${PLAIN})`;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Texto só com dígitos e formatação de telefone: busca pelo número. */
export function isPhoneQuery(q: string) {
  return /^[\d\s()+\-.]+$/.test(q.trim()) && q.replace(/\D/g, "").length >= 3;
}

/** Trechos de número a procurar: o digitado e, se for número brasileiro completo, a forma com/sem o 9º dígito. */
export function phoneNeedles(q: string): { contains: string[]; full: string[] } {
  const digits = q.replace(/\D/g, "");
  const full = normalizePhone(q);
  if (!full) return { contains: [digits], full: [] };
  const variants = phoneVariants(full);
  // Sem DDI, procura também o número local (com e sem o 9) em qualquer parte.
  const locals = variants.filter((v) => v.startsWith("55")).map((v) => v.slice(2));
  return { contains: [...new Set([digits, ...locals, ...variants])], full: variants };
}

export interface SearchOptions {
  limit: number;
  offset?: number;
  tagId?: string;
}

/** Ids dos contatos encontrados, já na ordem certa, e o total. */
export async function searchContactIds(prisma: PrismaClient, q: string, opts: SearchOptions) {
  const query = q.trim();
  const name = fold(Prisma.sql`coalesce(c.name, '')`);
  const push = fold(Prisma.sql`coalesce(c.push_name, '')`);
  const phone = Prisma.sql`coalesce(c.phone, '')`;

  let where: Prisma.Sql;
  let exact: Prisma.Sql;
  let prefix: Prisma.Sql;

  if (isPhoneQuery(query)) {
    const { contains, full } = phoneNeedles(query);
    const patterns = contains.map((d) => `%${d}%`);
    const starts = contains.flatMap((d) => [`${d}%`, `55${d}%`]);
    where = Prisma.sql`${phone} LIKE ANY(${patterns}::text[])`;
    exact = full.length ? Prisma.sql`${phone} = ANY(${full}::text[])` : Prisma.sql`false`;
    prefix = Prisma.sql`${phone} LIKE ANY(${starts}::text[])`;
  } else {
    const folded = foldText(query).replace(/\s+/g, " ");
    const tokens = folded.split(" ").filter(Boolean);
    const hay = fold(
      Prisma.sql`concat_ws(' ', c.name, c.push_name, c.email, (SELECT string_agg(t.name, ' ') FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = c.id))`,
    );
    // Toda palavra digitada precisa aparecer em algum lugar (em qualquer ordem).
    const each = tokens.map((t) => {
      const like = `%${escapeLike(t)}%`;
      return /^\d{3,}$/.test(t) ? Prisma.sql`(${hay} LIKE ${like} OR ${phone} LIKE ${like})` : Prisma.sql`${hay} LIKE ${like}`;
    });
    where = Prisma.join(each, " AND ");
    exact = Prisma.sql`(${name} = ${folded} OR ${push} = ${folded})`;
    const starts = `${escapeLike(folded)}%`;
    prefix = Prisma.sql`(${name} LIKE ${starts} OR ${push} LIKE ${starts})`;
  }

  const tagFilter = opts.tagId
    ? Prisma.sql`AND EXISTS (SELECT 1 FROM contact_tags x WHERE x.contact_id = c.id AND x.tag_id = ${opts.tagId})`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<{ id: string; total: number }[]>`
    SELECT c.id, count(*) OVER()::int AS total
    FROM contacts c
    LEFT JOIN LATERAL (SELECT max(v.last_message_at) AS last_at FROM conversations v WHERE v.contact_id = c.id) lv ON true
    WHERE (${where}) ${tagFilter}
    ORDER BY CASE WHEN ${exact} THEN 0 WHEN ${prefix} THEN 1 ELSE 2 END,
             lv.last_at DESC NULLS LAST,
             coalesce(c.name, c.push_name, c.phone) ASC
    LIMIT ${opts.limit} OFFSET ${opts.offset ?? 0}`;

  let total = rows[0]?.total ?? 0;
  if (rows.length === 0 && (opts.offset ?? 0) > 0) {
    const [r] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM contacts c WHERE (${where}) ${tagFilter}`;
    total = r?.n ?? 0;
  }
  return { ids: rows.map((r) => r.id), total };
}

/** Contato que já tem este número (com ou sem o 9º dígito), para não duplicar. */
export async function findContactByPhone(prisma: PrismaClient, e164: string) {
  const variants = phoneVariants(e164);
  return prisma.contact.findFirst({
    where: { OR: [{ phone: { in: variants } }, { waId: { in: variants } }] },
    orderBy: { createdAt: "asc" },
  });
}
