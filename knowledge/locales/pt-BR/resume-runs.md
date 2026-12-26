---
id: resume-runs
title: Continuar uma automação que parou
summary: Retome uma automação por horário que parou no meio, na página da execução ou respondendo à mensagem no seu app de chat. Veja quem pode fazer isso e por quanto tempo.
source: 8029c795ac03
---

## O que faz

Uma [automação por horário](scheduled-tasks.md) pode parar antes de terminar, por exemplo porque uma etapa precisa da sua aprovação, falta um arquivo ou a execução atingiu o limite. Você pode então continuar essa execução. A Waka sabe quais etapas concluiu e não as repete.

## Disponibilidade e pré-requisitos

Só quem criou a automação pode continuá-la. Outros membros não podem continuar a sua execução, nem mesmo administradores. O prazo é de 7 dias depois que a execução parou.

## Como usar

1. Responda à mensagem que avisa que ela parou. Escreva “Pode continuar”, informe o que faltava ou envie o arquivo.
   - **Slack**: responda na conversa dessa mensagem. Não é preciso mencionar @Waka, nem em um canal.
   - **Telegram, WhatsApp, iMessage ou chat individual no Teams**: escreva no mesmo chat. Não é preciso citar a mensagem.
   - **Chat em grupo ou canal do Teams**: responda a essa mensagem e mencione @Waka.
2. Se a automação está no chat da web, ou se você prefere continuar lá, abra a execução pelo link da mensagem e escolha **Continuar**. Depois escreva sua mensagem no chat da web.
3. Aprove as etapas que precisarem. Os pedidos de aprovação aparecem como sempre.

## Limites

- Em um canal do Slack, um canal do Teams ou um chat em grupo, a Waka lê apenas os nomes das etapas e se elas deram certo, porque outras pessoas podem ler a conversa. Ela pode pedir detalhes a você. Em um chat individual com a Waka, ela tem todo o contexto.
- Se não conseguir saber se uma etapa deu certo, a Waka verifica ou pergunta a você antes de repeti-la.
- Vale a sua primeira mensagem depois do aviso. No Slack e nos canais do Teams, só vale uma resposta nessa conversa. Uma nova mensagem fora dela inicia um novo pedido.
- Se a Waka está esperando sua aprovação ou uma resposta no chat, resolva isso primeiro. Depois responda para continuar.
- No WhatsApp, o aviso pode chegar só depois que você escrever de novo para a Waka. Responda mais uma vez depois de lê-lo.
- Se várias automações suas pararam na mesma conversa, sua resposta vale para a mais recente. Escreva o nome da automação se quiser outra.
- Se alguém silenciou uma conversa do Slack com `!mute`, mencione @Waka na resposta.
- Se a equipe está sem créditos, adicione créditos ou fale antes com um administrador. Depois disso, a execução não continua automaticamente, ao contrário de um [pedido no chat](top-ups.md).
- Se a Waka não conseguiu entregar um resultado, use o link da mensagem.
- Suas mensagens usam créditos como qualquer outro pedido.

## Equívocos comuns

Continuar não executa a automação inteira de novo nem altera o agendamento. Se você escrever para um colega na conversa, a Waka não entende isso como um pedido para continuar.
