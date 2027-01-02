---
id: web-chat
title: Chat na web
summary: Converse com a Setall na página Chat: um chat principal privado por equipe e quantos outros quiser, respostas em tempo real, aprovações com clique, downloads privados e cards para conectar apps.
---

## O que faz

A página "Chat" do console na web da Setall é uma conversa privada, só entre você e a Setall da sua equipe. Além do chat principal, você pode manter [vários outros](several-chats.md), um por assunto. Todos usam as mesmas habilidades, arquivos e conexões do WhatsApp, do Telegram, do iMessage e do Slack. As respostas aparecem enquanto a Setall escreve, e os resultados de uma automação chegam no chat em que você a criou.
Uma linha no chat mostra a etapa atual e pode citar um app do catálogo, como em “Consultando Notion…”. Ela desaparece quando a resposta começa.

## Disponibilidade e pré-requisitos

- Links de uma execução, de um card de Atividade ou de um email abrem o chat em que o trabalho aconteceu. Outros membros, inclusive admins, não podem ler os seus chats.
- O chat na web não precisa de configuração. Ele funciona assim que você entra, a menos que a sua instalação peça que o admin de uma equipe nova [conclua dois passos de configuração](getting-started.md) primeiro, e a página "Chat" é onde o console abre depois do login. Criar uma equipe pode exigir [acesso antecipado](early-access.md).
- Cada equipe tem os próprios chats; ao trocar de equipe, você vê os dela. Um chat mostra as últimas 500 mensagens, e o histórico expira após 90 dias sem mensagens.

## Como usar

Com o [Slack](channel-slack.md) conectado, membros plenos podem listar canais públicos em que a Setall entrou e ler mensagens e arquivos sem entrar neles, no chat e nas metas da web. Experimente “Resuma a semana em #vendas”. Para publicar, entre no canal.

Se uma nova pergunta retirar o cartão de aprovação pendente, um aviso aparecerá antes do envio. Use os botões do cartão para aprovar ou recusar.

Com a escolha de modelos liberada, selecione **Equilibrado** ou **Inteligente** na caixa de mensagem para a próxima mensagem, ou digite `!` para ver os [comandos de resposta](model-selection.md) e seus modelos. Clique em um comando ou use as setas e pressione Enter ou Tab. Esc fecha o menu. O comando reconhecido fica em destaque na digitação e na mensagem enviada.

