---
id: activity
title: Atividade: o que aguarda você e o que foi resolvido
summary: Veja em uma página as aprovações, perguntas de metas e automações por horário que aguardam você e como as anteriores terminaram. Abra cada item onde ele é resolvido, dispense ou remova.
source: 161b9f78bf19
---

## O que faz

**Atividade**, no menu do console, lista o que precisa de você e o que já foi resolvido. O número ao lado conta os itens pendentes que você ainda não abriu.

**Aguardando você** reúne:

- Cartões de aprovação que a Waka enviou a você no chat na web, Slack, Teams, WhatsApp, Telegram ou iMessage.
- Perguntas que a Waka faz enquanto trabalha em uma meta que você iniciou.
- Suas automações por horário cuja última execução falhou, foi perdida, ficou bloqueada ou pergunta se deve continuar.

**Resolvidos** guarda esses itens por dia e mostra como cada um terminou: aprovado, recusado, respondido, expirado, retirado ou dispensado. Também lista as outras execuções das suas automações por horário e o canal que recebeu o resultado. Um ponto marca um novo resultado.

## Disponibilidade e pré-requisitos

Todos os membros têm a página. Se você não a vê, ela não foi ativada na sua instalação. Você vê apenas os seus itens. Administradores não veem os seus.

## Como usar

1. Abra **Atividade**. Para ver só um tipo, escolha um app, **Metas** ou **Automações** no topo.
2. Escolha um item. Uma aprovação abre a mensagem no Slack ou no Teams, o seu pedido no grupo ou canal do Teams, ou o chat em que está. Uma meta abre a página dela. Uma automação abre aquela execução.
3. Resolva por lá. O item passa sozinho para **Resolvidos**.
4. Para deixar de lado um item pendente, escolha **Dispensar**. Para tirar da página um item resolvido, escolha **Remover**, em uma tela larga. **Desfazer**, na mensagem que aparece, reverte as duas ações.

## Limites

- Não é possível aprovar nesta página. Use os botões do cartão ou responda no próprio chat. Veja [Aprovações](approvals.md).
- Só você vê a sua página. Nem admins podem abri-la.
- Uma aprovação aguarda até ser respondida, retirada ou perder a validade. Um cartão do Teams, uma [etapa de uma automação por horário](automation-approvals.md) e a prévia para um canal externo do Slack expiram após 24 horas.
- Uma execução aguarda por 7 dias ou até a automação ser executada de novo. Depois passa para **Resolvidos**. Uma execução que concluiu só parte do trabalho vai direto para lá.
- **Resolvidos** alcança até 12 meses atrás. Aprovações e perguntas de antes de a página guardá-las não aparecem.
- De cada aprovação, a página guarda a primeira linha do cartão e onde ele estava. Ela nunca mostra o texto de um resultado.
- Seus itens são excluídos quando você sai da equipe. Os do Slack também são excluídos com [os outros dados do Slack](channel-slack.md) depois que a equipe desconecta o Slack.
- No WhatsApp, Telegram e iMessage, um item abre o chat, não a mensagem exata.

## Equívocos comuns

- Dispensar uma aprovação não a recusa, e dispensar uma pergunta não a responde. O cartão ou a meta continua aguardando você.
- Dispensar uma execução não altera a automação. Se a próxima falhar, ela aparece de novo.
- Atividade não é uma caixa de entrada. Ela não reúne mensagens de canais nem menções.
