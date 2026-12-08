import type { PublicUser } from "@wq/shared";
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
