import type { ArenaSellerId, PublicUser } from "@wq/shared";
import type { PrismaClient } from "../../lib/prisma.js";
import { hashPassword } from "../../lib/password.js";

type UserRow = Awaited<ReturnType<PrismaClient["user"]["findFirstOrThrow"]>>;

export function toPublicUser(u: UserRow): PublicUser {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    active: u.active,
    arenaSeller: u.arenaSeller as ArenaSellerId | null,
    createdAt: u.createdAt.toISOString(),
  };
}

/**
 * Cria o primeiro administrador a partir de ADMIN_EMAIL e ADMIN_PASSWORD,
 * apenas se ainda não existir nenhum usuário no banco.
 */
export async function bootstrapAdmin(
  prisma: PrismaClient,
  opts: { email?: string; password?: string; name: string },
): Promise<"created" | "skipped" | "missing-env"> {
  const count = await prisma.user.count();
  if (count > 0) return "skipped";
  if (!opts.email || !opts.password) return "missing-env";
  if (opts.password.length < 8) throw new Error("ADMIN_PASSWORD precisa ter pelo menos 8 caracteres");
  await prisma.user.create({
    data: {
      name: opts.name,
      email: opts.email.trim().toLowerCase(),
      passwordHash: await hashPassword(opts.password),
      role: "ADMIN",
    },
  });
  return "created";
}

/** Equipe de atendimento cadastrada automaticamente (pedido do Fabricio em 10/12/2026). */
export const INITIAL_TEAM: { name: string; email: string }[] = [
  { name: "Pamela Leite", email: "pamela@quadrataseguros.com" },
  { name: "Quadrata Seguros", email: "quadrata@quadrataseguros.com" },
  { name: "Dyovanna Mablym", email: "dyovanna@quadrataseguros.com" },
  { name: "Manuella", email: "manuella@quadrataseguros.com" },
  { name: "Alana Pinheiro", email: "alana@quadrataseguros.com" },
  { name: "Lillyan", email: "lillyan@quadrataseguros.com" },
];

/**
 * Cria como atendentes quem da equipe ainda não tem login, com a senha
 * inicial de TEAM_INITIAL_PASSWORD (variável do Render, nunca no código).
 * Quem já existe (mesmo desativado) não é alterado. Sem a variável, não faz nada.
 */
export async function bootstrapTeam(
  prisma: PrismaClient,
  password: string | undefined,
  team = INITIAL_TEAM,
): Promise<string[]> {
  if (!password) return [];
  if (password.length < 8) throw new Error("TEAM_INITIAL_PASSWORD precisa ter pelo menos 8 caracteres");
  const created: string[] = [];
  let hash: string | null = null;
  for (const member of team) {
    const email = member.email.trim().toLowerCase();
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) continue;
    hash ??= await hashPassword(password);
    await prisma.user.create({ data: { name: member.name, email, passwordHash: hash, role: "AGENT" } });
    created.push(member.name);
  }
  return created;
}
