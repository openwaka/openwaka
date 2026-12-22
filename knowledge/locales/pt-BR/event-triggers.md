---
id: event-triggers
title: Responder a webhooks e mensagens do Slack
summary: Peça à Waka que aja quando uma loja enviar novidades ou alguém escrever no Slack. Veja uma prévia e saiba quem pode gerenciar cada resposta.
source: 2ccfee752021
---

## O que faz

A Waka pode agir quando outro aplicativo enviar uma atualização ou alguém escrever no Slack. A origem indica onde acompanhar os eventos. Cada resposta define o que fazer. Por exemplo, a Waka pode destacar os pedidos que exigem uma ligação. O resultado chega ao chat privado na web de quem criou a resposta.

## Disponibilidade e pré-requisitos

Use um chat interno em que você entrou ou vinculou sua conta. Para acompanhar o Slack, use um chat privado. Conecte o Slack e convide a Waka para o canal. Só você pode ver e gerenciar os canais que acompanha, mesmo que outra pessoa administre a equipe. Todos da equipe veem as respostas compartilhadas a webhooks. Quem as criou e os administradores podem gerenciá-las.

## Como usar

1. Peça “Quando chegar um pedido, avise se a entrega levar mais de uma semana” ou “Acompanhe pedidos de orçamento em #vendas”. Confira a origem e as instruções antes de aprovar.
2. Para um webhook, abra o link de configuração no chat privado na web. Entre na conta e escolha **Mostrar credencial**. Copie os dados para o aplicativo de origem. Se ele não puder assinar as atualizações, peça um link com token compartilhado ao criar o webhook. Mantenha o endereço completo em sigilo.
3. Peça um teste com um pedido de exemplo. A prévia mostra a resposta sem enviar mensagens nem alterar outros aplicativos. Um teste real exige aprovação.
4. Em **Tarefas agendadas**, escolha **Respostas a eventos**. Expanda uma linha para conferir a última execução, pausar, retomar ou excluir. **Novo link de configuração** substitui o link anterior. Cada link funciona uma vez em até 30 minutos.

## Limites

Escolha um canal ou todos os canais permitidos que você pode ler. A Waka ignora robôs, mensagens diretas, canais compartilhados com outras empresas, canais com convidados e canais que não consegue verificar. Cada origem aceita até 240 atualizações por minuto. Cada equipe pode ter até 240 execuções na fila ou em andamento. Após três falhas seguidas, a resposta é pausada. Confira o erro e corrija o problema antes de retomar.

## Equívocos comuns

Excluir uma resposta apaga seu histórico e mantém as demais respostas da mesma origem. Um novo link permite ver a mesma credencial novamente. A credencial salva no aplicativo continua válida.
