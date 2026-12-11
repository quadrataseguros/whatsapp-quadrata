import type { FastifyRequest } from "fastify";
import type { PrismaClient } from "../../lib/prisma.js";
import { unauthorized } from "../../lib/errors.js";
import { prefixOf, verifyKey } from "./keys.js";

/** Confere a chave de integração do cabeçalho `Authorization: Bearer wqk_...` (nunca cookie). */
export async function authenticateKey(prisma: PrismaClient, req: FastifyRequest) {
  const header = req.headers.authorization ?? "";
  const raw = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const prefix = prefixOf(raw);
  if (!prefix) throw unauthorized("Chave de integração ausente ou inválida");
  const key = await prisma.integrationKey.findUnique({ where: { prefix } });
  if (!key || key.revokedAt || !(await verifyKey(key.keyHash, raw))) {
    throw unauthorized("Chave de integração ausente ou inválida");
  }
  await prisma.integrationKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
  return key;
}
