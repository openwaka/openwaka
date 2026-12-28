---
id: who-can-use-waka
title: Quem pode usar a Waka
summary: Quem pode falar com a Waka em cada app, quem pode adicioná-la ao Slack, o que muda ao entrar com o Slack e quando o Slack Connect permite participantes externos.
---

## O que faz

A Waka verifica a pessoa e a equipe antes de atender a um pedido. Só membros têm acesso, salvo quando um admin permite pedidos externos em um canal verificado do Slack Connect.

Cada membro tem conversas separadas e pode usar contas pessoais em chats individuais. Para saber quais conversas podem abrir arquivos salvos, veja [Arquivos, código e mídia](files-and-code.md).

## Disponibilidade e pré-requisitos

Quem pode falar com a Waka, em cada app:

- Web: membros com login, uma conversa privada por pessoa/equipe.
- WhatsApp/Telegram: membros vinculados em Apps de mensagens. Outros recebem instruções, não executam pedidos.
- iMessage: número vinculado, equipe confirmada com SIM. Outros recebem no máximo um link de configuração por hora. Se o admin distribui o número, pessoas não adicionadas ficam sem resposta.
- Slack: no workspace conectado, e-mail confirmado identifica a conta da equipe. Outros membros plenos ganham acesso só do Slack na primeira DM, resposta de formulário, menção ou [post elegível](channel-slack.md).

O WhatsApp, o Telegram e o iMessage precisam estar configurados na sua instalação, e o Slack precisa ser conectado por um admin da equipe, antes que alguém possa usá-los.

No [piloto do Teams](channel-teams.md), funcionários elegíveis usam chats privados e internos verificados. E-mail do Teams e login Microsoft devem corresponder a um único membro verificado, ou vale a conexão no Perfil. Várias identidades correspondentes são permitidas; nomes iguais não bastam. Entrada automática permite DM/menção interna; desligada, só membros atuais. Removidos não voltam assim. Admins controlam listas por e-mail em **Apps de mensagens → Microsoft Teams → Gerenciar** e mantêm acesso; recusados recebem um contato. Só membros continuam sem menção após respostas internas/resultados agendados. A prévia externa opcional permite pedidos com menção de membros internos em salas externas verificadas, nunca convidados ou outras organizações. Outras mensagens sem menção não causam entrada nem aviso público.

## Como usar

- Admins convidam por e-mail ou link em Membros. Membros plenos do Slack começam por DM/@Waka; **Continuar com Slack** dá console e Docs.
- Adicionar ao Slack cria uma equipe sem conta prévia, sujeito ao [acesso antecipado](early-access.md) onde exigido. Você vira admin.
- Se a Waka responder que você precisa vincular a sua conta, abra "Apps de mensagens" no console na web e vincule o WhatsApp, o Telegram ou o iMessage por lá.
- Para memória e contas pessoais, use **Continuar com Slack** ou entre com o e-mail confirmado correspondente e aceite um convite. A Waka reconhece essa conta.

## Limites

- **Continuar com Microsoft Teams** abre console/arquivos com a conta de trabalho e mantém chats/automações. Após conexão no Perfil, entre assim uma vez para importar chats. Entrada automática respeita listas e exclui convidados/removidos.
- Convidados do Slack precisam de convite de admin e conta da equipe com e-mail confirmado correspondente. Login com Slack sozinho não os inclui; a Waka explica a restrição.
- Entrar com o Slack só coloca você numa equipe se o Slack tiver confirmado seu e-mail e a sua conta na Waka usar o mesmo. Isso não traz de volta quem saiu da equipe ou foi removido, nem adiciona ninguém a uma equipe que já tem 100 membros. Nesses casos, fale com um admin.
- Para adicionar a Waka sem ter uma conta nela, é preciso ser membro pleno do workspace, não convidado, e ter o e-mail confirmado no Slack. A nova conta usa seu nome, e-mail e fuso horário do Slack. Se esse e-mail já tiver uma conta na Waka que nunca foi verificada, entre nela primeiro.
- Um workspace do Slack pertence a uma só equipe da Waka. Só os admins dessa equipe podem adicionar a Waka de novo. Os outros membros plenos do workspace entram na equipe ao fazer login com o Slack.
- Pessoas externas precisam mencionar a Waka com @ em um canal habilitado. Elas não se tornam membros da equipe. Bots e contas excluídas não podem fazer pedidos.
- Por padrão, só quem enviou a mensagem vê o [aviso](slack-notices.md) de restrição de acesso. Se os avisos públicos estiverem ativos, todos na thread veem a primeira recusa. Nos 10 minutos seguintes, só quem fez cada nova menção na mesma thread vê o aviso.
- Por padrão, canais compartilhados usam apenas a memória do canal. As [permissões do Slack Connect](channel-slack.md) também podem permitir ler e atualizar a memória da equipe.
- A memória pessoal só é usada em conversas individuais: chat na web, WhatsApp, Telegram ou iMessage vinculados e DMs no Slack ou no piloto do Teams (para quem tem conta completa). Nos canais, a Waka usa a memória da equipe e do canal, conforme o canal permitir.
- WhatsApp responde por padrão a números da UE, Islândia, Liechtenstein, Noruega, Brasil e Turquia. Outros podem vincular, mas veem "unavailable for this number". O operador pode desligar a verificação ou liberar equipes.
- WhatsApp, Telegram e iMessage são só para conversas privadas. A Waka não funciona em grupos desses apps.
- Uma conta do WhatsApp, uma conta do Telegram ou um número do iMessage pertence a um membro da equipe por vez. Para transferir o vínculo para outro membro, confirme no chat vinculado.

## Equívocos comuns

- Encontrar o número ou bot não dá acesso.
- Entrar em um canal do Slack não dá aos convidados acesso automático à Waka.
- Membros só do Slack têm memória da equipe/canal, sem console, memória pessoal ou administração. Login com Slack ou entrada com conta verificada correspondente muda isso.
- Membros plenos abrem Docs via login com Slack, sem convite. Sem equipe conectada, esse login só cria uma conta.
- Permitir pedidos externos deixa a Waka usar o conhecimento da equipe em respostas visíveis a pessoas de fora. Confira o público do canal antes.
