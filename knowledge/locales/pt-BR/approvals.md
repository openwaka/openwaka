---
id: approvals
title: Aprovações
summary: Algumas ações esperam sua aprovação antes de a Waka rodá-las; você aprova ou recusa no chat, e execuções agendadas nunca aprovam sozinhas.
source: 30e0a75203e4
---

## O que faz

A Waka espera sua aprovação antes de certas ações. Se você recusar, a ação não acontece. Essas regras são fixas.

Estas ações esperam aprovação:

- Toda DM que você pedir à Waka para enviar no Slack, inclusive respostas a colegas ou mensagens para você. Confira o destinatário e a prévia.
- [Criar um canal no Slack, convidar pessoas ou pedir que a Waka entre em um canal](slack-channel-management.md).
- Mudar no chat o [estilo, as instruções](personalization-and-brand-kit.md) ou [outras configurações](change-settings-in-chat.md) da equipe, ou convidar pessoas. Exige aprovação de quem pediu a mudança, que deve ser administrador.
- Por padrão, apps conectados pedem aprovação para enviar, encaminhar, publicar, transmitir, convidar, compartilhar, solicitar pagamentos, emitir documentos fiscais como NF-e ou NFS-e, executar ações destrutivas ou alterar eventos com convidados ou notificações. Mudar permissões de ferramentas pelo chat também exige aprovação.
- Renomear, compartilhar ou desconectar contas pelo chat, ou remover da sua lista uma conta compartilhada. Confira os nomes e as pessoas.
- Num servidor MCP personalizado, qualquer ferramenta que o servidor não marca como somente leitura.
- No piloto, um passo que altera algo em um [site](use-websites.md) e o primeiro passo em um site em que você entrou na sua conta.
- Criar uma tarefa agendada. A exceção é um lembrete curto para este chat: uma tarefa pessoal única, para os próximos 7 dias e sem orçamento personalizado de dados AIsa, enquanto você tiver menos de 5 tarefas únicas ativas.
- No chat, alterar a instrução, o agendamento, a visibilidade ou o canal do Slack de uma tarefa, retomá-la ou ativar ou aumentar o orçamento AIsa. Pausar, renomear ou reduzir o orçamento dispensa aprovação.
- Cancelar uma tarefa agendada de vez ou executá-la agora.
- Atualizar um Doc público. A Waka mostra o Doc e a versão. O link exibe a atualização na hora.
- Renomear, restaurar ou excluir um [Doc online](online-docs.md). A Waka avisa se um link público for afetado.
- Consultas pagas acima de US$ 0,30 por pedido por padrão ou acima do orçamento da conversa ou tarefa. O cartão avisa se o custo puder superar a estimativa. Aprove o lote, defina um orçamento para sete dias de conversa ou recuse. Alterações no orçamento da conversa sempre exigem aprovação.

Por padrão, após 15 minutos de trabalho, a Waka faz uma pausa. Escolha **Aprovar** para continuar ou **Parar**. O aviso usa o idioma de resposta da equipe ou, na falta dele, o da sua conta. Limites de gastos são opcionais. Tarefas agendadas param sem perguntar.

Confira a conta e o tipo. Trocar ou reconectar a conta invalida uma aprovação pendente.

No chat, aprove a criação, edição, retomada, teste real ou exclusão de [respostas a eventos](event-triggers.md).

## Disponibilidade e pré-requisitos

Em todos os apps, só quem pediu pode aprovar ou recusar. Botões e status seguem o idioma do chat. Nos apps que aceitam respostas em texto, com um pedido aberto, basta uma palavra como sim, confirmo, cancelar, não, yes ou 同意. Com vários, toque no botão do cartão certo.

