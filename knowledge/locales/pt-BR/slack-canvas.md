---
id: slack-canvas
title: Colabore em um canvas do Slack
summary: Peça à Waka que transforme um documento em canvas do Slack, resuma um canvas ou edite um parágrafo a partir de um comentário. Veja quem pode ler e editar.
source: 635e5493a0cd
---

## O que faz

A Waka cria um canvas no Slack e responde com o link. Todos no canal ou na DM de grupo podem editar. Se você pedir em uma DM individual ou em um comentário de um canvas, a Waka compartilha o novo canvas só com você.

## Disponibilidade e pré-requisitos

Use uma conversa do [Slack](channel-slack.md) com apenas membros verificados da sua equipe. Para criar um canvas independente, é preciso um plano pago do Slack. No plano gratuito, peça um Doc da Waka. Se a equipe conectou o Slack antes do lançamento desse recurso, um administrador precisa reconectá-lo uma vez em **Apps de chat**.

## Como usar

1. Anexe um relatório e peça “@Waka, transforme este relatório em um canvas”.
2. Abra o link, selecione um parágrafo e comente “@Waka, encurte este trecho”. A Waka edita o parágrafo e responde na conversa com o novo texto.
3. Para trabalhar em outro canvas, cole o link e peça um resumo, um novo título ou uma alteração. Cite texto suficiente para identificar um único parágrafo, título, item de lista ou célula de tabela.

## Limites

- Você e a Waka precisam de acesso. A Waka só pode editar se você também puder. Em um canal ou DM de grupo, o canvas também precisa estar visível ali. Compartilhe o canvas na conversa ou peça em uma DM individual.
- A Waka não edita canvases compartilhados com outras empresas. O recurso não está disponível em canais do Slack Connect nem em tarefas agendadas.
- Quem pode abrir um canvas também pode ler os comentários. Se isso incluir um convidado, outra empresa ou um canal privado sem a Waka, ela não usa recursos da equipe nem edita o canvas pelos comentários.
- Ao converter uma página, o estilo e os gráficos interativos se perdem. Use títulos até o nível três e tabelas com até 300 células. A Waka pode ler apenas o início de um canvas muito longo.

## Equívocos comuns

Ao alterar o texto selecionado, o marcador do comentário desaparece. A conversa continua aberta. Cite o novo texto para pedir outra edição. As alterações entram em vigor sem cartão de aprovação. O Slack mantém o histórico de versões.
