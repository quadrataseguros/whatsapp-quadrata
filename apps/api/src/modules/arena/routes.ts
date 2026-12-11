import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { arenaSettingsSchema } from "@wq/shared";

const retrySchema = z.object({ dealId: z.guid().optional() });

/** Arena (painel de metas): interruptor e fila de envio. Só administrador. */
export async function arenaRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.requireAdmin);

  app.get("/integrations/arena", async () => app.arena.status());

  app.put("/integrations/arena", async (req) => {
    const { enabled } = arenaSettingsSchema.parse(req.body);
    await app.arena.setEnabled(enabled);
    await app.prisma.event.create({
      data: {
        type: enabled ? "ARENA_ENABLED" : "ARENA_DISABLED",
        entity: "integration",
        entityId: "arena",
        authorId: req.currentUser.id,
        data: { actorName: req.currentUser.name },
      },
    });
    return app.arena.status();
  });

  app.post("/integrations/arena/retry", async (req) => {
    const { dealId } = retrySchema.parse(req.body ?? {});
    const count = await app.arena.retryFailed({ dealId });
    return { count };
  });
}
