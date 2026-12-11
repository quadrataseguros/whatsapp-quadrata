import { existsSync } from "node:fs";
import path from "node:path";
import pino from "pino";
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
import { connectionRoutes } from "./modules/connections/routes.js";
import { Encryptor } from "./lib/crypto.js";
import { WhatsAppManager } from "./modules/whatsapp/manager.js";
import type { ProviderFactory } from "./modules/whatsapp/provider.js";
import { InboxService } from "./modules/inbox/service.js";
import { inboxRoutes } from "./modules/inbox/routes.js";
import { quickReplyRoutes } from "./modules/inbox/quick-replies.js";
import { contactRoutes } from "./modules/contacts/routes.js";
import { pipelineRoutes } from "./modules/pipeline/routes.js";
import { BotService } from "./modules/bot/service.js";
import { botRoutes } from "./modules/bot/routes.js";
import { StatsService } from "./modules/stats/service.js";
import { statsRoutes } from "./modules/stats/routes.js";
import { DigisacImportService } from "./modules/digisac/service.js";
import { digisacRoutes } from "./modules/digisac/routes.js";
import { integrationRoutes } from "./modules/integrations/routes.js";
import fastifyMultipart from "@fastify/multipart";
import { ArenaSync, type FetchLike } from "./modules/arena/service.js";
import { arenaEmbedRoutes, arenaRoutes } from "./modules/arena/routes.js";
import { ProposalSync, type FetchLike as ProposalFetch } from "./modules/proposals/service.js";
import { proposalRoutes } from "./modules/proposals/routes.js";

declare module "fastify" {
  interface FastifyInstance {
    prisma: PrismaClient;
    loginRateLimit: number;
    whatsapp: WhatsAppManager;
    inbox: InboxService;
    bot: BotService;
    stats: StatsService;
    digisac: DigisacImportService;
    arena: ArenaSync;
    proposals: ProposalSync;
  }
}

export interface BuildOptions {
  /** Substitui o Baileys nos testes. */
  providerFactory?: ProviderFactory;
  /** Substitui o fetch da Arena nos testes. */
  arenaFetch?: FetchLike;
  /** Substitui o fetch da Caixa Mágica nos testes. */
  caixaMagicaFetch?: ProposalFetch;
}

export async function buildApp(env: Env, prisma: PrismaClient, opts: BuildOptions = {}): Promise<FastifyInstance> {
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

  const whatsappLogger = env.NODE_ENV === "test" ? pino({ level: "silent" }) : WhatsAppManager.defaultLogger();
  const whatsapp = new WhatsAppManager(
    prisma,
    new Encryptor(env.ENCRYPTION_KEY),
    whatsappLogger,
    env.DATABASE_URL,
    opts.providerFactory,
  );
  app.decorate("whatsapp", whatsapp);
  const inbox = new InboxService(prisma, whatsapp, whatsappLogger);
  whatsapp.messageHandler = (connectionId, msg) => inbox.recordIncoming(connectionId, msg);
  whatsapp.deliveryHandler = (externalId, status) => inbox.updateDelivery(externalId, status);
  whatsapp.changeHandler = (_connectionId, change) => inbox.applyChange(change);
  app.decorate("inbox", inbox);
  const bot = new BotService(prisma, inbox, whatsappLogger);
  inbox.bot = bot;
  app.decorate("bot", bot);
  app.decorate("stats", new StatsService(prisma));
  app.decorate("digisac", new DigisacImportService(prisma, whatsappLogger));
  const arena = new ArenaSync(
    prisma,
    whatsappLogger,
    { url: env.ARENA_URL, key: env.ARENA_INTEGRATION_KEY },
    opts.arenaFetch,
    env.NODE_ENV !== "test",
  );
  app.decorate("arena", arena);
  if (env.NODE_ENV !== "test") arena.start();
  const proposals = new ProposalSync(
    prisma,
    new Encryptor(env.ENCRYPTION_KEY),
    whatsappLogger,
    { url: env.CAIXA_MAGICA_URL, token: env.CAIXA_MAGICA_TOKEN },
    opts.caixaMagicaFetch,
    env.NODE_ENV !== "test",
  );
  app.decorate("proposals", proposals);
  if (env.NODE_ENV !== "test") proposals.start();
  app.addHook("onClose", async () => {
    await proposals.stop();
    await arena.stop();
    await whatsapp.shutdown();
  });
  registerErrorHandler(app);

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:"],
        // blob: = ouvir o áudio gravado no microfone antes de enviar.
        mediaSrc: ["'self'", "blob:"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'"],
        // Arena embutida no Dashboard (iframe).
        ...(env.ARENA_URL ? { frameSrc: ["'self'", new URL(env.ARENA_URL).origin] } : {}),
      },
    },
  });
  await app.register(fastifyRateLimit, { global: false });
  await app.register(fastifyMultipart, { limits: { fileSize: 16 * 1024 * 1024, files: 1 } });
  await registerAuth(app, { secret: env.JWT_SECRET, secureCookie: env.NODE_ENV === "production" });

  app.get("/health", async () => {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true };
  });

  await app.register(
    async (api) => {
      await api.register(authRoutes);
      await api.register(userRoutes);
      await api.register(connectionRoutes);
      await api.register(inboxRoutes);
      await api.register(quickReplyRoutes);
      await api.register(contactRoutes);
      await api.register(pipelineRoutes);
      await api.register(botRoutes);
      await api.register(statsRoutes);
      await api.register(digisacRoutes);
      await api.register(integrationRoutes);
      await api.register(arenaRoutes);
      await api.register(arenaEmbedRoutes);
      await api.register(proposalRoutes);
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
