---
id: online-docs
title: Docs online
summary: Publique relatórios e painéis interativos, escolha quem pode ler, atualize o mesmo link com uma automação pessoal, baixe arquivos, restaure versões ou exclua um Doc.
---

## O que faz

Quando você pede um documento, a Setall pode publicá-lo como um Doc online: uma página formatada com link próprio, sumário, tabelas, blocos de código com destaque de sintaxe, diagramas e gráficos Mermaid, imagens e anexos opcionais para download. Ela responde com o link no chat. Painéis interativos permitem filtrar dados, trocar de aba e clicar em gráficos. Quem o criou ou um admin da equipe pode atualizá-lo no mesmo link ou compartilhá-lo publicamente. Um Doc com [dados ao vivo](sites.md) ou [login](sites-with-sign-in.md) é chamado de site.

Para relatórios longos, pesquisas e análises, a Setall publica um Doc mesmo sem você pedir, nas conversas diretas e de equipe que aceitam Docs, com os arquivos de dados (como CSV ou Excel) anexados ao Doc, a menos que você peça um arquivo. Para Docs da equipe, se sua conta do chat não permite entrar na versão web, a Setall também envia os arquivos de dados no chat. Para relatórios agendados fora do chat na web, isso acontece se alguém da equipe não tiver acesso à versão web.

A Setall também pode buscar Docs da equipe pelo título, carregar uma versão publicada em um rascunho no espaço de trabalho para fazer edições pontuais e publicar uma nova versão no mesmo link. Cada Doc guarda suas versões, pode ser baixado em HTML ou exportado em PDF e aparece na página "Documentos" do console na web.

## Disponibilidade e pré-requisitos

Membros que entraram na conta ou vincularam o app podem publicar Docs e exportar PDFs no chat na web, Slack, WhatsApp, Telegram, iMessage e em [conversas privadas ou internas do Teams](channel-teams.md). Em conversas internas verificadas, automações da equipe por horário podem localizar e ler Docs da equipe, exportar PDFs e publicar Docs só para a equipe. Podem atualizar um Doc interno sem dono individual. Se um membro criou o Doc, quem agendou a automação precisa continuar na equipe e ser o autor do Doc ou admin. As iniciadas por um evento, da equipe ou enviadas a um canal do Slack, só podem publicar novos Docs da equipe. Nenhuma automação pode atualizar um Doc público.

Mesmo em uma conversa privada, um Doc novo fica disponível para **Membros da equipe** por padrão. Quem criou o Doc e os admins podem alterar o acesso em **Compartilhar** ou restringi-lo em uma conversa direta com a Setall. Membros plenos do workspace do Slack conectado podem entrar na equipe com "Continuar com Slack". A partir do link de um Doc da equipe, isso abre o workspace certo.

- **Pessoas específicas** limita o acesso a quem criou o Doc, admins e colegas selecionados. Deixe a lista vazia para incluir apenas o autor e admins. A remoção bloqueia novos acessos imediatamente. Um colega conectado que não consegue abrir o Doc pode escolher **Solicitar acesso** na página dele. Quem criou o Doc decide (ou os admins, se essa pessoa saiu da equipe), no chat ou na página **Atividade**. Ambos os lados podem ver ali as solicitações dos últimos 14 dias, e só quem recebe acesso é avisado ou vê o título do documento.
- **Membros da equipe** permite o acesso de qualquer membro conectado.
- **Link público** permite que qualquer pessoa com o link leia e baixe a versão mais recente, inclusive atualizações futuras, sem entrar na conta. Confirme ao ativar ou desativar o acesso público. Não é possível recuperar cópias baixadas.

Na versão hospedada da Setall, os links da equipe e as prévias no Slack abrem em openwaka.com. Os links públicos abrem em openwaka.ai sem usar a sua sessão, mesmo que você tenha entrado no site principal. Para gerenciar um Doc ou consultar versões anteriores, abra a página de Docs em openwaka.com.

## Como usar

Se **Domínio personalizado** aparecer em **Compartilhar** em um Doc público, quem criou o Doc ou um administrador pode adicionar um domínio como status.example.com. Copie os registros DNS para o provedor do domínio e selecione **Verificar novamente** em até duas horas. Se o prazo expirar, adicione o domínio de novo. O certificado é automático. Quando estiver **No ar**, o domínio abre a versão mais recente. Cada equipe pode conectar até 20 domínios, cada um a um único Doc. Restringir o acesso pausa todos os domínios do Doc até ele voltar a ser público. **Remover** desconecta um domínio e mantém o link público. Gerencie domínios apenas na versão web.

