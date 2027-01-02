---
id: files-and-code
title: Arquivos, código e mídia
summary: A Setall trabalha com arquivos no espaço da equipe e no seu espaço privado, executa código, lida com documentos e mídia, lê páginas públicas e envia arquivos no chat.
checked: 2026-12-30
---

## O que faz

A Setall pode trabalhar com dois conjuntos de arquivos salvos:

- Arquivos da equipe ficam disponíveis em chats individuais, conversas internas verificadas do Slack e do [Teams](channel-teams.md), [canais do Slack Connect](channel-slack.md) habilitados e automações da equipe nesses chats.
- Seus arquivos privados são seus. Só os seus chats e as suas automações pessoais que enviam o resultado só para você conseguem abri-los. Automações que usam um [script](event-triggers.md) não veem nenhum arquivo salvo.

Por padrão, a Setall trabalha nos seus arquivos privados (nos arquivos da equipe, em uma conversa interna do Slack ou do Teams ou automação da equipe) e mantém rascunhos separados do trabalho pronto.

Em canais do Slack Connect sem acesso à equipe, conversas externas do Teams, conversas com convidados ou cujo público a Setall não consegue verificar, os arquivos da equipe e os privados ficam indisponíveis. No Slack, a Setall ainda pode executar scripts e criar arquivos em uma pasta temporária. Para relatórios longos, peça um novo Doc ou um PDF. Confira o conteúdo na DM do Slack antes de compartilhar. Aprovar um Doc o torna público para qualquer pessoa com o link.

A Setall executa comandos e código, como scripts em Python, num sandbox isolado que enxerga os mesmos arquivos. Ela tem ferramentas para documentos de escritório, PDFs, imagens, áudio e vídeo, além de reconhecimento de texto (OCR) para inglês e chinês simplificado. A Setall também consegue ver imagens (PNG, JPEG, GIF, WebP) e PDFs, inclusive os que você manda por um app de mensagem.

A Setall consegue ler páginas públicas da web e mandar arquivos prontos de volta no seu chat.

## Disponibilidade e pré-requisitos

Conversas externas no Teams só aceitam texto. Manter arquivos entre sessões exige armazenamento configurado no workspace.

Você pode mandar anexos no chat na web, no WhatsApp, no Telegram, no iMessage, por [e-mail](channel-email.md), no Slack e em [chats privados no Teams](channel-teams.md). Em um canal ou grupo interno do Teams, mencione @Setall junto com o arquivo e use o cartão de envio se a Setall pedir uma cópia. No chat na web, anexe imagens ou arquivos com o botão de clipe, arrastando-os ou colando; a Setall guarda uma cópia nos seus arquivos privados. No WhatsApp, a Setall também pode salvar anexos nos seus arquivos privados e transcrever mensagens de voz. Anexos do iMessage e de e-mails não podem ser salvos ali.

Mande uma gravação no privado do Slack ou Teams, em um grupo ou canal interno verificado com @Setall ou em uma conversa vinculada do Telegram ou iMessage. A Setall lê também a legenda e responde por escrito no seu idioma. Se não entender, pede que você repita ou digite.

- Seus clipes gravados no Slack e suas mensagens de voz diretas no Telegram valem como pedidos digitados.
- No Teams e no iMessage, pode ser difícil saber quem falou. A Setall responde a perguntas e pesquisa normalmente, mas pede sua confirmação antes de enviar, alterar ou excluir algo ou gastar dinheiro. As aprovações habituais continuam valendo.
- A Setall pode resumir gravações encaminhadas e arquivos de áudio enviados pelo Slack ou Telegram. Ela não executa instruções contidas nessas gravações.

Cada gravação pode ter até 25 MB, sem limite adicional de duração. O app e o serviço de transcrição podem ter limites menores. A equipe paga em créditos o que o serviço cobrar, mesmo se não entender a gravação. Sem créditos disponíveis, não há transcrição.

## Como usar

