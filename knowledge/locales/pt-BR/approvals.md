---
id: approvals
title: Aprovações
summary: Algumas ações esperam sua aprovação antes de a Setall rodá-las; você aprova ou recusa no chat. Automações por horário também podem perguntar no seu chat particular.
---

## O que faz

A Setall faz [o que você pede claramente](approval-modes.md) sem cartão quando fica dentro da empresa e pode ser desfeito. Se não tiver certeza, um cartão pede sua aprovação. Recusar cancela a ação. Isso vale para:

- DMs no Slack, inclusive em grupo ou para você, e sua [resposta](channel-slack.md) à pergunta que um colega enviou por DM. Confira os destinatários e o texto.
- [Criar, entrar, sair ou arquivar um canal do Slack, mudar o tópico, convidar ou remover pessoas](slack-channel-management.md).
- Admins mudarem [estilo, instruções](personalization-and-brand-kit.md), [configurações](change-settings-in-chat.md) ou convites pelo chat.
- Enviar, encaminhar, excluir, substituir conteúdo no [SharePoint](sharepoint.md) ou alterar agendas com convidados ou avisos em apps conectados.
- Renomear contas ou compartilhá-las com colegas específicos.
- Alterações por [APIs personalizadas](custom-integrations.md) e [ferramentas MCP](custom-mcp-servers.md) que podem alterar algo.
- Editar ou retomar [automações por evento](event-triggers.md).
- Editar, mover, retomar ou executar agora [automações agendadas](scheduled-tasks.md) ou reenviar resultados.
- Renomear um [Doc](online-docs.md) ou mudar quem na equipe pode abri-lo.

Sempre pedem aprovação:

- Publicar, transmitir, compartilhar, cobrar, reembolsar, comprar e emitir documentos fiscais (NF-e, NFS-e) em apps conectados, a menos que a ferramenta esteja em Auto.
- Mudar permissões de ferramentas, permitir perguntas externas no Slack, desconectar contas ou sair delas, compartilhá-las com todos ou mudar as [contas de anúncios](ad-campaigns.md) ou de [redes sociais](social-media.md) da equipe. Perguntas externas usam créditos da equipe e ferramentas liberadas, e as respostas ficam visíveis a todos sem revisão.
- Métodos de APIs em Perguntar, toda gravação em canais externos do Slack e ferramentas MCP em Perguntar ou, sem configuração, marcadas como destrutivas.
- Um passo que altera algo em um [site](use-websites.md) e o primeiro passo em um site em que você entrou na sua conta.
- Cancelar automações agendadas, alterar a visibilidade, aprovar etapas ou aumentar o limite de gastos. Novas automações com orçamento próprio sempre pedem aprovação.
- Editar, mover, retomar, executar agora ou reenviar uma automação agendada com orçamento AIsa positivo; ou executar agora, reenviar ou manter etapas aprovadas. Destinos externos sempre exigem aprovação.
- Criar automações por evento que não sejam [acompanhamento de páginas](watch-pages.md), testá-las ao vivo ou excluí-las, e qualquer script nelas.
- Convidar 10 pessoas ou mais ou alguém de fora da empresa, e publicar uma [habilidade enviada](skill-submissions.md).
- Instalar uma [habilidade externa](skills.md) de um ZIP, pasta ou repositório público. Mesmo com aprovação automática, um admin precisa conferir a prévia e confirmar.
- Atualizar um Doc público ou abrir um Doc ao público (o link exibe a nova versão na hora), restaurar uma versão ou excluir um Doc.
- Adicionar ou mudar [dados ao vivo](sites.md). Confira os campos e quem pode ver.
- Publicar ou mudar um [site com login](sites-with-sign-in.md), mudar seus dados e adicionar ou remover clientes.
- Dados acima de US$ 0,30 por pedido por padrão ou do orçamento da conversa ou automação. Há aviso se puder passar da estimativa. Aprove uma vez, recuse ou defina orçamento de 7 dias no chat. Sempre confirme mudanças nesse orçamento.

No chat, após cerca de 25 minutos, escolha **Aprovar** ou **Parar** no idioma da equipe ou da conta. Limites de gastos opcionais. Confira conta e escopo. Trocar ou reconectar cancela pedidos abertos.

Se a [automação](scheduled-tasks.md) continuar no mesmo chat privado na web, no WhatsApp, Telegram ou Slack, a Setall lê suas mensagens enquanto trabalha. Peça de novo após a execução outras ações que exigem aprovação.

Só quem criou a automação pode escolher **Continuar** por mais um período completo. Com **Parar aqui**, após 24 horas sem resposta ou sem poder perguntar com segurança, a Setall entrega o que fez e diz o que falta. Outra mensagem no mesmo chat com o cartão aberto também encerra a execução e recebe resposta em seguida. Grupos e iMessage não recebem o cartão.

