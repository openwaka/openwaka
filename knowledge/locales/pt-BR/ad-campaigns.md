---
id: ad-campaigns
title: Campanhas de anúncios
summary: Membros conectam contas de anúncios da Meta, Google, TikTok e outras pelo chat, veem relatórios e montam campanhas, criadas pausadas, com aprovação antes de cada mudança. Admins desconectam contas.
source: 4e2249e5ee56
---

## O que faz

A Waka pode trabalhar com as contas de anúncios da sua equipe pelo AIsa Ads: Meta (Facebook e Instagram), Google, TikTok, LinkedIn, Pinterest, Reddit e Microsoft Advertising. Ela lê campanhas, conjuntos de anúncios, anúncios, orçamentos e relatórios de desempenho, e cria ou altera esses itens quando você pede, por exemplo "crie uma campanha na Meta para a nossa liquidação de inverno com US$ 50 por dia".

Nada que possa gastar dinheiro acontece sem a sua aprovação. Novas campanhas, conjuntos de anúncios e anúncios são criados pausados, então nada é veiculado nem cobrado até alguém ativá-los.

## Disponibilidade e pré-requisitos

O AIsa Ads só funciona se a sua instalação tiver uma chave da AIsa configurada. Ele não é configurado na página Integrações.

Qualquer membro pleno da empresa pode conectar uma conta de anúncios a que tem acesso, seja qual for sua função, em um chat direto com a Waka: chat na web, uma DM no Slack, Telegram, WhatsApp ou iMessage. Convidados do seu workspace do Slack e pessoas de outras empresas não podem. Depois disso, todos os membros da equipe podem usá-la em chats com acesso à equipe, incluindo canais do Slack onde contas da equipe são permitidas. As contas de anúncios pertencem à equipe, e uma equipe nunca vê nem usa as contas de anúncios de outra.

## Como usar

- Conectar: peça "conecte nossa conta de anúncios da Meta". A Waka envia um link de login privado. Entre na plataforma de anúncios e autorize o acesso; depois avise a Waka que terminou para ela confirmar a conexão. A equipe já pode usar a conta. A Waka avisa os outros admins da equipe quem conectou qual conta, no chat na web e por DM no Slack ou e-mail, e eles podem desconectá-la ali com um clique.
- Ver o que está conectado: "quais contas de anúncios temos conectadas?"
- Relatórios: "como foram nossas campanhas no Google na semana passada?" Relatórios e consultas rodam na hora.
- Criar ou alterar: descreva o que você quer em palavras simples, com orçamento, datas e objetivo. A Waka prepara a mudança e mostra uma aprovação com a plataforma, a conta de anúncios, a ação, o orçamento e a moeda, o período, o status, se a veiculação começa e todas as outras configurações que ela altera. Aprove para executar, ou recuse.
- Começar a veicular: diga isso explicitamente, por exemplo "crie e já comece a veicular". Caso contrário, a Waka cria pausado, e você pode pedir depois para ativar, o que pede aprovação de novo.
- Desconectar: como admin da equipe, peça "desconecte nossa conta de anúncios do TikTok". A Waka pede sua confirmação antes.

## Limites

- Toda mudança pede aprovação a quem fez o pedido, e só essa pessoa pode aprovar. Mudanças que podem gastar dinheiro, como uma nova campanha, um orçamento maior ou ativar a veiculação, sempre pedem aprovação, por menores que sejam.
- Os orçamentos são em unidades inteiras da moeda da conta de anúncios: 50 significa 50,00 nessa moeda, não centavos. Datas sem fuso horário são lidas no fuso horário da conta de anúncios.
- Automações podem ler dados de anúncios e enviar relatórios, mas não podem fazer mudanças. As que usam um [script](event-triggers.md) não leem esses dados. Peça as mudanças no chat.
- Conectar só funciona em um chat direto, porque o link de login é privado. Se a sua equipe usa o Slack e a Waka não consegue conferir ali que você é membro pleno, ela pede que você tente mais tarde.
- Só admins da equipe desconectam contas de anúncios, em um chat direto ou pelo botão na mensagem sobre uma conta nova. Também só eles podem, em um chat direto, mudar quem pode usar ou gerenciar uma conta de anúncios ou Página, como convidar uma pessoa ou vincular uma conta de administrador do Google, criar uma conta de anúncios ou mudar suas configurações, limite de gastos, faturamento ou metas de conversão padrão. Os membros ainda podem mudar campanhas, conjuntos de anúncios, anúncios, criativos e públicos, com a própria aprovação.
- A Waka não trabalha com anúncios em canais do Slack Connect, nem para membros da sua equipe. Use um chat direto ou um canal interno. Os anúncios não estão disponíveis no Microsoft Teams.
- Uma aprovação precisa caber em uma mensagem do chat. A Waka nunca omite detalhes: se uma mudança tiver detalhes demais para o app de chat, ela pede que você revise no chat na web.
- Desconectar remove só o acesso da Waka. As campanhas continuam rodando na plataforma de anúncios; pause-as antes se elas precisarem parar.
- Se uma mudança passar do tempo limite ou a plataforma de anúncios não confirmar, a Waka não consegue saber se ela aconteceu. Ela verifica o estado atual antes de tentar de novo e nunca repete a mudança por conta própria.
- A Waka só faz o que o AIsa Ads oferece para cada plataforma, e algumas ações existem só em algumas plataformas.

## Equívocos comuns

- "A Waka começa a gastar assim que cria uma campanha." Novas campanhas, conjuntos de anúncios e anúncios começam pausados, a menos que você tenha pedido explicitamente para começar a veicular.
- "Eu passo para a Waka a senha da plataforma de anúncios." Você entra na plataforma de anúncios por um link privado; a Waka nunca vê a senha.
- "Só um admin ou alguém do marketing pode conectar uma conta de anúncios." Qualquer membro pleno pode. O que a conta permite depende do seu próprio acesso na plataforma de anúncios.
- "Um colega pode aprovar minha mudança de orçamento." Só quem fez o pedido pode aprovar.
- "Desconectar para os meus anúncios." Só remove o acesso da Waka. Pause as campanhas, na plataforma ou pedindo à Waka, antes de desconectar.
