# weZap (whatsapp-quadrata)

O weZap é o sistema interno de atendimento pelo WhatsApp da Quadrata Seguros: um número, vários atendentes.
Substitui o Digisac. Escopo completo e regras no [PROJETO.md](PROJETO.md).

## Situação

| Etapa | O que entrega | Situação |
|---|---|---|
| 1. Base e atendentes | Monorepo, banco, login, perfis, cadastro de atendentes, deploy no Render | ✅ pronta |
| 2. Conexão por QR Code | Conectar o número, status, reconexão, sessão salva no banco | ✅ pronta |
| 3. Inbox compartilhada | Receber e enviar mensagens, atribuir e transferir conversas | ✅ pronta |
| 4. Completar o MVP | Contatos, tags, funil Kanban, notificações, histórico | ✅ pronta |
| 5. Robô de triagem | Departamentos, expediente, feriados e menu automático fora do horário | ✅ pronta |
| 6. Ações na mensagem | Apagadas e editadas pelo cliente, reagir, responder, copiar, encaminhar, compartilhar, baixar, informações | ✅ pronta |
| 7. Estatísticas | Chamados com protocolo, tempos com média e mediana, painel Agora, parados, por departamento, exportação | ✅ pronta |
| 8. Importação do Digisac | Contatos, tags, respostas rápidas e histórico de conversas (só textos) lidos pela API do Digisac, com prévia | ✅ pronta (aguardando validação) |

### O que a etapa 1 entrega
- Login com e-mail e senha (sessão em cookie httpOnly de 12 horas).
- Dois perfis: **Administrador** e **Atendente**.
- Tela **Atendentes** (só administrador): cadastrar, editar, redefinir senha, promover a administrador, desativar e reativar.
- Desativar um atendente ou trocar a senha dele derruba a sessão aberta na hora.
- Tela **Minha conta**: cada usuário troca a própria senha.
- Proteções: não é possível desativar a si mesmo nem ficar sem administrador; limite de 10 tentativas de login por minuto.
- O primeiro administrador é criado automaticamente a partir de `ADMIN_EMAIL` e `ADMIN_PASSWORD` quando o banco está vazio.

### O que a etapa 2 entrega
- Tela **Conexões** (só administrador): criar conexão, **Conectar** (mostra o QR Code, que se atualiza sozinho), **Desconectar** (desvincula o aparelho no celular) e **Remover**.
- Status ao vivo: conectado, conectando, aguardando QR Code, desconectado ou erro, com o motivo em português.
- A sessão do WhatsApp fica salva no banco, criptografada (AES-256-GCM com `ENCRYPTION_KEY`). Deploys e reinícios **não** pedem QR Code de novo.
- Reconexão automática em quedas de rede (espera 1 s, 2 s, 4 s… até 1 minuto). Se o aparelho for desvinculado pelo celular, o status vira "Desconectado" e pede novo QR Code.
- Só um servidor por vez mantém as conexões (trava no Postgres), para o deploy do Render não abrir a mesma sessão duas vezes.
- Toda a comunicação passa pela interface `WhatsAppProvider` (`apps/api/src/modules/whatsapp/provider.ts`). Mensagens recebidas já chegam e são registradas no log (sem conteúdo); a tela de conversas vem na etapa 3.

#### Como testar a conexão
1. Entre como administrador e abra **Conexões > Nova conexão** (ex.: "Quadrata Digital").
2. Clique em **Conectar**. Aparece o QR Code.
3. No celular com o WhatsApp Business: **Aparelhos conectados > Conectar aparelho** e leia o QR Code.
4. O status muda para **Conectado** e o número aparece. O celular continua funcionando normalmente.
5. Faça um novo deploy (ou reinicie o serviço no Render): a conexão volta sozinha, sem QR Code.

Atenção: o celular precisa entrar na internet pelo menos a cada 14 dias, senão o WhatsApp desvincula os aparelhos.

