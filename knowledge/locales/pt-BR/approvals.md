---
id: approvals
title: Aprovações
summary: Algumas ações esperam sua aprovação antes de a Waka rodá-las; você aprova ou recusa no chat, e execuções agendadas nunca aprovam sozinhas.
source: 9fdf68dac13d
---

## O que faz

Recusar cancela a ação. A Waka pede aprovação para:

- Toda DM no Slack que você pedir, inclusive respostas ou mensagens para você. Confira destinatário e prévia.
- [Criar ou entrar num canal do Slack ou convidar pessoas](slack-channel-management.md).
- Admins mudarem [estilo, instruções](personalization-and-brand-kit.md), [configurações](change-settings-in-chat.md) ou convites pelo chat.
- Por padrão, enviar, encaminhar, publicar, transmitir, convidar, compartilhar, cobrar, emitir documentos fiscais (NF-e, NFS-e), excluir ou alterar agendas com convidados ou avisos em apps conectados.
- Alterar permissões pelo chat, renomear, compartilhar ou desconectar contas, sair de uma conta compartilhada ou mudar as [contas de anúncios](ad-campaigns.md) ou de [redes sociais](social-media.md) da equipe.
- Métodos de [APIs](custom-integrations.md) em Perguntar e toda gravação em canais externos do Slack. No MCP, ferramentas sem indicação de somente leitura.
- No piloto, um passo que altera algo em um [site](use-websites.md) e o primeiro passo em um site em que você entrou na sua conta.
- Agendar tarefas, salvo um retorno pessoal único neste chat em até 7 dias sem orçamento AIsa próprio, com menos de 5 tarefas únicas ativas.
- Mudar instrução, horário, visibilidade ou canal do Slack pelo chat, retomar, ativar ou aumentar orçamento AIsa. Pausar, renomear ou reduzir dispensa aprovação.
- Cancelar em definitivo ou executar agora.
- Atualizar Doc público (confira a versão, o link exibe a nova versão na hora), renomear, restaurar ou excluir [Docs](online-docs.md) com aviso se afetar link público.
- Adicionar ou mudar [dados ao vivo](sites.md). Confira os campos e quem pode ver.
- Dados acima de US$ 0,30 por pedido por padrão ou do orçamento da conversa ou tarefa. Há aviso se puder passar da estimativa. Aprove uma vez, recuse ou defina orçamento de 7 dias no chat. Sempre confirme mudanças nesse orçamento.
- Criar, editar, retomar, testar ao vivo ou excluir [automações por evento](event-triggers.md) no chat.

Após 15 minutos, em geral escolha **Aprovar** para continuar ou **Parar**, no idioma da equipe ou, na falta dele, da conta. Limites de gastos são opcionais. Tarefas agendadas param sem perguntar. Confira conta e escopo. Trocar ou reconectar invalida pedidos abertos.

## Disponibilidade e pré-requisitos

Só quem pediu decide. Escolha o cartão certo se houver vários. Os botões seguem o idioma do chat. Onde aceito, responda yes, cancel, 同意, 取消, sim ou não.

- Web: use o botão ao fim da resposta, número, opção por escrito ou confirmação ou recusa breve. Após decidir ou continuar o chat, os botões travam. Se a conexão cair, voltam na próxima verificação.
- WhatsApp: botão, número ou resposta curta. iMessage: lista sem botões.
- Telegram: botões ou respostas curtas só na conversa privada da conta vinculada. Botões antigos não valem para novos pedidos.
- Slack: inclusive para externos autorizados. Fale só com a Waka. Sem envio automático, o [Slack Connect](channel-slack.md) manda respostas e posts por DM para revisão. Só o destinatário decide em 24 horas. Aprovar envia texto e arquivos ao destino indicado e publica novos Docs para quem tiver o link. Mudanças exigem nova revisão. Recusar descarta rascunho e novos Docs intactos.

## Como usar

Confira a ação e aprove ou recuse. Se recusar, a Waka segue sem executar a ação.

Um novo pedido seu retira sua aprovação pendente. Em uma thread compartilhada do Slack, mensagens de colegas deixam o cartão aberto. Se mencionarem a Waka, receberão um aviso privado para tentar de novo após sua resposta. Em uma thread do Slack que a Waka acompanha, basta escrever “Encurte o e-mail” sem usar @Waka. Para aprovar, use o botão ou escreva “@Waka sim”. Um “sim” sozinho, uma resposta que menciona um colega ou grupo e o comando `!mute` deixam o cartão aberto. Nem `!stop` nem `!mute` aprovam ações.

No [piloto do Teams](channel-teams.md), os cartões de login e de aprovação, inclusive para [mensagens em outros lugares](teams-other-rooms.md), chegam no chat privado. Se o cartão não chegar, envie uma mensagem privada à Waka. Na prévia para conversas externas, aprove o rascunho nesse chat em até 24 horas para compartilhá-lo.

## Limites

- Tarefas agendadas param quando precisam de aprovação ou resposta. Peça a ação no chat. Consultas pagas da AIsa dentro do orçamento pré-aprovado da tarefa são a exceção.
- Uma execução agendada ainda pode cancelar a própria tarefa pessoal, ou adiar uma tarefa única (até 3 vezes em 7 dias, sem orçamento AIsa explícito), sem aprovação.
- A Waka recusa mensagens brutas codificadas, cabeçalhos e credenciais nas prévias. Informe destinatários e conteúdo separadamente.
- Para 2–20 ações na mesma conta, confira cada linha. Os e-mails mostram destinatários, assuntos e prévias. Marque os itens na web, no Slack ou no cartão do piloto do Teams. No Telegram, toque nos números. No WhatsApp e no iMessage, responda com os números, ALL ou NONE. A Waka só envia os itens selecionados e informa quais foram ignorados ou falharam. Se o acesso expirar, o envio para. Alterar a lista exige nova aprovação. Em envios individuais ou em lote, o texto aparece inteiro quando cabe. Se houver apenas um trecho, peça o texto completo antes de aprovar.
- Aprovação é consentimento, não permissão. Uma ação aprovada continua rodando só com as contas e os acessos que você já tem.
- As [verificações e respostas de cobertura](proactive-updates.md) que a própria Waka envia no Slack não passam por aprovação.

## Equívocos comuns

- Por padrão, salvar um rascunho é automático e enviá-lo exige aprovação.
- "Um colega pode aprovar o meu pedido." Só quem pediu pode responder.
- **Sempre aprovar esta ferramenta** executa a ação e ativa Auto para esta ferramenta nesta conta. Só quem gerencia a conta vê essa opção em pedidos individuais em chats internos na web, Slack, Telegram, WhatsApp ou em chats privados do Teams. Altere em [Ferramentas](connected-accounts.md).
- "Minha tarefa agendada vai esperar eu aprovar." Ela é recusada. Peça a ação no chat.
