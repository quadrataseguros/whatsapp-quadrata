import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ArenaEmbed } from "@wq/shared";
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

/**
 * Arena dentro do Dashboard: devolve o endereço do quadro com a sessão da pessoa logada.
 * Administrador vê tudo (master); atendente ligado a uma vendedora vê como ela; os demais, só o placar (monitor).
 */
export async function arenaEmbedRoutes(app: FastifyInstance) {
  app.get("/arena/embed", { preHandler: app.authenticate }, async (req, reply): Promise<ArenaEmbed> => {
    if (!app.arena.configured) return { available: false };
    const user = await app.prisma.user.findUniqueOrThrow({ where: { id: req.currentUser.id } });
    const who =
      user.role === "ADMIN"
        ? ({ role: "master" } as const)
        : user.arenaSeller
          ? ({ role: "equipe", vendedora: user.arenaSeller } as const)
          : ({ role: "monitor" } as const);
    let token: string;
    try {
      token = await app.arena.embedSession(who);
    } catch (err) {
      req.log.warn({ err }, "arena: não consegui abrir a sessão do painel");
      return reply.code(502).send({ error: "A Arena não respondeu. Tente de novo em instantes." });
    }
    reply.header("cache-control", "no-store");
    const base = app.arena.baseUrl!;
    return { available: true, role: who.role, url: `${base}/embed#t=${encodeURIComponent(token)}` };
  });
}
