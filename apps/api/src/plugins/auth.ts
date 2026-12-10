import fastifyCookie from "@fastify/cookie";
import fastifyJwt from "@fastify/jwt";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Role } from "@wq/shared";
import { forbidden, unauthorized } from "../lib/errors.js";

export const SESSION_COOKIE = "wq_session";
export const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 horas, um turno de trabalho

export interface SessionUser {
  id: string;
  role: Role;
  name: string;
  email: string;
}

interface TokenPayload {
  sub: string;
  ver: number;
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: TokenPayload;
    user: TokenPayload;
  }
}

declare module "fastify" {
  interface FastifyRequest {
    currentUser: SessionUser;
  }
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    setSession: (reply: FastifyReply, user: { id: string; tokenVersion: number }) => Promise<void>;
    clearSession: (reply: FastifyReply) => void;
  }
}

const PRESENCE_WRITE_MS = 30_000;

export async function registerAuth(app: FastifyInstance, opts: { secret: string; secureCookie: boolean }) {
  await app.register(fastifyCookie);
  await app.register(fastifyJwt, {
    secret: opts.secret,
    cookie: { cookieName: SESSION_COOKIE, signed: false },
    sign: { expiresIn: SESSION_TTL_SECONDS },
  });

  const cookieOptions = {
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: opts.secureCookie,
  };

  app.decorateRequest("currentUser", null as unknown as SessionUser);

  app.decorate("setSession", async (reply: FastifyReply, user: { id: string; tokenVersion: number }) => {
    const token = await reply.jwtSign({ sub: user.id, ver: user.tokenVersion });
    reply.setCookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_TTL_SECONDS });
  });

  app.decorate("clearSession", (reply: FastifyReply) => {
    reply.clearCookie(SESSION_COOKIE, cookieOptions);
  });

  app.decorate("authenticate", async (req: FastifyRequest) => {
    let payload: TokenPayload;
    try {
      payload = await req.jwtVerify<TokenPayload>();
    } catch {
      throw unauthorized();
    }
    // Confere no banco a cada requisição: usuário desativado ou com senha
    // trocada perde o acesso na hora, sem esperar o token expirar.
    const user = await app.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.active || user.tokenVersion !== payload.ver) {
      throw unauthorized("Sua sessão expirou. Faça login novamente.");
    }
    req.currentUser = { id: user.id, role: user.role, name: user.name, email: user.email };
    // Presença para o painel "Agora": grava no máximo a cada 30 segundos.
    if (!user.lastSeenAt || Date.now() - user.lastSeenAt.getTime() > PRESENCE_WRITE_MS) {
      await app.prisma.user.update({ where: { id: user.id }, data: { lastSeenAt: new Date() } });
    }
  });

  app.decorate("requireAdmin", async (req: FastifyRequest, reply: FastifyReply) => {
    await app.authenticate(req, reply);
    if (req.currentUser.role !== "ADMIN") throw forbidden();
  });
}
