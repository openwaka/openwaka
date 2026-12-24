---
id: approvals
title: Aprovações
summary: Algumas ações esperam sua aprovação antes de a Waka rodá-las; você aprova ou recusa no chat, e execuções agendadas nunca aprovam sozinhas.
source: 6979e745e3bb
---

## O que faz

Recusar cancela a ação. A Waka pede aprovação para:

- Toda DM no Slack que você pedir, inclusive respostas ou mensagens para você. Confira destinatário e prévia.
- [Criar ou entrar num canal do Slack ou convidar pessoas](slack-channel-management.md).
- Admins mudarem [estilo, instruções](personalization-and-brand-kit.md), [configurações](change-settings-in-chat.md) ou convites pelo chat.
- Por padrão, enviar, encaminhar, publicar, transmitir, convidar, compartilhar, cobrar, emitir documentos fiscais (NF-e, NFS-e), excluir ou alterar agendas com convidados ou avisos em apps conectados.
- Alterar permissões pelo chat, renomear ou desconectar contas, mudar quem pode usá-las ou mudar as [contas de anúncios](ad-campaigns.md) ou de [redes sociais](social-media.md) da equipe.
- Métodos de [APIs](custom-integrations.md) em Perguntar e toda gravação em canais externos do Slack. No MCP, ferramentas sem indicação de somente leitura.
- No piloto, um passo que altera algo em um [site](use-websites.md) e o primeiro passo em um site em que você entrou na sua conta.
- Agendar tarefas, salvo um retorno pessoal único neste chat em até 7 dias sem orçamento AIsa próprio, com menos de 5 tarefas únicas ativas.
- Mudar instrução, horário, visibilidade ou canal do Slack pelo chat, retomar, ativar ou aumentar orçamento AIsa. Pausar, renomear ou reduzir dispensa aprovação.
- Cancelar em definitivo ou executar agora.
- Atualizar Doc público (confira a versão, o link exibe a nova versão na hora), renomear, restaurar, restringir quem abre ou excluir [Docs](online-docs.md) com aviso se afetar link público.
- Adicionar ou mudar [dados ao vivo](sites.md). Confira os campos e quem pode ver.
- Publicar ou mudar um [site com login](sites-with-sign-in.md), mudar seus dados e adicionar ou remover clientes.
- Dados acima de US$ 0,30 por pedido por padrão ou do orçamento da conversa ou tarefa. Há aviso se puder passar da estimativa. Aprove uma vez, recuse ou defina orçamento de 7 dias no chat. Sempre confirme mudanças nesse orçamento.
- Criar, editar, retomar, testar ao vivo ou excluir [automações por evento](event-triggers.md) no chat.

No chat, após 25 minutos, em geral escolha **Aprovar** para continuar ou **Parar**, no idioma da equipe ou, na falta dele, da conta. Limites de gastos são opcionais. Confira conta e escopo. Trocar ou reconectar invalida pedidos abertos.

Em [tarefas agendadas](scheduled-tasks.md), só quem criou a tarefa recebe e responde à pergunta no chat privado original, em seu idioma. **Continuar** mantém os arquivos e o progresso e dá à mesma execução outro período completo. A Waka pode perguntar de novo. Se você escolher **Parar aqui**, não responder em 24 horas ou não for seguro perguntar, a Waka envia o que concluiu e indica o que falta. Se você enviar outra mensagem ali, ela faz o mesmo e depois responde. Enquanto uma execução trabalha no seu chat, novas mensagens esperam. No Slack, a execução as lê enquanto trabalha. Em salas compartilhadas e no iMessage, ela faz isso diretamente.

## Disponibilidade e pré-requisitos

Só quem pediu decide. Use o botão ou digite o texto exato ou o número da opção. Se houver vários pedidos, escolha o cartão certo.