### O que a etapa 3 entrega
- Tela **Conversas** para todos os usuários (todos enxergam todas as conversas): filtros **Minhas**, **Não atribuídas**, **Todas** e **Arquivadas**, busca por nome ou número, contador de não lidas. Atualiza sozinha a cada 3 segundos.
- Toda mensagem recebida é gravada no banco na chegada, sem duplicar (id da mensagem do WhatsApp). Mensagens respondidas pelo próprio celular também entram no histórico.
- Contatos criados automaticamente com o nome e a foto de perfil do WhatsApp (foto atualizada no máximo uma vez por dia; sem foto, aparecem as iniciais). A equipe pode renomear.
- Envio de texto, imagem, áudio, vídeo e documento (até 16 MB), com os tiques de enviada, entregue e lida. Se o número estiver desconectado, a mensagem aparece como "não enviada" com o motivo.
- **Assumir**, **Transferir** e **Arquivar**; responder uma conversa sem dono faz ela ser sua. Cliente que escreve numa conversa arquivada reabre a conversa.
- **Assinatura do atendente:** o cliente recebe o nome de quem respondeu em *negrito itálico* na primeira linha e a mensagem embaixo na letra normal (também nas legendas de arquivos). No painel, o nome do atendente aparece do mesmo jeito sobre a mensagem.
- **Notas internas** (amarelas), só para a equipe.
- **Respostas rápidas:** digite `/` no início do campo de mensagem para abrir a lista de frases prontas (↑ ↓ e Enter). `{nome}` vira o primeiro nome do cliente e `{atendente}` o nome de quem responde. Todos cadastram e editam em **Respostas rápidas**.
- **Corretor ortográfico** em português no campo de mensagem (sublinhado vermelho; clique com o botão direito para ver as sugestões). Usa o dicionário do navegador: no Chrome, confira se "Português (Brasil)" está ativo em Configurações > Idiomas > Corretor ortográfico.
- Histórico de atribuições, transferências e arquivamentos dentro da conversa.
- Mídias recebidas são baixadas na chegada e guardadas no banco. Arquivos de tipos perigosos (HTML etc.) são sempre baixados, nunca abertos no navegador.
- Grupos, status e canais do WhatsApp são ignorados.

#### Como testar a caixa de conversas
1. Com o número conectado, mande uma mensagem de outro celular para ele. Ela aparece em **Conversas > Não atribuídas** em até 3 segundos.
2. Abra a conversa e responda. Ela passa para **Minhas** e o outro celular recebe.
3. Mande uma foto e um documento pelo 📎. Veja os tiques mudarem quando o cliente ler.
4. Escreva uma **Nota interna**: ela não chega ao cliente.
5. Transfira para outro atendente: o histórico mostra a transferência.

### O que a etapa 4 entrega
- Tela **Contatos**: busca por nome, telefone ou e-mail, filtro por tag, **Novo contato** (telefone com DDD; número sem +55 ganha o 55). Clicar num contato abre a ficha ao lado.
- **Ficha do contato** (também ao lado da conversa, no botão **Ficha do contato**): nome, e-mail, observações, tags, negócios e conversas.
- **Tags** coloridas: qualquer atendente cria e aplica; só administrador renomeia ou exclui.
- **Abrir conversa** na ficha: qualquer atendente pode mandar a primeira mensagem para um contato, mesmo que ele nunca tenha escrito. (O opt-in foi retirado do sistema a pedido do Fabricio em 10/12/2026: a corretora só fala com quem pediu atendimento e não faz listas de transmissão.)
- **Exportar dados** do contato em JSON (dados, tags, negócios e mensagens, sem notas internas) e **Excluir contato** (só administrador; apaga conversas, mensagens e arquivos).
- Tela **Funil**: quadro Kanban com as etapas Novo lead, Em cotação, Proposta enviada, Fechado e Perdido. Arraste os cartões entre etapas e dentro da coluna; cada coluna mostra a soma dos valores. Filtro **Meus negócios** e busca.
- **Negócio**: título, cliente, responsável e valor opcional. Clique no cartão para editar, ver o histórico (quem criou e cada mudança de etapa) e abrir a conversa do cliente.
- **Editar etapas** (só administrador): renomear, criar, reordenar e excluir etapas vazias.
- **Avisos de mensagem nova** em conversas suas ou sem dono: bipe, número de mensagens no título da aba e, se ativado em **Ativar avisos do navegador**, notificação do sistema mesmo com a aba em segundo plano. O som pode ser desligado no menu.

#### Como testar a etapa 4
1. **Contatos > Novo contato**: cadastre seu próprio celular.
2. Clique em **Abrir conversa**: a conversa abre e você pode mandar a primeira mensagem.
3. Crie uma tag e aplique. Filtre a lista por ela.
4. Na ficha, **+ Novo negócio**. Vá em **Funil** e arraste o cartão para "Em cotação". Abra o cartão: o histórico mostra a mudança.
5. Com o painel aberto em outra aba, mande uma mensagem de outro celular: toca o bipe e o título da aba mostra "(1)".
6. Em **Exportar dados (JSON)**, confira o arquivo baixado.

