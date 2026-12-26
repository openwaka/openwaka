---
id: approval-modes
title: Modos de aprovação
summary: Um admin escolhe quando a Waka pergunta antes de mudar algo em contas conectadas: Padrão, Autônomo, Rigoroso ou Manual. Veja o que cada modo pergunta e o que sempre exige aprovação.
source: 6ea0a5c7e89f
---

## O que faz

O modo de aprovação é uma configuração única para toda a equipe. Ele define quando a Waka pergunta antes de agir em uma conta conectada, como um e-mail, uma agenda ou um CRM. Vale para todas as ferramentas que ninguém configurou individualmente, nas contas atuais e nas que você conectar depois.

| Modo | Faz diretamente | Pergunta antes |
| --- | --- | --- |
| **Padrão** | Alterações como atualizar um registro ou salvar um rascunho | Enviar, convidar, compartilhar, publicar e excluir |
| **Autônomo** | Alterações comuns e, a seu pedido, mensagens a colegas ou canais internos e exclusões recuperáveis | Destinatários externos ou desconhecidos, exclusões definitivas, ações que excedem o pedido ou geram dúvidas e as listadas abaixo |
| **Rigoroso** | Salvar um rascunho de mensagem | Todas as outras alterações |
| **Manual** | Nada | Todas as alterações, incluindo rascunhos |

A leitura funciona igual em todos os modos. Uma equipe que nunca escolheu um modo usa o Padrão.

**O que sempre pergunta.** A menos que a ferramenta esteja em Auto, a Waka pergunta antes de solicitar ou capturar pagamentos, fazer compras, reembolsos, faturas, documentos fiscais, contratos, publicações, compartilhamentos ou mudanças de acesso. Também pergunta antes de enviar campanhas, mencionar todos ou enviar para 10 pessoas ou mais. Se não souber o que a ferramenta faz ou quem recebe a mensagem, ela pergunta. Isso inclui enviar um rascunho salvo, responder a todos, escrever para uma lista ou grupo e avisar convidados não identificados sobre a alteração de um evento.

## Disponibilidade e pré-requisitos

Todos os membros podem ver o modo atual. Só admins podem mudá-lo.

## Como usar

- Abra **Membros**, depois **Configurações**, e escolha um **Modo de aprovação**.
- Ou peça no chat: “Mude nossa equipe para aprovação manual.” A Waka mostra o modo atual e o novo e faz a mudança depois da sua aprovação.
- Qualquer membro pode perguntar: “Qual modo de aprovação usamos?”
- Para abrir uma exceção, abra uma conta em Integrações e defina uma ferramenta como Auto, Perguntar ou Desativar em **Ferramentas**. Veja [contas conectadas](connected-accounts.md).
- Para conferir uma ação antes, diga “deixe eu aprovar primeiro”. A Waka pergunta em todos os modos, mesmo para uma ferramenta em Auto.
- Para voltar a como a Waka funcionava antes, escolha **Padrão**.

O novo modo vale a partir do próximo pedido.

## Limites

- Ferramentas definidas individualmente como Auto, Perguntar ou Desativar mantêm essa configuração em todos os modos. Isso inclui as definidas com **Sempre aprovar esta ferramenta**.
- No modo Manual, os cartões de aprovação não oferecem mais **Sempre aprovar esta ferramenta**. Quem gerencia a conta ainda pode definir uma ferramenta como Auto em **Ferramentas**.
- [Automações](scheduled-tasks.md) fazem o que não exige aprovação. Uma por horário também pode fazer alterações [aprovadas com antecedência ou perguntar a quem a criou, no chat particular](automation-approvals.md). As demais pulam o resto. No Manual, nada pode ser aprovado com antecedência, e a aprovação de cada pergunta vale uma vez. O modo Autônomo não permite que automações enviem mais por conta própria.
- Automações criadas no Padrão não têm aprovação para alterações que não perguntavam naquele modo. Se a equipe passar para um modo que pergunta por elas, as execuções perguntam ou pulam essas etapas até alguém aprová-las ou definir a ferramenta como Auto.
- No modo Autônomo, até um e-mail, mensagem ou convite que você pediu exige aprovação se sair da empresa. A Waka confere o pedido ou, nas [metas](slack-goals.md), o plano aprovado e suas mensagens posteriores. Colegas e páginas não podem autorizar mais. Se a verificação falhar, só mensagens comuns a destinatários internos confirmados podem pular a aprovação no seu chat. As metas esperam por você.
- Quando a Waka sabe por que precisa de aprovação, o cartão mostra o motivo. Só vale o que você pediu ou confirmou, incluindo os passos claramente necessários. A mensagem e os destinatários devem corresponder ao pedido.
- Cada verificação no modo Autônomo consome uma pequena quantidade de [créditos](credits-and-billing.md), mesmo quando a Waka pergunta depois.
- Assim como no modo Padrão, no Autônomo as [ferramentas MCP personalizadas](custom-mcp-servers.md) marcadas como somente leitura são executadas diretamente, exceto se também forem marcadas como destrutivas. O modo Autônomo verifica as demais.
- O modo Autônomo também verifica o que a Waka envia ou altera em nome próprio a seu pedido: mensagens e respostas a colegas no Slack e no [Teams](teams-other-rooms.md), [alterações em canais do Slack](slack-channel-management.md) e nas [configurações](channel-slack.md), [configurações e instruções da equipe](change-settings-in-chat.md), convites a colegas, renomear [contas conectadas](connected-accounts.md) e compartilhá-las com colegas específicos, renomear um Doc e quem na equipe pode abri-lo, [rascunhos para redes sociais](social-media.md), novo material de [anúncios](ad-campaigns.md) que nenhum anúncio usa ainda, [acompanhar páginas](watch-pages.md), alterações por [APIs personalizadas](custom-integrations.md) e retomar ou alterar [automações por evento](event-triggers.md). Scripts ainda pedem aprovação. As instruções substituídas são citadas no chat.
- A Waka ainda pergunta antes de adicionar ou remover 10 pessoas ou mais em um canal, convidar esse número de pessoas ou alguém de fora, compartilhar uma conta com toda a equipe ou sair de uma conta compartilhada, liberar uma integração ou a Waka em canais externos, ativar contas da equipe nos canais do Slack, responder em todos os canais sem ser mencionada, mudar permissões de API ou este modo, publicar a habilidade de um colega, restaurar uma versão de um Doc, mudar um Doc público ou mostrar dados em tempo real a mais pessoas. Publicar Docs, sites, outras alterações em anúncios e redes sociais e dados pagos mantêm [suas próprias aprovações](approvals.md).
- Várias ações em um cartão, canais externos e o primeiro uso de uma conta pessoal em uma conversa do Slack continuam exigindo aprovação, também no Autônomo.
- A Waka reconhece e-mails da equipe e do domínio verificado da sua empresa. Usar o mesmo provedor público não basta. Cada canal do Slack conta como um destino. A Waka verifica se o canal é compartilhado com outras empresas, mas nem sempre vê convidados ou quem recebe e-mails de grupo.

## Equívocos comuns

- "No Autônomo, a Waka nunca pergunta." Ela ainda pergunta antes das ações listadas acima.
- "O Manual substitui as ferramentas que defini como Auto." As configurações individuais continuam. Restaure o padrão da ferramenta para que ela siga o modo.
- "Cada membro pode escolher seu modo." Há um só modo para a equipe, e só admins o mudam.