- No chat na web, use **Aprovar** ou **Recusar** no fim da resposta, ou digite o número, o nome da opção ou uma confirmação ou recusa curta. Os botões travam após a escolha ou uma nova mensagem. Se a conexão cair, reaparecem na próxima verificação de pedidos pendentes.
- No WhatsApp, toque no botão no seu idioma, envie o número da lista ou responda com uma palavra de confirmação ou recusa.
- iMessage: como no WhatsApp, mas sempre como lista numerada, sem botões.
- No Telegram, use sua conta vinculada no chat privado com a Waka. Toque no botão abaixo da mensagem ou confirme ou recuse com uma palavra. Botões antigos não valem para novos pedidos.
- No Slack, só quem pediu a ação pode aprová-la, inclusive participantes externos autorizados. Ao digitar uma decisão, mencione apenas a Waka. Se mencionar um colega ao responder sim ou não, o pedido continuará aberto. No [Slack Connect](channel-slack.md), respostas e novas publicações passam por revisão na DM, salvo no modo automático. Só o membro que recebe a prévia pode decidir, em até 24 horas. Aprovar envia o rascunho e os arquivos à thread ou ao canal da prévia e libera os novos Docs para quem tem o link. Um Doc alterado exige outra revisão. **Rejeitar** exclui o rascunho e os novos Docs sem alterações.

## Como usar

Confira a ação e aprove ou recuse. Se recusar, a Waka segue sem executar a ação.

Um novo pedido seu retira sua aprovação pendente. Em uma thread compartilhada do Slack, mensagens de colegas deixam o cartão aberto. Se mencionarem a Waka, receberão um aviso privado para tentar de novo após sua resposta. Em uma thread do Slack que a Waka acompanha, basta escrever “Encurte o e-mail” sem usar @Waka. Para aprovar, use o botão ou escreva “@Waka sim”. Um “sim” sozinho, uma resposta que menciona um colega ou grupo e o comando `!mute` deixam o cartão aberto. Nem `!stop` nem `!mute` aprovam ações.

Um pedido não expira por tempo. Ele fica aberto até você responder ou seguir com a conversa.

No [piloto do Teams](channel-teams.md), os cartões de aprovação e de login chegam no chat privado. Se o cartão não chegar, envie uma mensagem privada à Waka. Na prévia para conversas externas, aprove o rascunho nesse chat em até 24 horas para compartilhá-lo.

## Limites

- Tarefas agendadas param quando precisam de aprovação ou resposta. Peça a ação no chat. Consultas pagas da AIsa dentro do orçamento pré-aprovado da tarefa são a exceção.
- Uma execução agendada ainda pode cancelar a própria tarefa pessoal, ou adiar uma tarefa única (até 3 vezes em 7 dias, sem orçamento AIsa explícito), sem aprovação.
- A Waka recusa mensagens brutas codificadas, cabeçalhos e credenciais nas prévias. Informe destinatários e conteúdo separadamente.
- Para 2–20 ações na mesma conta, confira cada linha. Os e-mails mostram destinatários, assuntos e prévias. Marque os itens na web, no Slack ou no cartão do piloto do Teams. No Telegram, toque nos números. No WhatsApp e no iMessage, responda com os números, ALL ou NONE. A Waka só envia os itens selecionados e informa quais foram ignorados ou falharam. Se o acesso expirar, o envio para. Alterar a lista exige nova aprovação. Em envios individuais ou em lote, o texto aparece inteiro quando cabe. Se houver apenas um trecho, peça o texto completo antes de aprovar.
- Aprovação é consentimento, não permissão. Uma ação aprovada continua rodando só com as contas e os acessos que você já tem.

## Equívocos comuns

- Por padrão, salvar um rascunho é automático e enviá-lo exige aprovação.
- "Um colega pode aprovar o meu pedido." Só quem pediu pode responder.
- **Sempre aprovar esta ferramenta** executa a ação e ativa Auto para esta ferramenta nesta conta. Só quem gerencia a conta vê essa opção em pedidos individuais em chats internos na web, Slack, Telegram ou WhatsApp. Altere em [Ferramentas](connected-accounts.md).
- "Minha tarefa agendada vai esperar eu aprovar." Ela é recusada. Peça a ação no chat.
