---
id: change-settings-in-chat
title: Mudar configurações pelo chat
summary: Peça à Setall para mudar seu nome, idioma ou modelo, ou renomear, fixar ou arquivar um chat. Admins também mudam a equipe, habilidades, integrações e convites. Veja o que continua no console.
---

## O que faz

Você pode pedir à Setall para consultar ou mudar muitas configurações sem abrir o console na web. As mesmas permissões valem nos dois lugares.

| Quem | O que pode pedir |
| --- | --- |
| Todos, para si | Ver ou mudar nome, idioma, fuso horário e [modelo pessoal](model-selection.md) (quando disponível). Na sua conversa individual com a Setall, ver ou remover os [sites em que você continua conectado](use-websites.md) e ver ou desconectar seus [dispositivos](signed-in-devices.md) |
| Todos, para a equipe | Ver as configurações da equipe, as habilidades nativas, as APIs e os servidores MCP personalizados. Ver modelos de automação. Pedir mais créditos aos admins. [Enviar uma habilidade](skill-submissions.md) |
| Admins, para a equipe | Mudar nome, imagem, idioma das respostas, fuso horário e modelo padrão da equipe, além do nome que a Setall usa. Ativar ou desativar uma habilidade da equipe ou nativa, a [cobertura de ausências](proactive-updates.md), o [uso de sites](use-websites.md) ou servidores MCP e APIs REST pessoais de membros. Ativar, pausar ou retomar as verificações da própria Setall. |
| Admins, para pessoas | Convidar membros. Listar, reenviar ou revogar convites pendentes. Desativar o link de convite |
| Admins, para ferramentas | Renomear, ativar ou desativar uma [API personalizada](custom-integrations.md) ou um [servidor MCP](custom-mcp-servers.md). Testar um servidor MCP. Permitir ou impedir o uso de uma API, um servidor MCP ou uma [conta da equipe](connected-accounts.md) em canais externos |
| Admins, para apps de mensagens | Consultar ou mudar modelos, respostas sem @menção e, quando disponíveis, acesso externo e regras de publicação no [Slack](channel-slack.md). Escolher modelos de canais e quem pode usar a Setall no Microsoft Teams |

Outros artigos explicam o que mais dá para fazer no chat: [contas conectadas](connected-accounts.md), [Docs](online-docs.md), [automações](scheduled-tasks.md), [canais do Slack](channel-slack.md) e o [estilo de comunicação e as instruções](personalization-and-brand-kit.md) da equipe.

## Disponibilidade e pré-requisitos

Use o chat web, seu WhatsApp, Telegram ou iMessage vinculado ou uma conversa interna verificada no Slack ou no Microsoft Teams. Em um grupo ou canal interno do Teams, todos podem ler o cartão de aprovação, mas só você responde. Não funciona em canais do Slack Connect, em conversas com convidados ou não verificadas nem em automações.

As configurações pessoais exigem uma conta da Setall com a qual você possa entrar. Se você usa a Setall só pelo Slack ou pelo Teams, seu nome vem desse app.

## Como usar

Na conversa individual, diga “Defina meu departamento nesta equipe como Financeiro” ou “Limpe meu departamento”. Salva na hora. Depois que um admin confirmar em Membros, você pode ler dados com as [contas compartilhadas com ele](department-accounts.md). Você não pode mudar o departamento de outra pessoa.

Anexe uma imagem e diga “Use esta imagem no meu perfil da Setall”, ou peça “Remova minha imagem de perfil”. Só a sua imagem muda, na hora. Colegas a veem no app web após entrar; a imagem dos apps de mensagens não muda. Os [limites do Perfil](console-overview.md) também valem no chat.

Diga à Setall uma preferência duradoura, como “Comece meus relatórios semanais pelas decisões”. Ela pode salvar a preferência sem pedir nova confirmação. Para mudar essa preferência, diga “De agora em diante, deixe as decisões para o fim”. Se várias notas corresponderem, edite-as no perfil. Em um canal, a Setall confirma a mudança sem citar a nota antiga. Em Perfil → Contexto pessoal, edite as notas em Markdown, descarte alterações ou apague o texto e salve. Colegas e administradores não podem ver suas notas. A Setall as usa para responder aos seus pedidos nesta equipe. Em canais internos e grupos, adapta o estilo a quem está falando. Suas notas ficam então no que a Setall lembra dessa conversa. Ela é instruída a nunca revelá-las, mas não inclua nada sensível. Suas automações pessoais por horário também as seguem. Automações da equipe e por evento nunca as usam.

