---
id: who-can-use-waka
title: Quem pode usar a Waka
summary: Quem pode falar com a Waka em cada app, quem pode adicioná-la ao Slack, o que muda ao entrar com o Slack e quando o Slack Connect permite participantes externos.
source: 4df349040cb4
---

## O que faz

A Waka verifica a pessoa e a equipe antes de atender a um pedido. Só membros têm acesso, salvo quando um admin permite pedidos externos em um canal verificado do Slack Connect.

Cada membro tem conversas separadas e pode usar arquivos e contas pessoais em chats individuais.

## Disponibilidade e pré-requisitos

Quem pode falar com a Waka, em cada app:

- Chat na web: qualquer pessoa com login no console que seja membro da equipe. Cada pessoa tem a própria conversa em cada equipe.
- WhatsApp: membros da equipe que vincularam a conta do WhatsApp na página "Apps de mensagens". Um número não vinculado recebe uma resposta com um link para configurar, e nenhum pedido é executado.
- Telegram: membros da equipe que vincularam a conta do Telegram em "Apps de mensagens". Uma conta não vinculada recebe o aviso para vincular primeiro em "Apps de mensagens".
- iMessage: membros da equipe que vincularam o número de telefone em "Apps de mensagens" e confirmaram a equipe com SIM. Um número não vinculado recebe no máximo uma resposta por dia com um link para configurar, e nenhum pedido é executado. Quando o administrador passa o número do iMessage, um número que ele não adicionou não recebe resposta nenhuma.
- Slack: pessoas do workspace do Slack que o admin da sua equipe conectou. Uma pessoa cujo e-mail verificado no Slack bate com uma conta que já está na equipe usa essa conta. Qualquer outro membro pleno do workspace vira membro só do Slack da equipe na primeira DM ou @menção.

O WhatsApp, o Telegram e o iMessage precisam estar configurados na sua instalação, e o Slack precisa ser conectado por um admin da equipe, antes que alguém possa usá-los.

## Como usar

- Para dar acesso a um colega, um admin da equipe convida a pessoa por e-mail ou compartilha o link de convite da equipe na página "Membros". Num workspace do Slack conectado, os membros plenos do workspace podem simplesmente mandar uma DM ou @mencionar a Waka. Para abrir também os Docs da equipe e o console web, eles escolhem "Continuar com Slack" na página de login e entram na equipe como membros.
- Para levar a Waka a um novo workspace do Slack, clique em Adicionar ao Slack na página da Waka para o Slack. Não é preciso ter conta na Waka antes. Você vira admin da equipe criada.
- Se a Waka responder que você precisa vincular a sua conta, abra "Apps de mensagens" no console na web e vincule o WhatsApp, o Telegram ou o iMessage por lá.
- Se você usa só o Slack e quer ter a sua memória pessoal e as suas contas privadas, escolha "Continuar com Slack" na página de login, se a opção aparecer. Ou faça login com o mesmo e-mail verificado do seu perfil do Slack e entre na equipe com um convite ou o link de convite. A partir daí, a Waka reconhece você como essa conta no Slack.

## Limites

- Convidados do Slack (de um canal ou de vários canais) não podem usar a Waka, a menos que o e-mail verificado deles no Slack bata com uma conta que já está na equipe; nesse caso, usam essa conta. A Waka avisa aos demais que eles precisam de uma conta de equipe verificada na Waka com o mesmo e-mail. Entrar com o Slack não coloca um convidado do Slack na equipe; um admin precisa convidá-lo.
- Entrar com o Slack só coloca você numa equipe se o Slack tiver confirmado seu e-mail e a sua conta na Waka usar o mesmo. Isso não traz de volta quem saiu da equipe ou foi removido, nem adiciona ninguém a uma equipe que já tem 100 membros. Nesses casos, fale com um admin.
- Para adicionar a Waka sem ter uma conta nela, é preciso ser membro pleno do workspace, não convidado, e ter o e-mail confirmado no Slack. A nova conta usa seu nome, e-mail e fuso horário do Slack. Se esse e-mail já tiver uma conta na Waka que nunca foi verificada, entre nela primeiro.
- Um workspace do Slack pertence a uma só equipe da Waka. Só os admins dessa equipe podem adicionar a Waka de novo. Os outros membros plenos do workspace entram na equipe ao fazer login com o Slack.
- Pessoas externas precisam mencionar a Waka com @ em um canal habilitado. Elas não se tornam membros da equipe. Bots e contas excluídas não podem fazer pedidos.
- Por padrão, só quem enviou a mensagem vê o aviso de restrição de acesso. Se os avisos públicos estiverem ativos, todos na thread veem a primeira recusa. Nos 10 minutos seguintes, só quem fez cada nova menção na mesma thread vê o aviso.
- Por padrão, canais compartilhados usam apenas a memória do canal. As [permissões do Slack Connect](channel-slack.md) também podem permitir ler e atualizar a memória da equipe.
- A memória pessoal só é usada em conversas individuais: chat na web, WhatsApp, Telegram ou iMessage vinculados e DMs no Slack (para quem tem conta completa). Nos canais, a Waka usa a memória da equipe e do canal, conforme o canal permitir.
- As respostas de IA no WhatsApp são limitadas por região. Por padrão, só números da UE, da Islândia, de Liechtenstein, da Noruega, do Brasil e da Turquia recebem respostas. Outros números podem ser vinculados, mas recebem um aviso "unavailable for this number". O admin da instalação pode desativar essa verificação ou liberar uma equipe para que seus membros vinculados conversem de qualquer região.
- WhatsApp, Telegram e iMessage são só para conversas privadas. A Waka não participa de grupos do WhatsApp e ignora mensagens de grupos do Telegram e do iMessage.
- Uma conta do WhatsApp, uma conta do Telegram ou um número do iMessage pertence a um membro da equipe por vez. Para transferir o vínculo para outro membro, confirme no chat vinculado.

## Equívocos comuns

- "Qualquer pessoa que encontrar o número do WhatsApp, o bot do Telegram ou o número do iMessage pode usar a nossa Waka." Não. Contas não vinculadas recebem instruções de configuração, não respostas.
- Entrar em um canal do Slack não dá aos convidados acesso automático à Waka.
- "Membros só do Slack são iguais aos membros completos." Eles podem conversar no Slack e usar a memória da equipe e do canal, mas não têm acesso ao console nem memória pessoal e não podem ser admins até escolherem "Continuar com Slack" ou entrarem na equipe com uma conta verificada correspondente.
- "Preciso de um convite para abrir um Doc da equipe compartilhado no Slack." Não se você é membro pleno do workspace conectado: escolha "Continuar com Slack". Se o seu workspace não está conectado a uma equipe, entrar com o Slack só cria uma conta na Waka.
- Permitir pedidos externos deixa a Waka usar o conhecimento da equipe em respostas visíveis a pessoas de fora. Confira o público do canal antes.