### O que a etapa 5 entrega
- **Departamentos** iguais aos do Digisac (RECEPÇÃO / TRIAGEM é o padrão). Toda conversa nova cai no padrão; o departamento aparece na lista, filtra a caixa de conversas e pode ser trocado no cabeçalho da conversa (com registro no histórico).
- **Expediente e feriados** (tela **Robô e horários**, só administrador): seg a sex, 8h30 às 17h30, editável. Feriados nacionais de dez/2026 a dez/2027 já cadastrados, incluindo Carnaval, Dia do Trabalho e Corpus Christi.
- **Robô de triagem**, ligado por número. Fora do expediente ou em feriado:
  - Na primeira mensagem fora do horário (o menu se repete sozinho no máximo a cada 12 horas), ou quando o cliente digita 0, "menu" ou "voltar", manda as boas-vindas com o menu.
  - Entende a opção por número, emoji (1️⃣) ou palavra ("guincho", "boleto", "renovação"); número só vale sozinho, para não confundir com placa ou ano.
  - Responde, aplica a tag (Lead - Auto, Lead - Saúde…) e muda o departamento. A conversa continua sem atendente, esperando a equipe.
  - Não responde conversa que já tem atendente, não manda o menu duas vezes no mesmo minuto e ignora mensagens enviadas pelo próprio celular.
  - As mensagens do robô aparecem em azul, marcadas "🤖 Robô", sem assinatura de atendente.
- Textos, palavras, tags e departamentos de cada opção são editáveis na tela. Os textos padrão foram escritos a partir do mapeamento do Digisac; troque pelos textos oficiais quando quiser.

#### Como testar a etapa 5
1. **Robô e horários > Robô de triagem**: marque o número Digital em "Ligado em".
2. Em **Expediente e feriados**, desmarque o dia de hoje e salve (o selo mostra "fora do expediente").
3. De outro celular, mande "Oi": chega o menu. Responda "1": chega o pedido de dados, a conversa vai para SEGURO NOVO e o contato ganha a tag Lead - Auto.
4. Mande "menu": o menu volta. Assuma a conversa e mande "2": o robô não responde mais.
5. Marque o dia de novo e salve para voltar ao normal.

### O que a etapa 6 entrega
- **Mensagem apagada pelo cliente** (RQ-DEL-01 a 04): continua no chat, com o texto original **riscado**, borda tracejada e o selo "🚫 Apagada pelo cliente às HH:MM", para a equipe saber que o cliente desistiu dela. Fotos, áudios e documentos apagados continuam abrindo e baixando. Nada é removido do banco; todos os atendentes veem.
- **Mensagem editada pelo cliente** (RQ-DEL-05 e 06): mostra o texto novo com "Editada"; clicar abre todas as versões anteriores com data e hora.
- **Menu da mensagem** (RQ-MSG-01 a 07): seta ▾ ao passar o mouse ou clique com o botão direito.
  - **Reagir** (👍 ❤️ 😂 😮 😢 🙏 e "+"): a reação chega ao cliente; reações do cliente também aparecem.
  - **Responder**: cita a mensagem; o cliente recebe como resposta citada. Quando o cliente responde citando, a citação aparece e leva até a mensagem original.
  - **Copiar**, **Encaminhar** (para várias conversas, com busca, sem assinatura e marcada "↪ Encaminhada"), **Compartilhar** (link interno para um colega, baixar com o contexto ou compartilhar pelo celular), **Baixar** (arquivo original) e **Informações** (quem enviou, horários de envio, entrega e leitura, número, apagada ou editada).
  - Atalhos com a mensagem selecionada: `R` responde, `F` encaminha, `Ctrl+C` copia, `Esc` fecha.

#### Como testar a etapa 6
1. Do celular de teste, mande "Meu carro é placa ABC1D23" e apague para todos: no painel a mensagem fica riscada com o selo.
2. Mande outra e edite no celular: aparece "Editada"; clique para ver a versão original.
3. Passe o mouse numa mensagem, clique em ▾ e reaja com 👍: o celular recebe a reação.
4. Escolha **Responder**, escreva e envie: no celular chega como resposta citada.
5. **Encaminhar** para outra conversa e **Informações** para ver os horários de entrega e leitura.

### O que a etapa 7 entrega
- **Chamados com protocolo:** cada atendimento vira um chamado, do momento em que o cliente escreve (ou o atendente puxa a conversa) até o arquivamento. O protocolo (ex.: `2026-000123`) aparece no topo da conversa. Na primeira subida, o histórico que já existia é reconstruído a partir das mensagens e dos arquivamentos.
- **Menu Estatísticas** (só administradores), aba **Visão geral** (RQ-EST-01 a 07, 09, 10 e 14):
  - Chamados abertos e fechados, contatos únicos e mensagens (enviadas e recebidas), com gráfico por dia.
  - 1º tempo de espera, 1º tempo de espera após o robô, tempo médio de espera e TMA, sempre com **média e mediana**, no formato `Xh Ym`. Notas internas e mensagens do robô não contam como resposta.
  - Filtros: período (hoje, 7 dias, 30 dias, este mês ou personalizado), atendente, departamento, número e tag. O departamento faz o papel de "assunto".
  - Clicar em qualquer número abre a lista dos chamados que formam esse número, com link para a conversa.
  - Tabelas por departamento e por atendente; clicar numa linha aplica o filtro.
  - Exportar em **XLSX** (aba Chamados e aba Resumo) e **CSV** (separador `;`, abre direto no Excel), com uma linha por chamado.
