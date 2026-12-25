---
id: model-selection
title: Como escolher o modelo de resposta
summary: Escolha seu modelo, defina padrões para a equipe e os canais do Slack ou use !fast e !deep em uma única resposta.
source: e531107ab5fb
---

## O que faz

Você pode escolher um modelo para o dia a dia e trocar para um pedido específico. Um admin define o modelo do espaço de trabalho e os modelos de `!fast` e `!deep`.

## Disponibilidade e pré-requisitos

Os comandos funcionam no chat web, WhatsApp, Telegram, iMessage, Slack e Microsoft Teams. Se a instalação usa um único modelo, a seção Modelo fica somente para leitura e os comandos mantêm esse modelo.

## Como usar

- Abra **Configurações → Equipe → Modelo**. Escolha **Seu modelo padrão** ou **Padrão do espaço de trabalho** para seguir a equipe. Essa escolha só vale para você nesta equipe. Também é possível pedir a mudança à Waka [no chat](change-settings-in-chat.md).
- Experimente “!fast Resuma este e-mail” ou “!deep Compare estas propostas”. Use o comando como palavra separada em qualquer parte da mensagem. No chat web, digite `!` para ver os modelos.
- Admins podem escolher **Usar modelo padrão** para manter o modelo habitual de um comando. Em **Apps de mensagens → Slack → Gerenciar**, podem escolher um modelo para cada canal em que a Waka entrou, inclusive no Slack Connect. Também podem pedir e aprovar em qualquer chat interno verificado. Fora do canal, informe o nome dele.
- Para canais do Microsoft Teams, admins escolhem o modelo em **Apps de mensagens → Microsoft Teams → Gerenciar** ou pedem à Waka [no chat](change-settings-in-chat.md). Canais privados não têm modelo próprio.

Em uma conversa interna verificada no Slack, uma reação temporária 👀 na sua DM ou @menção indica que a Waka está trabalhando nela. Quando um comando se aplica, aparece ⚡ ou 🧠, e a resposta final mostra o modelo. Esses sinais ficam ocultos em conversas externas ou não verificadas.

## Limites

Um comando ativo tem prioridade. Depois vêm os modelos do canal do Slack ou do Teams, pessoal e do espaço de trabalho, nessa ordem. Automações usam o modelo do canal ou do espaço de trabalho. As que usam um [script](event-triggers.md) não usam modelo. No Slack Connect e em conversas com convidados ou pessoas não verificadas, o modelo pessoal e `!deep` não se aplicam. Você ainda pode usar `!fast`. No Teams, os rascunhos para conversas externas usam o modelo do canal ou do espaço de trabalho, a menos que você peça `!fast`. Chats em grupo do Teams não têm um modelo próprio.

A Waka ignora comandos em código e em linhas de citação. Se usar os dois comandos juntos, o modelo habitual continua em uso.

## Equívocos comuns

O pedido seguinte volta ao modelo habitual. Os comandos preservam suas configurações.
