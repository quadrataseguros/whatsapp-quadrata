# Projeto: Sistema de Atendimento WhatsApp (substituição do Digisac)

Cliente: Quadrata Seguros / Quadrata Corretora de Seguros
Responsável técnico: a definir
Documento de referência para o Claude Code. Leia inteiro antes de escrever código.

---

## 1. Objetivo

Criar um sistema interno próprio para atendimento de clientes pelo WhatsApp, substituindo o Digisac atualmente em uso. O sistema deve permitir que atendentes recebam e respondam conversas de WhatsApp de forma compartilhada, organizem clientes em um funil de vendas e mantenham o histórico de contatos.

Não é um sistema para clientes finais. Uso exclusivo da equipe interna.

---

## 2. Contexto e decisões já tomadas

- **Situação atual:** a Quadrata usa o Digisac (SaaS de atendimento WhatsApp). Ele tem 2 conexões cadastradas.
- **Decisão:** substituir o Digisac por sistema próprio.
- **Estratégia de migração em 3 fases:**
  1. **Fase 1 (desenvolvimento e validação):** usar o número **+55 11 93803 5700** (QUADRATA SEGUROS-Digital), que está desconectado no Digisac. O Digisac continua operando normalmente.
  2. **Fase 2 (validação com a equipe):** testes internos, carga, desconexões e transferência entre atendentes.
  3. **Fase 3 (troca):** migrar o número **+55 11 4782 0888** (QUADRATA CORRETORA DE SEGUROS, "Atendimento 24h - Menu Vendas"), que hoje está ativo no Digisac. Só acontece quando tudo estiver validado, em horário de pouco movimento, com plano de volta.
- **Canal de conexão (decisão revisada em 08/12/2026):** conexão por **QR Code como aparelho vinculado** (mesmo modelo do WhatsApp Web e do Digisac), usando a biblioteca **Baileys**. O WhatsApp Business comum continua instalado e funcionando no celular. Não usa a WhatsApp Business Cloud API da Meta e não exige verificação da empresa na Meta.
- **Risco aceito pelo cliente:** não é um canal oficial da Meta, então existe risco de bloqueio do número. Para reduzir o risco: nada de disparo em massa para quem não iniciou contato, respeitar opt-in e manter volume de envio compatível com atendimento humano.
- **Preparar para o futuro:** o código de envio e recebimento fica atrás de uma interface de "provedor" (`WhatsAppProvider`), para permitir trocar para a Cloud API oficial sem reescrever a inbox.

---

## 3. Escopo do MVP (primeira versão)

### Incluído
1. **Autenticação e usuários**
   - Login com e-mail e senha.
   - Perfis: administrador e atendente.
   - Administrador gerencia usuários e conexões.
2. **Conexões de WhatsApp**
   - Cadastro de números e conexão pela leitura de QR Code no celular (aparelho vinculado).
   - Credenciais da sessão armazenadas no banco, criptografadas.
   - Status da conexão visível (conectada, aguardando QR Code, desconectada, erro) e reconexão automática.
   - Suporte a mais de um número.
3. **Recebimento de mensagens**
   - Recebe mensagens e status de entrega (enviada, entregue, lida, falhou) pela sessão.
   - Grava toda mensagem recebida antes de qualquer outro processamento, para não perder mensagens.
   - Trata mensagens duplicadas pelo id da mensagem do WhatsApp.
4. **Inbox (conversas)**
   - Lista de conversas por conexão, com filtros: minhas, não atribuídas, arquivadas.
   - Atribuição manual e transferência entre atendentes.
   - Histórico completo da conversa, incluindo mídia (imagem, áudio, documento).
   - Envio de texto, imagem, áudio e documento.
   - Notas internas na conversa, não enviadas ao cliente.
5. **Respostas rápidas**
   - Textos prontos cadastrados pela equipe, inseridos na conversa com um atalho. (Substitui os templates da Meta, que não se aplicam à conexão por QR Code.)
