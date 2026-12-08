# CLAUDE.md

Regras permanentes para quem programa neste repositório (pessoas e o Claude Code).

## Fonte de verdade
- O `PROJETO.md` é a referência de escopo, regras e ordem de desenvolvimento. Leia antes de começar.
- Se um pedido conflitar com o `PROJETO.md`, pergunte antes de decidir.
- Antes de começar qualquer etapa, mostre o plano dela e espere aprovação.
- Não implemente funcionalidades fora do escopo do MVP.

## Conexão com o WhatsApp
- Conexão por QR Code (aparelho vinculado) com a biblioteca Baileys. Não usa a Cloud API da Meta.
- Toda a comunicação com o WhatsApp passa pela interface `WhatsAppProvider`, para permitir trocar de provedor depois.
- Cada número roda em um único processo por vez.
- Sem disparo em massa no MVP.

## Código
- TypeScript em tudo. Nomes de variáveis, funções e arquivos em inglês.
- Textos da interface, mensagens de erro da API e logs em português do Brasil.
- Fuso horário: America/Sao_Paulo.
- Validação de entrada com zod, com os schemas em `packages/shared` quando usados pelo painel e pela API.

## Segurança
- Nunca coloque tokens, senhas ou chaves no código nem em arquivos versionados. Use `.env.example` só com os nomes.
- Senhas com argon2. Credenciais da sessão do WhatsApp criptografadas no banco.
- Nunca registre em log cookies, senhas, credenciais de sessão ou conteúdo de mensagens.
- Toda rota da API exige login, exceto `/api/auth/login` e `/health`.

## Testes
- Testes para regras críticas: permissões por perfil, criptografia da sessão, deduplicação de mensagens e opt-in.
- `npm test` precisa passar antes de abrir pull request.

## Ao terminar cada etapa
- Atualize o README com o que foi feito e como testar.
- Não altere o Digisac nem o número 11 4782 0888 sem confirmação explícita.
