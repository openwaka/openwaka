---
id: channel-teams
title: Waka no Microsoft Teams
summary: Saiba quem pode participar do piloto do Teams, como conversar com a Waka em particular ou em grupos internos e onde receber respostas e cartões de aprovação.
source: d250920adba8
---

## O que faz

Funcionários de equipes que participam do piloto podem enviar mensagens de texto em particular ou mencionar @Waka em um canal ou chat em grupo interno. A resposta volta à conversa original. Em canais, ela fica na mesma discussão da pergunta.

## Disponibilidade e pré-requisitos

O piloto precisa estar habilitado para a sua equipe da Waka. Um administrador da Waka que também seja Administrador Global da Microsoft vincula a organização Microsoft em **Apps de mensagens**. Um administrador do Teams instala o app da Waka usando o pacote baixado. Quem cuida da instalação precisa configurar o bot para encaminhar as mensagens à Waka.

A Waka compara sua identidade no diretório da Microsoft com as contas verificadas da equipe vinculada. Um funcionário elegível sem conta correspondente recebe uma associação exclusiva do Teams no primeiro uso. Convidados e participantes externos não podem usar o piloto. A Waka recusa pedidos quando não consegue verificar todos os participantes da conversa.

## Como usar

- Envie sua pergunta em particular. Em um canal ou chat em grupo interno, selecione **@Waka** no menu de menções a cada pergunta.
- Para ver dicas, envie apenas `help` em particular ou mencione @Waka e acrescente apenas `help` no grupo ou canal. As dicas seguem o idioma de resposta da equipe (inglês, chinês, português do Brasil ou alemão), com inglês como padrão.
- Os cartões de aprovação e de login chegam no seu chat privado com a Waka. Se aparecer um aviso na conversa original, envie uma mensagem privada à Waka para receber o cartão. Se a Waka não conseguir mais verificar o acesso à conversa original, ela não enviará o aviso nem tentará reenviar o cartão pendente. Para usar uma conta conectada, faça o pedido nesse chat privado.
- Crie uma [tarefa agendada](scheduled-tasks.md) onde quiser receber o resultado. O chat privado aceita tarefas pessoais. Canais e grupos internos aceitam tarefas da equipe, com entrega na discussão original.

## Limites

Em conversas compartilhadas, a Waka pode ler a memória da equipe e guardar fatos para aquela conversa. As discussões de um mesmo canal compartilham a memória do canal. Quem usa apenas o Teams não tem memória pessoal nem acesso ao console. Durante o piloto, a Waka não lê arquivos ou anexos do Teams, mensagens sem menção nem o histórico do canal.

## Equívocos comuns

Vincular a organização Microsoft e baixar o pacote são etapas de configuração. Para conversar, a equipe também precisa ter acesso ao piloto, instalar o app do Teams e configurar o bot.
