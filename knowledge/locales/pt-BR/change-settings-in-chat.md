---
id: change-settings-in-chat
title: Mudar configurações pelo chat
summary: Peça à Waka para mudar seu nome, idioma ou modelo. Admins também podem mudar configurações da equipe, habilidades e servidores MCP ou convidar membros. Veja o que continua no console.
source: 747f7ff3eb01
---

## O que faz

Você pode pedir à Waka para consultar ou mudar muitas configurações sem abrir o console na web. As mesmas permissões valem nos dois lugares.

| Quem | O que pode pedir |
| --- | --- |
| Todos, para si | Ver ou mudar nome, idioma, fuso horário e [modelo pessoal](model-selection.md). Na sua conversa individual com a Waka, ver ou remover os [sites em que você continua conectado](use-websites.md) |
| Todos, para a equipe | Ver as configurações da equipe, as habilidades nativas e os servidores MCP personalizados. Ver modelos de automação. Pedir mais créditos aos admins |
| Admins | Mudar nome, idioma das respostas, fuso horário e modelo padrão da equipe. Ativar ou desativar uma habilidade nativa ou a [cobertura de ausências](proactive-updates.md). Ativar, pausar ou retomar as verificações da própria Waka. Em um canal interno do Slack, ativar ou desativar [respostas sem @menção](channel-slack.md). Testar, renomear, ativar ou desativar um servidor MCP personalizado. Convidar pessoas como membros. Escolher modelos para canais do Microsoft Teams e quem pode usar a Waka lá |

Outros artigos explicam o que mais dá para fazer no chat: [contas conectadas](connected-accounts.md), [Docs](online-docs.md), [tarefas agendadas](scheduled-tasks.md), [canais do Slack](channel-slack.md) e o [estilo de comunicação e as instruções](personalization-and-brand-kit.md) da equipe.

## Disponibilidade e pré-requisitos

Use o chat web, seu WhatsApp, Telegram ou iMessage vinculado ou uma conversa interna verificada no Slack. Não funciona no Microsoft Teams, em canais do Slack Connect, em conversas com convidados ou não verificadas nem em tarefas agendadas.

As configurações pessoais exigem uma conta da Waka com a qual você possa entrar. Se você usa a Waka só pelo Slack, seu nome vem do Slack.

## Como usar

Diga à Waka uma preferência duradoura, como “Comece meus relatórios semanais pelas decisões”. Ela pode salvar a preferência sem pedir nova confirmação. Em Perfil → Contexto pessoal, edite as notas em Markdown, descarte alterações ou apague o texto e salve. Colegas e administradores não podem ver suas notas. A Waka as usa para responder aos seus pedidos nesta equipe. Em canais internos e grupos, adapta o estilo a quem está falando. Suas notas ficam então no que a Waka lembra dessa conversa. Ela é instruída a nunca revelá-las, mas não inclua nada sensível. Suas tarefas agendadas pessoais também as seguem. Tarefas da equipe e respostas a eventos nunca as usam.

- “Mude meu idioma para alemão e meu fuso para Berlim.” As mudanças nas suas próprias configurações valem na hora.
- “Quais modelos posso usar? Defina o Claude Haiku como meu padrão.”
- “Mude o nome da equipe para North Wind e responda em português.” A Waka mostra os valores atuais e os novos. Nada muda até você aprovar. Para um novo modelo padrão, o pedido também informa quantos membros são afetados.
- “Desative a habilidade de biblioteca de anúncios para a equipe.”
- “Responda no Slack a perguntas factuais para quem estiver ausente.” ou “Pause o Heartbeat.” Veja [Rotinas do sistema e cobertura](proactive-updates.md).
- “Nosso servidor MCP Orders ainda funciona?” A Waka testa a conexão e lista as ferramentas.
- “Convide ana@example.com e leo@example.com.” Confira cada endereço antes de aprovar. Dá para convidar até 20 pessoas por vez.
- “Só deixe ana@example.com usar a Waka no Teams” ou “Use o Claude Haiku no canal deals do Teams.” Para ver a lista e os canais atuais, pergunte em uma conversa privada.
- “Peça mais créditos aos nossos admins.” O pedido mostra quais admins vão receber o e-mail. Você pode enviar um a cada 10 minutos.
- “Quais modelos de automação combinam com a gente?”

Se uma configuração mudar depois que a Waka mostrar o pedido, a aprovação deixa de valer. Peça de novo para ver os valores atuais.

## Limites

Isto continua no console na web:

- Entrar em serviços com um novo servidor MCP personalizado e digitar ou ver chaves e senhas.
- Planos, compras, recargas automáticas e faturas.
- Convidar alguém como admin, mudar funções, remover membros e gerenciar o link de convite.
- Abrir uma conta ou um servidor MCP para canais externos do Slack e compartilhar uma conta com toda a equipe. Um servidor já aberto para canais externos é ativado em Integrações.
- Liberar de novo a Waka no Teams para todos depois de limitar o uso a pessoas escolhidas.
- Enviar habilidades como arquivos e excluir sua conta ou a equipe.

A Waka nunca mostra no chat o endereço nem as chaves de um servidor. Sem e-mail configurado na instalação, um admin copia os links de convite em Membros, e não é possível pedir créditos.

## Equívocos comuns

- “Qualquer pessoa no canal pode aprovar minha mudança.” Só quem pediu pode.
- “Mudar meu idioma muda o da equipe.” Seu idioma e o idioma das respostas da equipe são configurações separadas.
- “A Waka pode tornar alguém admin se eu aprovar.” Ela só convida membros. Um admin muda as funções em Membros.
