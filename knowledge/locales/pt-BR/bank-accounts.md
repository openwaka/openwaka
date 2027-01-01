---
id: bank-accounts
title: Conectar contas bancárias dos EUA
summary: Conecte um banco dos EUA para a Setall informar saldos e buscar transações. Ela só lê e não movimenta dinheiro. Veja quem pode usar, para onde vão os dados e como desconectar.
---

## O que faz

Com um banco dos EUA conectado, a Setall pode:

- **Listar contas.** Nome, tipo, moeda e os últimos dígitos de cada conta que você escolheu.
- **Ler saldos.** O saldo atual e, quando o banco informa, o valor disponível. Em cartões de crédito e empréstimos, aparece o valor devido.
- **Ler transações.** Data, nome, valor, se o dinheiro entrou ou saiu, uma categoria e se o pagamento ainda está pendente.

A Setall só lê. Ela não envia dinheiro, não paga contas e não altera nada no seu banco.

## Disponibilidade e pré-requisitos

O recurso está em beta e é oferecido a algumas equipes. Se **Integrações** não mostrar o Plaid, sua equipe ainda não tem acesso.

Você precisa de acesso on-line a um banco nos Estados Unidos. A conexão passa pelo Plaid, um serviço usado por muitos apps financeiros. Você entra na página do Plaid ou do banco, então a Setall nunca vê seu login bancário.

## Como usar

1. Em **Integrações**, abra o Plaid e escolha Adicionar conta, ou peça no chat: “Conecte meu banco.”
2. Dê um nome. Mantenha **Somente eu**, a menos que toda a equipe deva usar.
3. Leia o que a Setall pode ver, siga para o Plaid, entre no seu banco e escolha as contas. A página do Plaid é em inglês.
4. Pergunte no chat:
   - “Qual é o saldo da nossa conta corrente?”
   - “Quanto gastamos com software em novembro?”
   - “Quais pagamentos ainda estão pendentes?”

A leitura acontece sem pedir aprovação. Para que a Setall pergunte sempre ou para desligar uma ferramenta, abra **Ferramentas** na conta, em Integrações.

Se o banco pedir um novo login, a Setall envia um link. Suas configurações continuam iguais.

Para parar, abra a conta em **Integrações** e escolha Desconectar. Isso também encerra a conexão no Plaid. Ela também termina quando o titular de uma conta particular sai da equipe ou quando a equipe é excluída.

## Limites

- **Quem pode usar.** Um banco novo é particular, a menos que você escolha a equipe. Se você [compartilhar](connected-accounts.md), essas pessoas podem perguntar sobre todas as contas que você escolheu, inclusive as transações. Se você perguntar em um grupo ou canal, todos ali podem ler a resposta.
- **Para onde vão os dados.** Quando alguém pergunta, os saldos e as transações necessários para a resposta vão para o provedor do modelo de IA e ficam naquela conversa. A Setall não guarda outra cópia. Veja [Dados e privacidade](data-and-privacy.md).
- A Setall nunca recebe números completos de conta nem códigos de roteamento bancário.
- As transações vão até dois anos atrás, no máximo. Alguns bancos oferecem menos. Logo após a conexão, elas podem levar alguns minutos para aparecer.
- Os saldos só podem ser lidos algumas vezes por hora em cada banco. Se o limite for atingido, tente mais tarde.
- Um pagamento pendente ainda pode mudar ou desaparecer.
- A Setall não acompanha seu banco. Uma [automação agendada](scheduled-tasks.md) pode verificar em horários definidos.
- Dados bancários não podem aparecer como dados ao vivo em um documento ou Site.

## Equívocos comuns

- “A Setall pode movimentar dinheiro por engano.” Ela não tem como fazer isso. A conexão não inclui pagamentos nem transferências.
- “Os administradores veem meu banco.” Uma conta particular só é visível para quem a conectou.
- “Funciona com qualquer banco.” Só é possível conectar bancos dos EUA compatíveis com o Plaid.
- “Isso substitui um software de contabilidade.” A Setall responde sobre o que o banco mostra. Ela não faz a contabilidade.
