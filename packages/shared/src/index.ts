import { z } from "zod";

export const ROLES = ["ADMIN", "AGENT"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: "Administrador",
  AGENT: "Atendente",
};

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: "E-mail inválido" }));

const password = z
  .string()
  .min(8, { message: "A senha precisa ter pelo menos 8 caracteres" })
  .max(128, { message: "A senha pode ter no máximo 128 caracteres" });

const name = z
  .string()
  .trim()
  .min(2, { message: "Informe o nome" })
  .max(100, { message: "Nome muito longo" });

export const loginSchema = z.object({
  email,
  password: z.string().min(1, { message: "Informe a senha" }),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const createUserSchema = z.object({
  name,
  email,
  password,
  role: z.enum(ROLES).default("AGENT"),
});
export type CreateUserInput = z.input<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: name.optional(),
    email: email.optional(),
    password: password.optional(),
    role: z.enum(ROLES).optional(),
    active: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nada para atualizar" });
export type UpdateUserInput = z.input<typeof updateUserSchema>;

export const changeOwnPasswordSchema = z.object({
  currentPassword: z.string().min(1, { message: "Informe a senha atual" }),
  newPassword: password,
});
export type ChangeOwnPasswordInput = z.input<typeof changeOwnPasswordSchema>;

/** Usuário como é exposto pela API (nunca inclui hash de senha). */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  createdAt: string;
}

export interface ApiError {
  error: string;
  details?: Record<string, string[]>;
}
