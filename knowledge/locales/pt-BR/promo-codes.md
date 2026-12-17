---
id: promo-codes
title: Cupons
summary: Como admins da equipe usam um cupom ao contratar o Team ou na página "Cobrança", o que o desconto muda e por que um cupom pode ser recusado.
source: 02c082c9b945
---

## O que faz

Um cupom reduz o preço do plano Team da equipe. Dependendo do cupom, o desconto vale uma vez, por alguns meses ou enquanto o plano durar. Ele muda só o preço: os créditos mensais do plano continuam os mesmos.

## Disponibilidade e pré-requisitos

- Cupons exigem cobrança e pagamentos online (Stripe) configurados na instalação. No serviço hospedado em openwaka.com eles estão disponíveis.
- Só admins da equipe podem digitar um cupom. Membros não veem o campo.
- Os cupons vêm de quem administra a instalação. A Waka confere cada cupom com a Stripe.
- Na página "Cobrança", a equipe precisa ter um plano Team ativo e ainda sem desconto.

## Como usar

- Ao contratar o Team: escolha o tamanho do plano em "Cobrança" e siga para a página de pagamento da Stripe, que tem um campo para o cupom.
- Numa equipe que já está no Team: na página "Cobrança", escolha "Adicionar cupom" no cartão do plano, digite o cupom e escolha "Aplicar". Maiúsculas e minúsculas não importam. O desconto vale a partir da próxima fatura; nada é cobrado nem reembolsado agora.
- Depois de aplicado, o cartão do plano mostra o cupom, o valor do desconto e quanto tempo ele dura, por exemplo até uma data ou só na próxima fatura.

## Limites

- Um plano tem um desconto por vez. Um cupom não substitui um desconto que o plano já tem.
- Não dá para adicionar um cupom em "Cobrança" enquanto houver uma troca de plano ou um cancelamento pendente.
- Um cupom pode valer só para a primeira compra, alguns tamanhos de plano, um preço mínimo, uma moeda, até uma data, um número de usos ou uma única equipe. "Cobrança" avisa quando um cupom não é válido ou não vale para o plano. Cupons de primeira compra só funcionam na página de pagamento da Stripe, ao contratar o Team.
- Cada equipe pode tentar 10 cupons por hora.
- Quando a equipe muda para um plano menor, o desconto pode não passar para ele.

## Equívocos comuns

- "Um cupom adiciona créditos." Não. Ele reduz o preço do plano; os créditos mensais continuam os mesmos.
- "Membros podem digitar um cupom." Só admins podem.
- "Um cupom adicionado em Cobrança reduz o pagamento deste mês." Não. Ele vale a partir da próxima fatura.
