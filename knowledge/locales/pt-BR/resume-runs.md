---
id: resume-runs
title: Continuar uma automação que parou
summary: Retome uma automação por horário que parou no meio, na página da execução ou respondendo à mensagem no Slack. Veja quem pode fazer isso e por quanto tempo.
source: f79fd3f2b2a9
---

## O que faz

Uma [automação por horário](scheduled-tasks.md) pode parar antes de terminar, por exemplo porque uma etapa precisa da sua aprovação, falta um arquivo ou a execução atingiu o limite. Você pode então continuar essa execução. A Waka sabe quais etapas concluiu e não as repete.

## Disponibilidade e pré-requisitos

Só quem criou a automação pode continuá-la. Outros membros não podem continuar a sua execução, nem mesmo administradores. O prazo é de 7 dias depois que a execução parou.

## Como usar

1. No Slack, responda na conversa da mensagem que avisa que ela parou. Escreva “Pode continuar”, informe o que faltava ou envie o arquivo. Não é preciso mencionar @Waka, nem em um canal.
2. Se a automação está em outro chat, abra a execução pelo link da mensagem e escolha **Continuar**. Depois escreva sua mensagem no chat da web.
3. Aprove as etapas que precisarem. Os pedidos de aprovação aparecem como sempre.

## Limites

- Em um canal do Slack, a Waka lê apenas os nomes das etapas e se elas deram certo, porque outras pessoas podem ler a conversa. Ela pode pedir detalhes a você. Em uma mensagem direta com a Waka, ela tem todo o contexto.
- Se não conseguir saber se uma etapa deu certo, a Waka verifica ou pergunta a você antes de repeti-la.
- No Slack, só vale uma resposta nessa conversa. Uma nova mensagem fora dela inicia um novo pedido.
- Se várias automações suas pararam na mesma conversa, sua resposta vale para a mais recente. Escreva o nome da automação se quiser outra.
- Se alguém silenciou a conversa com `!mute`, mencione @Waka na resposta.
- Se a equipe está sem créditos, adicione créditos ou fale antes com um administrador.
- Se a Waka não conseguiu entregar um resultado, use o link da mensagem.
- Suas mensagens usam créditos como qualquer outro pedido.

## Equívocos comuns

Continuar não executa a automação inteira de novo nem altera o agendamento. Se você escrever para um colega na conversa, a Waka não entende isso como um pedido para continuar.