- Abra "Chat" e digite o seu pedido. Enquanto o chat principal está vazio, a Setall começa com uma breve apresentação no seu idioma: algumas coisas que ela pode fazer com as habilidades e conexões que a sua equipe realmente tem, e quais apps de mensagem estão disponíveis. Essa primeira resposta conta como um pedido normal.
- A caneta no canto superior direito abre um [novo chat](several-chats.md), e "Recentes", na barra lateral, lista os seus outros.
- Depois de uma resposta, a caixa vazia pode sugerir, em cinza, sua próxima mensagem no idioma da conversa (Tab ou a seta no celular preenche a caixa; Esc ou começar a digitar dispensa). Quando a Setall conclui uma tarefa, também podem aparecer até três botões clicáveis abaixo da resposta para continuar sem digitar ou transformar um pedido recorrente em automação (com o horário e o destino no próprio botão, pedindo confirmação de gasto se usar dados pagos). Os botões permanecem ao recarregar a página por até sete dias e somem quando você envia uma nova mensagem. Conversas de metas não têm sugestões nem botões. Cada geração gasta uma pequena quantidade de créditos; admins podem desativá-los na aba "Configurações" de "Membros".
- Até você mandar a primeira mensagem no chat principal, alguns cards de playbooks prontos ficam acima da caixa de mensagem. Clique num deles para colocar o pedido na caixa, edite se quiser e envie. "Ver todas as habilidades" abre a página "Habilidades".
- Digite / no início da caixa de mensagem para escolher uma habilidade pelo nome; o nome da habilidade fica destacado na sua mensagem. Na página "Habilidades", "Testar no chat" abre o "Chat" com o pedido de exemplo daquela habilidade já preenchido, pronto para você enviar. "Usar no Slack" copia o pedido para você colar na sua mensagem direta com a Setall.
- Aprovações e perguntas aparecem como botões abaixo da resposta da Setall. Clique num deles, digite o número ou o texto dele ou responda com suas palavras se houver apenas uma ação (veja [Aprovações](approvals.md)). No chat principal, perguntas e aprovações pendentes continuam disponíveis abaixo das novas mensagens, mesmo quando a original sai das últimas 500. Os botões ficam bloqueados quando você responde ou o pedido termina. Cartões de [comentários do Google](google-comments.md) continuam abertos e exigem um clique. Pedidos para entrar num serviço conectado ou conectar o WhatsApp, o Telegram ou o Slack (para admins) aparecem como link ou card com botão no chat.
- Quando vários e-mails aguardam uma única aprovação, cada um mantém seus parágrafos abaixo do destinatário e do assunto. Desmarque os que não quiser enviar.
- Para mandar imagens ou arquivos para a Setall, clique no botão de clipe, arraste-os para a caixa de mensagem ou cole uma captura de tela. Cada arquivo é enviado na hora; mande a mensagem quando estiverem prontos, com ou sem texto. Suas imagens e vídeos aparecem na sua mensagem, e os outros arquivos viram links que só você consegue abrir.
- Enquanto a Setall trabalha, uma nova mensagem entra na resposta em andamento. A seta ao lado de Enviar oferece **Acrescentar agora** e **Enviar depois desta resposta**. O navegador lembra sua escolha. Command+Shift+Enter ou Ctrl+Shift+Enter usa a outra opção uma vez.
- Você pode remover ou enviar antes da hora as mensagens que esperam. Para editar, deixe a caixa de mensagem vazia. Elas também aguardam respostas e aprovações. **Parar**, ou Esc com a caixa vazia, interrompe o trabalho e segura essas mensagens. Sair da página "Chat" as apaga.
- Uma resposta interrompida ou com falha avisa isso, com **Tentar novamente** quando pode ajudar.
- Solte arquivos em qualquer ponto do chat. Se houver espaço, colar pelo menos 2.000 caracteres ou 30 linhas cria um anexo de texto. Use **Manter no texto** para voltar à mensagem. Arquivos enviados continuam nos seus arquivos privados.
- Você pode fechar a página enquanto a Setall trabalha. Quando voltar, em qualquer aparelho, ou depois de uma queda de conexão, a página mostra "Ainda trabalhando…" até a resposta aparecer sozinha, por até 30 minutos. Uma resposta que demore mais também aparece. Se a Setall estiver esperando por você, você vê a pergunta ou a aprovação. Enquanto isso, você pode clicar em **Parar** ou mandar outra mensagem. Um pedido que parou por falta de créditos [continua aqui](top-ups.md) depois da recarga, se o aviso no chat disser isso.
- Os arquivos que a Setall envia chegam como um link de download que só você consegue abrir. Imagens (PNG, JPEG, GIF, WebP) e vídeos (MP4, WebM, MOV) também aparecem na resposta: clique na imagem, ou no botão de ampliar do vídeo, para ver em tamanho maior. Outros arquivos, incluindo SVG, mostram um ícone do tipo antes do link e ganham um card com o nome e o tipo do arquivo no fim da resposta; clique em qualquer um dos dois para baixar.
- Um link para um [Doc online](online-docs.md) que a Setall envia mostra o ícone de Doc antes do link e ganha um card no fim da resposta; clique em qualquer um dos dois para abrir o Doc em uma nova aba.
- Cada arquivo ou Doc ganha um único card, na ordem em que a resposta o cita pela primeira vez, não importa quantas vezes apareça. Os cards aparecem quando a resposta termina.
- Endereços de e-mail na resposta são copiados quando você clica neles. Eles não abrem o seu app de e-mail. Links abrem em uma nova aba. Se o texto cita outro site, ou se o endereço leva muito texto, a página pergunta antes.
- Acima de uma tabela ficam Copiar (que preenche as células de uma planilha), Baixar (CSV ou Markdown) e Tela cheia.
- Passe o mouse sobre uma mensagem para copiá-la ou ver o horário. Num e-mail ou documento, ela mantém títulos, listas e tabelas. Em telas sensíveis ao toque, "Copiar" fica abaixo de cada resposta. Respostas que pedem uma aprovação ou um login não têm esse botão.
- Acima da caixa de mensagem, um aviso pode indicar apps de mensagem que a sua equipe oferece e que você ainda não vinculou. Você pode fechar o aviso.

## Limites

- Anexe até 10 arquivos por mensagem, com até 100 MB cada. O chat na web aceita gravações sem transcrevê-las. Envie [mensagens de voz](files-and-code.md) pelo Slack, Teams, Telegram, iMessage ou WhatsApp.
- Se o envio de um arquivo falhar, tente de novo ou remova o arquivo antes de enviar a mensagem. Remova arquivos grandes demais. Se escolher mais de 10 arquivos, confira quais ficaram de fora antes de continuar. A Setall pode encurtar nomes longos para respeitar os limites de armazenamento. Ao tentar de novo, a Setall reutiliza o envio. Remover um arquivo incompleto libera o espaço temporário. Se a cópia salva mudou, renomeie o original antes de anexar de novo.
- Se o envio falhar ou você estiver sem internet, o texto fica na caixa com "Tentar novamente" acima dela. Se você já escreve outra mensagem, o texto e os arquivos anteriores ficam juntos acima da caixa: envie ou limpe o novo rascunho e escolha Restaurar rascunho. Trocar de chat mantém os rascunhos; sair da página "Chat" os limpa.
- Cada arquivo que a Setall envia tem limite de 25 MB.
- Parar vale para a mensagem que você enviou. Se clicar logo no início, a Setall tenta cancelar de novo por alguns segundos. Uma resposta quase pronta ainda pode chegar.
- As respostas exibem Markdown, inclusive tabelas.

## Equívocos comuns

- "Meu chat na web e o WhatsApp têm o mesmo histórico." Não. Cada app e cada chat na web tem a própria conversa; arquivos e memória são compartilhados entre eles.
- "Duas abas do navegador me dão duas conversas." Não. Para isso, abra um [novo chat](several-chats.md).
