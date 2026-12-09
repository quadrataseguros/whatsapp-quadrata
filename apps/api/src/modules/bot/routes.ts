import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  botConfigSchema,
  businessHoursSchema,
  departmentSchema,
  holidaySchema,
  type Department,
  type Holiday,
} from "@wq/shared";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors.js";

const toDepartment = (d: { id: string; name: string; isDefault: boolean; active: boolean }): Department => ({
  id: d.id,
  name: d.name,
  isDefault: d.isDefault,
  active: d.active,
});

const toHoliday = (h: { id: string; date: Date; name: string }): Holiday => ({
  id: h.id,
  date: h.date.toISOString().slice(0, 10),
  name: h.name,
});

/** Departamentos, expediente, feriados e robô de triagem. */
export async function botRoutes(app: FastifyInstance) {
  const prisma = app.prisma;
  const bot = app.bot;
  app.addHook("preHandler", app.authenticate);

  const requireAdmin = (req: FastifyRequest) => {
    if (req.currentUser.role !== "ADMIN") throw forbidden();
  };

  // ------------------------------------------------------------ departamentos

  app.get("/departments", async () => {
    const rows = await prisma.department.findMany({ orderBy: [{ isDefault: "desc" }, { name: "asc" }] });
    return { departments: rows.map(toDepartment) };
  });

  async function ensureUniqueName(name: string, exceptId?: string) {
    const clash = await prisma.department.findFirst({
      where: { name: { equals: name, mode: "insensitive" }, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
    });
    if (clash) throw conflict(`Já existe o departamento ${name}`);
  }

  app.post("/departments", async (req, reply) => {
    requireAdmin(req);
    const input = departmentSchema.parse(req.body);
    await ensureUniqueName(input.name);
    const d = await prisma.department.create({ data: { name: input.name } });
    if (input.isDefault) await makeDefault(d.id);
    return reply.status(201).send({ department: toDepartment(await prisma.department.findUniqueOrThrow({ where: { id: d.id } })) });
  });

  async function makeDefault(id: string) {
    await prisma.$transaction([
      prisma.department.updateMany({ where: { NOT: { id } }, data: { isDefault: false } }),
      prisma.department.update({ where: { id }, data: { isDefault: true, active: true } }),
    ]);
  }

  app.put<{ Params: { id: string } }>("/departments/:id", async (req) => {
    requireAdmin(req);
    const input = departmentSchema.parse(req.body);
    const d = await prisma.department.findUnique({ where: { id: req.params.id } });
    if (!d) throw notFound("Departamento não encontrado");
    await ensureUniqueName(input.name, d.id);
    if (d.isDefault && input.active === false) throw badRequest("Escolha outro departamento padrão antes de desativar este");
    await prisma.department.update({
      where: { id: d.id },
      data: { name: input.name, ...(input.active !== undefined ? { active: input.active } : {}) },
    });
    if (input.isDefault) await makeDefault(d.id);
    return { department: toDepartment(await prisma.department.findUniqueOrThrow({ where: { id: d.id } })) };
  });

  app.delete<{ Params: { id: string } }>("/departments/:id", async (req) => {
    requireAdmin(req);
    const d = await prisma.department.findUnique({ where: { id: req.params.id } });
    if (!d) throw notFound("Departamento não encontrado");
    if (d.isDefault) throw conflict("Não dá para excluir o departamento padrão");
    await prisma.department.delete({ where: { id: d.id } });
    return { ok: true };
  });

  // ------------------------------------------------------------ expediente e feriados

  app.get("/business-hours", async () => {
    const [hours, holidays, open] = await Promise.all([
      bot.getHours(),
      prisma.holiday.findMany({ orderBy: { date: "asc" } }),
      bot.isOpen(),
    ]);
    return { hours, holidays: holidays.map(toHoliday), openNow: open };
  });

  app.put("/business-hours", async (req) => {
    requireAdmin(req);
    const hours = businessHoursSchema.parse(req.body);
    await bot.setHours(hours);
    return { hours, openNow: await bot.isOpen() };
  });

  app.post("/holidays", async (req, reply) => {
    requireAdmin(req);
    const input = holidaySchema.parse(req.body);
    const date = new Date(`${input.date}T00:00:00Z`);
    if (Number.isNaN(date.getTime())) throw badRequest("Data inválida");
    if (await prisma.holiday.findUnique({ where: { date } })) throw conflict("Já existe feriado nesta data");
    const h = await prisma.holiday.create({ data: { date, name: input.name } });
    return reply.status(201).send({ holiday: toHoliday(h) });
  });

  app.delete<{ Params: { id: string } }>("/holidays/:id", async (req) => {
    requireAdmin(req);
    const { count } = await prisma.holiday.deleteMany({ where: { id: req.params.id } });
    if (!count) throw notFound("Feriado não encontrado");
    return { ok: true };
  });

  // ------------------------------------------------------------ robô

  app.get("/bot", async (req) => {
    requireAdmin(req);
    const [config, numbers] = await Promise.all([
      bot.getConfig(),
      prisma.connection.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true, botEnabled: true } }),
    ]);
    return { config, numbers };
  });

  app.put("/bot", async (req) => {
    requireAdmin(req);
    const config = botConfigSchema.parse(req.body);
    const keys = config.options.map((o) => o.key);
    if (new Set(keys).size !== keys.length) throw badRequest("Cada opção precisa de um número diferente");
    const deptIds = config.options.map((o) => o.departmentId).filter((x): x is string => !!x);
    if (deptIds.length && (await prisma.department.count({ where: { id: { in: deptIds } } })) !== new Set(deptIds).size) {
      throw badRequest("Departamento não encontrado");
    }
    await bot.setConfig(config);
    return { config };
  });

  app.delete("/bot", async (req) => {
    requireAdmin(req);
    return { config: await bot.resetConfig() };
  });

  app.put<{ Params: { id: string } }>("/bot/numbers/:id", async (req) => {
    requireAdmin(req);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const c = await prisma.connection.findUnique({ where: { id: req.params.id } });
    if (!c) throw notFound("Número não encontrado");
    const updated = await prisma.connection.update({ where: { id: c.id }, data: { botEnabled: enabled } });
    return { number: { id: updated.id, name: updated.name, botEnabled: updated.botEnabled } };
  });
}