- **Aba Agora** (RQ-EST-08): atendentes online ou offline (online = painel aberto nos últimos 2 minutos), chamados abertos de cada um e o mais antigo, fila sem atendente por departamento. Atualiza a cada 5 segundos.
- **Aba Parados** (RQ-EST-13): chamados abertos há mais de X horas (começa em 24h, configurável), agrupados por atendente. O menu mostra um contador vermelho quando há chamados parados.
- Os dias seguem o fuso de São Paulo. Os tempos são corridos (contar só o horário comercial é P2).

#### Como testar a etapa 7
1. Entre como administrador e abra **Estatísticas**. Os chamados antigos já aparecem, reconstruídos do histórico.
2. Do celular de teste, mande uma mensagem. Abra a conversa: o topo mostra o protocolo. Responda e arquive.
3. Volte às estatísticas com o período "Hoje": abertos, fechados, 1º tempo de espera e TMA mudaram. Clique em "Chamados fechados" para ver o chamado.
4. Exporte em XLSX e CSV e abra no Excel.
5. Aba **Agora**: veja quem está online. Aba **Parados**: mude o limite para 1 hora e salve.

### Visual (layout azul)
- Menu no topo, na horizontal, com ícones: Conversas, Funil, Contatos, Estatísticas, Respostas, Robô, Conexões e Atendentes. Em telas menores ficam só os ícones (o nome aparece ao passar o mouse).
- "Minha conta" e "Sair" ficam no menu do usuário, à direita; o sino liga e desliga o som de nova mensagem.
- Tons de azul da marca (azul `#2a8bff` e azul-marinho `#0c2749`), logomarca pequena no canto e como marca d'água bem discreta no fundo. O verde ficou só para "conectado", "online" e mensagens de sucesso.
- Logomarca: é o arquivo oficial da Quadrata (balão com Q, QUADRATA / linha azul / SEGUROS), só recortado, sem redesenho. Aparece no login e na marca d'água. O balão com Q, também recortado do oficial e sobre fundo branco, é o ícone do canto do menu, do favicon e do app instalado (Android e iPhone). Nesses ícones o azul do balão vira verde do WhatsApp (`#25D366`), para o app de atendimento não se confundir com o app da Quadrata no celular; o desenho é o mesmo.
  - Como testar: abra o login e compare com o logotipo oficial; veja o ícone na aba do navegador e no canto do menu. No celular, remova o app da tela inicial e instale de novo para pegar o ícone novo.

### Nome do sistema: weZap
- O sistema se chama **weZap** (com essa grafia). O nome aparece no título do login, na aba do navegador, no canto do menu (telas largas), no nome do app instalado (PWA), no texto de mensagem exportada e no nome do aparelho vinculado no WhatsApp.
- O logotipo oficial e o ícone verde não mudaram. O repositório continua `whatsapp-quadrata`.
  - Como testar: abra o login e veja "weZap" abaixo do logotipo e na aba. No celular, remova o app da tela inicial e instale de novo para ver o nome novo. O nome do aparelho vinculado só muda numa nova leitura de QR Code; os números já conectados seguem com o nome antigo até lá.

### Versão para celular

O mesmo painel se adapta a telas pequenas (abaixo de 768 px). No computador nada muda.

- **Menu** na barra de baixo: Conversas, Funil, Contatos e Respostas. Para o administrador, **Mais** abre Estatísticas, Robô, Conexões e Atendentes. Minha conta e Sair ficam no avatar, no topo.
- **Conversas**: a lista ocupa a tela; ao tocar, a conversa abre em tela cheia com a seta de voltar. O ícone de ficha abre os dados do contato por cima da conversa, e o **⋮** reúne atendente, departamento e arquivar/reabrir. **Assumir** fica sempre à vista.
- **Mensagens**: segure o dedo meio segundo sobre a mensagem para abrir o menu (reagir, responder, copiar, encaminhar…). No celular o Enter quebra a linha; envie pelo botão.
- **Funil**: as etapas deslizam para o lado e cada cartão tem **Mover para…** no lugar de arrastar.
- **Contatos e telas de admin**: margens menores, tabelas com rolagem lateral e a ficha do contato em tela cheia.
- **Instalável (PWA)**: o painel tem ícone e abre sem a barra do navegador.
  - Android (Chrome): menu **⋮ > Instalar app** (ou **Adicionar à tela inicial**).
  - iPhone (Safari): botão **Compartilhar > Adicionar à Tela de Início**.

