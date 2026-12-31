---
id: approval-modes
title: Quando a Setall pergunta antes
summary: O que a Setall faz assim que você pede, o que espera sua aprovação e o que muda com Auto, Perguntar e Desativar em cada ferramenta de uma conta conectada.
---

## O que faz

Nos apps conectados, a Setall faz o trabalho do dia a dia assim que você pede e mostra um cartão antes de etapas arriscadas. Funciona igual para todas as equipes.

| O que você pede | O que a Setall faz |
| --- | --- |
| Ler | Faz |
| Alterações comuns, como atualizar um registro ou salvar um rascunho | Faz, a menos que possa alcançar pessoas de fora da empresa, movimentar dinheiro ou publicar algo |
| Mensagens a colegas e exclusões que podem ser desfeitas | Faz se você pediu exatamente isso |
| Mensagens a pessoas de fora da empresa ou a alguém que a Setall não identifica | Pergunta antes |
| Pagamentos, compras, reembolsos, faturas, documentos fiscais e contratos | Pergunta antes |
| Publicar, enviar campanhas, compartilhar ou mudar acessos | Pergunta antes |
| Excluir de vez | Pergunta antes |
| Mencionar todos ou alcançar 10 pessoas ou mais | Pergunta antes |

Você pode mudar isso em cada ferramenta de uma conta conectada:

- **Auto**: a Setall usa a ferramenta quando você pede, inclusive para um pagamento ou uma mensagem a um cliente. Se não tiver certeza de que você pediu exatamente isso, mostra um cartão.
- **Perguntar**: a Setall pergunta sempre, até para ler.
- **Desativar**: ninguém pode usar a ferramenta.

Para ver as configurações das ferramentas de uma conta, abra-a em Integrações e escolha **Ferramentas**, ou peça à Setall. Um admin pode alterá-las ou restaurar os padrões ali, ou no chat após conferir o cartão. Desativado bloqueia a ação. Perguntar exige aprovação até para ler. Em Auto, a Setall pede aprovação se não puder confirmar que você solicitou a mudança. Alterações exclusivas de admins sempre exigem aprovação de um admin no cartão. Automações só podem ler.

Em [servidores MCP personalizados](custom-mcp-servers.md), um admin define cada ferramenta nos servidores da equipe e o dono define nos servidores pessoais da mesma forma.

## Disponibilidade e pré-requisitos

Quem pode usar uma conta vê as configurações das ferramentas dela. Só quem [gerencia a conta](connected-accounts.md) pode mudá-las.

## Como usar

- Abra **Integrações**, escolha uma conta e abra **Ferramentas**. Escolha **Auto**, **Perguntar** ou **Desativar**. **Restaurar padrões** volta ao que está na tabela acima.
- Ou escolha **Sempre aprovar esta ferramenta** em um cartão. Isso define a ferramenta como Auto naquela conta.
- Ou peça no chat: “Desative os reembolsos na conta da nossa loja.” A Setall mostra a mudança e a faz depois da sua aprovação.
- Para conferir uma ação antes, diga “deixe eu aprovar primeiro”. A Setall pergunta, mesmo para uma ferramenta em Auto.
- Ao responder a um e-mail, confira os destinatários, o assunto, se houver, e o texto. Para um convite do Google Agenda, confira a agenda, o horário e quem receberá a notificação. A opção pode incluir apenas quem não usa o Google Agenda.

## Limites

- Só valem suas próprias palavras ou sua confirmação ou, em uma [meta](slack-goals.md), o plano aprovado e suas mensagens posteriores. Um colega, uma página ou um arquivo não pode aprovar por você. Pedir um resultado inclui os passos claramente necessários. Em uma mensagem, o conteúdo e os destinatários devem corresponder ao pedido.
- Quando a Setall sabe por que pergunta, o cartão mostra o motivo.
- A Setall reconhece e-mails da equipe e do domínio verificado da sua empresa. Usar o mesmo provedor público não torna ninguém um colega. Ela não vê quem recebe um e-mail de grupo e, por isso, pergunta. O mesmo vale para rascunhos salvos, responder a todos, listas e alterações na agenda que avisam convidados que ela não consegue identificar.
- [Automações](scheduled-tasks.md) leem, fazem alterações comuns sem perguntar e usam ferramentas em Auto. Para o resto, uma automação por horário precisa de uma etapa que você [aprovou antes ou pergunta a quem a criou](automation-approvals.md). As demais pulam a etapa.
- Se a Setall não conseguir conferir seu pedido naquele momento, alterações comuns e mensagens a colegas ainda são feitas no seu chat. Todo o resto mostra um cartão. Algumas instalações próprias não têm essa verificação. Nelas, as ferramentas de apps conectados em Auto são usadas diretamente. Mudanças em redes sociais e anúncios ainda pedem aprovação.
- Cada verificação consome uma pequena quantidade de [créditos](credits-and-billing.md), mesmo quando a Setall pergunta depois.
- Várias ações em um cartão, canais externos e o primeiro uso de uma conta pessoal em uma conversa do Slack sempre pedem aprovação.
- [APIs personalizadas](custom-integrations.md) têm essas configurações para cada método. [Ferramentas MCP personalizadas](custom-mcp-servers.md) sem configuração seguem o que o servidor indica sobre elas.

**O que a Setall faz em nome próprio.** Quando você pede, dispensam cartão: mensagens a colegas no Slack e no [Teams](teams-other-rooms.md), [alterações em canais do Slack](slack-channel-management.md), [configurações e instruções da equipe](change-settings-in-chat.md), nomes de contas e de Docs, [rascunhos para redes sociais](social-media.md) e [acompanhamento de páginas](watch-pages.md). Estas sempre perguntam:

- dados pagos acima do limite
- permitir que pessoas de fora da empresa vejam ou usem algo, como um Doc público ou uma integração em um canal externo
- mudar o que uma ferramenta pode fazer
- adicionar ou remover 10 pessoas ou mais em um canal, compartilhar uma conta com toda a equipe ou restaurar uma versão de um Doc

Veja em [aprovações](approvals.md) a lista completa e como responder a um cartão.

## Equívocos comuns

- "Em Auto, a Setall nunca pergunta." Ela ainda pergunta quando você não pediu exatamente aquela ação.
- "Um admin define isso para toda a equipe." Não há uma configuração única. Quem gerencia a conta escolhe para cada ferramenta.
- "Com Auto, a Setall age por conta própria." No chat, ela só usa a ferramenta quando você pede. Automações a usam apenas para o que está nas instruções.
