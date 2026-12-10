import type { FastifyInstance } from "fastify";
import { statsListQuerySchema, statsQuerySchema, statsSettingsSchema } from "@wq/shared";
import { badRequest } from "../../lib/errors.js";
import { toCsv, toXlsx } from "./export.js";

/** Estatísticas de atendimento: só administradores. */
export async function statsRoutes(app: FastifyInstance) {
  const stats = app.stats;
  app.addHook("preHandler", app.requireAdmin);

  const parseQuery = (raw: unknown) => {
    const parsed = statsQuerySchema.safeParse(raw);
    if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Filtros inválidos");
    // Período muito longo deixa a tela lenta.
    const days = (Date.parse(parsed.data.to) - Date.parse(parsed.data.from)) / 86_400_000;
    if (days > 370) throw badRequest("Escolha um período de até 1 ano");
    return parsed.data;
  };

  app.get("/stats/summary", async (req) => stats.summary(parseQuery(req.query)));

  app.get("/stats/tickets", async (req) => {
    const q = parseQuery(req.query);
    const parsed = statsListQuerySchema.safeParse(req.query);
    if (!parsed.success) throw badRequest("Indicador inválido");
    return { tickets: await stats.list(q, parsed.data.metric) };
  });

  app.get<{ Querystring: { format?: string } }>("/stats/export", async (req, reply) => {
    const q = parseQuery(req.query);
    const format = req.query.format === "xlsx" ? "xlsx" : req.query.format === "csv" ? "csv" : null;
    if (!format) throw badRequest("Formato inválido (use csv ou xlsx)");
    const rows = await stats.exportRows(q);
    const name = `chamados_${q.from}_a_${q.to}.${format}`;
    reply.header("Content-Disposition", `attachment; filename="${name}"`);
    if (format === "csv") {
      return reply.type("text/csv; charset=utf-8").send(toCsv(rows));
    }
    const buffer = await toXlsx(rows, await stats.summary(q));
    return reply.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").send(buffer);
  });

  app.get("/stats/now", async () => stats.now());

  app.get("/stats/aged", async () => stats.aged());

  app.get("/stats/settings", async () => stats.getSettings());

  app.put("/stats/settings", async (req) => {
    const parsed = statsSettingsSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Dados inválidos");
    return stats.setSettings(parsed.data);
  });
}