Fica para depois: aviso de mensagem com o app fechado (notificação push).

#### Como testar a versão para celular
1. No celular, abra o endereço do painel e entre.
2. Toque numa conversa: ela abre em tela cheia. Volte pela seta.
3. Segure o dedo numa mensagem: abre o menu. Reaja com 👍.
4. No Funil, use **Mover para…** num cartão e confira a etapa nova.
5. Instale pelo menu do navegador e abra pelo ícone da Quadrata.
6. No computador, sem mudanças: arrastar no funil, menu no topo e ficha ao lado continuam como antes.
7. Sem celular à mão: no Chrome do computador, F12 > ícone de celular (Ctrl+Shift+M) e escolha um iPhone.

### Áudio pelo microfone
- Com o campo de mensagem vazio, o botão **Enviar** vira um 🎤. Ao tocar, o navegador pede o microfone (só na primeira vez) e começa a gravar, com cronômetro.
- **⏹ Parar** encerra a gravação; dá para **ouvir** antes de mandar. A 🗑️ descarta; ➤ envia. Limite de 10 minutos.
- O servidor converte a gravação (webm do Chrome/Android, mp4 do iPhone) para OGG/Opus com o `ffmpeg-static` e envia como **mensagem de voz** do WhatsApp (com play e onda, não como arquivo). Se estiver respondendo a uma mensagem, o áudio vai como resposta a ela.
- O áudio fica salvo no histórico e aparece com o player. Mensagem de voz não tem legenda, então o nome do atendente não vai junto para o cliente.
- O microfone só funciona em HTTPS (o endereço do Render já é) ou em `localhost`.

#### Como testar o áudio
1. Abra uma conversa com o campo vazio e toque no 🎤. Permita o microfone.
2. Fale alguns segundos, toque em ⏹, ouça no ▶ e envie.
3. No celular do cliente, o áudio chega como mensagem de voz e toca normalmente.
4. Repita no celular (Android e iPhone, pelo app instalado) e teste a 🗑️ durante a gravação e depois de parar.

### Equipe inicial
- Na subida do servidor, se a variável `TEAM_INITIAL_PASSWORD` estiver preenchida no Render, são criados como atendentes os que ainda não têm login: Pamela Leite, Quadrata Seguros, Dyovanna Mablym, Manuella, Alana Pinheiro e Lillyan (e-mail `nome@quadrataseguros.com`). A lista fica em `INITIAL_TEAM`, em `apps/api/src/modules/users/service.ts`.
- Quem já existe não é alterado. Cada pessoa troca a senha em "Minha conta". Depois da primeira subida, a variável pode ser apagada.

### O que a importação do Digisac entrega
- Tela **Contatos › Importar do Digisac** (só administradores). O sistema **só lê** o Digisac pela API; nada é alterado lá.
- Você informa o endereço da conta e um token pessoal (Digisac › Conta › API › Tokens de acesso pessoal). O token fica só na memória durante a leitura: não é salvo, não aparece no log e some da tela.
- **Prévia antes de gravar:** contatos novos, existentes que ganham dados ou tags, sem mudança, duplicados do Digisac (juntados em um só) e sem telefone válido (grupos, por exemplo), mais as tags e respostas rápidas novas.
- **Regras:** telefone padronizado (E.164); contato que já existe aqui só ganha o que está vazio (nome, nome do WhatsApp, e-mail) e as tags que faltam; nada que a equipe editou é sobrescrito. Tags com o mesmo nome e cor. Respostas rápidas com atalho gerado do título (ex.: "Dados Pix" → `/dados-pix`); texto igual a uma que já existe não é repetido.
- Pode rodar de novo sem duplicar. Se sair da tela no meio, ao voltar ela retoma a importação em andamento (a leitura segue no servidor; um novo deploy interrompe e é preciso começar de novo). O botão **Parar importação** interrompe a qualquer momento: na leitura ou na prévia nada é gravado; na gravação, para entre um lote e outro e o que já entrou fica (rodar de novo continua sem duplicar).