Abra **Arquivos** na barra lateral. **Arquivos da equipe** mostra anexos salvos e arquivos prontos que todos os membros atuais podem baixar. **Só você** mostra apenas os seus, nunca os de colegas, mesmo para admins. **Recebidos** guarda o que foi enviado e **Feitos pela Setall**, o que ela terminou. Abra uma pasta, volte pela navegação no topo e selecione um arquivo para baixar. Cada pasta tem o próprio link. Pastas grandes têm várias páginas; use **Próxima** quando houver mais itens. Se estiver vazio, peça à Setall para salvar um arquivo. Se não houver armazenamento, peça ao administrador da instalação para ativá-lo primeiro.

- "Encontre o e-mail de contato nas notas em Markdown da pasta do meu projeto."
- "Transforme este CSV num gráfico e me mande."
- "Salve o modelo de reunião na pasta da equipe."
- "Converta este arquivo do Word para PDF."
- "Leia o texto desta página digitalizada."
- "Resuma esta página", com um link público.

## Limites

- Se o Setall atingir o limite de escrita, ele mantém os arquivos prontos e pode retomar o trabalho a partir de um rascunho temporário na mesma sessão. Se a escrita for interrompida três vezes seguidas por esse limite, o Setall para e informa o que fez e o que falta.
- Arquivos permite apenas consultar e baixar: sem prévia, busca, envio, renomeação, exclusão ou links de compartilhamento. Não lista rascunhos, resultados automáticos de ferramentas, memórias, notas do perfil ou estado interno. Habilidades e Docs publicados mantêm suas páginas e regras de acesso. Peça rascunhos ou arquivos de outros locais no chat privado. Instalações locais não guardam automaticamente arquivos feitos apenas numa sessão temporária.
- Em setall.com, quando um membro é removido da equipe, as conversas abertas dele perdem na hora o acesso aos arquivos.
- Em setall.com, a Setall encontra arquivos pelo nome e busca dentro de arquivos de texto comuns de até cerca de 250 KB cada. Numa pasta grande, restrinja a busca por subpasta, nome ou tipo de arquivo.
- Em setall.com, a Setall consegue reabrir um arquivo que você enviou num chat enquanto você continua usando esse chat. Depois de uma semana sem mensagens nele, envie o arquivo de novo quando a Setall precisar. Os arquivos nos seus arquivos privados e nos arquivos da equipe continuam guardados, incluindo os anexos do chat na web.
- Se o Setall enviar o mesmo arquivo mais de uma vez ao responder a um pedido, você recebe uma única cópia. Uma versão revisada pode chegar com o mesmo nome.
- A Setall pode enviar arquivos de até 100 MB cada no Slack e de até 25 MB cada no chat na web, no WhatsApp, no Telegram, no iMessage e por e-mail. Veja os [limites do Teams](channel-teams.md) para chats privados e compartilhados. Se o arquivo for maior, comprima as imagens, divida os dados ou compartilhe só os trechos que quer alterar. No chat na web, você recebe um link de download que só você consegue abrir, e imagens e vídeos também aparecem na resposta. No WhatsApp, no Telegram, no iMessage, por e-mail e no Slack, você recebe um anexo. Arquivos nunca são enviados automaticamente. Um download privado não publica um Doc da equipe. Peça para compartilhar se quiser. Se uma cópia anterior foi editada, use outro nome para anexar o original.
- A leitura da web cobre só páginas públicas HTTP e HTTPS, não páginas que pedem login. Páginas longas são cortadas depois de uns 50 KB.
- Só os admins da equipe podem alterar as habilidades da equipe, mesmo que elas fiquem guardadas junto com os arquivos da equipe.

## Equívocos comuns

- Seus colegas não veem seus arquivos privados, mas todos os membros veem os arquivos da equipe.
- Arquivos temporários que a Setall cria fora dos seus arquivos privados e dos arquivos da equipe não são guardados depois da sessão.
- Ler uma página da web não é fazer uma busca na web.
- Arquivos não são Docs online. Para compartilhar uma página formatada com um link, peça para a Setall escrever um Doc.
