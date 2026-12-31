---
id: model-selection
title: Como escolher o modelo de resposta
summary: Escolha seu modelo, defina padrões para a equipe e os canais do Slack ou use !fast e !deep em uma única resposta ou automação de horário.
---

## O que faz

Você pode escolher um modelo para o dia a dia e trocar para um pedido específico ou uma automação de horário. Um admin define o modelo do espaço de trabalho e os modelos de `!fast` e `!deep`.

## Disponibilidade e pré-requisitos

Com cobrança ativa, equipes no plano grátis usam o Claude Sonnet 5.6 até que um administrador faça upgrade para o plano Team em **Cobrança**. Até lá, preferências salvas e os comandos `!fast` e `!deep` não se aplicam, nem em tarefas agendadas. O upgrade para Team restaura as preferências e libera todos os modelos, mesmo depois de gastar os créditos.

Os comandos funcionam no chat web, WhatsApp, Telegram, iMessage, Slack e Microsoft Teams. Se a instalação usa um único modelo, a seção Modelo fica somente para leitura e os comandos mantêm esse modelo.

## Como usar

- Abra **Configurações → Equipe → Modelo**. Escolha **Seu modelo padrão** ou **Padrão do espaço de trabalho** para seguir a equipe. Essa escolha só vale para você nesta equipe. Também é possível pedir a mudança à Setall [no chat](change-settings-in-chat.md).
- Experimente “!fast Resuma este e-mail” ou “!deep Compare estas propostas”. Use o comando como palavra separada em qualquer parte da mensagem. No chat web, digite `!` para ver os modelos.
- No chat web, clique em **Equilibrado** ou **Inteligente** na caixa de mensagem para escolher o modelo da próxima mensagem. **Equilibrado** é o seu modelo habitual e **Inteligente** é o modelo de `!deep`. Passe o mouse sobre uma opção para ver o modelo. Depois do envio, a escolha volta para **Equilibrado**. Um comando escrito na mensagem tem prioridade.
- Para que uma [automação de horário](scheduled-tasks.md) use um desses modelos, inclua `!fast` ou `!deep` na instrução dela. Cada execução usa o modelo definido para o comando naquele momento.
- Admins podem escolher **Usar modelo padrão** para manter o modelo habitual de um comando. Em **Apps de mensagens → Slack → Gerenciar**, podem escolher um modelo para cada canal em que a Setall entrou, inclusive no Slack Connect. Também podem pedir isso em qualquer chat interno verificado. Fora do canal, informe o nome dele.
- Para canais do Microsoft Teams, admins escolhem o modelo em **Apps de mensagens → Microsoft Teams → Gerenciar** ou pedem à Setall [no chat](change-settings-in-chat.md). Canais privados não têm modelo próprio.

Em uma conversa interna verificada no Slack, uma reação temporária 👀 na sua DM ou @menção indica que a Setall está trabalhando nela. Quando um comando se aplica, aparece ⚡ ou 🧠, e a resposta final mostra o modelo. Esses sinais ficam ocultos em conversas externas ou não verificadas.

## Limites

Um comando ativo tem prioridade. Depois vêm os modelos do canal do Slack ou do Teams, pessoal e do espaço de trabalho, nessa ordem. Automações usam o modelo do canal ou do espaço de trabalho, a menos que uma de horário tenha um comando na instrução. As que usam um [script](event-triggers.md) não usam modelo. No Slack Connect e em conversas com convidados ou pessoas não verificadas, o modelo pessoal e `!deep` não se aplicam às mensagens. Você ainda pode usar `!fast`. A automação de horário de um membro pode usar `!deep` mesmo onde ninguém pode digitá-lo, como em um canal do Slack Connect. [Metas](slack-goals.md), automações iniciadas por evento e as de participantes externos mantêm o modelo habitual. No Teams, os rascunhos para conversas externas usam o modelo do canal ou do espaço de trabalho, a menos que você peça `!fast`. Chats em grupo do Teams não têm um modelo próprio.

**Equilibrado** e **Inteligente** não aparecem no chat web em equipes no plano grátis, com um único modelo, quando `!deep` está em **Usar modelo padrão** e quando o seu modelo habitual já é o de `!deep`. Uma mensagem que entra na resposta em andamento mantém o modelo dela. Escolha **Enviar depois desta resposta**, ao lado de Enviar, para que ela tenha o seu.

A Setall ignora comandos em código e em linhas de citação. Se usar os dois comandos juntos, o modelo habitual continua em uso.

## Equívocos comuns

O pedido seguinte volta ao modelo habitual. Os comandos e **Inteligente** preservam suas configurações.
