---
id: custom-mcp-servers
title: Servidores MCP personalizados
summary: Admins da equipe podem adicionar servidores MCP remotos na página "Integrações", e as ferramentas deles ficam disponíveis para toda a equipe.
checked: 2026-12-31
---

## O que faz

Um servidor MCP oferece ferramentas para assistentes de IA. Quando um admin adiciona um servidor, os membros podem usar suas ferramentas nas conversas compatíveis. No Microsoft Teams, elas funcionam em chats privados e conversas internas verificadas.

## Disponibilidade e pré-requisitos

Os servidores MCP personalizados ficam na aba "Personalizadas" da página "Integrações" do console web. Eles não dependem do catálogo de integrações usado pelos serviços conectados.

- Admins adicionam, editam, ativam ou desativam, autorizam e excluem servidores. Só admins podem testar novas configurações antes de salvar. Eles também podem testar, renomear, ativar ou desativar um servidor salvo [no chat](change-settings-in-chat.md).
- Membros veem a lista de servidores e as ferramentas de cada um, e podem testar a conexão de um servidor salvo. Membros veem só o endereço do servidor, sem o caminho completo, e nunca as credenciais.

## Como usar

1. Como admin, escolha **Adicionar integração → Servidor MCP**. Informe um nome (de 1 a 40 caracteres, único na equipe) e o endereço do servidor, que precisa começar com https://.
2. Escolha como a Waka faz login no servidor: "Nenhuma", um token Bearer, cabeçalhos personalizados (até 10, por exemplo um cabeçalho de chave de API) ou OAuth.
3. Use "Testar conexão". O teste se conecta ao servidor e lista as ferramentas dele.
4. Num servidor OAuth, abra o servidor e escolha "Autorizar", depois autorize o acesso na janela que abrir. Use "Autorizar novamente" depois, se precisar. Se o acesso deixar de funcionar, os admins recebem um e-mail com o link do servidor, e a Waka dá esse link no chat quando você precisar dele. É possível autorizar servidores diferentes em abas separadas. Para o mesmo servidor, conclua na janela mais recente. Se o endereço mudar, recomece. Um servidor salvo sem autorização válida não conta como conectado.
5. Peça a tarefa à Waka no chat, com palavras simples. Ela procura a ferramenta certa no servidor e a usa.

Um servidor desativado mantém as configurações, mas a Waka não o usa até ele ser ativado de novo. Onde as permissões externas estiverem ativadas para a equipe, servidores MCP personalizados ficam desativados por padrão em canais externos; um admin pode ativar **Permitir em canais externos** nas configurações do servidor, e servidores liberados exibem o selo **External**.

Abra um servidor para ver as "Ferramentas" dele. Todos podem consultar. Um admin escolhe para cada ferramenta, ali ou no chat:

- **Auto**: a Waka usa a ferramenta quando você pede ou quando uma chamada não destrutiva é considerada somente leitura sem efeitos externos; caso contrário, pergunta antes.
- **Perguntar**: a Waka pergunta sempre, até para ler.
- **Desativar**: ninguém pode usar a ferramenta.

"Restaurar padrões" remove essas escolhas, e as regras abaixo voltam a valer. Se o servidor não responder, só aparecem as ferramentas com uma escolha salva, e só é possível restaurar o padrão delas.

Administradores podem permitir ou bloquear o uso em canais externos pelo chat. Confira a conexão. Pessoas externas podem ver os resultados.

## Limites

- As ferramentas marcadas como somente leitura são executadas diretamente. As marcadas como destrutivas sempre perguntam. Para as demais, nos seus chats e nas verificações de metas, a Waka confere se você pediu isso (ou se a chamada é estritamente somente leitura), quem será afetado e se algo pode ser perdido de vez. Na dúvida, ela [pergunta antes](approval-modes.md). As automações só podem usar as ferramentas de leitura e as que um admin colocou em Auto. Em canais externos, tudo que não for leitura pede aprovação, mesmo em Auto.
- Os [dados ao vivo](sites.md) de uma página param de ser atualizados quando um admin coloca a ferramenta em Perguntar ou Desativar.
- Todos os membros usam o servidor com as mesmas credenciais que o admin informou ou autorizou. Não existem contas por membro num servidor MCP personalizado. Em [canais autorizados do Slack Connect](channel-slack.md) e em [conversas externas do Teams](channel-teams.md), só ficam disponíveis servidores ativados e marcados como **External** por um admin.
- O endereço precisa ser seguro (https) e público. Endereços de rede privada e local são recusados, e redirecionamentos não são seguidos.
- Servidores que exigem um app registrado manualmente no console de desenvolvedor deles não são compatíveis com OAuth.
- Não é possível ver as credenciais depois de salvar. Editar o login substitui as credenciais; apontar o servidor para outro host exige informá-las de novo, e mudar o endereço de um servidor OAuth exige autorizar de novo.
- Um teste lista até 500 ferramentas e desiste depois de 15 segundos.
- Se um servidor falhar durante um pedido, aquela chamada de ferramenta falha e a Waka avisa você; ela não marca o servidor como quebrado.

## Equívocos comuns

- "Qualquer membro pode adicionar um servidor MCP personalizado." Só admins podem.
- "Um servidor MCP personalizado aparece nos serviços conectados." Ele fica em Personalizadas, e as ferramentas dele são compartilhadas com a equipe toda.
- "A indicação de somente leitura sempre prevalece." Se o servidor também marcar a ferramenta como destrutiva, a Waka pergunta. Um admin também pode colocar qualquer ferramenta em Perguntar ou Desativar.
