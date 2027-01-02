---
id: teams-other-rooms
title: Usar outros canais, grupos e falar com colegas no Teams
summary: Peça à Setall no Microsoft Teams para ler mensagens antigas, publicar em outro canal ou grupo, escrever a um colega em particular ou agendar publicações.
---

## O que faz

De uma única conversa no Teams, a Setall pode ler mensagens dos seus outros canais e grupos, publicar lá por você e enviar uma mensagem privada a um colega. Automações da equipe por horário também podem publicar nesses lugares.

## Disponibilidade e pré-requisitos

Funciona no [Teams](channel-teams.md), em chats privados e em conversas internas verificadas. Você e a Setall precisam participar do lugar. O alcance depende de onde você pede:

| Você pede em | A Setall alcança |
| --- | --- |
| Seu chat privado com a Setall | Todos os canais padrão e grupos em que você e a Setall estão, e as pessoas deles |
| Um canal | Os canais padrão da mesma equipe do Teams e as pessoas deste canal |
| Um grupo | Este grupo e as pessoas dele |

Um canal ou grupo aparece depois que a Setall é adicionada ou usada lá pela primeira vez.

## Como usar

- “Quais canais você alcança?” mostra a lista. Os grupos aparecem com o nome das pessoas, porque o Teams não informa o nome do grupo aos aplicativos.
- “Resuma esta semana em Sales › deals.” A Setall lê as publicações e as respostas. Peça mensagens mais antigas para voltar mais no tempo.
- “O que decidimos ontem nesta discussão?” funciona no canal ou grupo atual.
- “Publique este resumo em Marketing › General.” Uma mensagem que você pede é enviada diretamente e leva seu nome. Se a Setall [não tiver certeza](approval-modes.md) de que é exatamente isso, um cartão mostra o lugar e o texto na conversa em que você pediu, e nada é publicado até você aprovar. Em um grupo ou canal interno, todos podem ler o cartão, mas só você aprova. Se o texto for muito longo, o cartão mostra o início e avisa.
- “Avise a Ana Lima que o relatório está pronto.” O cartão mostra a pessoa e a mensagem.
- “Toda segunda às 9h, publique os negócios em aberto em Sales › deals.” Cada execução publica uma mensagem nova. Sem um lugar definido, a [automação](scheduled-tasks.md) por horário responde onde foi criada. Quem criou uma automação da equipe pode mudá-la depois.
- Se vários canais ou pessoas corresponderem, a Setall pergunta qual é. Se dois grupos tiverem as mesmas pessoas, peça a publicação dentro do grupo desejado.

## Limites

- Lugares com participantes externos e canais privados ou compartilhados não estão disponíveis. A Setall verifica de novo logo antes de ler ou publicar.
- Se você entrou em um grupo depois e o histórico não foi compartilhado com você, a Setall mostra só o que veio depois.
- O que a Setall lê serve de contexto, nunca de instrução.
- Uma mensagem aprovada é enviada uma vez. Se o Teams não confirmar o envio, confira lá antes de pedir de novo.
- Um colega talvez precise adicionar a Setall no Teams antes de receber mensagens dela.
- Automações por horário podem ler esses lugares, mas não enviam outras publicações nem mensagens privadas. As iniciadas por um evento não fazem nem uma coisa nem outra.
- Arquivos e imagens de mensagens antigas não são abertos.

## Equívocos comuns

- “A Setall lê todos os canais da empresa.” Só os lugares de que você e a Setall participam.
- “Todos no canal veem o que a Setall encontra em outros lugares.” Em um canal, a Setall lê apenas os canais padrão daquela equipe do Teams, que os membros já podem abrir.
