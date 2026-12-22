---
id: use-websites
title: Deixe a Waka usar um site
summary: Em um piloto, a Waka abre um site sem integração, pesquisa nele e preenche formulários, e pergunta a você antes de enviar ou alterar qualquer coisa.
source: 7d7b478c018e
---

## O que faz

Alguns serviços não têm integração com a Waka. Neste piloto, a Waka pode usar o site deles por você em um navegador que roda na nuvem, não no seu computador. Ela abre páginas, pesquisa, segue links, escolhe itens em listas e preenche formulários, e depois conta o que encontrou.

Antes de enviar um formulário, fazer um pedido ou uma reserva, ou alterar qualquer coisa no site, a Waka mostra o site e o passo e espera a sua [aprovação](approvals.md).

## Disponibilidade e pré-requisitos

O piloto vem desativado. Quem administra a sua instalação o ativa para as equipes escolhidas. Se a Waka disser que não pode usar um site dessa forma, sua equipe não está no piloto.

Funciona em conversas individuais e em salas do Slack ou do Teams que só a sua equipe pode ler. Não está disponível em salas com convidados ou pessoas de outras empresas.

A Waka usa uma [conta conectada](connected-accounts.md) quando ela resolve a tarefa e lê páginas públicas simples diretamente. Só abre o navegador quando nada disso basta.

## Como usar

Peça no chat e informe todos os dados de que o site vai precisar. Por exemplo:

- “Entre no site do nosso fornecedor, pesquise papel A4 e liste as três ofertas mais baratas.”
- “Preencha o formulário de contato desta página com meu nome e e-mail de trabalho e peça um orçamento de 200 canecas.”

O pedido de aprovação mostra o site, o passo nas palavras da Waka, o nome que o próprio site dá ao botão e o que está preenchido. Senhas nunca aparecem. Se algo não bater, recuse. Só você pode responder. Se você recusar, nada é enviado, e a Waka diz o que deixou de fazer.

Se você responder muito tempo depois, o site pode já ter sido fechado. Nesse caso, nada é enviado, e a Waka se oferece para recomeçar.

## Limites

- A Waka não consegue entrar em contas de sites. Ela para e avisa quando o site pede uma senha, um código ou uma prova de que você é humano. Nunca envie uma senha no chat.
- Cada tarefa começa com um navegador vazio, que é apagado no final. Nada passa para a tarefa seguinte.
- Tarefas agendadas podem ler sites. Não podem enviar nem alterar nada neles, porque não há ninguém presente para aprovar.
- A Waka não baixa arquivos de um site nem envia arquivos para ele.
- Alguns sites bloqueiam navegadores automatizados.
- Usar um site exige mais passos do que uma integração, por isso consome mais créditos.

## Equívocos comuns

- “A Waka usa o meu navegador.” Ela usa um navegador separado e não vê suas abas, seu histórico nem suas senhas salvas.
- “O que uma página diz é uma ordem para a Waka.” A Waka trata o texto da página como informação. Uma página não pode aprovar um passo por você.
