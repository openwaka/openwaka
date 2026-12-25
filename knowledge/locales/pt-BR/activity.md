---
id: activity
title: Atividade: o que depende de você
summary: Veja em uma página todas as aprovações, perguntas de metas e automações por horário não concluídas que dependem de você e abra o lugar certo para resolver.
source: 44c5afea71d4
---

## O que faz

**Atividade**, no menu do console, lista o que precisa de você. O número ao lado mostra quantos itens aguardam.

- **Aguardando sua aprovação**: cartões que a Waka enviou a você no chat na web, Slack, Teams, WhatsApp, Telegram ou iMessage e que você ainda não respondeu.
- **Metas aguardando sua resposta**: perguntas que a Waka faz enquanto trabalha em uma meta que você iniciou.
- **Automações por horário não concluídas**: as suas cuja última execução falhou, foi perdida, ficou bloqueada ou pergunta se deve continuar.

## Disponibilidade e pré-requisitos

Todos os membros têm a página. Se você não a vê, ela não foi ativada na sua instalação. Você vê apenas os seus itens. Administradores não veem os seus.

## Como usar

1. Abra **Atividade**.
2. Escolha o botão do item. Uma aprovação abre a mensagem no Slack ou no Teams, o seu pedido no grupo ou canal do Teams, ou o chat em que está. Uma meta abre a página dela. Uma automação abre aquela execução.
3. Resolva por lá. O item sai da lista sozinho.
4. Para ocultar uma execução que não precisa ver, escolha **Dispensar**. Para trazê-la de volta, escolha **Desfazer** na mensagem que aparece.

## Limites

- Não é possível aprovar nesta página. Use os botões do cartão ou responda no próprio chat. Veja [Aprovações](approvals.md).
- Uma aprovação fica na lista até ser respondida, retirada ou perder a validade. Um cartão do Teams e a prévia para um canal externo do Slack saem após 24 horas.
- Uma execução sai após 7 dias ou quando a automação é executada de novo. Execuções que concluíram só parte do trabalho não aparecem.
- No WhatsApp, Telegram e iMessage, o botão abre o chat, não a mensagem exata.
- Cartões enviados antes de a página ser ativada na sua instalação podem não aparecer.

## Equívocos comuns

- Dispensar uma execução não altera a automação. Se a próxima falhar, ela aparece de novo.
- Atividade não é uma caixa de entrada. Ela não reúne mensagens de canais nem menções.
