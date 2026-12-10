-- O opt-in saiu do sistema: a equipe pode iniciar conversa com qualquer contato.
ALTER TABLE "contacts" DROP COLUMN "opt_in",
DROP COLUMN "opt_in_at",
DROP COLUMN "opt_in_source";
