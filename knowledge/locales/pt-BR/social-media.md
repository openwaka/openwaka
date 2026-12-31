---
id: social-media
title: Publicações em redes sociais
summary: Membros conectam X, Instagram, LinkedIn, TikTok e outras em Integrações ou no chat, veem resultados e criam, agendam ou publicam posts. Admins desconectam contas.
---

## O que faz

A Setall pode trabalhar com as contas de redes sociais da sua equipe pelo AIsa Social: X, Instagram, Facebook, Threads, LinkedIn, TikTok, YouTube, Pinterest e Perfil da Empresa no Google. Ela lê seus posts, comentários, mensagens e métricas, e cria rascunhos, agenda ou publica posts quando você pede, por exemplo "agende um post no X e no LinkedIn para sexta às 9h sobre a nossa liquidação de inverno".

Por padrão, a Setall pede aprovação antes de publicar, agendar, editar, excluir ou responder.

Para ver as configurações das ferramentas de uma conta, abra-a em Integrações e escolha **Ferramentas**, ou peça à Setall. Um admin pode alterá-las ou restaurar os padrões ali, ou no chat após conferir o cartão. Desativado bloqueia a ação. Perguntar exige aprovação até para ler. Em Auto, a Setall pede aprovação se não puder confirmar que você solicitou a mudança. Alterações exclusivas de admins sempre exigem aprovação de um admin no cartão. Automações só podem ler.

## Disponibilidade e pré-requisitos

O AIsa Social só funciona se a sua instalação tiver uma chave da AIsa configurada.

Qualquer membro pleno da empresa pode conectar uma conta, seja qual for sua função: na página Integrações, em um chat direto com a Setall (chat na web, uma DM no Slack, Telegram, WhatsApp ou iMessage) ou em um canal interno do Slack. Convidados do Slack e pessoas de outras empresas não podem. Depois disso, todos os membros da equipe podem usá-la em chats com acesso à equipe, incluindo canais do Slack onde contas da equipe são permitidas. As contas de redes sociais pertencem à equipe, e uma equipe nunca vê nem publica com as contas de outra.

## Como usar

- Conectar: abra a plataforma em Integrações e escolha Adicionar conta, ou peça "conecte nossa conta do Instagram". No chat, a Setall mostra um botão para conectar que só funciona para você, também em um canal do Slack. Primeiro confira em qual conta seu navegador está conectado nessa plataforma, porque é ela que será conectada. Autorize o acesso e pode fechar a página: normalmente em até um minuto, a Setall diz qual conta foi conectada e continua seu pedido. A equipe já pode usá-la. A Setall avisa os outros admins quem a conectou, e eles podem desconectá-la com um clique. Se uma conta parar de funcionar, um admin pode reconectá-la nas configurações dela em Integrações ou pedir à Setall. Ao conectar o X, além de publicar, o X pede autorização para ler e enviar mensagens diretas, curtir e salvar posts, seguir contas e ocultar respostas.
- Ver o que está conectado: "quais contas de redes sociais temos conectadas?"
- Ler: "como foram nossos posts no LinkedIn este mês?" ou "mostre os últimos comentários do nosso último post no Instagram". Leituras rodam na hora por padrão.
- Postar: descreva o post em palavras simples, com o texto, imagens ou vídeos como links, as contas e o horário. Por padrão, a Setall mostra uma aprovação com as contas, o texto, um link para cada imagem ou vídeo, o primeiro comentário e as opções da plataforma, se houver, quando ele sai com o fuso horário e o máximo que pode custar. Aprove para executar, ou recuse.
- Publicar agora, agendar ou salvar rascunho: a Setall só publica na hora quando você pede, por exemplo "poste agora". Caso contrário, ela agenda o post para o horário que você deu ou salva um rascunho.
- Editar, excluir ou responder: peça em palavras simples, por exemplo "mude o post de sexta para as 10h" ou "responda agradecendo àquele comentário". Por padrão, cada ação pede aprovação. Se uma edição tira o post de algumas contas, a aprovação mostra quais.
- Desconectar: como admin da equipe, desconecte nas configurações da conta em Integrações, ou peça "desconecte nossa conta do TikTok". A Setall pede sua confirmação antes.

## Limites

- Por padrão, todo post, edição, exclusão, resposta ou outra mudança pede aprovação a quem fez o pedido, e só essa pessoa pode aprovar. Só um rascunho gratuito que você pede é salvo [sem cartão](approval-modes.md).
- Informe o horário agendado com o fuso horário, senão a Setall pergunta. A aprovação mostra os dois; confira se são o que você queria.
- Publicar usa os [créditos](credits-and-billing.md) da equipe, um valor pequeno por plataforma. Um post no X com link custa mais. A aprovação mostra o máximo que pode custar, e rascunhos são gratuitos. Um post publicado ou agendado reserva esse valor até sair. Depois, você paga só pelas plataformas que o publicaram; cancelar o post ou voltá-lo para rascunho libera os créditos. Excluir um post já publicado no X também custa créditos. Algumas leituras de métricas custam muito pouco cada e rodam sem aprovação por padrão.
- Sem créditos suficientes, a Setall não publica nem agenda o post.
- Automações podem ler posts e métricas e enviar relatórios, mas não podem postar nem mudar nada. As que usam um [script](event-triggers.md) não leem esse conteúdo. Peça as mudanças no chat.
- No chat, o link de login vai só para quem pediu. Só admins da equipe desconectam ou reconectam contas: na página Integrações, em um chat direto ou em um canal interno do Slack. A mensagem sobre uma conta nova também tem um botão para desconectá-la.
- Mudar a Página do Facebook, a organização do LinkedIn ou o local do Perfil da Empresa no Google com que uma conta conectada publica, ou o board do Pinterest, o subreddit ou a playlist do YouTube padrão dela, afeta todos os posts seguintes; por isso, só um admin da equipe pode fazer isso.
- A Setall não trabalha com contas de redes sociais em canais do Slack Connect, nem para membros da sua equipe. Use um chat direto ou um canal interno. As contas de redes sociais não estão disponíveis no Microsoft Teams.
- Imagens e vídeos precisam ser links públicos para o próprio arquivo. A Setall não consegue anexar um arquivo que você envia no chat.
- Uma aprovação precisa caber em uma mensagem do chat. A Setall nunca a encurta: se uma mudança for longa demais para o app de chat, ela dá o link do chat na web para você fazer isso lá.
- Publicar pode levar um momento. Depois, peça à Setall para verificar o post e ver em quais plataformas ele saiu. Se um pedido passar do tempo limite, a Setall não consegue saber se ele saiu; ela verifica antes e nunca o repete por conta própria.
- Desconectar remove só o acesso da Setall. Posts publicados continuam na plataforma, e posts ainda agendados para essa conta podem não sair; confira-os antes.
- Contas do Reddit, Snapchat, Bluesky e canais do Telegram não podem ser conectadas pelo chat. A Setall só faz o que o AIsa Social oferece para cada plataforma.

## Equívocos comuns

- "A Setall publica assim que falo do assunto." A Setall só publica na hora quando você pede isso.
- "Eu passo para a Setall a senha da rede social." Você entra na plataforma por um link privado; a Setall nunca vê a senha.
- "Só admins podem conectar uma conta." Qualquer membro pleno pode. Só admins podem desconectá-la.
- "Um colega pode aprovar meu post." Só quem fez o pedido pode aprovar.
- "Desconectar apaga nossos posts." Só remove o acesso da Setall. Posts já publicados continuam na plataforma.
