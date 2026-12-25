---
id: social-media
title: Publicações em redes sociais
summary: Membros conectam X, Instagram, LinkedIn, TikTok e outras pelo chat, veem resultados e criam, agendam ou publicam posts, com aprovação antes de qualquer envio. Admins desconectam contas.
source: b3506b772437
---

## O que faz

A Waka pode trabalhar com as contas de redes sociais da sua equipe pelo AIsa Social: X, Instagram, Facebook, Threads, LinkedIn, TikTok, YouTube, Pinterest e Perfil da Empresa no Google. Ela lê seus posts, comentários, mensagens e métricas, e cria rascunhos, agenda ou publica posts quando você pede, por exemplo "agende um post no X e no LinkedIn para sexta às 9h sobre a nossa liquidação de inverno".

Nada é enviado sem a sua aprovação. Antes de publicar, agendar, editar, excluir ou responder, a Waka mostra o que será postado, em quais contas e quando.

## Disponibilidade e pré-requisitos

O AIsa Social só funciona se a sua instalação tiver uma chave da AIsa configurada. Ele não é configurado na página Integrações.

Qualquer membro pleno da empresa pode conectar uma conta, seja qual for sua função, em um chat direto com a Waka (chat na web, uma DM no Slack, Telegram, WhatsApp ou iMessage) ou em um canal interno do Slack. Convidados do Slack e pessoas de outras empresas não podem. Depois disso, todos os membros da equipe podem usá-la em chats com acesso à equipe, incluindo canais do Slack onde contas da equipe são permitidas. As contas de redes sociais pertencem à equipe, e uma equipe nunca vê nem publica com as contas de outra.

## Como usar

- Conectar: peça "conecte nossa conta do Instagram". A Waka envia um link de login privado; se você pedir em um canal do Slack, ele chega na sua própria DM. Primeiro confira em qual conta seu navegador está conectado nessa plataforma, porque é ela que será conectada. Autorize o acesso; depois avise a Waka que terminou para ela confirmar a conta. A equipe já pode usá-la. A Waka avisa os outros admins quem a conectou, e eles podem desconectá-la com um clique. Se uma conta parar de funcionar, um admin pode pedir à Waka para reconectá-la.
- Ver o que está conectado: "quais contas de redes sociais temos conectadas?"
- Ler: "como foram nossos posts no LinkedIn este mês?" ou "mostre os últimos comentários do nosso último post no Instagram". Leituras rodam na hora.
- Postar: descreva o post em palavras simples, com o texto, imagens ou vídeos como links, as contas e o horário. A Waka mostra uma aprovação com as contas, o texto, um link para cada imagem ou vídeo, o primeiro comentário e as opções da plataforma, se houver, quando ele sai com o fuso horário e o máximo que a AIsa cobra para publicá-lo. Aprove para executar, ou recuse.
- Publicar agora, agendar ou salvar rascunho: a Waka só publica na hora quando você pede, por exemplo "poste agora". Caso contrário, ela agenda o post para o horário que você deu ou salva um rascunho.
- Editar, excluir ou responder: peça em palavras simples, por exemplo "mude o post de sexta para as 10h" ou "responda agradecendo àquele comentário". Cada um pede aprovação. Se uma edição tira o post de algumas contas, a aprovação mostra quais.
- Desconectar: como admin da equipe, peça "desconecte nossa conta do TikTok". A Waka pede sua confirmação antes.

## Limites

- Todo post, edição, exclusão, resposta ou outra mudança pede aprovação a quem fez o pedido, e só essa pessoa pode aprovar, mesmo para um rascunho.
- Informe o horário agendado com o fuso horário, senão a Waka pergunta. A aprovação mostra os dois; confira se são o que você queria.
- Publicar custa um valor pequeno por plataforma, cobrado pela AIsa da sua instalação quando o post sai. Um post no X com link custa mais. A aprovação mostra o máximo que pode custar, e rascunhos são gratuitos. Algumas leituras de métricas custam uma fração de centavo cada e rodam sem aprovação.
- Automações podem ler posts e métricas e enviar relatórios, mas não podem postar nem mudar nada. As que usam um [script](event-triggers.md) não leem esse conteúdo. Peça as mudanças no chat.
- O link de login vai só para quem pediu. Só admins da equipe desconectam ou reconectam contas. Eles desconectam em um chat direto ou pelo botão na mensagem sobre uma conta nova.
- Mudar a Página do Facebook, a organização do LinkedIn ou o local do Perfil da Empresa no Google com que uma conta conectada publica, ou o board do Pinterest, o subreddit ou a playlist do YouTube padrão dela, afeta todos os posts seguintes; por isso, só um admin da equipe pode fazer isso, em um chat direto.
- A Waka não trabalha com contas de redes sociais em canais do Slack Connect, nem para membros da sua equipe. Use um chat direto ou um canal interno. As contas de redes sociais não estão disponíveis no Microsoft Teams.
- Imagens e vídeos precisam ser links públicos para o próprio arquivo. A Waka não consegue anexar um arquivo que você envia no chat.
- Uma aprovação precisa caber em uma mensagem do chat. A Waka nunca a encurta: se uma mudança for longa demais para o app de chat, ela pede que você revise no chat na web.
- Publicar pode levar um momento. Depois, peça à Waka para verificar o post e ver em quais plataformas ele saiu. Se um pedido passar do tempo limite, a Waka não consegue saber se ele saiu; ela verifica antes e nunca o repete por conta própria.
- Desconectar remove só o acesso da Waka. Posts publicados continuam na plataforma, e posts ainda agendados para essa conta podem não sair; confira-os antes.
- Contas do Reddit, Snapchat, Bluesky e canais do Telegram não podem ser conectadas pelo chat. A Waka só faz o que o AIsa Social oferece para cada plataforma.

## Equívocos comuns

- "A Waka posta assim que eu falo do assunto." Nada sai até você aprovar, e a Waka só publica na hora quando você pediu isso.
- "Eu passo para a Waka a senha da rede social." Você entra na plataforma por um link privado; a Waka nunca vê a senha.
- "Só admins podem conectar uma conta." Qualquer membro pleno pode. Só admins podem desconectá-la.
- "Um colega pode aprovar meu post." Só quem fez o pedido pode aprovar.
- "Desconectar apaga nossos posts." Só remove o acesso da Waka. Posts já publicados continuam na plataforma.