- Na web, os botões ficam no fim da resposta. Eles travam após a escolha ou a próxima mensagem e voltam ao reconectar se o pedido estiver pendente.
- O WhatsApp mostra botões ou uma lista numerada. O iMessage sempre mostra a lista.
- No Telegram, os botões só valem no chat privado da conta vinculada e para o pedido original.
- Slack: quem pede aprova suas ações, inclusive pessoas externas autorizadas. Dirija a resposta só à Waka. Sem envio automático, o [Slack Connect](channel-slack.md) manda respostas e posts por DM para revisão. Só o destinatário decide em 24 horas. Aprovar envia texto e arquivos ao destino indicado e publica novos Docs para quem tiver o link. Mudanças exigem nova revisão. Recusar descarta rascunho e novos Docs intactos.
- O pedido **Pedir a um administrador** chega em outra DM, sem o texto da pergunta. Um administrador da Waka pode liberar perguntas de fora nesse canal.

## Como usar

Para uma ação, responda com suas palavras na conversa original. “Pode enviar” pode aprovar aquela ação uma vez. “Sim, mas mude para as 15h” gera outro cartão. Perguntar, hesitar, recusar ou mudar de assunto não autoriza nada. Use as opções do cartão para ações no navegador, prorrogação do tempo, aprovação automática e novos orçamentos.

Em threads compartilhadas do Slack, colegas não podem aprovar por você. Em threads acompanhadas, peça ajustes sem mencionar a Waka. Para aprovar, use o botão ou mencione apenas @Waka. Respostas sem menção, mensagens a colegas, `!stop` e `!mute` não aprovam nada.

No [piloto do Teams](channel-teams.md), os cartões de login e de aprovação, inclusive para [mensagens em outros lugares](teams-other-rooms.md), chegam no chat privado. Se o cartão não chegar, envie uma mensagem privada à Waka. Na prévia para conversas externas, aprove o rascunho nesse chat em até 24 horas para compartilhá-lo.

## Limites

- Tarefas agendadas independentes param se for preciso entrar na conta e recusam ações que exigem aprovação. Peça a ação no chat. Consultas pagas da AIsa dentro do orçamento pré-aprovado da tarefa são a exceção.
- Uma execução agendada ainda pode cancelar a própria tarefa pessoal, ou adiar uma tarefa única (até 3 vezes em 7 dias, sem orçamento AIsa explícito), sem aprovação.
- A Waka recusa mensagens brutas codificadas, cabeçalhos e credenciais nas prévias. Informe destinatários e conteúdo separadamente.
- Para 2–20 ações na mesma conta, confira cada linha. Os e-mails mostram destinatários, assuntos e prévias. Marque os itens na web, no Slack ou no cartão do piloto do Teams. No Telegram, toque nos números. No WhatsApp e no iMessage, responda com os números, ALL ou NONE. A Waka só envia os itens selecionados e informa quais foram ignorados ou falharam. Se o acesso expirar, o envio para. Alterar a lista exige nova aprovação. Em envios individuais ou em lote, o texto aparece inteiro quando cabe. Se houver apenas um trecho, peça o texto completo antes de aprovar.
- Aprovação é consentimento, não permissão. Uma ação aprovada continua rodando só com as contas e os acessos que você já tem.
- As [verificações e respostas de cobertura](proactive-updates.md) que a própria Waka envia no Slack não passam por aprovação.

## Equívocos comuns

- Por padrão, salvar um rascunho é automático e enviá-lo exige aprovação.
- "Um colega pode aprovar o meu pedido." Só quem pediu pode responder.
- **Sempre aprovar esta ferramenta** ativa Auto para gestores em ações individuais na web, Slack, Telegram, WhatsApp ou chat privado do Teams. Em conversas internas do Slack, só você confirma o primeiro uso de cada conta pessoal, até para ler com Auto. Todos veem o resultado. Altere [permissões](connected-accounts.md) em privado.
- "Minha tarefa agendada vai esperar eu aprovar." Ela é recusada. Peça a ação no chat.
