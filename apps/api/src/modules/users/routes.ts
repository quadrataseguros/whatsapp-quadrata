import type { FastifyInstance } from "fastify";
import { createUserSchema, updateUserSchema } from "@wq/shared";
import { badRequest, conflict, notFound } from "../../lib/errors.js";
import { hashPassword } from "../../lib/password.js";
import { toPublicUser } from "./service.js";

export async function userRoutes(app: FastifyInstance) {
  const prisma = app.prisma;
  app.addHook("preHandler", app.requireAdmin);

  app.get("/users", async () => {
    const users = await prisma.user.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] });
    return { users: users.map(toPublicUser) };
  });

  app.post("/users", async (req, reply) => {
    const input = createUserSchema.parse(req.body);
    const exists = await prisma.user.findUnique({ where: { email: input.email } });
    if (exists) throw conflict("Já existe um usuário com este e-mail");
    const user = await prisma.user.create({
      data: {
        name: input.name,
        email: input.email,
        role: input.role,
        passwordHash: await hashPassword(input.password),
      },
    });
    req.log.info({ userId: user.id, by: req.currentUser.id }, "usuário criado");
    return reply.status(201).send({ user: toPublicUser(user) });
  });

  app.patch<{ Params: { id: string } }>("/users/:id", async (req) => {
    const input = updateUserSchema.parse(req.body);
    const target = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!target) throw notFound("Usuário não encontrado");

    const isSelf = target.id === req.currentUser.id;
    if (isSelf && input.active === false) throw badRequest("Você não pode desativar o próprio usuário");
    if (isSelf && input.role && input.role !== "ADMIN") {
      throw badRequest("Você não pode remover o próprio perfil de administrador");
    }

    const losesAdmin =
      target.role === "ADMIN" && target.active && (input.active === false || (input.role && input.role !== "ADMIN"));
    if (losesAdmin) {
      const activeAdmins = await prisma.user.count({ where: { role: "ADMIN", active: true } });
      if (activeAdmins <= 1) throw badRequest("É preciso manter pelo menos um administrador ativo");
    }

    if (input.email && input.email !== target.email) {
      const exists = await prisma.user.findUnique({ where: { email: input.email } });
      if (exists) throw conflict("Já existe um usuário com este e-mail");
    }

    // Senha trocada ou usuário desativado: derruba as sessões abertas dele.
    const revokeSessions = input.password !== undefined || input.active === false;

    const user = await prisma.user.update({
      where: { id: target.id },
      data: {
        name: input.name,
        email: input.email,
        role: input.role,
        active: input.active,
        arenaSeller: input.arenaSeller,
        ...(input.password ? { passwordHash: await hashPassword(input.password) } : {}),
        ...(revokeSessions ? { tokenVersion: { increment: 1 } } : {}),
      },
    });
    // Ligou a pessoa a uma vendedora da Arena: reenvia as vendas dela que tinham falhado por isso.
    if (input.arenaSeller && input.arenaSeller !== target.arenaSeller) await app.arena.retryFailed({ ownerId: user.id });
    req.log.info(
      { userId: user.id, by: req.currentUser.id, fields: Object.keys(input).filter((k) => k !== "password") },
      "usuário atualizado",
    );
    return { user: toPublicUser(user) };
  });
}
