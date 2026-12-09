-- AlterTable
ALTER TABLE "connections" ADD COLUMN     "bot_enabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "bot_menu_at" TIMESTAMP(3),
ADD COLUMN     "department_id" TEXT;

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "is_bot" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "departments" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "holidays" (
    "id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "holidays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "departments_name_key" ON "departments"("name");

-- CreateIndex
CREATE UNIQUE INDEX "holidays_date_key" ON "holidays"("date");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Departamentos iguais aos do Digisac (RECEPÇÃO / TRIAGEM é o padrão).
INSERT INTO "departments" ("id", "name", "is_default") VALUES
  (gen_random_uuid()::text, 'RECEPÇÃO / TRIAGEM', true),
  (gen_random_uuid()::text, 'SEGURO NOVO', false),
  (gen_random_uuid()::text, 'PLANOS DE SAÚDE', false),
  (gen_random_uuid()::text, 'ASSISTÊNCIA/GUINCHO/SINISTRO', false),
  (gen_random_uuid()::text, 'PAGAMENTO/FINANCEIRO', false),
  (gen_random_uuid()::text, 'RENOVAÇÃO DE SEGURO', false),
  (gen_random_uuid()::text, 'OUTROS ASSUNTOS', false);

-- Feriados nacionais de dez/2026 a dez/2027 (o robô trata como fora do expediente).
INSERT INTO "holidays" ("id", "date", "name") VALUES
  (gen_random_uuid()::text, '2026-12-25', 'Natal'),
  (gen_random_uuid()::text, '2027-01-01', 'Confraternização Universal'),
  (gen_random_uuid()::text, '2027-02-08', 'Carnaval'),
  (gen_random_uuid()::text, '2027-02-09', 'Carnaval'),
  (gen_random_uuid()::text, '2027-03-26', 'Sexta-feira Santa'),
  (gen_random_uuid()::text, '2027-04-21', 'Tiradentes'),
  (gen_random_uuid()::text, '2027-05-01', 'Dia do Trabalho'),
  (gen_random_uuid()::text, '2027-05-27', 'Corpus Christi'),
  (gen_random_uuid()::text, '2027-09-07', 'Independência do Brasil'),
  (gen_random_uuid()::text, '2027-10-12', 'Nossa Senhora Aparecida'),
  (gen_random_uuid()::text, '2027-11-02', 'Finados'),
  (gen_random_uuid()::text, '2027-11-15', 'Proclamação da República'),
  (gen_random_uuid()::text, '2027-11-20', 'Consciência Negra'),
  (gen_random_uuid()::text, '2027-12-25', 'Natal');

-- Conversas que já existiam ficam no departamento padrão.
UPDATE "conversations" SET "department_id" = (SELECT "id" FROM "departments" WHERE "is_default" LIMIT 1) WHERE "department_id" IS NULL;