- Em uma conversa privada, peça “Crie um painel privado com filtro por cliente. Atualize o mesmo link toda manhã de segunda a sexta.” A automação pessoal atualiza o Doc sem mudar o acesso.
- Para compartilhar um novo Doc com pessoas específicas, informe seus nomes ou e-mails da equipe. Em caso de nomes iguais, use o e-mail.
- “Deixe só a Ana e o Leo abrirem o Doc de onboarding.” Você também pode adicionar ou remover colegas, tornar o Doc privado ou ativar e desativar o link público. O cartão mostra quem pode abrir antes e depois. Peça em conversa direta para restringir o acesso ou abrir um Doc restrito à equipe; o link público de um Doc da equipe pode ser ativado ou desativado em conversa direta ou em um canal interno. Confira os dados ao vivo. Com o link público, qualquer pessoa pode baixar versões futuras.
- "Encontre o Doc de onboarding e adicione uma seção sobre segurança." A Setall localiza o Doc, carrega a versão atual num rascunho do espaço de trabalho, faz a edição e publica uma nova versão no mesmo link. Se o Doc estiver compartilhado publicamente, a Setall pede sua aprovação antes de publicar a atualização.
- "Inclua os dados CSV como anexo para download." A Setall pode empacotar arquivos do espaço de trabalho na versão publicada para que os leitores façam o download direto no Doc.
- "Me mande o Doc de onboarding em PDF." Indique o Doc pelo link ou pelo título. Você também pode pedir uma versão específica. Se vários títulos corresponderem, cole o link do Doc desejado.
- "Renomeie o Doc de onboarding", "volte para a versão 3" ou "exclua o Doc". Só quem criou o Doc ou um admin da equipe pode pedir. Confira o título antes de confirmar. A Setall avisa se o link público vai parar de funcionar. Só você pode responder.
- Na página "Documentos", busque Docs, filtre por compartilhamento ou por criador e ordene pela data de criação ou de atualização.
- Abra um Doc para copiar o link ou ver o histórico de versões. Use o link para interagir com o conteúdo. O download salva um arquivo HTML ou PDF. Sites com dados ao vivo só permitem baixar o PDF. Sites que exigem login não permitem baixar a página.
- Se você criou o Doc ou é admin, também pode compartilhar, renomear, restaurar uma versão anterior ou excluir. Restaurar adiciona o conteúdo antigo como uma nova versão e mantém todo o histórico; num Doc público, o conteúdo restaurado fica público na hora. Excluir apaga todas as versões, e o link para de funcionar imediatamente. Não dá para desfazer.

## Limites

- Use uma conversa direta para buscar, ler, atualizar ou exportar Docs restritos. Em conversas compartilhadas e automações da equipe, a Setall não pode buscar, ler ou exportar esses Docs.
- O HTML interativo aceita até 2 MB e roda em um quadro isolado com estilos, scripts e dados incorporados. Não pode carregar recursos externos nem enviar formulários. Os dados ficam como foram publicados até que uma automação ou nova versão os mude. O PDF mostra a tela inicial. Abra o HTML baixado apenas se confiar na origem.

- Automações não podem renomear, restaurar, compartilhar ou excluir Docs. No Slack, peça por mensagem direta verificada ou em um canal interno. Essa opção fica indisponível no Slack Connect, em salas não verificadas e em conversas que exigem revisão por mensagem direta.
- Para Docs criados por membros, só quem criou o Doc ou um admin da equipe pode publicar uma nova versão. Atualizar um Doc atualmente compartilhado publicamente espera a aprovação do membro que pediu, porque qualquer pessoa com o link público vê a nova versão imediatamente.
- Se o Setall não conseguir renderizar um documento em Markdown em 10 segundos, ele interrompe a publicação e mantém a versão anterior. Simplifique a formatação ou divida o relatório em vários documentos.
- O texto em Markdown pode ter até 2 MB. As imagens podem usar links HTTPS ou até 32 arquivos locais estáticos PNG, JPEG ou WebP (10 MB no total, até 20 milhões de pixels cada, sem animação). Uma versão pode incluir até 16 anexos para download (10 MB no total; atualizações mantêm os anexos da versão anterior se você não os substituir ou remover). Os arquivos que a Setall gera recebem nomes no idioma do Doc que descrevem o conteúdo, a menos que você escolha um nome. Os arquivos que você envia mantêm o nome original.
- Publicar texto, imagens e anexos sem alterações não cria uma versão duplicada.
- A exportação em PDF chega como arquivo, como cartão no Teams e como link de download no chat na web. No Slack, listar, ler, atualizar ou exportar um Doc existente exige uma DM verificada, uma sala interna ou um canal habilitado do Slack Connect. Exportar PDF no Slack Connect exige respostas automáticas. Se um título corresponder a mais de um Doc, a Setall pergunta qual é. No Teams, faça esses pedidos em um chat privado ou em uma conversa interna.
- No chat, a Setall só exporta Docs da equipe atual. Para baixar um Doc público de outra equipe, abra o link de leitura.

## Equívocos comuns

- No Slack Connect, externos podem criar Docs e, por 180 dias, ler, editar ou exportar os próprios Docs em qualquer conversa do mesmo canal. Não podem listar Docs nem abrir os restritos. Links públicos permitem apenas leitura. Tarefas agendadas usam os direitos de quem as criou. Sem identificação, só podem criar Docs. No modo de prévia ou em salas com convidados ou público não verificado, a Setall envia os links dos novos Docs por DM. Entre com a conta da equipe para ver a prévia. A aprovação na DM torna os Docs públicos para qualquer pessoa com o link e os compartilha na thread indicada na prévia. Pedir uma publicação separada no canal não torna público um Doc da equipe. Se algum Doc mudar após a prévia, a Setall não publica nada e pede uma nova revisão por DM. **Rejeitar** exclui apenas rascunhos sem alterações. Após 24 horas, a revisão expira e a Setall remove esses rascunhos na próxima revisão ou ao clicar no botão.
- Renomear um Doc não muda o link.
- Um Doc não é um arquivo da equipe nem um arquivo privado seu. Ele fica na página "Documentos".
