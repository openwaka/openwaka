---
id: link-imessage
title: Vincular o iMessage
summary: Vincule seu número em "Apps de mensagens" para conversar com a Waka no privado pelo Mensagens, responder aprovações digitando e receber arquivos.
source: 0ed6840031bf
---

## O que faz

Vincular o iMessage dá a você um chat privado e individual com a Waka da sua equipe no app Mensagens. Você manda mensagem para o número da Waka da sua instalação, e a Waka responde na mesma conversa. Ela usa as mesmas habilidades, arquivos e conexões do chat na web, e a Waka pode mandar arquivos de volta. Em algumas instalações, o mesmo número também funciona por RCS ou SMS, então celulares Android também podem usar. Em outras, a Waka só responde pelo iMessage, os balões azuis. Pergunte ao seu administrador.

## Disponibilidade e pré-requisitos

- Se sua conta Waka usa um e-mail, verifique-o antes de vincular.
- O iMessage fica disponível depois de configurado para a sua instalação. Se não estiver, "Apps de mensagens" mostra o iMessage como não configurado.
- Em algumas instalações, os admins de uma equipe nova só podem vincular o app depois de adicionar a Waka ao Slack ou ao Microsoft Teams e conectar uma ferramenta. Veja [Primeiros passos](getting-started.md).
- Em algumas instalações, "Apps de mensagens" não mostra um número da Waka. O seu administrador passa o número para você e precisa adicionar você do lado dele antes; até lá, a Waka não consegue responder.
- Você precisa de um celular que consiga mandar mensagem para o número da Waka. A Waka vincula quem manda o código: o seu número de telefone ou o e-mail do seu Apple ID, se o Mensagens enviar por ele.

## Como usar

- Para vincular: em "Apps de mensagens", escolha "Conectar" ao lado de iMessage. Você recebe um código como IMSG-7K2M-Q9XD-4T6W-8HPN. Ele funciona uma vez só e expira em 10 minutos. Mande o código para o número da Waka: escolha "Abrir Mensagens", escaneie o QR code com o celular ou digite o código numa nova mensagem para o número mostrado. Se "Apps de mensagens" mostrar só o código, envie-o pelo iMessage para o número que seu administrador passou.
- A Waka diz o nome da equipe e pede para você confirmar. Responda SIM (ou YES) para vincular o número, ou NÃO (ou NO) para cancelar. Nada é vinculado antes da sua resposta SIM. Depois, a Waka dá as boas-vindas com o nome da sua equipe, alguns exemplos para experimentar e as ferramentas já conectadas para você ou sua equipe, no idioma de resposta da equipe ou, se não houver um, no idioma da sua conta.
- Se você pedir algo antes de vincular, a Waka guarda o texto da sua última pergunta por uma hora. Depois da vinculação, ela mostra a pergunta e pede sua confirmação antes de continuar. Arquivos e mensagens longas não são guardados.
- Depois de vincular, "Apps de mensagens" mostra o número ou e-mail vinculado e "Abrir conversa", que abre o Mensagens com o número da Waka. "Abrir conversa" não aparece quando o número foi passado pelo seu administrador.
- As mensagens rodam na equipe do membro que pediu o código de vínculo.
- Para conectar uma conta, como e-mail ou um CRM: diga “conectar Gmail” ou simplesmente peça algo que precise dela. A Waka envia um link só para você, que vale por uma hora, e continua seu pedido assim que a conta estiver conectada.
- Aprovações e perguntas chegam como opções numeradas, porque o iMessage não tem botões. Digite o número ou o texto da opção. Para uma ação, você também pode responder com suas palavras. Para uma lista de itens, responda com números como 1,3, ou com ALL ou NONE.
- Se os destinatários ou outros detalhes da aprovação de um app conectado não couberem em um cartão, a Waka primeiro manda tudo em até seis mensagens numeradas. Depois vem um cartão curto. Confira as mensagens e só então responda ao cartão. Uma resposta enviada antes do cartão não conta. Se uma mensagem não puder ser enviada, a Waka cancela o pedido e passa um link para o chat na web. Listas maiores também vão para o chat na web.
- Se só o texto da mensagem for longo demais, o cartão mostra o começo dele e a Waka não manda nada antes. Peça o texto completo à Waka antes de aprovar.
- Mande fotos e arquivos como qualquer outra mensagem. A Waka lê tudo na mesma conversa.
- Os arquivos que a Waka manda, e os PDFs de Docs publicados, chegam como anexo.
- Peça para a Waka agendar uma automação nesta conversa, e os resultados voltam para cá.
- Para desconectar: em "Apps de mensagens", escolha "Gerenciar" ao lado de iMessage, depois "Desconectar", e confirme. Isso apaga o histórico desta conversa com a Waka.

Peça à Waka no chat na web ou em um chat privado no Slack, WhatsApp ou Telegram para iniciar a conexão. Ela mostra um botão para conectar e continua assim que o iMessage estiver vinculado. Em uma conversa privada, você também pode pedir para desconectar sua conta. Após a confirmação, a Waka deixa de responder ali para esta equipe.

## Limites

- Só conversas individuais. A Waka ignora conversas em grupo.
- Um número pertence a um membro de cada vez. Vinculá-lo para outra equipe leva o número para lá depois que você responde SIM, e o histórico de conversa antigo não vai junto.
- Um número não vinculado recebe no máximo uma resposta por hora com um link para "Apps de mensagens", e nenhum pedido é executado. Quando o administrador passa o número, um número que ele não adicionou não recebe resposta nenhuma.
- Se a sua instalação trocar o número da Waka ou a configuração do iMessage, "Apps de mensagens" mostra o iMessage como não conectado até você mandar mensagem para a Waka pela nova configuração. Essa mensagem reconecta você sem um código novo. As automações por horário na conversa antiga param; peça de novo.
- Se o código estiver errado ou expirado, a Waka responde com um link para gerar outro. Depois de cinco códigos errados em uma hora, a Waka para de aceitar códigos desse número por uma hora.
- Os anexos que você manda não são salvos nos seus arquivos privados, e áudios não são transcritos.
- Não dá para entrar no console web com o iMessage.
- A Waka ainda não abre fotos HEIC, o formato em que a câmera do iPhone costuma salvar. Mande uma captura de tela ou um JPEG.
- Os arquivos que a Waka manda têm limite de 25 MB cada.
- A Waka envia a resposta quando ela fica pronta. Se você mandar mais detalhes enquanto a Waka trabalha, ela pode usá-los na resposta que está preparando.
- As respostas são curtas e evitam tabelas. Negrito e itálico aparecem no iMessage; por SMS, a resposta chega em texto simples. O SMS não tem criptografia de ponta a ponta.

## Equívocos comuns

- "Mandar o código já vincula o meu número." Sozinho, não. A Waka pede para você confirmar a equipe, e só o SIM vincula.
- "Preciso de um iPhone." Depende da sua instalação. Em algumas, celulares sem iMessage usam o mesmo número por RCS ou SMS; pergunte ao seu administrador.
- "Vincular o iMessage me dá uma equipe nova." Não. As mensagens rodam na equipe do membro que pediu o código de vínculo.
- "Meu chat na web e o iMessage têm o mesmo histórico." Não. Cada app mantém a própria conversa; arquivos e memória valem em todos.