### Histórico de conversas do Digisac (só textos)
- Opcional, na mesma tela: marque "Trazer também o histórico das conversas", escolha a conexão daqui que recebe as conversas e o período (3, 6, 12 ou 24 meses, ou tudo).
- **Prévia:** mensagens lidas no período, novas, já importadas antes, conversas, notas internas, arquivos, mensagens de grupos (ficam de fora), atendentes reconhecidos e as mensagens mais recentes para conferir.
- **Como entra:** cada mensagem vai para a conversa do contato, com data, hora, lado (cliente ou equipe) e quem respondeu. O atendente do Digisac vira o daqui quando o e-mail ou o nome batem; senão, aparece só o nome. Notas internas continuam notas; mensagens do robô continuam do robô. A assinatura que o Digisac grava na primeira linha sai, porque o nome já aparece no balão.
- Fotos, áudios, vídeos e documentos entram como aviso (ex.: "[📄 Documento — não importado]") com a legenda, sem o arquivo. Registros de abertura e fechamento de chamado do Digisac ficam de fora.
- Conversa nova entra **arquivada** e sem não lidas; conversa que já existe só ganha as mensagens antigas, sem mudar status, dono ou não lidas. Nada é enviado pelo WhatsApp.
- As mensagens importadas levam a etiqueta "Digisac" no balão, não aceitam reação nem citação (não existem no WhatsApp deste aparelho) e ficam **fora das estatísticas** (não pertencem a nenhum chamado).
- O período vai para o Digisac no formato `where[timestamp][$gte]` e em ordem decrescente de data, e a leitura para ao passar do período.
- Sem duplicar: cada mensagem guarda o id do Digisac. A leitura para em 300 mil mensagens por rodada; se a prévia avisar, importe e rode de novo com período menor.

#### Como testar a importação
1. No Digisac, crie um token pessoal de API.
2. No painel, vá em Contatos › **Importar do Digisac**, cole o endereço e o token e clique em "Ler dados e gerar prévia".
3. Confira os números e alguns contatos novos; clique em **Confirmar importação**.
4. Veja os contatos com tags em Contatos e as respostas em Respostas rápidas. Rode de novo: a prévia mostra tudo "sem mudança".
5. Para o histórico, rode de novo marcando "Trazer também o histórico das conversas" (comece com 3 meses). Confira as mensagens de exemplo na prévia, confirme e abra uma conversa em Conversas › Arquivadas: as mensagens aparecem com a etiqueta "Digisac".
6. Apague o token no Digisac.

### Emojis e Encerrar atendimento
- **Emojis no campo de envio:** botão 😊 ao lado do clipe abre uma caixinha com emojis por grupo (carinhas, gestos, corações e símbolos, objetos, lugares e transporte, comida e festa) e a aba "Usados por último", guardada no navegador. O emoji entra onde está o cursor. Funciona também na nota interna. Sem biblioteca nova.
- **Encerrar atendimento:** o antigo botão Arquivar agora se chama "Encerrar atendimento" e pede confirmação mostrando o protocolo. Ele fecha o protocolo (chamado das estatísticas) e move a conversa para Arquivadas, como o Arquivar já fazia. Nada é enviado ao cliente.
- Na conversa fica o registro "Fulano encerrou o atendimento · Protocolo 2026-000123". Se o cliente escrever de novo, a conversa volta para a fila com um protocolo novo.

#### Como testar
1. Abra uma conversa, clique em 😊 e escolha alguns emojis no meio de um texto; envie. Abra de novo: a aba 🕘 mostra os últimos usados.
2. Clique em **Encerrar atendimento**, confira o protocolo na janela e confirme. A conversa sai das abertas, aparece em Arquivadas e mostra o registro com o protocolo.
3. Mande uma mensagem do celular do cliente: a conversa volta para a fila e o topo mostra um protocolo novo.

### Busca de contatos e botão "+"
- **Busca no topo de todas as telas** (`Ctrl+K` ou `/`): os contatos aparecem enquanto você digita, a partir de 2 letras ou 3 dígitos. Procura em nome, nome do WhatsApp, telefone (qualquer parte), e-mail e tags.
- **Número** ignora a formatação e considera o 9º dígito: "(11) 98765-4321", "11987654321", "98765" e "1187654321" acham o mesmo contato. **Texto** ignora acentos e maiúsculas, aceita palavras em qualquer ordem e parte da palavra ("fabr" acha Fabricio).
- Cada resultado mostra foto, nome, número, tags, última mensagem, atendente e situação (aberto, na fila, fechado), com o trecho encontrado em negrito. Setas, `Enter` e `Esc` funcionam; `Ctrl+Enter` ou o botão do meio abrem em nova aba. "Ver todos (N)" leva à tela de Contatos com a mesma busca, que também vale na lista de Conversas.
- **Número que não existe**: a lista oferece "+ Iniciar conversa com (11) 9XXXX-XXXX". Texto sem resultado oferece "+ Novo contato".
- **Botão "+"** fixo na lista de Conversas: janela rápida com número, nome, número da empresa (se houver mais de um), departamento e tags. O número é validado (DDD e quantidade de dígitos) e, se já existir (com ou sem o 9), abre o contato existente em vez de duplicar.
- **Clicar no nome ou na foto** do contato em Contatos, no Funil e nas Estatísticas abre a conversa. Sem conversa ainda, ela é criada vazia; o chamado só abre ao enviar a primeira mensagem. Enviar numa conversa encerrada a reabre.

