import type { FastifyInstance } from "fastify";
import { changeOwnPasswordSchema, loginSchema } from "@wq/shared";
import { badRequest, unauthorized } from "../../lib/errors.js";
import { hashPassword, verifyPassword } from "../../lib/password.js";
import { toPublicUser } from "../users/service.js";

// Hash usado quando o e-mail não existe, para o tempo de resposta
// não revelar quais e-mails estão cadastrados.
let dummyHash: Promise<string> | undefined;

export async function authRoutes(app: FastifyInstance) {
  const prisma = app.prisma;

  app.post("/auth/login", { config: { rateLimit: { max: app.loginRateLimit, timeWindow: "1 minute" } } }, async (req, reply) => {
    const input = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: input.email } });
    dummyHash ??= hashPassword("senha-inexistente-para-tempo-constante");
    const ok = await verifyPassword(user?.passwordHash ?? (await dummyHash), input.password);
    if (!user || !ok) throw unauthorized("E-mail ou senha incorretos");
    if (!user.active) throw unauthorized("Usuário desativado. Fale com o administrador.");
    await app.setSession(reply, user);
    req.log.info({ userId: user.id }, "login");
    return { user: toPublicUser(user) };
  });

  app.post("/auth/logout", async (_req, reply) => {
    app.clearSession(reply);
    return { ok: true };
  });

  app.get("/auth/me", { preHandler: app.authenticate }, async (req) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.currentUser.id } });
    return { user: toPublicUser(user) };
  });

  app.post("/auth/password", { preHandler: app.authenticate }, async (req, reply) => {
    const input = changeOwnPasswordSchema.parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.currentUser.id } });
    if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
      throw badRequest("Senha atual incorreta");
    }
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(input.newPassword), tokenVersion: { increment: 1 } },
    });
    // Renova a sessão atual; as outras sessões do usuário caem.
    await app.setSession(reply, updated);
    return { ok: true };
  });
}
