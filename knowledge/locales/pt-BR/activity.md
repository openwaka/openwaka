---
id: activity
title: Atividade: o que aguarda você e o que foi resolvido
summary: Veja em uma página as aprovações, perguntas de metas e automações por horário que aguardam você e como as anteriores terminaram. Abra cada item onde ele é resolvido, dispense ou remova.
---

## O que faz

**Atividade**, no menu do console, reúne em uma única página o que precisa de você, as solicitações de acesso a documentos que você enviou e o que já foi resolvido. O número ao lado conta os itens pendentes não lidos mais as solicitações de acesso a documentos aguardando sua decisão.

**Aguardando você** reúne:

- Cartões de aprovação que a Setall enviou a você no chat na web, Slack, Teams, WhatsApp, Telegram, iMessage ou por [e-mail](channel-email.md).
- Perguntas que a Setall faz enquanto trabalha em uma meta que você iniciou.
- Suas automações por horário cuja última execução falhou, foi perdida, ficou bloqueada ou pergunta se deve continuar.
- Solicitações de colegas pedindo acesso a um documento restrito que você criou (ou cujo autor saiu da equipe, se você for admin). Você pode escolher **Permitir visualização** ou **Não permitir** diretamente ali. Apenas quem recebe acesso é avisado.

**Enviadas por você** aparece quando você solicitou acesso a um documento nos últimos 14 dias. O título do documento aparece assim que você tiver acesso; caso contrário, o item continua como enviado, sem confirmar se o documento existe ou se foi recusado.

**Resolvidos** guarda os itens concluídos por dia e mostra como cada um terminou: aprovado, recusado, respondido, expirado, retirado, dispensado, ou permitida, recusada ou encerrada para solicitações de documentos. Também lista as outras execuções das suas automações por horário e o canal que recebeu o resultado. Um ponto azul marca um novo resultado, um amarelo algo que espera por você e um vermelho uma execução que falhou.

## Disponibilidade e pré-requisitos

Todos os membros têm a página. Se você não a vê, ela não foi ativada na sua instalação. Você vê apenas os seus itens. Administradores não veem os seus.

## Como usar

1. Abra **Atividade**. Para ver só um tipo, escolha um app, **Metas**, **Automações** ou **Solicitações** no topo.
2. Escolha um item. Uma aprovação abre a mensagem no Slack ou no Teams, o seu pedido no grupo ou canal do Teams, ou o chat em que está. A de um e-mail abre uma página com **Aprovar** e **Recusar**. Uma meta abre a página dela. Uma automação abre aquela execução. Em uma solicitação recebida, escolha **Permitir visualização** ou **Não permitir** diretamente na linha, ou abra o link do documento.
3. Resolva por lá. O item passa sozinho para **Resolvidos**.
4. Para deixar de lado um item pendente, escolha **Dispensar**. Para tirar da página um item resolvido, escolha **Remover**, em uma tela larga. A linha fica no lugar com **Desfazer** até você sair da lista, ou por alguns segundos em uma tela sensível ao toque.

## Limites

- Cartões de aprovação não podem ser aprovados nesta página; use os botões do cartão ou responda no próprio chat. Veja [Aprovações](approvals.md). Solicitações recebidas de acesso a documentos podem ser respondidas diretamente nesta página.
- As solicitações ficam disponíveis por 14 dias e depois expiram e saem da lista. A seção **Enviadas por você** nunca confirma se um documento existe ou se foi recusado.
- Só você vê a sua página. Nem admins podem abri-la.
- Uma aprovação aguarda até ser respondida, retirada ou perder a validade. Um cartão do Teams, uma [etapa de uma automação por horário](automation-approvals.md), um pedido enviado por e-mail e a prévia para um canal externo do Slack expiram após 24 horas.
- Uma execução aguarda por 7 dias ou até a automação ser executada de novo. Depois passa para **Resolvidos**. Uma execução que concluiu só parte do trabalho vai direto para lá.
- **Resolvidos** alcança até 12 meses atrás. Aprovações e perguntas de antes de a página guardá-las não aparecem.
- De cada aprovação, a página guarda a primeira linha do cartão e onde ele estava. Ela nunca mostra o texto de um resultado.
- Seus itens são excluídos quando você sai da equipe. Os do Slack também são excluídos com [os outros dados do Slack](channel-slack.md) depois que a equipe desconecta o Slack.
- No WhatsApp, Telegram e iMessage, um item abre o chat, não a mensagem exata.

## Equívocos comuns

- Dispensar uma aprovação não a recusa, e dispensar uma pergunta não a responde. O cartão ou a meta continua aguardando você.
- Dispensar uma execução não altera a automação. Se a próxima falhar, ela aparece de novo.
- Atividade não é uma caixa de entrada. Ela não reúne mensagens de canais nem menções.