#### Como testar
1. Digite parte de um número ou nome no campo do topo e confira a lista.
2. Digite um número que não existe e aperte `Enter`: a conversa abre pronta para escrever.
3. Em Contatos, clique no nome de alguém: abre a conversa.

### Integrações (Caixa Mágica do APP QUADRATA)

Outros sistemas da Quadrata podem enviar **avisos pontuais** por aqui, sem login de atendente. O primeiro é a Caixa Mágica do APP QUADRATA (boas-vindas e "apólice emitida").

- **Chaves:** em *Conexões → Integrações* (só administrador). A chave (`wqk_...`) aparece uma vez ao criar; no banco fica só o hash argon2. Revogar corta o acesso na hora.
- **Envio:** `POST /api/integrations/messages` com `Authorization: Bearer wqk_...` e `{ phone, name?, text, idempotencyKey, source?, from? }`. Exceção combinada à regra "toda rota exige login": esta rota exige a chave de integração, nunca o cookie.
  - Acha ou cria o contato (etiqueta com o nome da origem, ex. "Caixa Mágica") e a conversa no número conectado (`from` escolhe o número quando houver mais de um).
  - Envia o texto **sem assinatura**, como mensagem automática, com uma **nota interna** "Mensagem automática enviada pela Caixa Mágica".
  - Conversa nova fica **arquivada e sem dono**: não ocupa a caixa da equipe. Se o cliente responder, ela reabre sozinha e abre chamado, como qualquer conversa. Conversa já em atendimento continua aberta e com o mesmo atendente.
  - Mesmo `idempotencyKey` não envia de novo. Limites por chave: **10 por minuto e 200 por 24 horas** (sem disparo em massa); acima disso, 429. Sem número conectado: 503 (o sistema de origem tenta depois).
- **Testar:** `npm test` (arquivo `apps/api/test/integrations.test.ts`).

### Funil conta na Arena (central de vendas, etapa 1)

O cartão do funil vira a venda: ao entrar em **Proposta enviada**, a venda aparece na Arena (painel de metas) e comemora na TV, sem ninguém digitar duas vezes.

- **Etapas de venda:** cada etapa pode ter um papel (*Editar etapas*): Lead, Cotação, Proposta enviada, Apólice emitida, Recusada. A migração renomeou as etapas padrão (Novo lead → Lead, Em cotação → Cotação, Fechado → Apólice emitida, Perdido → Recusada). Cada papel fica em uma etapa só; o nome pode mudar à vontade.
- **Dados da venda no cartão:** produto e seguradora (mesmas listas da Arena), prêmio líquido (aceita `2.134,55`), % de comissão e seguro novo ou renovação. Financiamento e consórcio vão pela Porto e pelo valor do crédito. Arrastar para Proposta enviada (ou Apólice emitida) sem esses dados abre o formulário; ao salvar, o cartão muda de etapa.
- **Regra:** a venda fica na Arena enquanto o cartão está em Proposta enviada ou Apólice emitida. Recusada, volta para Lead/Cotação ou cartão excluído: sai da Arena. Editar valores ou responsável atualiza a mesma venda.
- **Quem vendeu:** em *Atendentes → Editar*, ligue cada pessoa ao nome dela na Arena. A venda sai no nome do responsável pelo cartão. Ao ligar, as vendas dela que tinham falhado por isso vão de novo.
- **Fila com reenvio:** cada mudança grava o estado desejado em `arena_outbox` (uma linha por cartão). Se a Arena estiver dormindo ou fora do ar, tenta de novo com espera crescente (30 s, 1 min, 2 min… até 1 h, 12 tentativas). Erro de dado (ex.: vendedora não ligada) para na hora e aparece no cartão e em Integrações, com **Reenviar**. A Arena identifica a venda pelo id do cartão (`wq-<id>`): repetir nunca duplica.
- **Dados pessoais:** a Arena recebe só nome do cliente, seguradora, produto, valores, % de comissão, vendedora, data e tipo. Telefone e CPF não saem daqui.
- **Interruptor:** em *Integrações → Arena* (só administrador), com o estado da fila. Desligado, nada é enviado, mas a fila continua registrando; ao ligar, envia o que ficou guardado.
- **Configurar:** `ARENA_URL` (endereço da Arena) e `ARENA_INTEGRATION_KEY` (a `INTEGRACAO_KEY` do serviço `arena-quadrata` no Render). Depois, ligar o interruptor.
- **Fica para a etapa 3:** selo "emitida" na Arena e prêmio em dinheiro só com apólice emitida.
- **Testar:** `npm test` (arquivo `apps/api/test/arena.test.ts`, com uma Arena falsa). Para ver ponta a ponta, rode a Arena no computador com `INTEGRACAO_KEY=teste` e este sistema com `ARENA_URL` apontando para ela (ex.: `http://localhost:3100`) e `ARENA_INTEGRATION_KEY=teste`, ligue o interruptor e mova um cartão.

