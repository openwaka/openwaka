---
id: watch-pages
title: Acompanhar mudanças em uma página pública ou feed
summary: A Waka verifica uma página pública, um feed RSS ou Atom e só avisa quando muda o que você pediu.
source: 10fb43404060
---

## O que faz

A Waka lê a página ou o feed várias vezes e avisa quando muda algo que interessa a você, como um preço, uma vaga ou uma nova publicação. Esse monitoramento é uma [automação](event-triggers.md) que começa quando a página muda.

## Disponibilidade e pré-requisitos

Configure no chat. Use um link público que funcione sem login nem JavaScript. A equipe vê o monitoramento.

## Como usar

1. Peça “Acompanhe esta página e me avise se o preço mudar” ou envie um feed RSS ou Atom para saber de novas publicações.
2. Um acompanhamento que você pede começa diretamente. Quando a Waka [pergunta antes](approval-modes.md), confira o endereço, o intervalo e o destino e aprove uma vez. A verificação é feita a cada hora por padrão. Escolha de 10 minutos (30 em algumas instalações) a 7 dias.
3. Se a parte que interessa a você não aparece no que a Waka leu, ela avisa na hora.
4. Encontre o monitoramento em **Automações**. A linha mostra o site, o intervalo, a última verificação e o erro, se houver. No menu, você pode pausar, retomar ou excluir.

## Limites

- Uma página sem mudanças não gasta créditos, mesmo quando “há 5 minutos” avança. Um agente avalia todas as outras mudanças, o que consome créditos, e não envia nada se não for o que você pediu.
- Após 10 avaliações seguidas sem mensagem, você recebe um aviso privado. Verifique com menos frequência ou pare o monitoramento se estiver gastando demais. Três falhas de leitura seguidas também geram um aviso privado. As verificações continuam. Os avisos chegam ao chat na web, à DM do Slack vinculada e ao chat privado que você escolheu para os resultados.
- Se uma execução falhar, a próxima verificação informa a mudança de novo.
- Um script tem até 30 segundos para tratar uma página monitorada.
- O endereço e o intervalo não mudam. Para usar outros, peça à Waka para criar o monitoramento de novo e exclua o antigo.

## Equívocos comuns

- Silêncio não quer dizer que a Waka parou. Veja a última verificação em **Automações**.
- Se você pausar e retomar o monitoramento, a Waka parte da página como ela está naquele momento. O que mudou nesse meio-tempo não é informado.
