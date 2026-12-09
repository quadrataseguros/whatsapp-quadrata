-- Resposta rápida /app: convite para o app Quadrata (não altera se o atalho já existir).
INSERT INTO "quick_replies" ("id", "shortcut", "text", "updated_at") VALUES (
  gen_random_uuid()::text,
  'app',
  E'Olá, {nome}! Convido você para uma experiência incrível de atendimento ✨\n\nNo app Quadrata você tem suas apólices, boletos, sinistros e a assistência 24h na palma da mão, a qualquer hora:\n👉 https://app.quadratadigital.com.br/app\n\n• *Entrar:* pessoa física usa o CPF e a data de nascimento. Empresa usa o CNPJ e o e-mail cadastrado.\n• *Primeiro acesso no aparelho:* o app pede o seu código de cliente (4 números e 1 letra). Se não tiver, toque em "Perdi meu código: enviar de novo".\n• *Instalar no celular:* na tela inicial aparece o convite "Adicione a Quadrata na tela inicial do seu celular".',
  CURRENT_TIMESTAMP
) ON CONFLICT ("shortcut") DO NOTHING;
