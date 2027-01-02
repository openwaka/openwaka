---
id: old-chat-connections
title: Remova uma conexão de chat antiga
summary: Desconecte uma conta antiga do Slack, Slack Bot, Teams, Teams Bot, Telegram, WhatsApp ou iMessage e depois remova o acesso no outro serviço, sem tirar a Setall dos seus apps de chat.
---

## O que faz

Antes, contas do Slack, Teams, Telegram, WhatsApp e iMessage podiam ser conectadas em **Integrações**. Agora esses serviços são conectados em **Apps de mensagens**. Uma conta antiga continua em Integrações para que você possa desconectá-la. Não é possível entrar nela de novo.

Depois de desconectar, a Setall deixa de usar a conta e o login salvo é removido. O outro serviço ainda pode mostrar a permissão, ou a chave pode continuar valendo em outro lugar. Veja abaixo onde conferir e remover.

## Disponibilidade e pré-requisitos

- Você pode desconectar suas próprias contas. Admins também podem desconectar contas da equipe.
- No outro serviço, talvez seja preciso um admin ou a pessoa que criou o bot ou a chave.
- Antes de começar, anote o nome da conta em Integrações e quem a adicionou. Confira quem mais usa o mesmo app, bot ou chave.

## Como usar

1. Em **Integrações**, abra a conta, depois **Configurações**, e escolha **Desconectar**.
2. Encontre o serviço na tabela e confira se o acesso continua.

Antes de remover algo no outro serviço:

- **Se não souber diferenciar dois apps, não remova nenhum e fale com um admin.** A Setall nas conversas da equipe é um app diferente da conta antiga.
- **Se várias ferramentas usam o mesmo bot, token ou segredo, confira-as primeiro.** Ao revogar, todas param. Coloque um novo nelas antes de começar.

| Conta antiga | Forma de acesso | Onde conferir e remover |
| --- | --- | --- |
| Slack | Sua conta do Slack | Na página de gerenciamento de apps do workspace, abra **Installed Apps**, o app antigo e **Configuration**. Em **Authorizations**, encontre a pessoa e escolha **Revoke**. Não escolha **Remove App**, porque isso remove o app para todos. |
| Slack Bot | Um app de bot no workspace | Abra a mesma página e revogue a autorização da conta antiga. Um admin do Slack só deve escolher **Remove App** se ninguém mais usar esse app. |
| Microsoft Teams | Sua conta de trabalho | Abra myapps.microsoft.com. No menu do app, escolha **Manage your application** e depois **Revoke permissions**. Se um admin concedeu a permissão, um admin do Microsoft 365 confere em **Enterprise apps**, no centro de administração do Entra. |
| Microsoft Teams Bot | ID do app e segredo do cliente | No centro de administração do Entra, abra **App registrations**, o app do seu bot e **Certificates & secrets**. Exclua o segredo que você deu à Setall. |
| Telegram | Um token de bot | O dono do bot abre o @BotFather no Telegram, envia /mybots, seleciona o bot e depois **API Token**. Ali é possível revogar o token atual. |
| WhatsApp | Um token de acesso da Meta | Nas configurações do negócio da Meta, um admin abre **System users**, encontra o usuário do token e revoga o token. |
| Chat API for WhatsApp | Token e ID da instância | Troque o token ou encerre a instância na sua conta desse provedor. No celular, abra **Dispositivos conectados** no WhatsApp e saia da sessão que não é mais necessária. |
| iMessage | Uma chave de outro provedor | Troque ou exclua a chave na sua conta desse provedor. |

Se você não vê o app ou não tem permissão, envie ao admin o nome da conta, quem a adicionou e a data mostrada em Integrações. Peça que remova só essa autorização ou chave.

## Limites

- **Mantenha o app da Setall que a equipe usa para conversar.** Sem ele, a Setall deixa de responder no Slack ou no Teams. Se a Setall for desinstalada do Slack e não for reconectada, ela exclui os chats do Slack, os gatilhos, a memória do canal e os membros só do Slack que tinha salvo. As mensagens no próprio Slack continuam lá. Veja [Slack](channel-slack.md).
- A Setall não consegue conferir nem remover o acesso dentro do outro serviço por você.
- Os nomes dos menus em outros serviços podem mudar.

## Equívocos comuns

- “Desconectar em Integrações remove a Setall do Slack ou do Teams.” Só remove a conta antiga. A Setall em **Apps de mensagens** continua funcionando.
- “Posso adicionar a conta antiga de novo depois.” Não pode. Conecte o serviço em **Apps de mensagens**. Isso não restaura a conta antiga.