6. **Contatos**
   - Cadastro com nome, telefone (formato E.164), e-mail, observações.
   - Tags para classificar contatos.
   - Registro de opt-in (consentimento para receber mensagens).
   - Histórico de interações por contato.
7. **Funil de vendas**
   - Etapas configuráveis (ex.: Novo lead, Em cotação, Proposta enviada, Fechado, Perdido).
   - Cada contato/negócio em uma etapa, com responsável e valor opcional.
   - Visualização em quadro Kanban (arrastar entre etapas).
8. **Notificações**
   - Aviso ao atendente quando chega mensagem em conversa atribuída a ele ou não atribuída.
9. **Histórico de eventos**
   - Registro de ações relevantes: atribuição, transferência, mudança de etapa, conexão e desconexão de número.

### Fora do MVP (fase posterior)
- Campanhas de disparo em massa com agendamento.
- Chatbot e menus automáticos (o "Atendimento 24h - Menu Vendas" do Digisac será reproduzido numa fase posterior).
- Gestão de grupos do WhatsApp.
- Relatórios avançados e dashboards.
- Integrações com CRM ou corretoras externas.
- App mobile nativo.
- Migração automática de histórico do Digisac (depende da exportação disponível na ferramenta atual).

---

## 4. Requisitos não funcionais

- **Segurança:** senhas com hash (bcrypt ou argon2). Credenciais da sessão do WhatsApp criptografadas em repouso, nunca expostas no frontend. Todas as rotas da API autenticadas, exceto login e verificação de saúde.
- **LGPD:** registrar base legal e data de opt-in por contato. Permitir exclusão e exportação dos dados de um contato. Não registrar dados sensíveis além do necessário.
- **Confiabilidade:** nenhuma mensagem recebida pode ser perdida. Mensagem recebida é gravada no banco antes de qualquer outro processamento. Envios que falham são retentados com limite e registrados.
- **Logs:** registrar erros e eventos relevantes, sem expor tokens ou conteúdo sensível.
- **Desempenho:** lista de conversas e abertura de uma conversa devem responder em menos de 1 segundo para o volume previsto (dezenas de atendentes, milhares de contatos).
- **Idioma:** interface e mensagens em português do Brasil. Fuso horário: America/Sao_Paulo.

---

## 5. Stack técnica

| Camada | Tecnologia |
|---|---|
| Linguagem | TypeScript (backend e frontend) |
| Backend | Node.js + Fastify |
| Banco de dados | PostgreSQL com Prisma ORM |
| WhatsApp | Baileys (conexão por QR Code, aparelho vinculado) |
| Fila e background | fila em Postgres no início; BullMQ + Redis se o volume exigir |
| Frontend | React + Vite + Tailwind CSS |
| Autenticação | JWT em cookie httpOnly, ou sessão no banco |
| Testes | Vitest (unitários) e Playwright (fluxos principais) |
| Hospedagem | Render (ver seção 9). A conexão do WhatsApp precisa de serviço pago, sempre ligado |
| Código | GitHub, monorepo |

Se for usar Redis no BullMQ, provisionar um Key Value no Render. No início, uma fila no próprio PostgreSQL basta e reduz custo.

---

## 6. Estrutura do repositório

