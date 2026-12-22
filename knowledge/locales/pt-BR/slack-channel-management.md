---
id: slack-channel-management
title: Criar canais no Slack e convidar pessoas
summary: Peça à Waka no Slack para criar um canal público ou privado, convidar colegas para um canal ou entrar em um canal público.
source: 6389d7ce9d3c
---

## O que faz

No Slack, a Waka pode criar um canal, convidar colegas para um canal ou entrar em um canal público. Ela sempre pede sua aprovação antes.

Ao criar um canal, a Waka adiciona você e as pessoas que você indicar. O canal é público, a menos que você peça um privado.

## Disponibilidade e pré-requisitos

- Peça na sua DM individual com a Waka, ou em um canal ou DM em grupo só com pessoas da sua equipe.
- Você precisa ser membro pleno do workspace do Slack. Convidados e pessoas de outras empresas não podem usar.
- Para criar um canal, você também precisa ser admin ou proprietário do workspace do Slack. Ser admin na Waka não basta. Os outros membros plenos ainda podem pedir que a Waka convide pessoas ou entre em um canal público.
- Equipes que conectaram o Slack antes deste recurso precisam que um admin o reconecte uma vez em Apps de mensagens. Até lá, a Waka avisa que falta a permissão e todo o resto continua funcionando.
- Se o seu workspace do Slack limita quem pode criar canais, a Waka também pode ser recusada. Um admin do workspace do Slack pode mudar isso.

## Como usar

1. Criar: “Crie um canal chamado plano-lancamento e convide a Ana e o Bruno.” Para um canal privado, diga “privado”.
2. Convidar: “Adicione a Carla em #plano-lancamento.” Se ainda não estiver no canal público, a Waka entra primeiro.
3. Entrar: “Entre em #vendas.” Em canais públicos, isso substitui /invite @Waka.
4. Confira no cartão o nome do canal, se é público ou privado e as pessoas. Depois escolha Aprovar ou Recusar.

Se houver nomes iguais, a Waka pergunta de quem se trata. Use uma @menção para ser exato.

## Limites

- A Waka só convida membros plenos do seu workspace do Slack, até 20 por vez. Ela não convida convidados do Slack, bots nem pessoas de outras empresas.
- Para convidar alguém para um canal privado, você e a Waka precisam estar nele. Peça dentro do canal ou na sua DM individual com a Waka. Quem entra pode ler as mensagens anteriores.
- A Waka não consegue entrar sozinha em um canal privado. Alguém do canal precisa usar /invite @Waka.
- Não funciona em canais compartilhados com outras empresas nem em DMs em grupo.
- A Waka não renomeia, arquiva nem exclui canais, e não remove pessoas.
- Tarefas agendadas não podem criar canais, convidar pessoas nem entrar em canais.
- Nomes de canais não têm espaços e têm no máximo 80 caracteres.

## Equívocos comuns

- A aprovação cria o canal uma única vez. Se o Slack não confirmar o resultado, confira no Slack antes de pedir de novo.
- Se alguém não puder ser adicionado, a Waka diz quem é. As outras pessoas continuam no canal.
