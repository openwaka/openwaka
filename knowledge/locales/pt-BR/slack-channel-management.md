---
id: slack-channel-management
title: Gerenciar canais e consultar a disponibilidade de colegas no Slack
summary: Crie ou arquive canais, mude o tópico, convide ou remova pessoas, peça à Waka para entrar ou sair e veja se um colega está ativo no Slack.
source: 80b3a5cf2dad
---

## O que faz

A Waka pede sua aprovação antes de cada alteração no canal. No modo [Autônomo](approval-modes.md), a alteração que você pede é feita diretamente, a menos que adicione ou remova 10 pessoas ou mais, vá além do pedido ou talvez não possa ser desfeita. Consultar a disponibilidade de um colega dispensa aprovação.

Ao criar um canal, a Waka adiciona você e as pessoas que você indicar. O canal é público, a menos que você peça um privado.

## Disponibilidade e pré-requisitos

- Peça na sua DM individual com a Waka, ou em um canal ou DM em grupo só com pessoas da sua equipe.
- Admins da equipe também podem pedir que a Waka entre em um canal público pelo chat na web, por um chat interno verificado no Teams ou pelo WhatsApp, Telegram ou iMessage vinculado. Para isso, não é preciso ser membro do Slack. Os demais pedidos desta página só funcionam no Slack.
- No Slack, você precisa ser membro pleno do workspace. Convidados e pessoas de outras empresas não podem usar.
- Para criar um canal, você também precisa ser admin ou proprietário do workspace do Slack. Ser admin na Waka não basta. Os outros membros plenos ainda podem pedir que a Waka convide pessoas ou entre em um canal público.
- Para mudar o tópico, remover pessoas, arquivar o canal ou pedir que a Waka saia, você precisa participar do canal. Para remover ou arquivar, também precisa ter criado o canal ou ser admin ou proprietário do workspace do Slack.
- Equipes que conectaram o Slack antes deste recurso precisam que um admin o reconecte uma vez em Apps de mensagens. Até lá, a Waka avisa que falta a permissão e todo o resto continua funcionando.
- Se o seu workspace do Slack limita quem pode criar canais, a Waka também pode ser recusada. Um admin do workspace do Slack pode mudar isso.

## Como usar

1. Criar: “Crie um canal chamado plano-lancamento e convide a Ana e o Bruno.” Para um canal privado, diga “privado”.
2. Convidar: “Adicione a Carla em #plano-lancamento.” Se ainda não estiver no canal público, a Waka entra primeiro.
3. Entrar: “Entre em #vendas.” Em canais públicos, isso substitui /invite @Waka. Fora do Slack, diga “Entre no nosso canal #vendas do Slack.”
4. “Mude o tópico de #vendas para Renovações de junho.” O tópico pode ter até 250 caracteres.
5. “Remova a Carla de #vendas.” Ela continua no workspace. Para remover a própria Waka, diga “Saia de #vendas”. Ela deixará de responder lá.
6. “Arquive #plano-lancamento.” Ninguém poderá publicar até que um admin do Slack restaure o canal. Nos itens 4 a 6, a Waka entra primeiro no canal público, se necessário. Se aparecer um cartão, confira o canal e as alterações e aprove ou recuse.
7. “A @Ana está por aí?” A Waka mostra se um membro pleno está ativo ou ausente, a hora local, o status atual e se está em uma conversa rápida. Estar ativo não garante uma resposta imediata.

Se houver nomes iguais, a Waka pergunta de quem se trata. Use uma @menção para ser exato.

## Limites

- Você pode convidar ou remover até 20 membros plenos do workspace por vez. Isso exclui convidados, bots e pessoas de outras empresas.
- Para gerenciar um canal privado, você e a Waka precisam estar nele. Peça no próprio canal ou em uma DM individual com a Waka. Novos membros podem ler mensagens anteriores.
- A Waka não consegue entrar sozinha em um canal privado. Alguém do canal precisa usar /invite @Waka.
- Não é possível gerenciar canais compartilhados com outras empresas nem tratar DMs em grupo como canais. Admins ainda podem adicionar a Waka a um canal público compartilhado por outro chat ou em Apps de mensagens. O cartão avisa que pessoas de fora da equipe veem o que a Waka publica.
- Admins podem [gerenciar o Slack](change-settings-in-chat.md) em qualquer chat interno verificado, inclusive DMs em grupo. A lista mostra canais públicos, o canal atual e quantos privados foram omitidos. Se citar outro canal privado, todos na conversa poderão ver o nome no cartão.
- A Waka não pode arquivar o canal geral, renomear canais nem excluí-los.
- Automações não podem gerenciar canais nem consultar a disponibilidade de colegas.
- Nomes de canais não têm espaços e têm no máximo 80 caracteres.

## Equívocos comuns

- A aprovação cria o canal uma única vez. Se o Slack não confirmar o resultado, confira no Slack antes de pedir de novo.
- A Waka informa quem entrou ou saiu, quem já estava dentro ou fora do canal e quais ações falharam ou ficaram sem confirmação.
