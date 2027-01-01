---
id: custom-mcp-servers
title: Servidores MCP personalizados
summary: Admins da equipe podem adicionar servidores MCP compartilhados para toda a equipe, e membros podem adicionar seus próprios servidores MCP pessoais para chats diretos quando permitido.
checked: 2026-12-31
---

## O que faz

Um servidor MCP oferece ferramentas para assistentes de IA. Quando um admin adiciona um servidor da equipe, todos podem usar suas ferramentas nas conversas compatíveis (no Microsoft Teams, em chats privados e conversas internas verificadas). Quando **Membros podem adicionar servidores MCP e APIs REST pessoais** está ativado em **Membros → Configurações** (ativado por padrão para novas equipes; admins podem ativá-lo para equipes existentes), qualquer membro também pode adicionar servidores MCP pessoais que só ele pode ver e usar em conversas diretas e em automações pessoais agendadas entregues no próprio chat direto.

## Disponibilidade e pré-requisitos

Os servidores MCP personalizados ficam na aba "Personalizadas" da página "Integrações" do console web. Eles não dependem do catálogo de integrações usado pelos serviços conectados.

- **Servidores da equipe**: admins adicionam, editam, ativam ou desativam, autorizam e excluem servidores, e podem testar novas configurações antes de salvar. Também podem testar, renomear, ativar ou desativar um servidor da equipe salvo [no chat](change-settings-in-chat.md). Outros membros veem a lista de servidores da equipe e suas ferramentas e podem testar a conexão de um servidor salvo, vendo só o endereço sem o caminho completo e nunca as credenciais.
- **Servidores pessoais (Só eu)**: qualquer membro pode adicionar, editar, autorizar, ativar ou desativar, testar e excluir seus próprios servidores pessoais enquanto **Membros podem adicionar servidores MCP e APIs REST pessoais** estiver ativado. Colegas e admins não conseguem ver seus servidores pessoais, nomes, endereços ou credenciais. Se um admin desativar a configuração, os servidores pessoais existentes são pausados na hora, mantendo as configurações para você consultar ou excluir.

## Como usar

Se a prévia de plugins estiver ativa na equipe, consulte o status do serviço na página do plugin. Se um plugin já usa o nome, escolha outro. Se aparecer **Requer configuração**, peça a um administrador que atualize ou reinstale o plugin. O administrador confere o domínio e seleciona **Entrar agora**. Entre pelo site do serviço ou informe um token ou uma chave de API. Se for preciso registrar um aplicativo, cadastre o URL de redirecionamento exibido e informe Client ID e Client Secret. Em **Escolher ferramentas**, confirme o que a equipe pode usar. Toda a equipe compartilha essa conta. Novas ferramentas e acesso externo começam desativados. **Nova** indica que a ferramenta apareceu depois que a equipe salvou a lista pela última vez. Os grupos refletem as informações do serviço. Até consultas podem ter custo. Use **Perguntar** para confirmar cada pagamento, reembolso ou exclusão. Depois de salvar, veja quem tem acesso. Escolha uma pergunta para abrir um rascunho no chat sem enviar. Antes de instalar, confira o domínio de cada serviço. A instalação não inicia uma sessão. Ao usar um serviço, o Setall envia os dados necessários para a ação ao domínio indicado. Por padrão, novos serviços ficam desativados em canais externos.

Para um serviço de plugin em `mcp.box.com`, peça a um administrador do Box que procure Box MCP server em **Integrations** no console de administração. Selecione **Configure** e, em **Additional Configuration**, escolha **+ Add Integration Credentials**. Dê um nome ao aplicativo, salve e expanda a nova entrada. Cole o URL de redirecionamento do Setall em Redirect URI, escolha as permissões necessárias e insira o Client ID e o Client Secret gerados no Setall.

Nos serviços de plugins, busque pelo nome ou pela descrição da ferramenta. As alterações em lote valem só para os resultados. Redefinir desativa essas ferramentas. Limpar a busca mantém as edições. Confira o total antes de salvar. Se nenhuma ferramenta ficar ativa, confirme a desativação do serviço. A conta continua conectada.

Antes de desinstalar, confira as habilidades e conexões do plugin. Os dados de acesso dessas conexões também serão removidos. Contas conectadas separadamente permanecem. Tarefas e metas continuam, mas os resultados podem mudar. Você pode abri-las antes e depois da desinstalação. A busca por nome não mostra tarefas privadas de colegas e pode deixar de fora usos indiretos.