- “Mude meu idioma para alemão e meu fuso para Berlim.” As mudanças nas suas próprias configurações valem na hora.
- “Quais modelos posso usar? Defina o Claude Haiku como meu padrão.”
- Em um dos seus [outros chats na web](several-chats.md): “Renomeie este chat para Cadeiras do escritório”, “Fixe este chat” ou “Arquive este chat”. “Desafixe” ou “Tire do arquivo” desfaz. Um chat arquivado volta quando a Setall escrever nele de novo. Isso não funciona no chat principal, em um objetivo nem em um chat em que você não está, e a Setall não exclui chats.
- “Mude o nome da equipe para North Wind e responda em português.” A Setall muda os dois e avisa. Quando ela [pergunta antes](approval-modes.md), o cartão mostra os valores atuais e os novos. Para um novo modelo padrão, o cartão também informa quantos membros são afetados.
- “Agora você se chama Momo” ou “Use esta imagem para a nossa equipe.” Anexe a imagem. “Volte a usar seu nome normal” restaura o padrão.
- “Desative a habilidade de biblioteca de anúncios para a equipe.”
- “Responda no Slack a perguntas factuais para quem estiver ausente.” ou “Pause o Heartbeat.” Veja [Rotinas do sistema e cobertura](proactive-updates.md).
- “Nosso servidor MCP Orders ainda funciona?” A Setall testa a conexão e lista as ferramentas.
- “Pare de usar a API Order desk em canais externos.”
- “Use o Claude Haiku neste canal.” Em outra conversa, diga o nome do canal do Slack.
- “Pessoas de fora podem perguntar à Setall em #parceiros?” ou “Deixe que perguntem lá.” Confira o canal antes de aprovar. “Pause a Setall em todos os canais externos do Slack” vale para todo o espaço de trabalho.
- “Convide ana@example.com e leo@example.com.” A Setall pede aprovação se houver alguém de fora da empresa ou 10 pessoas ou mais. Dá para convidar até 20 por vez.
- “Quem ainda não aceitou nosso convite?” ou “Revogue o convite de leo@example.com.”
- “Só deixe ana@example.com usar a Setall no Teams” ou “Use o Claude Haiku no canal deals do Teams.” Para ver ou alterar a lista de acesso ou canais de outras equipes do Teams, pergunte em uma conversa privada; um canal do Teams lista apenas os canais da própria equipe.
- “Peça mais créditos aos nossos admins.” O pedido mostra quais admins vão receber o e-mail. Você pode enviar um a cada 10 minutos.
- “Quais modelos de automação combinam com a gente?”

Se uma configuração mudar depois que a Setall mostrar o pedido, a aprovação deixa de valer. Peça de novo para ver os valores atuais.

Em particular, desconecte seu app ou altere o compartilhamento de contas. Admins podem permitir acesso externo e definir permissões de métodos de API. Em chats internos verificados, um admin também pode instalar [uma habilidade externa](skills.md) de um ZIP, pasta ou repositório público. A Setall sempre mostra um cartão de prévia, com scripts e substituições marcados. Confira antes de aprovar; cancelar mantém as habilidades da equipe como estão. Membros podem enviar um rascunho aos admins.

## Limites

Isto continua no console na web:

- Entrar em serviços com um novo servidor MCP personalizado e digitar ou ver chaves e senhas.
- Planos, compras, recargas automáticas e faturas.
- Convidar alguém como admin ou reenviar esse convite, mudar funções e remover membros.
- Criar, redefinir ou ver o link de convite.
- Liberar de novo a Setall no Teams para todos depois de limitar o uso a pessoas escolhidas.
- Excluir sua conta ou a equipe.
- A [aparência do console](console-overview.md), escolhida em cada navegador.

A Setall nunca mostra no chat o endereço nem as chaves de uma API ou de um servidor. Sem e-mail configurado na instalação, um admin copia os links de convite em Membros, e não é possível pedir créditos.

## Equívocos comuns

- “Qualquer pessoa no canal pode aprovar minha mudança.” Só quem pediu pode.
- “Mudar meu idioma muda o da equipe.” Seu idioma e o idioma das respostas da equipe são configurações separadas.
- “A Setall pode tornar alguém admin se eu aprovar.” Ela só convida membros. Um admin muda as funções em Membros.
