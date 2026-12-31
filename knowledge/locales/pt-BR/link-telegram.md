---
id: link-telegram
title: Vincular o Telegram
summary: Vincule sua conta do Telegram em "Apps de mensagens" para conversar com a Setall no privado, mandar fotos e documentos, responder aprovações com botões e receber arquivos.
---

## O que faz

Vincular o Telegram dá a você um chat privado e individual com a Setall da sua equipe, pelo bot da Setall no Telegram. Ele usa as mesmas habilidades, arquivos e conexões do chat na web. Você pode mandar fotos e documentos, e a Setall pode mandar arquivos de volta.

## Disponibilidade e pré-requisitos

- Se você usa e-mail, confirme o endereço antes de receber um novo link do Telegram no chat ou no console. Entre com um código enviado por e-mail. Se só houver senha, peça a quem administra a instalação da Setall para habilitar os códigos por e-mail.
- O Telegram fica disponível depois de configurado para a sua instalação (em openwaka.com ele está). Se não estiver, "Apps de mensagens" mostra o Telegram como não configurado.
- Em algumas instalações, os admins de uma equipe nova só podem vincular o app depois de adicionar a Setall ao Slack ou ao Microsoft Teams e conectar uma ferramenta. Veja [Primeiros passos](getting-started.md).

## Como usar

- Para vincular: peça para a Setall no chat da web ou em um chat privado no Slack ou WhatsApp para conectar o Telegram (a Setall envia um botão privado no chat e confirma assim que você tocar em "Start" no Telegram) ou, em "Apps de mensagens", escolha "Conectar" ao lado de Telegram. Depois escolha "Abrir Telegram", escaneie o QR code com o celular ou copie o link para o aparelho onde você usa o Telegram, e toque em "Iniciar" (Start). O link funciona uma vez só e expira em 10 minutos. Se ele não funcionar mais, o bot responde com um link para gerar outro. Membros só do Slack sem conta web vinculada precisam primeiro entrar no console web com o Slack, o que os coloca na equipe, ou entrar na equipe com o e-mail verificado igual ao do perfil do Slack. A Setall envia o link quando a pessoa pede.
- Antes da vinculação, a Setall guarda só a última mensagem privada por uma hora. Assim que você vincula a conta, ela confirma a equipe e responde à mensagem. Reenvie mensagens com arquivos ou mais de 4.000 caracteres depois de vincular. Sem mensagem salva, a Setall dá as boas-vindas com exemplos e ferramentas conectadas.
- Depois de vincular, "Apps de mensagens" mostra "Abrir conversa", que abre o bot.
- As mensagens rodam na equipe do membro que pediu o código de vínculo.
- Arquivos que você manda: fotos e documentos, com ou sem legenda.
- Os arquivos que a Setall manda chegam como anexo.
- Toque num botão ou digite o texto dele. Para uma ação, também pode responder com suas palavras. Só você pode respondê-las, e um botão de uma conversa antiga não responde a um pedido novo.
- Se os destinatários ou outros detalhes da aprovação de um app conectado não couberem em um cartão, a Setall primeiro manda tudo em até seis mensagens numeradas. Depois vem um cartão curto. Confira as mensagens e só então responda ao cartão. Uma resposta enviada antes do cartão não conta. Se uma mensagem não puder ser enviada, a Setall cancela o pedido e passa um link para o chat na web. Listas maiores também vão para o chat na web.
- Se só o texto da mensagem for longo demais, o cartão mostra o começo dele e a Setall não manda nada antes. Peça o texto completo à Setall antes de aprovar.
- Para desconectar: em "Apps de mensagens", escolha "Gerenciar" ao lado de Telegram, depois "Desconectar", e confirme. Os resultados das automações deixam de chegar no Telegram.

Em uma conversa privada, você também pode pedir para desconectar sua conta. Após a confirmação, a Setall deixa de responder ali para esta equipe.

## Limites

- Só chats privados. Se alguém mencionar a Setall em um grupo do Telegram, ela responde no máximo uma vez por dia com um link para o chat privado.
- Uma conta do Telegram pertence a um membro de cada vez. Para transferir o vínculo a outro membro, confira os nomes das duas equipes e o e-mail de quem solicitou no Telegram. Responda `/confirm_move` em até cinco minutos ou `/cancel_move` para cancelar. O histórico antigo não acompanha a mudança. Os dois comandos também funcionam com o @nome deste bot. A Setall avisa se não houver mudança pendente. Se a confirmação expirou, inicie o vínculo de novo.
- Envie uma [mensagem de voz](files-and-code.md) ou um áudio com ou sem legenda. A Setall responde por escrito. Vídeos não são transcritos.
- Os arquivos que a Setall manda têm limite de 25 MB cada, e arquivos recebidos com mais de 25 MB não são baixados. Os limites do próprio Telegram também valem.
- Na conversa, um rascunho mostra o que a Setall está fazendo e exibe a resposta à medida que ela escreve. Se a Setall anunciar a próxima etapa, essa frase continua visível quando a ação começa. Sem esse aviso ou na próxima atualização, você pode ver “Consultando Notion…” para um app do catálogo ou uma indicação genérica para uma conexão personalizada. A mensagem final substitui o rascunho. Automações enviam apenas o resultado. Se você mandar mais detalhes enquanto a Setall trabalha, ela pode usá-los na resposta que está preparando.
- As respostas evitam tabelas e usam parágrafos curtos ou linhas numeradas.

## Equívocos comuns

- "Vincular o Telegram me dá uma equipe nova." Não. As mensagens rodam na equipe do membro que pediu o código de vínculo.
- "Meu chat na web e o Telegram têm o mesmo histórico." Não. Cada app mantém a própria conversa; arquivos e memória valem em todos.