1. Escolha **Adicionar integração → Servidor MCP**. Admins podem escolher **Equipe** ou **Só eu**; outros membros adicionam servidores **Só eu**. Informe um nome (de 1 a 40 caracteres, único na sua lista pessoal ou na lista da equipe) e o endereço do servidor, que precisa começar com https://. Na prévia de plugins, os administradores encontram essa opção em **Plugins → Adicionar plugin**.
2. Escolha como a Setall faz login no servidor: "Nenhuma", um token Bearer, cabeçalhos personalizados (até 10, por exemplo um cabeçalho de chave de API) ou OAuth.
3. Use "Testar conexão". O teste se conecta ao servidor e lista as ferramentas dele.
4. Num servidor OAuth, abra o servidor e escolha "Autorizar", depois autorize o acesso na janela que abrir. Use "Autorizar novamente" depois, se precisar. Se o acesso deixar de funcionar, os admins recebem um e-mail para servidores da equipe (ou o dono recebe para servidores pessoais) com o link do servidor, e a Setall dá esse link no chat quando você precisar dele. É possível autorizar servidores diferentes em abas separadas. Para o mesmo servidor, conclua na janela mais recente. Se o endereço mudar, recomece. Um servidor salvo sem autorização válida não conta como conectado.
5. Peça a tarefa à Setall no chat, com palavras simples. Ela procura a ferramenta certa no servidor e a usa.

Um servidor desativado mantém as configurações, mas a Setall não o usa até ele ser ativado de novo. Onde as permissões externas estiverem ativadas para a equipe, servidores MCP da equipe ficam desativados por padrão em canais externos; um admin pode ativar **Permitir em canais externos** nas configurações de um servidor da equipe, e servidores liberados exibem o selo **External**. Servidores MCP pessoais nunca funcionam em canais compartilhados ou externos.

Abra um servidor para ver as "Ferramentas" dele. Um admin escolhe para cada ferramenta em servidores da equipe, e o dono escolhe nos servidores pessoais, ali ou no chat:

- **Auto**: a Setall usa a ferramenta quando você pede ou quando uma chamada não destrutiva é considerada somente leitura sem efeitos externos; caso contrário, pergunta antes.
- **Perguntar**: a Setall pergunta sempre, até para ler.
- **Desativar**: ninguém pode usar a ferramenta.

"Restaurar padrões" remove essas escolhas, e as regras abaixo voltam a valer. Se o servidor não responder, só aparecem as ferramentas com uma escolha salva, e só é possível restaurar o padrão delas.

Administradores podem permitir ou bloquear o uso em canais externos pelo chat. Confira a conexão. Pessoas externas podem ver os resultados.

## Limites

- As ferramentas marcadas como somente leitura são executadas diretamente. As marcadas como destrutivas sempre perguntam. Para as demais, nos seus chats e nas verificações de metas, a Setall confere se você pediu isso (ou se a chamada é estritamente somente leitura), quem será afetado e se algo pode ser perdido de vez. Na dúvida, ela [pergunta antes](approval-modes.md). As automações só podem usar as ferramentas de leitura e as que um admin colocou em Auto. Em canais externos, tudo que não for leitura pede aprovação, mesmo em Auto.
- Os [dados ao vivo](sites.md) de uma página usam apenas servidores MCP da equipe e param de atualizar quando um admin coloca a ferramenta em Perguntar ou Desativar.
- Em servidores da equipe, todos usam as mesmas credenciais informadas ou autorizadas pelo admin. Servidores pessoais usam apenas as credenciais do dono e funcionam só em conversas diretas e automações pessoais agendadas entregues no próprio chat direto (nunca em canais, canais externos, metas ou automações por evento). Em [canais autorizados do Slack Connect](channel-slack.md) e em [conversas externas do Teams](channel-teams.md), só ficam disponíveis servidores da equipe ativados e marcados como **External** por um admin.
- O endereço precisa ser seguro (https) e público. Endereços de rede privada e local são recusados, e redirecionamentos não são seguidos.
- Só os serviços de plugins aceitam aplicativos OAuth registrados manualmente. Trocar de conta remove o acesso e as escolhas anteriores.
- Não é possível ver as credenciais depois de salvar. Editar o login substitui as credenciais; apontar o servidor para outro host exige informá-las de novo, e mudar o endereço de um servidor OAuth exige autorizar de novo.
- Um teste lista até 500 ferramentas e desiste depois de 15 segundos.
- Se um servidor falhar durante um pedido, aquela chamada de ferramenta falha e a Setall avisa você; ela não marca o servidor como quebrado.

## Equívocos comuns

- "Só admins podem adicionar um servidor MCP personalizado." Admins adicionam servidores da equipe; qualquer membro pode adicionar servidores MCP pessoais (**Só eu**) enquanto a opção estiver ativada nas configurações da equipe.
- "Um servidor MCP personalizado aparece nos serviços conectados." Servidores da equipe e pessoais ficam em Personalizadas; servidores da equipe são compartilhados com todos, e os pessoais ficam visíveis só para você.
- "A indicação de somente leitura sempre prevalece." Se o servidor também marcar a ferramenta como destrutiva, a Setall pergunta. Um admin também pode colocar qualquer ferramenta em Perguntar ou Desativar.
