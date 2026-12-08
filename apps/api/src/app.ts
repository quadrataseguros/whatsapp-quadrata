import { existsSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyHelmet from "@fastify/helmet";
import fastifyRateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import type { Env } from "./env.js";
import type { PrismaClient } from "./lib/prisma.js";
import { registerAuth } from "./plugins/auth.js";
import { registerErrorHandler } from "./plugins/errors.js";
import { authRoutes } from "./modules/auth/routes.js";
import { userRoutes } from "./modules/users/routes.js";

declare module "fastify" {
  interface FastifyInstance {
    prisma: PrismaClient;
    loginRateLimit: number;
  }
}

export async function buildApp(env: Env, prisma: PrismaClient): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: true,
    logger:
      env.NODE_ENV === "test"
        ? false
        : {
            level: env.NODE_ENV === "production" ? "info" : "debug",
            // Nunca registrar cookies, senhas ou cabeçalhos de autorização.
            redact: ["req.headers.cookie", "req.headers.authorization", "*.password", "*.passwordHash"],
          },
  });

  app.decorate("prisma", prisma);
  app.decorate("loginRateLimit", env.LOGIN_RATE_LIMIT);
  registerErrorHandler(app);

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'"],
      },
    },
  });
  await app.register(fastifyRateLimit, { global: false });
  await registerAuth(app, { secret: env.JWT_SECRET, secureCookie: env.NODE_ENV === "production" });

  app.get("/health", async () => {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true };
  });

  await app.register(
    async (api) => {
      await api.register(authRoutes);
      await api.register(userRoutes);
    },
    { prefix: "/api" },
  );

  // Painel React compilado, servido pelo mesmo endereço da API.
  const webDir = env.WEB_DIST_DIR ? path.resolve(env.WEB_DIST_DIR) : undefined;
  const serveWeb = !!webDir && existsSync(path.join(webDir, "index.html"));
  if (serveWeb) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false });
  }
  app.setNotFoundHandler((req, reply) => {
    // Rotas do painel (ex.: /atendentes) devolvem o index.html do React.
    if (serveWeb && req.method === "GET" && !req.url.startsWith("/api")) {
      return reply.type("text/html").sendFile("index.html");
    }
    return reply.status(404).send({ error: "Rota não encontrada" });
  });

  return app;
}