## Disponibilidade e pré-requisitos

Só quem pediu decide. Qualquer admin pode decidir sobre uma [habilidade enviada](skill-submissions.md). Use o botão ou digite o texto exato ou o número da opção. Se houver vários pedidos, escolha o cartão certo. Ao responder com um número, digite apenas os algarismos, por exemplo `1` sem ponto final.

- Na web, os botões sob a resposta travam após a escolha ou nova mensagem e voltam ao reconectar se pendentes. Cartões de [comentários do Google](google-comments.md) continuam abertos e só aceitam clique.
- O WhatsApp mostra botões ou uma lista numerada. O iMessage sempre mostra a lista. No [e-mail](channel-email.md), responda com um número, `approve` ou `deny`, ou abra o link.
- No Telegram, os botões só valem no chat privado da conta vinculada e para o pedido original.
- Slack: inclusive para externos autorizados. Dirija a resposta só à Setall. Sem envio automático, respostas e posts no [Slack Connect](channel-slack.md) passam por revisão, na conversa interna em que você pediu ou [na sua DM](slack-notices.md) em até 24 horas. Aprovar envia texto e arquivos ao destino indicado e publica novos Docs para quem tiver o link. Mudanças exigem nova revisão. Recusar descarta rascunho e novos Docs intactos.

## Como usar

Se uma ação aguarda sua aprovação, você pode perguntar “Quem vai receber?”. A Setall responde sem enviar a mensagem. Se ainda precisar da sua decisão, use o novo cartão ou a lista numerada abaixo da resposta. Os botões anteriores deixam de funcionar.

No chat original, “Pode enviar” pode aprovar a ação uma vez. “Sim, mas às 15h” gera novo cartão. Perguntas, hesitação, recusa ou mudança de assunto não aprovam. Use o cartão para ações no navegador, mais tempo, aprovação automática e novos orçamentos.

Diga “quero aprovar antes” para receber um cartão em uma ação de app conectado que rodaria direto.

Quando a Setall tem o conteúdo de um anexo do Gmail, o cartão mostra o nome e o tamanho do arquivo. Se o arquivo mudar, aprove novamente.

No Slack, colegas não aprovam por você. Em threads acompanhadas, peça ajustes sem @Setall. Para aprovar, clique ou mencione só @Setall. Respostas sem menção, mensagens a colegas, `!stop` e `!mute` não aprovam.

No [Teams](channel-teams.md), aprovações, até para [outros chats](teams-other-rooms.md), aparecem no grupo ou canal interno em que você pediu. Todos ali podem ler, mas só você responde. Nos demais casos, chegam por DM. Peça cartões ausentes ali. Aprove rascunhos externos na DM em até 24 horas.

## Limites

- Automações param se exigirem login e pulam ações que exigem aprovação. Peça no chat. As de horário podem executar [etapas que você aprova antes ou quando elas perguntam](automation-approvals.md) e fazer consultas pagas da AIsa dentro do orçamento aprovado.
- Sem aprovação, a automação pessoal por horário pode se cancelar ou, se avulsa, se adiar até 3 vezes em 7 dias sem orçamento AIsa próprio.
- Sem mensagens brutas codificadas, cabeçalhos ou credenciais. Informe destinatários e texto. Se faltar texto, use **Ver tudo** no Slack ou peça a íntegra.
- Em chats privados do WhatsApp, iMessage, Telegram e Teams, detalhes de apps conectados que não cabem no cartão, como muitos destinatários, chegam antes dele em até seis mensagens numeradas. Responda depois do cartão. Listas maiores vão para o chat na web. Um texto de mensagem longo só aparece encurtado.
- Para 2–20 itens por conta, selecione na web, no Slack ou no Teams, toque nos números no Telegram ou envie números, ALL ou NONE no WhatsApp, iMessage ou e-mail. A Setall relata falhas e itens pulados. Acesso vencido interrompe a execução. Mudanças exigem nova aprovação.
- Por repositório GitHub, confira caminhos, branch, mensagem, substituições e exclusões. Conteúdo oculto. Um commit por arquivo escolhido.
- Aprovar não dá novos acessos.
- [Verificações e respostas de cobertura](proactive-updates.md) dispensam aprovação.

## Equívocos comuns

- **Sempre aprovar esta ferramenta** ativa Auto para gestores em ações individuais na web, Slack, Telegram, WhatsApp, iMessage ou Teams. Em conversas internas do Slack, só você confirma o primeiro uso de cada conta pessoal, até para ler com Auto, exceto se a conectou ali. Todos veem o resultado. Altere [permissões](connected-accounts.md) em privado.
