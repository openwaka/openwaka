---
id: web-chat
title: Chat na web
summary: Converse com a Waka na página Chat: um chat principal privado por equipe, respostas em tempo real, aprovações com clique, downloads privados e cards para conectar WhatsApp/Telegram/Slack.
---

## O que faz

Chat é sua conversa privada com a Waka da equipe, com as mesmas habilidades, arquivos e conexões dos apps. Respostas aparecem ao escrever; resultados de automações criadas aqui chegam nesta conversa.

## Disponibilidade e pré-requisitos

- Links de uma execução, de um card de Atividade ou de um email de um trabalho abrem sua conversa privada separada, com título e um caminho de volta ao Chat. Outros membros, inclusive admins, não podem lê-la. O console ainda não tem botão para iniciar um trabalho.
- Membros abrem Chat após entrar, sujeitos à [configuração](getting-started.md). Criar uma equipe pode exigir [aprovação de acesso antecipado](early-access.md).
- Cada equipe tem seu chat principal. Trocar de equipe abre o chat dessa equipe. Ele mostra as últimas 100 mensagens e o histórico expira após sete dias sem mensagens.

## Como usar

Com a escolha de modelos liberada, selecione **Equilibrado** ou **Inteligente** na caixa de mensagem para a próxima mensagem, ou digite `!` para ver os [comandos de resposta](model-selection.md) e seus modelos. Clique em um comando ou use as setas e pressione Enter ou Tab. Esc fecha o menu. O comando reconhecido fica em destaque na digitação e na mensagem enviada.

- Chats novos começam com uma apresentação, no seu idioma, das habilidades, conexões e apps disponíveis. Conta como pedido normal.
- Sugestões em cinza, no chat principal e na conversa privada de um trabalho, mas não nas de metas, entram na caixa com Tab ou a seta no celular; edite e envie. Esc ou digitar dispensa. Custam poucos créditos; admins desligam em Membros → Configurações.
- Antes da primeira mensagem, cards de playbooks preenchem rascunhos editáveis. **Ver todas as habilidades** abre Habilidades.
- `/` no início escolhe e destaca uma habilidade. **Testar no chat** preenche seu exemplo; **Usar no Slack** copia para sua DM.
- Aprovações e perguntas aparecem como botões abaixo da resposta da Waka. Clique num deles, digite o número ou o texto dele ou responda com suas palavras se houver apenas uma ação (veja [Aprovações](approvals.md)). Os botões travam depois que você escolhe ou quando a conversa segue adiante. Cartões de [comentários do Google](google-comments.md) continuam abertos e exigem um clique. Pedidos para entrar num serviço conectado ou conectar o WhatsApp, o Telegram ou o Slack (para admins) aparecem como link ou card com botão no chat.
- Quando vários e-mails aguardam uma única aprovação, cada um mantém seus parágrafos abaixo do destinatário e do assunto. Desmarque os que não quiser enviar.
- Para mandar imagens ou arquivos para a Waka, clique no botão de clipe, arraste-os para a caixa de mensagem ou cole uma captura de tela. Cada arquivo é enviado na hora; mande a mensagem quando estiverem prontos, com ou sem texto. Suas imagens e vídeos aparecem na sua mensagem, e os outros arquivos viram links que só você consegue abrir.
- Enquanto a Waka trabalha, use **Orientar** para acrescentar detalhes agora ou **Enfileirar** para enviar após a resposta. O navegador lembra sua escolha. Command+Shift+Enter ou Ctrl+Shift+Enter alterna o modo uma vez.
- Remova ou envie mensagens da fila antes da hora. Para editar, deixe a caixa de mensagem vazia. A fila aguarda respostas e aprovações. **Parar** interrompe o trabalho e pausa a fila. Sair da página limpa a fila.
- Solte arquivos em qualquer ponto do chat. Se houver espaço, colar pelo menos 2.000 caracteres ou 30 linhas cria um anexo de texto. Use **Manter no texto** para voltar à mensagem. Arquivos enviados continuam nos seus arquivos privados.
- Ao voltar ou reconectar, veja **Ainda trabalhando…** por até 30 minutos, ou a pergunta/aprovação pendente. Respostas posteriores também aparecem. Pode parar ou escrever. Solicitações [continuam após recarga](top-ups.md) quando o aviso promete isso.
- Downloads são privados. PNG/JPEG/GIF/WebP e MP4/WebM/MOV podem ser ampliados. Outros arquivos, inclusive SVG, têm ícone e card para baixar. [Docs online](online-docs.md) abrem nova aba pelo ícone/card.
- Ao terminar a resposta, aparece um card por arquivo/Doc, na ordem da primeira menção, mesmo com links repetidos.
- Endereços de e-mail na resposta são copiados quando você clica neles, com um aviso rápido de "Copiado". Eles não abrem o seu app de e-mail.
- Abaixo de cada resposta concluída, "Copiar" copia a resposta inteira em Markdown. Respostas que pedem uma aprovação ou um login não têm esse botão.
- Acima da caixa de mensagem, um aviso pode indicar apps de mensagem que a sua equipe oferece e que você ainda não vinculou. Você pode fechar o aviso.

## Limites

- Até 10 arquivos de 100 MB por mensagem. Transcrição de áudio só no WhatsApp.
- Repita ou remova uploads com erro; remova os grandes demais. Confira os ignorados ao escolher mais de 10. Nomes podem ser encurtados. Repetir reutiliza o upload; remover incompletos libera espaço. Se a cópia salva mudou, renomeie o original antes de anexar novamente.
- Se o envio falhar enquanto você escreve outra mensagem, o texto e os arquivos anteriores ficam juntos acima da caixa. Envie ou limpe o novo rascunho e escolha Restaurar rascunho. Sair do chat limpa os rascunhos.
- Cada arquivo que a Waka envia tem limite de 25 MB.
- Parar vale para a mensagem que você enviou. Se clicar logo no início, a Waka tenta cancelar de novo por alguns segundos. Uma resposta quase pronta ainda pode chegar.
- As respostas exibem Markdown, inclusive tabelas.

## Equívocos comuns

- "Meu chat na web e o WhatsApp têm o mesmo histórico." Não. Cada app tem a própria conversa; arquivos e memória são compartilhados entre eles.
- "Duas abas do navegador me dão duas conversas." As duas mostram o chat principal da sua equipe.