### Dashboard e caixa de PDF (central de vendas, etapa 2)

O menu **Funil** virou **Dashboard** (`/dashboard`; `/funil` redireciona). No alto fica a **caixa de PDF**; embaixo, o funil de vendas.

- **Arrastar o PDF da proposta** (ou tocar para escolher; vários de uma vez) manda o arquivo para a **Caixa Mágica** do APP QUADRATA, que lê com IA, cadastra o cliente e manda as boas-vindas pelo weZap, conforme o modo que ela já tem (revisão ou automático, WhatsApp em teste ou ativo).
- **Fila segura:** o PDF fica criptografado no banco (AES-256-GCM) só até a Caixa Mágica receber; depois é apagado. Fora do ar, tenta de novo (30 s, 1 min, 2 min… até 30 min, 12 tentativas). Chave recusada ou PDF recusado param na hora, com o motivo na lista. O mesmo PDF (sha256) não entra duas vezes; se a Caixa Mágica já o conhecia, a proposta aparece como "já recebido" e a venda é lançada à mão.
- **Volta da leitura:** a Caixa Mágica avisa `POST /api/integrations/proposals/:id/reading` (mesma chave de integração das boas-vindas). Só chegam nome e telefone do segurado, seguradora, ramo, prêmio total e líquido, resultado e motivos; **CPF não sai do app**. Pedido desconhecido é aceito sem guardar.
- **Conferir e lançar:** a lista mostra cada PDF (enviando, lendo, lida, com erro). Em "Conferir e lançar" o formulário já vem com cliente, produto, seguradora (convertida para a lista da Arena) e prêmio líquido; a vendedora informa o que o PDF não traz (novo ou renovação e o % de comissão) e lança. O cartão nasce em **Proposta enviada**, no nome de quem arrastou o PDF, com o contato achado pelo telefone (ou criado), e a venda segue para a Arena como na etapa 1. Nome e telefone lidos são apagados do banco ao lançar ou descartar.
- **Sem leitura:** leitura com erro, demorada ou PDF repetido não travam: "Lançar à mão" pede nome, telefone e os dados da venda.
- **Configurar:** `CAIXA_MAGICA_URL` (endereço do APP QUADRATA) e `CAIXA_MAGICA_TOKEN` (o mesmo de lá). No APP QUADRATA, `EQUIPE_URL` e `EQUIPE_TOKEN` já apontam para cá. Sem as variáveis, a caixa mostra que está desligada.
- **Testar:** `npm test` (`apps/api/test/proposals.test.ts`, com uma Caixa Mágica falsa). Ponta a ponta: suba a Arena e o APP QUADRATA (ou uma Caixa Mágica de mentira que chame o aviso de leitura), arraste um PDF e lance a venda.
- **Arena dentro do Dashboard:** o quadro da Arena aparece no alto (recolhível; no celular começa fechado). O servidor (`GET /api/arena/embed`, exige login) pede à Arena uma sessão de 12 h com a `ARENA_INTEGRATION_KEY` e entrega ao navegador só o endereço `…/embed#t=<token>`. Perfil: administrador vê tudo; atendente ligado a uma vendedora (Usuários) vê como ela; os demais veem só o placar. A chave nunca vai ao navegador. O CSP da API libera o endereço do `ARENA_URL` em `frame-src`.
  - Para ligar: precisa só de `ARENA_URL` e `ARENA_INTEGRATION_KEY` (já usados no funil) e do deploy da Arena com a rota nova. Recomendado: na Arena, `EMBED_ORIGIN` = endereço deste painel, para só ele poder embutir.
  - Testar: `cd apps/api && npx vitest run test/arena-embed.test.ts` (perfis, 401, chave não vaza, Arena fora do ar, CSP).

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