```
whatsapp-quadrata/
├── apps/
│   ├── api/                  # backend Fastify
│   │   ├── src/
│   │   │   ├── modules/
│   │   │   │   ├── auth/
│   │   │   │   ├── users/
│   │   │   │   ├── connections/    # números WhatsApp
│   │   │   │   ├── whatsapp/       # sessão Baileys, recebimento
│   │   │   │   ├── conversations/  # inbox
│   │   │   │   ├── messages/       # envio
│   │   │   │   ├── quick-replies/
│   │   │   │   ├── contacts/
│   │   │   │   ├── pipeline/       # funil e Kanban
│   │   │   │   └── events/         # histórico de eventos
│   │   │   ├── lib/                # criptografia, logger, prisma
│   │   │   ├── plugins/            # auth, erros, cors
│   │   │   └── server.ts
│   │   └── prisma/schema.prisma
│   ├── worker/               # (futuro) só se a conexão precisar sair do serviço web
│   └── web/                  # painel React
├── packages/
│   └── shared/               # tipos, validações (zod) compartilhados
├── CLAUDE.md                 # regras permanentes para o Claude Code
├── PROJETO.md                # este documento
├── docker-compose.yml        # Postgres local
├── render.yaml               # infraestrutura no Render
├── package.json
└── README.md
```

---

## 7. Modelo de dados (inicial)

- **User:** id, nome, e-mail, senha_hash, perfil (admin | atendente), ativo, criado_em.
- **Connection:** id, nome, phone_number (E.164), status, credenciais_sessao_criptografadas, criado_em.
- **Contact:** id, nome, telefone (E.164, único), email, observacoes, opt_in (bool), opt_in_em, opt_in_origem, criado_em.
- **Tag:** id, nome, cor. **ContactTag:** contact_id, tag_id.
- **Conversation:** id, connection_id, contact_id, status (aberta | arquivada), atribuido_a (user_id, opcional), ultima_mensagem_cliente_em, ultima_mensagem_em, criado_em.
- **Message:** id, conversation_id, direcao (entrada | saida), tipo (texto | imagem | audio | documento), conteudo, midia_url, wa_message_id (único), status (enviada | entregue | lida | falhou), autor_id (user, se saída), nota_interna (bool), criado_em.
- **QuickReply:** id, atalho, texto, criado_em.
- **PipelineStage:** id, nome, ordem.
- **Deal:** id, contact_id, stage_id, responsavel_id, valor (opcional), criado_em, atualizado_em.
- **Event:** id, tipo, entidade, entidade_id, autor_id, dados (json), criado_em.

Índices importantes: Message por (conversation_id, criado_em), Conversation por (connection_id, status, atribuido_a), Contact por telefone.

---

## 8. Regras da conexão por QR Code (obrigatórias)

1. **Sessão:** a sessão do Baileys fica salva no banco (criptografada), para sobreviver a deploys e reinícios sem pedir QR Code de novo.
2. **Um processo por número:** cada número conectado roda em um único processo por vez. Dois processos com a mesma sessão derrubam a conexão.
3. **Reconexão:** reconectar automaticamente em quedas; se o celular desvincular o aparelho, marcar como desconectado e pedir novo QR Code.
4. **Formato E.164:** telefones sempre normalizados (ex.: 5511938035700).
5. **Duplicadas:** usar o id da mensagem do WhatsApp como chave única.
6. **Status de mensagem:** atualizar Message.status a partir dos recibos de entrega e leitura.
7. **Volume de envio:** sem disparo em massa no MVP. Opt-in registrado antes de iniciar conversa com quem não escreveu primeiro.
8. **Mídia:** baixar a mídia recebida logo na chegada e armazenar.
9. **Celular:** o celular com o WhatsApp Business precisa entrar na internet de tempos em tempos (a cada 14 dias, no máximo), senão o WhatsApp desvincula os aparelhos.

---

## 9. Deploy no Render

Serviços (definidos em `render.yaml`):

- **Web Service `whatsapp-quadrata`:** Fastify. Serve a API em `/api` e o painel React no mesmo endereço (evita problemas de cookie entre domínios). Plano pago, sempre ligado.
- **PostgreSQL:** banco gerenciado.
- A conexão do WhatsApp (Baileys) roda dentro do serviço web enquanto houver uma única instância; se precisar escalar, vira um Background Worker separado.

Regras:
- Deploy automático a cada push na branch `main`.
- Variáveis de ambiente nunca no código. Usar o painel do Render ou `render.yaml` com `sync: false` para segredos.
- Migrações do Prisma rodam antes de subir a API (comando de build ou pré-deploy).

