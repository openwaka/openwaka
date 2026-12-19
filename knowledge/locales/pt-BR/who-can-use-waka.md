---
id: who-can-use-waka
title: Quem pode usar a Waka
summary: Quem pode falar com a Waka em cada app e quando o Slack Connect permite participantes externos.
source: 120afbce66ef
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

No [piloto do Microsoft Teams](channel-teams.md), funcionários elegíveis podem usar o chat privado e conversas internas verificadas. Se o e-mail do Teams e o nome de entrada na Microsoft coincidirem com o e-mail verificado de um único membro da equipe, a Waka usa esse cadastro, mesmo quando há várias identidades do Teams com essa correspondência. Nomes de exibição iguais não vinculam contas. Com a entrada automática ativada, funcionários elegíveis podem ingressar ao enviar uma mensagem privada ou mencionar a Waka em uma conversa interna. Com ela desativada, só membros atuais têm acesso, inclusive quem só usa o Teams. Membros removidos não podem voltar dessa forma. Só membros existentes podem continuar sem menção após uma resposta interna ou um resultado agendado. Com a prévia para conversas externas habilitada, quem já é membro interno pode mencionar a Waka para fazer um pedido em uma conversa externa verificada. Convidados e pessoas de outras organizações não podem fazer pedidos. Outras mensagens sem menção não inscrevem ninguém nem geram aviso público de acesso.

## Como usar

- Para dar acesso a um colega, um admin da equipe convida a pessoa por e-mail ou compartilha o link de convite da equipe na página "Membros". Num workspace do Slack conectado, os membros plenos do workspace podem simplesmente mandar uma DM ou @mencionar a Waka.
- Se a Waka responder que você precisa vincular a sua conta, abra "Apps de mensagens" no console na web e vincule o WhatsApp, o Telegram ou o iMessage por lá.
- Se você usa só o Slack e quer ter a sua memória pessoal e as suas contas privadas, entre no console com o mesmo e-mail verificado do seu perfil do Slack e entre na equipe. A partir daí, a Waka reconhece você como essa conta no Slack.

## Limites

- Convidados do Slack (de um canal ou de vários canais) não podem usar a Waka, a menos que o e-mail verificado deles no Slack bata com uma conta que já está na equipe; nesse caso, usam essa conta. A Waka avisa aos demais que eles precisam de uma conta de equipe verificada na Waka com o mesmo e-mail.
- Pessoas externas precisam mencionar a Waka com @ em um canal habilitado. Elas não se tornam membros da equipe. Bots e contas excluídas não podem fazer pedidos.
- Por padrão, só quem enviou a mensagem vê o aviso de restrição de acesso. Se os avisos públicos estiverem ativos, todos na thread veem a primeira recusa. Nos 10 minutos seguintes, só quem fez cada nova menção na mesma thread vê o aviso.
- Por padrão, canais compartilhados usam apenas a memória do canal. As [permissões do Slack Connect](channel-slack.md) também podem permitir ler e atualizar a memória da equipe.
- A memória pessoal só é usada em conversas individuais: chat na web, WhatsApp, Telegram ou iMessage vinculados e DMs no Slack ou no piloto do Teams (para quem tem conta completa). Nos canais, a Waka usa a memória da equipe e do canal, conforme o canal permitir.
- As respostas de IA no WhatsApp são limitadas por região. Por padrão, só números da UE, da Islândia, de Liechtenstein, da Noruega, do Brasil e da Turquia recebem respostas. Outros números podem ser vinculados, mas recebem um aviso "unavailable for this number". O admin da instalação pode desativar essa verificação ou liberar uma equipe para que seus membros vinculados conversem de qualquer região.
- WhatsApp, Telegram e iMessage são só para conversas privadas. A Waka não participa de grupos do WhatsApp e ignora mensagens de grupos do Telegram e do iMessage.
- Uma conta do WhatsApp, uma conta do Telegram ou um número do iMessage pertence a um membro da equipe por vez. Para transferir o vínculo para outro membro, confirme no chat vinculado.

## Equívocos comuns

- "Qualquer pessoa que encontrar o número do WhatsApp, o bot do Telegram ou o número do iMessage pode usar a nossa Waka." Não. Contas não vinculadas recebem instruções de configuração, não respostas.
- Entrar em um canal do Slack não dá aos convidados acesso automático à Waka.
- "Membros só do Slack são iguais aos membros completos." Eles podem conversar no Slack e usar a memória da equipe e do canal, mas não podem entrar no console, não têm memória pessoal e não podem ser admins até entrarem com uma conta verificada correspondente.
- Permitir pedidos externos deixa a Waka usar o conhecimento da equipe em respostas visíveis a pessoas de fora. Confira o público do canal antes.
