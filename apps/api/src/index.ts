import "dotenv/config";
import { buildApp } from "./app.js";
import { loadEnv } from "./env.js";
import { createPrisma } from "./lib/prisma.js";
import { bootstrapAdmin, bootstrapTeam } from "./modules/users/service.js";

const env = loadEnv();
const prisma = createPrisma(env.DATABASE_URL);
const app = await buildApp(env, prisma);

const admin = await bootstrapAdmin(prisma, {
  email: env.ADMIN_EMAIL,
  password: env.ADMIN_PASSWORD,
  name: env.ADMIN_NAME,
});
if (admin === "created") app.log.info("primeiro administrador criado a partir de ADMIN_EMAIL");
if (admin === "missing-env") app.log.warn("nenhum usuário no banco: defina ADMIN_EMAIL e ADMIN_PASSWORD");
const team = await bootstrapTeam(prisma, env.TEAM_INITIAL_PASSWORD);
if (team.length > 0) app.log.info({ atendentes: team }, "atendentes da equipe criados");

// Etapa 7: na primeira subida, monta os chamados a partir do histórico.
try {
  const botConfig = await app.bot.getConfig();
  const rebuilt = await app.inbox.tickets.backfillIfEmpty({ botWelcome: botConfig.welcome });
  if (rebuilt > 0) app.log.info({ tickets: rebuilt }, "chamados do histórico reconstruídos");
} catch (err) {
  app.log.error({ err }, "falha ao reconstruir os chamados do histórico");
}

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "encerrando");
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await app.listen({ port: env.PORT, host: env.HOST });

// Depois do servidor no ar: assume e reabre as conexões de WhatsApp.
void app.whatsapp.boot();
