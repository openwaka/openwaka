---
id: automation-approvals
title: Aprovar etapas de uma automação com antecedência
summary: Aprove uma vez e a automação por horário envia, compartilha ou atualiza algo em cada execução. O que dá para aprovar antes, o que não dá e o que encerra a aprovação.
source: 012580455952
---

## O que faz

Ninguém está presente para aprovar uma etapa quando uma [automação por horário](scheduled-tasks.md) roda. Você pode aprovar etapas em um app conectado uma única vez, ao criar ou alterar a automação. O cartão ganha então a seção “Depois que você aprovar, esta tarefa fará o seguinte sem perguntar de novo”. Para cada etapa, ela mostra o app, a conta, o que não muda e o que a Waka preenche a cada execução.

Você pode aprovar:

- Enviar ou encaminhar um e-mail ou uma mensagem de chat, ou responder em uma conversa de e-mail ou chat, para os destinatários indicados no cartão.
- Adicionar convidados indicados a um evento da agenda ou a uma reserva.
- Compartilhar um arquivo ou uma pasta com as pessoas indicadas no cartão. O arquivo só pode mudar a cada execução quando o acesso é de pessoas indicadas ou da sua organização, não com um link que qualquer pessoa abre.
- Atualizar o conteúdo de uma planilha, página, documento ou registro específico.

A aprovação vale só para esta automação e esta conta. No chat, a Waka continua perguntando.

## Disponibilidade e pré-requisitos

- Peça no chat na web, no seu WhatsApp, Telegram ou iMessage vinculado, ou em uma conversa interna do Slack ou do Teams. A página Automações não permite adicionar etapas aprovadas.
- Uma automação pessoal usa as suas contas, e uma da equipe só [contas da equipe](connected-accounts.md). Só quem criou uma automação pessoal pode aprovar etapas para ela.
- Se alguém colocou uma ferramenta em **Perguntar** de propósito, só quem gerencia a conta pode aprová-la aqui.

## Como usar

1. Diga o que deve acontecer em cada execução e para quem, por exemplo “Toda segunda às 9h, envie o resumo de vendas para anna@example.com pelo meu Gmail” ou “Toda noite, escreva os pedidos do dia na planilha Vendas”.
2. Confira no cartão a conta, os destinatários ou o arquivo e as partes que a Waka preenche. Depois escolha **Aprovar**.
3. Para ver as etapas aprovadas, pergunte “O que minhas automações podem fazer sem perguntar?”
4. Para retirar uma aprovação, diga “Remova as etapas aprovadas do meu relatório semanal”. A automação continua.

## Limites

- Nunca com antecedência: excluir, limpar, mover ou cancelar, pagamentos, gastos com anúncios, notas fiscais, publicações e respostas públicas, membros e funções, vários itens de uma vez, [APIs personalizadas](custom-integrations.md), [ferramentas MCP personalizadas](custom-mcp-servers.md) e ferramentas de anúncios ou redes sociais.
- Até 10 etapas por automação. Os destinatários e o item a alterar ficam fixos.
- Uma etapa fora da lista, ou diferente dela, continua sendo pulada. A Waka avisa no resultado, e você pode pedi-la no chat.
- Encerram a aprovação: mudar a instrução ou quem pode ver a automação, outra pessoa mudar o horário ou o destino, e cancelar. Quando você muda a instrução no chat, a Waka pode listar as etapas de novo no novo cartão. Uma cópia começa sem aprovações.
- Ela também deixa de valer quando a conta é desconectada ou reconectada, a ferramenta passa para **Desativar**, ou quem aprovou sai da equipe ou perde o acesso à conta.
- Pausar, renomear ou mudar você mesmo o horário mantém a aprovação.
- O WhatsApp só mostra cartões curtos. Se o seu não couber, nada é salvo. Peça no chat na web ou salve a automação sem essas etapas.
- Não vale para [automações iniciadas por um evento](event-triggers.md), metas, pedidos em comentários do Google nem conversas com pessoas de fora da equipe.

## Equívocos comuns

- Colocar uma ferramenta em **Auto** é mais amplo: libera a ferramenta em todos os chats e automações que usam a conta. Aprovar uma etapa vale para uma só automação.
- Etapas que já rodam sem perguntar não aparecem no cartão.
