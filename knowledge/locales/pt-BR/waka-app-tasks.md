---
id: waka-app-tasks
title: Automações, Atividade e Metas no app da Setall
summary: No app da Setall, veja o que roda e quando, crie ou altere uma automação, escolha quem a vê, resolva o que aguarda você e acompanhe suas metas.
---

## O que faz

[O app da Setall](waka-app.md) tem três páginas ao lado do seu chat e das suas tarefas:

- **Automações** lista o que a Setall faz sozinha, [em horários definidos](scheduled-tasks.md) ou [quando algo acontece](event-triggers.md).
- **Atividade** mostra [o que aguarda você](activity.md): aprovações, perguntas, colegas que querem ver um documento e automações que não terminaram.
- **Metas** lista [aquilo em que a Setall trabalha](slack-goals.md) para você.

## Disponibilidade e pré-requisitos

- Você precisa do app da Setall.
- **Atividade** e **Metas** só aparecem se a sua instalação as ativou.
- Os resultados podem ir para o Slack quando ele está conectado. Só um administrador pode enviar uma automação para um canal do Slack pelo app.

## Como usar

1. Abra **Automações**. No celular, toque na sua foto para encontrar as três páginas. Cada automação diz se está ativa, o que a inicia e para onde vai o resultado. **Com falhas** significa que a última execução falhou ou não aconteceu, ou que a Setall não consegue ler o que a inicia. O motivo aparece logo abaixo. Filtre pelo status, no computador também pelo gatilho, ou escolha **Encerradas** para ver as que já acabaram. Você também pode buscar. No celular, a busca aparece a partir de oito automações. **Calendário** mostra uma semana com o que rodou e o que vai rodar em horários definidos.
2. Para criar uma, escolha **Nova automação**. Dê um título, diga o que a Setall deve fazer e escolha os dias, o horário e o destino do resultado. **Ver modelos** oferece atualizações da manhã, como vendas da loja ou gastos com anúncios, às 8h30. Se uma delas precisar de uma ferramenta, conecte-a ali mesmo.
3. Para alterar uma automação, escolha **Mais** no fim da linha. No computador você também pode clicar com o botão direito, e no celular, manter o dedo sobre ela. Ali você executa agora, pausa, altera os dias ou o horário, altera o destino ou exclui. Novos dias ou um novo horário também reativam uma automação pausada.
4. Toque em uma automação que começa com um evento para ler o que ela faz e o que deu errado. Se você a criou ou é administrador, em **Mais** também pode pausar, reativar ou excluir, ou abrir o console web, onde se altera o resto.
5. **Quem pode ver** mostra a sua automação para toda a equipe ou só para você. Uma automação da equipe usa só as contas compartilhadas da equipe. Uma só sua usa as suas próprias contas, por isso o app mostra antes o que ela faz.
6. Abra **Atividade** para resolver o que aguarda você. O botão de cada item abre a conversa, a automação ou a página onde você responde. Se um login expirou, escolha **Reconectar** e entre de novo. Você pode deixar um colega ver um documento ali mesmo. **Dispensar** tira o item da lista, e **Desfazer** o traz de volta.
7. Abra **Metas** para ver o andamento de cada uma e o que ela aguarda. Uma meta abre no navegador.

## Limites

- O app cria automações que se repetem todos os dias, de segunda a sexta ou uma vez por semana. Para outros horários, fale com a Setall no chat.
- Para criar uma automação que começa com um evento, use o console web ou peça à Setall no chat. O que a Setall faz por conta própria para a equipe fica só no console web.
- Só quem criou a automação decide quem a vê. Uma que publica em um grupo do Teams não pode ficar privada.
- Qualquer pessoa pode pausar uma automação da equipe com horário definido. Só quem a criou ou um administrador pode reativá-la, ou pausar uma que começa com um evento.
- Depois que os resultados de uma automação vão para o Slack, não podem voltar para o app. Para isso, crie uma nova automação.
- Excluir uma automação não pode ser desfeito. As execuções anteriores ficam no console web, menos as de uma que começa com um evento.
- As aprovações não são dadas na própria página **Atividade**. Ela leva você até o cartão.

## Equívocos comuns

- "Dispensar um item é responder." Não. A aprovação, a pergunta ou a automação continua aguardando onde está.
- "As automações encerradas foram excluídas." Não. Elas acabaram sozinhas, como uma automação para um único dia.
