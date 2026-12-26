---
id: automation-approvals
title: Aprovar as etapas de uma automação
summary: Deixe uma automação por horário enviar, compartilhar ou atualizar algo. Aprove uma etapa antes ou responda ao cartão quando ela perguntar. O que cada opção cobre e o que a encerra.
source: 5108aba1c0c8
---

## O que faz

Uma [automação por horário](scheduled-tasks.md) precisa da sua aprovação para algumas etapas em um app conectado, como enviar um e-mail. Você pode aprovar de duas formas.

**Quando ela pergunta.** Se os resultados vão para o seu chat particular, a Waka envia ali um cartão durante a execução e espera. O cartão mostra a etapa, a conta, os destinatários e o conteúdo. As automações que você já tem também fazem isso. Escolha:

- **Só desta vez**: a Waka faz a etapa uma vez.
- **Sempre nesta tarefa**: as próximas execuções também podem fazê-la, com os mesmos destinatários ou o mesmo arquivo. Aparece em etapas que também podem ser aprovadas antes, se a automação se repete. Não vale para respostas.
- **Não permitir**: a Waka pula a etapa.

**Com antecedência.** Quando você cria ou altera a automação, o cartão ganha a seção “Depois que você aprovar, esta tarefa fará o seguinte sem perguntar de novo, talvez mais de uma vez por execução”. Para cada etapa, ela mostra o app, a conta, o que não muda e o que a Waka preenche a cada execução.

Você pode aprovar com antecedência:

- E-mails para os destinatários do cartão, por exemplo pelo Gmail ou Outlook, e respostas a uma mensagem do Outlook ou, em uma conversa do Gmail, ao destinatário do cartão.
- Mensagens para um chat ou número no Slack, Microsoft Teams, Telegram, WhatsApp, Feishu, Lark, WeCom, DingTalk ou Twilio.
- Compartilhar arquivos do Google Drive ou SharePoint com pessoas indicadas, um grupo, um domínio ou sua organização. Cada execução pode compartilhar um arquivo ou uma pasta diferente. Links que qualquer pessoa abre não são possíveis.
- Novo conteúdo em um arquivo do Google Sheets, Excel, OneDrive, SharePoint ou Google Drive, uma página do Notion, um documento ou planilha do Feishu ou Lark, ou a descrição de um projeto do Linear.
- Comentários em uma tarefa do Linear ou página do Notion, e eventos do Feishu ou Lark com convidados fixos.
- Adicionar linhas no Google Sheets, rascunhos do Gmail e novas tarefas no Linear, se essas ferramentas estiverem em **Perguntar**. Se a equipe usa o [modo de aprovação](approval-modes.md) Rigoroso, também as linhas e tarefas sem essa configuração.

A aprovação vale só para esta automação e esta conta. No chat, a Waka continua perguntando.

## Disponibilidade e pré-requisitos

- Uma execução só pergunta no chat particular de quem criou a automação: web, WhatsApp, Telegram, mensagem direta do Slack ou chat individual do Teams. Só essa pessoa pode responder. Em canais, grupos e iMessage, a etapa é pulada.
- Para aprovar com antecedência, peça no chat na web, no seu WhatsApp, Telegram ou iMessage vinculado, ou em uma conversa interna do Slack ou do Teams.
- Uma automação pessoal usa as suas contas, e uma da equipe só [contas da equipe](connected-accounts.md). Só quem criou uma automação pessoal pode aprovar etapas para ela.
- Quem pode ler a instrução de uma automação vê as etapas aprovadas. Só quem a criou ou um admin pode revogá-las.
- Se alguém colocou uma ferramenta em **Perguntar** de propósito, só quem gerencia a conta pode aprová-la para as próximas execuções.

## Como usar

1. Diga o que deve acontecer em cada execução e para quem, por exemplo “Toda segunda às 9h, envie o resumo de vendas para anna@example.com pelo meu Gmail” ou “Toda noite, escreva os pedidos do dia na planilha Vendas”.
2. Confira no cartão a conta, os destinatários ou o arquivo e as partes que a Waka preenche. Depois escolha **Aprovar**.
3. Para ver as etapas aprovadas, abra a automação na página Automações. **Etapas aprovadas** mostra cada uma, quem aprovou e quando. Ou pergunte “O que minhas automações podem fazer sem perguntar?”
4. Para retirar uma aprovação, escolha **Revogar** ao lado dela. Para retirar todas, diga “Remova as etapas aprovadas do meu relatório semanal”. A automação continua.

## Limites

- Após 24 horas sem resposta, a Waka pula a etapa, faz o resto e avisa. Se o cartão disser isso, escrever outra coisa antes tem o mesmo efeito.
- Uma execução pergunta uma coisa por vez, até 5 vezes. Se um cartão ficar sem resposta, ela só volta a perguntar na próxima execução.
- A Waka nunca espera por um cartão que não conseguiu mostrar, por exemplo no WhatsApp quando sua última mensagem tem mais de 24 horas. Ela pula a etapa.
- Encaminhar, convites do Google Agenda e do Outlook, excluir, mover, pagamentos, notas fiscais e publicações só podem ser aprovados um por vez, quando a execução pergunta. As execuções pulam vários itens de uma vez, [APIs personalizadas](custom-integrations.md), [ferramentas MCP personalizadas](custom-mcp-servers.md) e ferramentas de anúncios ou redes sociais.
- Se a equipe usa o modo de aprovação Manual, você só pode escolher **Só desta vez**, e as etapas já aprovadas não valem. Elas voltam a valer em outro modo, a menos que uma mudança na automação tenha encerrado a aprovação.
- Até 10 etapas por automação. Os destinatários e o item a alterar ficam fixos.
- Uma execução que não pode perguntar pula as etapas fora da lista. A Waka avisa no resultado, e você pode pedi-las no chat.
- Encerram a aprovação: mudar a instrução ou quem pode ver a automação, outra pessoa mudar o horário ou o destino, e cancelar. Quando você muda a instrução no chat, a Waka pode listar as etapas de novo no novo cartão. Uma cópia começa sem aprovações.
- Ela também deixa de valer quando a conta é desconectada ou reconectada, a ferramenta passa para **Desativar**, ou quem aprovou sai da equipe ou perde o acesso à conta. O mesmo vale quando a ferramenta passa para **Perguntar** e essa pessoa não gerencia a conta.
- Pausar, renomear, executar agora ou mudar você mesmo o horário mantém a aprovação. No modo de aprovação Manual, mudar o horário no chat encerra a aprovação.
- Se a ferramenta estiver em **Auto**, as execuções fazem a etapa mesmo depois que você revoga a aprovação. Para impedir, coloque a ferramenta em **Perguntar** ou **Desativar** nas [permissões de ferramentas da conta](connected-accounts.md).
- O WhatsApp só mostra cartões curtos. Se o seu não couber, nada é salvo. Peça no chat na web ou salve a automação sem essas etapas.
- Não vale para [automações iniciadas por um evento](event-triggers.md), metas, pedidos em comentários do Google nem conversas com pessoas de fora da equipe.

## Equívocos comuns

- Colocar uma ferramenta em **Auto** é mais amplo: libera a ferramenta em todos os chats e automações que usam a conta. Aprovar uma etapa vale para uma só automação.
- Etapas que já rodam sem perguntar não aparecem no cartão.
