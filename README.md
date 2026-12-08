# Quadrata Atendimento (whatsapp-quadrata)

Sistema interno de atendimento pelo WhatsApp da Quadrata Seguros: um número, vários atendentes.
Substitui o Digisac. Escopo completo e regras no [PROJETO.md](PROJETO.md).

## Situação

| Etapa | O que entrega | Situação |
|---|---|---|
| 1. Base e atendentes | Monorepo, banco, login, perfis, cadastro de atendentes, deploy no Render | ✅ pronta |
| 2. Conexão por QR Code | Conectar o número, status, reconexão, sessão salva no banco | a fazer |
| 3. Inbox compartilhada | Receber e enviar mensagens, atribuir e transferir conversas | a fazer |
| 4. Completar o MVP | Contatos, tags, funil Kanban, notificações, histórico | a fazer |

### O que a etapa 1 entrega
- Login com e-mail e senha (sessão em cookie httpOnly de 12 horas).
- Dois perfis: **Administrador** e **Atendente**.
- Tela **Atendentes** (só administrador): cadastrar, editar, redefinir senha, promover a administrador, desativar e reativar.
- Desativar um atendente ou trocar a senha dele derruba a sessão aberta na hora.
- Tela **Minha conta**: cada usuário troca a própria senha.
- Proteções: não é possível desativar a si mesmo nem ficar sem administrador; limite de 10 tentativas de login por minuto.
- O primeiro administrador é criado automaticamente a partir de `ADMIN_EMAIL` e `ADMIN_PASSWORD` quando o banco está vazio.

## Estrutura

```
apps/api        Backend Fastify + Prisma (serve também o painel em produção)
apps/web        Painel React + Vite + Tailwind
packages/shared Validações (zod) e tipos usados pelo painel e pela API
```

## Rodar no computador

Requisitos: Node 22+ e Docker (ou um PostgreSQL local).

```bash
docker compose up -d                 # sobe o Postgres
cp .env.example apps/api/.env        # preencha JWT_SECRET (32+ caracteres), ADMIN_EMAIL e ADMIN_PASSWORD
npm install
npm run db:deploy                    # cria as tabelas
npm run dev                          # API em :3000 e painel em http://localhost:5173
```

Entre no painel com o `ADMIN_EMAIL` e `ADMIN_PASSWORD` que você definiu.

## Testes

```bash
createdb whatsapp_test   # uma vez (ou crie pelo Docker)
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/whatsapp_test npm run db:deploy
npm test
```

Os testes usam o banco `whatsapp_test` (ou `TEST_DATABASE_URL`) e apagam os dados dele a cada teste.

## Deploy no Render

1. No Render: **New > Blueprint** e escolha este repositório. O `render.yaml` cria o serviço web e o banco.
2. Preencha `ADMIN_EMAIL` e `ADMIN_PASSWORD` quando o Render pedir.
3. Cada push na branch `main` faz deploy automático. As migrações do banco rodam antes de subir a nova versão.

O serviço usa o plano pago **Starter**, porque a conexão do WhatsApp precisa ficar sempre ligada.
