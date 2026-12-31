---
id: ad-campaigns
title: Campanhas de anúncios
summary: Membros conectam contas de anúncios da Meta, Google, TikTok e outras em Integrações ou no chat, veem relatórios e montam campanhas, criadas pausadas. Admins desconectam contas.
---

## O que faz

A Setall pode trabalhar com as contas de anúncios da sua equipe pelo AIsa Ads: Meta (Facebook e Instagram), Google, TikTok, LinkedIn, Pinterest, Reddit e Microsoft Advertising. Ela lê campanhas, conjuntos de anúncios, anúncios, orçamentos e relatórios de desempenho, e cria ou altera esses itens quando você pede, por exemplo "crie uma campanha na Meta para a nossa liquidação de inverno com US$ 50 por dia".

Por padrão, a Setall pede aprovação antes de mudanças que podem gerar gastos. Novas campanhas, conjuntos de anúncios e anúncios são criados pausados, então nada é veiculado nem cobrado até alguém ativá-los.

Duas [habilidades](skills.md) nativas também trabalham, somente leitura, com contas conectadas da Meta ou do Google (ou planilhas enviadas): relatórios semanais ou mensais para clientes e briefings da próxima leva de criativos para o designer. Elas só recomendam ajustes; alterações reais continuam exigindo sua aprovação.

Para ver as configurações das ferramentas de uma conta, abra-a em Integrações e escolha **Ferramentas**, ou peça à Setall. Um admin pode alterá-las ou restaurar os padrões ali, ou no chat após conferir o cartão. Desativado bloqueia a ação. Perguntar exige aprovação até para ler. Em Auto, a Setall pede aprovação se não puder confirmar que você solicitou a mudança. Alterações exclusivas de admins sempre exigem aprovação de um admin no cartão. Automações só podem ler.

## Disponibilidade e pré-requisitos

O AIsa Ads só funciona se a sua instalação tiver uma chave da AIsa configurada.

Qualquer membro pleno da empresa pode conectar uma conta de anúncios a que tem acesso, seja qual for sua função: na página Integrações, em um chat direto com a Setall (chat na web, uma DM no Slack, Telegram, WhatsApp ou iMessage) ou em um canal interno do Slack. Convidados do seu workspace do Slack e pessoas de outras empresas não podem. Depois disso, todos os membros da equipe podem usá-la em chats com acesso à equipe, incluindo canais do Slack onde contas da equipe são permitidas. As contas de anúncios pertencem à equipe, e uma equipe nunca vê nem usa as contas de anúncios de outra.

## Como usar

- Conectar: abra a plataforma em Integrações e escolha Adicionar conta, ou peça "conecte nossa conta de anúncios da Meta". No chat, a Setall mostra um botão para conectar que só funciona para você, também em um canal do Slack. Primeiro confira em qual conta seu navegador está conectado na plataforma de anúncios, porque é ela que será conectada. Autorize o acesso e pode fechar a página: normalmente em até um minuto, a Setall confirma a conexão e continua seu pedido. A equipe já pode usar a conta. A Setall avisa os outros admins da equipe quem conectou qual conta, no chat na web e por DM no Slack ou e-mail, e eles podem desconectá-la ali com um clique.
- Ver o que está conectado: "quais contas de anúncios temos conectadas?"
- Relatórios: "como foram nossas campanhas no Google na semana passada?" Relatórios e consultas rodam na hora por padrão.
- Criar ou alterar: descreva o que você quer em palavras simples, com orçamento, datas e objetivo. Por padrão, a Setall prepara a mudança e mostra uma aprovação com a plataforma, a conta de anúncios, a ação, o orçamento e a moeda, o período, o status, se a veiculação começa e todas as outras configurações que ela altera. Aprove para executar, ou recuse.
- Começar a veicular: diga isso explicitamente, por exemplo "crie e já comece a veicular". Caso contrário, a Setall cria pausado, e você pode pedir depois para ativar, o que por padrão pede aprovação de novo.
- Desconectar: como admin da equipe, desconecte nas configurações da conta em Integrações, ou peça "desconecte nossa conta de anúncios do TikTok". A Setall pede sua confirmação antes.

## Limites

- Só quem pediu a mudança pode aprová-la. Mudanças que podem gastar dinheiro, como uma nova campanha, um orçamento maior ou ativar a veiculação, por padrão pedem aprovação, por menores que sejam. Só um novo criativo, imagem, vídeo, rótulo ou lista de palavras-chave negativas que você pede é adicionado [sem cartão](approval-modes.md), porque nenhum anúncio o usa ainda.
- Os orçamentos são em unidades inteiras da moeda da conta de anúncios: 50 significa 50,00 nessa moeda, não centavos. Datas sem fuso horário são lidas no fuso horário da conta de anúncios.
- Automações podem ler dados de anúncios e enviar relatórios, mas não podem fazer mudanças. As que usam um [script](event-triggers.md) não leem esses dados. Peça as mudanças no chat.
- No chat, o link de login vai só para quem pediu. Se a sua equipe usa o Slack e a Setall não consegue conferir ali que você é membro pleno, ela pede que você tente mais tarde.
- Só admins da equipe desconectam contas de anúncios: na página Integrações, em um chat direto, em um canal interno do Slack ou pelo botão na mensagem sobre uma conta nova. Só eles podem mudar quem pode usar ou gerenciar uma conta de anúncios ou Página, como convidar uma pessoa ou vincular uma conta de administrador do Google, ou criar uma conta de anúncios ou mudar suas configurações, limite de gastos, faturamento ou metas de conversão padrão. Os membros ainda podem mudar campanhas, conjuntos de anúncios, anúncios, criativos e públicos, com a própria aprovação quando necessário.
- A Setall não trabalha com anúncios em canais do Slack Connect, nem para membros da sua equipe. Use um chat direto ou um canal interno. Os anúncios não estão disponíveis no Microsoft Teams.
- Uma aprovação precisa caber em uma mensagem do chat. A Setall nunca omite detalhes: se uma mudança tiver detalhes demais para o app de chat, ela dá o link do chat na web para você fazer isso lá.
- Desconectar remove só o acesso da Setall. As campanhas continuam rodando na plataforma de anúncios; pause-as antes se elas precisarem parar.
- Se uma mudança passar do tempo limite ou a plataforma de anúncios não confirmar, a Setall não consegue saber se ela aconteceu. Ela verifica o estado atual antes de tentar de novo e nunca repete a mudança por conta própria.
- A Setall só faz o que o AIsa Ads oferece para cada plataforma, e algumas ações existem só em algumas plataformas.

## Equívocos comuns

- "A Setall começa a gastar assim que cria uma campanha." Novas campanhas, conjuntos de anúncios e anúncios começam pausados, a menos que você tenha pedido explicitamente para começar a veicular.
- "Eu passo para a Setall a senha da plataforma de anúncios." Você entra na plataforma de anúncios por um link privado; a Setall nunca vê a senha.
- "Só um admin ou alguém do marketing pode conectar uma conta de anúncios." Qualquer membro pleno pode. O que a conta permite depende do seu próprio acesso na plataforma de anúncios.
- "Um colega pode aprovar minha mudança de orçamento." Só quem fez o pedido pode aprovar.
- "Desconectar para os meus anúncios." Só remove o acesso da Setall. Pause as campanhas, na plataforma ou pedindo à Setall, antes de desconectar.
