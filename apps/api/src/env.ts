import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL é obrigatória"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET precisa ter pelo menos 32 caracteres"),
  ENCRYPTION_KEY: z.string().min(32, "ENCRYPTION_KEY precisa ter pelo menos 32 caracteres"),
  /** Tentativas de login por minuto, por IP. */
  LOGIN_RATE_LIMIT: z.coerce.number().int().positive().default(10),
  ADMIN_EMAIL: z.string().optional(),
  ADMIN_PASSWORD: z.string().optional(),
  ADMIN_NAME: z.string().default("Administrador"),
  /** Senha inicial da equipe cadastrada automaticamente (cada um troca em "Minha conta"). */
  TEAM_INITIAL_PASSWORD: z.string().optional(),
  /** Endereço da Arena (painel de metas), ex.: https://arena-quadrata.onrender.com. Vazio = não envia. */
  ARENA_URL: z.url({ message: "ARENA_URL precisa ser um endereço https://" }).optional().or(z.literal("").transform(() => undefined)),
  /** Chave INTEGRACAO_KEY da Arena. */
  ARENA_INTEGRATION_KEY: z.string().optional(),
  /** Endereço do APP QUADRATA (Caixa Mágica), ex.: https://app.quadratadigital.com.br. Vazio = a caixa de PDF fica desligada. */
  CAIXA_MAGICA_URL: z.url({ message: "CAIXA_MAGICA_URL precisa ser um endereço https://" }).optional().or(z.literal("").transform(() => undefined)),
  /** Mesmo valor de CAIXA_MAGICA_TOKEN do APP QUADRATA. */
  CAIXA_MAGICA_TOKEN: z.string().optional(),
  /** Pasta do painel React já compilado. Vazio = não serve o painel. */
  WEB_DIST_DIR: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Variáveis de ambiente inválidas:\n${problems}`);
  }
  return parsed.data;
}