### Variáveis de ambiente
- `DATABASE_URL`
- `JWT_SECRET`
- `ENCRYPTION_KEY` (criptografia das credenciais da sessão do WhatsApp)
- `ADMIN_EMAIL` e `ADMIN_PASSWORD` (primeiro administrador, criado no primeiro deploy)

---

## 10. Configuração do número

1. No painel, o administrador cria a conexão e abre o QR Code.
2. No celular: WhatsApp Business > Aparelhos conectados > Conectar aparelho > ler o QR Code.
3. O status muda para "conectado". O celular continua funcionando normalmente.

---

## 11. Critérios de aceite da Fase 1

- Número conectado por QR Code, com status visível e reconexão após reinício do servidor sem novo QR Code.
- Mensagem recebida no número aparece na inbox em até 3 segundos.
- Atendente responde e o cliente recebe.
- Conversa pode ser transferida entre dois atendentes, com registro no histórico.
- Status de entrega e leitura atualizam na tela.
- Contato pode ser criado, marcado com tag, movido no funil e ter opt-in registrado.
- Nenhuma credencial de sessão aparece em logs ou respostas da API.
- Painel e API funcionam no Render, com banco de dados persistente.

---

## 12. Ordem de desenvolvimento sugerida

1. Estrutura do monorepo, Docker Compose com Postgres, Prisma e migração inicial.
2. Autenticação, usuários e perfis.
3. Conexões WhatsApp por QR Code, sessão criptografada no banco e reconexão.
4. Recebimento de mensagens e mídia, com gravação imediata e deduplicação.
5. Inbox: lista, histórico, atribuição e transferência.
6. Envio de mensagens (texto e mídia).
7. Respostas rápidas.
8. Contatos, tags e opt-in.
9. Funil e Kanban.
10. Histórico de eventos e notificações.
11. Testes dos fluxos principais.
12. Deploy no Render e validação com a equipe.

Cada etapa deve ser concluída, testada e aprovada antes da próxima. Não avançar para a etapa seguinte sem validação.

---

## 13. Instruções para o Claude Code

- Siga este documento como fonte de verdade. Se algo estiver em conflito com o pedido de um momento, pergunte antes de decidir.
- Antes de começar qualquer etapa, mostre o plano dela e espere aprovação.
- Escreva código em português nas mensagens e textos da interface. Nomes de variáveis e funções em inglês.
- Não implemente funcionalidades fora do escopo do MVP.
- Não coloque tokens, senhas ou chaves no código nem em arquivos versionados. Use `.env.example` com nomes de variáveis, sem valores.
- Adicione testes para regras críticas: permissões por perfil, criptografia da sessão, deduplicação de mensagens e opt-in.
- Ao final de cada etapa, atualize o README com o que foi feito e como testar.
- Não execute comandos que alterem o Digisac ou o número 4782 sem confirmação explícita.

---

## 14. Pendências que dependem da Quadrata

- [x] Número 11 93803 5700 está no celular com WhatsApp Business (continua lá, conexão por QR Code).
- [ ] Repositório GitHub privado `whatsapp-quadrata` criado.
- [x] Conta no Render.
- [ ] Lista de respostas rápidas que a equipe usa.
- [ ] Exportação de contatos e histórico do Digisac, se houver.
- [ ] Lista de etapas do funil atual.
- [ ] Lista de atendentes e perfis.
- [ ] Data prevista para a troca do número 4782 (Fase 3).

---

## Primeiro comando para o Claude Code

> Leia o PROJETO.md inteiro. Crie o CLAUDE.md com as regras da seção 13, a estrutura de pastas da seção 6 e o plano da etapa 1 da seção 12 (monorepo, Docker Compose com Postgres, Prisma com migração inicial). Mostre o plano e espere minha aprovação antes de criar os arquivos.
