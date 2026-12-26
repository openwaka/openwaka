---
id: approvals
title: Aprovações
summary: Algumas ações esperam sua aprovação antes de a Waka rodá-las; você aprova ou recusa no chat. Automações por horário também podem perguntar no seu chat particular.
source: da29df7f0603
---

## O que faz

Recusar cancela a ação. No modo [Autônomo](approval-modes.md), mensagens no Slack, alterações em canais, muitas configurações da equipe, alterações por APIs personalizadas e algumas mudanças em Docs que você pede podem ser feitas sem cartão. A Waka pede aprovação para:

- Toda DM no Slack que você pedir, inclusive em grupo ou para você. Confira todos os destinatários e a prévia.
- Sua [resposta](channel-slack.md) à pergunta que um colega enviou por DM, na conversa dele ou em particular.
- [Criar, entrar, sair ou arquivar um canal do Slack, mudar o tópico, convidar ou remover pessoas](slack-channel-management.md).
- Admins mudarem [estilo, instruções](personalization-and-brand-kit.md), [configurações](change-settings-in-chat.md) ou convites pelo chat. Permitir perguntas externas no Slack usa créditos da equipe e ferramentas liberadas. As respostas ficam visíveis a todos sem revisão.
- No [modo Padrão](approval-modes.md), enviar, encaminhar, publicar, transmitir, convidar, compartilhar, cobrar, reembolsar, comprar, emitir documentos fiscais (NF-e, NFS-e), excluir, substituir conteúdo no [SharePoint](sharepoint.md) ou alterar agendas com convidados ou avisos em apps conectados.
- Alterar permissões pelo chat, renomear ou desconectar contas, mudar quem pode usá-las ou mudar as [contas de anúncios](ad-campaigns.md) ou de [redes sociais](social-media.md) da equipe.
- Métodos de [APIs](custom-integrations.md) em Perguntar e toda gravação em canais externos do Slack. Por padrão, [ferramentas MCP](custom-mcp-servers.md) marcadas como destrutivas ou sem indicação de somente leitura.
- Um passo que altera algo em um [site](use-websites.md) e o primeiro passo em um site em que você entrou na sua conta.
- Criar automações iniciadas por evento, que publiquem fora deste chat, com orçamento AIsa ou com etapas aprovadas antes, e [alguns outros casos](scheduled-tasks.md).
- Mudar instrução, horário, visibilidade ou canal do Slack pelo chat, retomar, ativar ou aumentar orçamento AIsa. Pausar, renomear ou reduzir dispensa aprovação.
- Cancelar uma automação em definitivo, executar agora ou enviar novamente um resultado salvo.
- Atualizar Doc público (confira a versão, o link exibe a nova versão na hora), renomear, restaurar, alterar quem pode abrir ou excluir [Docs](online-docs.md) com aviso se afetar link público.
- Adicionar ou mudar [dados ao vivo](sites.md). Confira os campos e quem pode ver.
- Publicar ou mudar um [site com login](sites-with-sign-in.md), mudar seus dados e adicionar ou remover clientes.
- Dados acima de US$ 0,30 por pedido por padrão ou do orçamento da conversa ou automação. Há aviso se puder passar da estimativa. Aprove uma vez, recuse ou defina orçamento de 7 dias no chat. Sempre confirme mudanças nesse orçamento.
- Criar, editar, retomar, testar ao vivo ou excluir [automações por evento](event-triggers.md) no chat.

No chat, após cerca de 25 minutos, escolha **Aprovar** ou **Parar** no idioma da equipe ou da conta. Limites de gastos opcionais. Confira conta e escopo. Trocar ou reconectar cancela pedidos abertos.

Se a [automação](scheduled-tasks.md) continuar no mesmo chat privado na web, no WhatsApp, Telegram ou Slack, a Waka lê suas mensagens enquanto trabalha. Peça de novo após a execução outras ações que exigem aprovação.

Só quem criou a automação pode escolher **Continuar** por mais um período completo. Com **Parar aqui**, após 24 horas sem resposta ou sem poder perguntar com segurança, a Waka entrega o que fez e diz o que falta. Outra mensagem no mesmo chat com o cartão aberto também encerra a execução e recebe resposta em seguida. Grupos e iMessage não recebem o cartão.

