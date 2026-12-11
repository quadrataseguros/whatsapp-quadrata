import type { FastifyInstance } from "fastify";
import { buildApp, type BuildOptions } from "../src/app.js";
import { loadEnv } from "../src/env.js";
import { createPrisma, type PrismaClient } from "../src/lib/prisma.js";
import { hashPassword } from "../src/lib/password.js";

export interface Ctx {
  app: FastifyInstance;
  prisma: PrismaClient;
}

export async function setupApp(opts: BuildOptions = {}): Promise<Ctx> {
  const env = loadEnv();
  const prisma = createPrisma(env.DATABASE_URL);
  const app = await buildApp(env, prisma, opts);
  await app.ready();
  return { app, prisma };
}

export async function resetDb(prisma: PrismaClient) {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE "users", "connections", "whatsapp_auth", "contacts", "conversations", "messages", "media", "events", "quick_replies", "tags", "contact_tags", "deals", "settings", "message_versions", "message_reactions", "tickets", "integration_keys", "integration_requests", "arena_outbox", "proposal_uploads" RESTART IDENTITY CASCADE`);
}

export async function createUser(
  prisma: PrismaClient,
  data: { email: string; password?: string; role?: "ADMIN" | "AGENT"; name?: string; active?: boolean },
) {
  return prisma.user.create({
    data: {
      name: data.name ?? data.email.split("@")[0]!,
      email: data.email,
      role: data.role ?? "AGENT",
      active: data.active ?? true,
      passwordHash: await hashPassword(data.password ?? "senha-segura-1"),
    },
  });
}

/** Faz login e devolve o cookie de sessão para usar nas próximas requisições. */
export async function login(app: FastifyInstance, email: string, password = "senha-segura-1") {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });
  if (res.statusCode !== 200) throw new Error(`login falhou: ${res.statusCode} ${res.body}`);
  const cookie = res.cookies.find((c) => c.name === "wq_session");
  if (!cookie) throw new Error("cookie de sessão ausente");
  return `wq_session=${cookie.value}`;
}
