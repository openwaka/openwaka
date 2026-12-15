---
id: who-can-use-waka
title: Quem pode usar a Waka
summary: A Waka só funciona para quem é da sua equipe: quem pode falar com ela no chat na web, WhatsApp, Telegram e Slack, e o que acontece com convidados, pessoas de fora e contas não vinculadas.
source: 82559aa0e10c
---

## O que faz

A Waka funciona para os membros da sua equipe e para mais ninguém. Antes de fazer qualquer coisa com uma mensagem, ela confere quem enviou e a qual equipe essa pessoa pertence. Se não conseguir associar o remetente a um membro da equipe, ela não executa o pedido; no máximo, manda uma resposta curta explicando o que fazer.

Cada pedido roda em nome de quem pediu, com a conversa dessa pessoa, os arquivos e contas privados dela quando o chat permite, e os recursos compartilhados da equipe.

## Disponibilidade e pré-requisitos

Quem pode falar com a Waka, em cada app:

- Chat na web: qualquer pessoa com login no console que seja membro da equipe. Cada pessoa tem a própria conversa em cada equipe.
- WhatsApp: membros da equipe que vincularam a conta do WhatsApp na página "Apps de mensagens". Um número não vinculado recebe uma resposta com um link para configurar, e nenhum pedido é executado.
- Telegram: membros da equipe que vincularam a conta do Telegram em "Apps de mensagens". Uma conta não vinculada recebe o aviso para vincular primeiro em "Apps de mensagens".
- Slack: pessoas do workspace do Slack que o admin da sua equipe conectou. Uma pessoa cujo e-mail verificado no Slack bate com uma conta que já está na equipe usa essa conta. Qualquer outro membro pleno do workspace vira membro só do Slack da equipe na primeira DM ou @menção.

O WhatsApp e o Telegram precisam estar configurados na sua instalação, e o Slack precisa ser conectado por um admin da equipe, antes que alguém possa usá-los.

## Como usar

- Para dar acesso a um colega, um admin da equipe convida a pessoa por e-mail ou compartilha o link de convite da equipe na página "Membros". Num workspace do Slack conectado, os membros plenos do workspace podem simplesmente mandar uma DM ou @mencionar a Waka.
- Se a Waka responder que você precisa vincular a sua conta, abra "Apps de mensagens" no console na web e vincule o WhatsApp ou o Telegram por lá.
- Se você usa só o Slack e quer ter a sua memória pessoal e as suas contas privadas, entre no console com o mesmo e-mail verificado do seu perfil do Slack e entre na equipe. A partir daí, a Waka reconhece você como essa conta no Slack.

## Limites

- Convidados do Slack (de um canal ou de vários canais) não podem usar a Waka, a menos que o e-mail verificado deles no Slack bata com uma conta que já está na equipe; nesse caso, usam essa conta. A Waka avisa aos demais que convidados do Slack ainda não podem usar a Waka.
- Pessoas de outro workspace do Slack, inclusive em canais do Slack Connect, não podem iniciar um pedido. Bots do Slack e contas excluídas são ignorados.
- Por padrão, só quem enviou a mensagem vê o aviso de restrição de acesso. Se os avisos públicos estiverem ativos, todos na thread veem a primeira recusa. Nos 10 minutos seguintes, só quem fez cada nova menção na mesma thread vê o aviso.
- Num canal do Slack compartilhado com outra organização, ou num canal que a Waka não consegue classificar, ela usa só a memória daquele canal: nada da memória da equipe nem da memória pessoal de ninguém.
- A memória pessoal só é usada em conversas individuais: chat na web, WhatsApp ou Telegram vinculados e DMs no Slack (para quem tem conta completa). Nos canais, a Waka usa a memória da equipe e do canal, conforme o canal permitir.
- As respostas de IA no WhatsApp são limitadas por região. Por padrão, só números da UE, da Islândia, de Liechtenstein, da Noruega, do Brasil e da Turquia recebem respostas. Outros números podem ser vinculados, mas recebem um aviso "unavailable for this number". O admin da instalação pode desativar essa verificação ou liberar uma equipe para que seus membros vinculados conversem de qualquer região.
- WhatsApp e Telegram são só para conversas privadas. A Waka não participa de grupos do WhatsApp e ignora mensagens de grupos do Telegram.
- Uma conta do WhatsApp ou do Telegram pertence a um membro da equipe por vez. Para transferir o vínculo para outro membro, confirme no chat vinculado.

## Equívocos comuns

- "Qualquer pessoa que encontrar o número do WhatsApp ou o bot do Telegram pode usar a nossa Waka." Não. Contas não vinculadas recebem instruções de configuração, não respostas.
- "Todo mundo no nosso Slack pode usar a Waka." Só os membros plenos do workspace conectado, mais os convidados cujo e-mail verificado no Slack bate com uma conta que já está na equipe. Os outros convidados e as pessoas de outros workspaces são recusados.
- "Membros só do Slack são iguais aos membros completos." Eles podem conversar no Slack e usar a memória da equipe e do canal, mas não podem entrar no console, não têm memória pessoal e não podem ser admins até entrarem com uma conta verificada correspondente.
- "A Waka responde pessoas de fora num canal compartilhado usando o conhecimento da nossa equipe." Não. Em canais compartilhados, ela usa só a memória daquele canal, e as pessoas da outra organização não podem iniciar um pedido.