## Disponibilidade e pré-requisitos

Só quem pediu decide. Qualquer admin pode decidir sobre uma [habilidade enviada](skill-submissions.md). Use o botão ou digite o texto exato ou o número da opção. Se houver vários pedidos, escolha o cartão certo.

- Na web, os botões sob a resposta travam após a escolha ou nova mensagem e voltam ao reconectar se pendentes. Cartões de [comentários do Google](google-comments.md) continuam abertos e só aceitam clique.
- O WhatsApp mostra botões ou uma lista numerada. O iMessage sempre mostra a lista.
- No Telegram, os botões só valem no chat privado da conta vinculada e para o pedido original.
- Slack: inclusive para externos autorizados. Dirija a resposta só à Waka. Sem envio automático, respostas e posts no [Slack Connect](channel-slack.md) passam por revisão, na conversa interna em que você pediu ou [na sua DM](slack-notices.md) em até 24 horas. Aprovar envia texto e arquivos ao destino indicado e publica novos Docs para quem tiver o link. Mudanças exigem nova revisão. Recusar descarta rascunho e novos Docs intactos.

## Como usar

No chat original, “Pode enviar” pode aprovar a ação uma vez. “Sim, mas às 15h” gera novo cartão. Perguntas, hesitação, recusa ou mudança de assunto não aprovam. Use o cartão para ações no navegador, mais tempo, aprovação automática e novos orçamentos.

Diga “quero aprovar antes” para receber um cartão em uma ação de app conectado que rodaria direto.

No Slack, colegas não aprovam por você. Em threads acompanhadas, peça ajustes sem @Waka. Para aprovar, clique ou mencione só @Waka. Respostas sem menção, mensagens a colegas, `!stop` e `!mute` não aprovam.

No [piloto do Teams](channel-teams.md), aprovações, até para [outros chats](teams-other-rooms.md), aparecem no grupo ou canal interno em que você pediu. Todos ali podem ler, mas só você responde. Nos demais casos, chegam por DM. Peça cartões ausentes ali. Aprove rascunhos externos na DM em até 24 horas.

## Limites

- Automações param se exigirem login e pulam ações que exigem aprovação. Peça no chat. As de horário podem executar [etapas que você aprova antes ou quando elas perguntam](automation-approvals.md) e fazer consultas pagas da AIsa dentro do orçamento aprovado.
- Sem aprovação, a automação pessoal por horário pode se cancelar ou, se avulsa, se adiar até 3 vezes em 7 dias sem orçamento AIsa próprio.
- Sem mensagens brutas codificadas, cabeçalhos ou credenciais. Informe destinatários e texto. Se faltar texto, use **Ver tudo** no Slack ou peça a íntegra.
- Em chats privados do WhatsApp, iMessage, Telegram e Teams, detalhes de apps conectados que não cabem no cartão, como muitos destinatários, chegam antes dele em até seis mensagens numeradas. Responda depois do cartão. Listas maiores vão para o chat na web. Um texto de mensagem longo só aparece encurtado.
- Para 2–20 itens por conta, selecione na web, Slack ou Teams, toque nos números no Telegram ou envie números, ALL ou NONE no WhatsApp ou iMessage. A Waka relata falhas e itens pulados. Acesso vencido interrompe a execução. Mudanças exigem nova aprovação.
- Por repositório GitHub, confira caminhos, branch, mensagem, substituições e exclusões. Conteúdo oculto. Um commit por arquivo escolhido.
- Aprovar não dá novos acessos.
- [Verificações e respostas de cobertura](proactive-updates.md) no Slack dispensam aprovação.

## Equívocos comuns

- No modo Padrão, salvar um rascunho é automático e enviá-lo exige aprovação.
- **Sempre aprovar esta ferramenta** ativa Auto para gestores em ações individuais na web, Slack, Telegram, WhatsApp ou chat privado do Teams. Em conversas internas do Slack, só você confirma o primeiro uso de cada conta pessoal, até para ler com Auto, exceto se a conectou ali. Todos veem o resultado. Altere [permissões](connected-accounts.md) em privado.
