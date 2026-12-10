import type { FastifyInstance } from "fastify";
import { digisacConnectSchema } from "@wq/shared";
import { badRequest } from "../../lib/errors.js";

/** Importação do Digisac: só administradores. */
export async function digisacRoutes(app: FastifyInstance) {
  const svc = app.digisac;
  app.addHook("preHandler", app.requireAdmin);

  app.post("/digisac/import", async (req, reply) => {
    const parsed = digisacConnectSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Dados inválidos");
    reply.code(202);
    return { job: await svc.start(req.currentUser.id, parsed.data) };
  });

  app.get("/digisac/import/current", async () => ({ job: svc.latest() }));

  app.get<{ Params: { id: string } }>("/digisac/import/:id", async (req) => ({ job: svc.get(req.params.id) }));

  app.post<{ Params: { id: string } }>("/digisac/import/:id/stop", async (req) => ({ job: svc.stop(req.params.id) }));

  app.post<{ Params: { id: string } }>("/digisac/import/:id/apply", async (req) => ({ job: svc.apply(req.params.id) }));
}
