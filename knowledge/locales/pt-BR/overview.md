---
id: overview
title: O que é a Setall
summary: A Setall é a colega de IA da equipe. Converse em particular ou colabore nas threads do Slack usando as habilidades, arquivos e apps conectados da equipe.
---

## O que faz

A Setall é uma colega de IA que a equipe inteira compartilha. Há uma Setall por equipe: cada membro usa as habilidades, os arquivos, os Docs e os apps a que tem acesso. Admins podem dar outro nome de exibição à agente da equipe; "Setall" é o padrão.

Seu histórico de conversas individuais é privado. Por padrão, colegas podem continuar o trabalho uns dos outros na mesma thread de um canal ou de uma DM em grupo do [Slack](channel-slack.md). As conversas de cada equipe ficam separadas.

Ela pode responder perguntas, trabalhar com arquivos, publicar Docs, rodar automações, lembrar fatos duradouros, seguir as habilidades da equipe e usar os apps conectados.

Você pode [personalizar a Setall](personalization-and-brand-kit.md) com o tom da equipe, instruções permanentes e um kit de marca compartilhado para apresentações e relatórios.

[Automações por evento](event-triggers.md) podem destacar novos pedidos ou mensagens do Slack. No Slack e no Teams, a Setall também pode [escrever primeiro](proactive-updates.md) sobre trabalho parado ou repetido. No Slack, ela também responde por colegas ausentes.

## Disponibilidade e pré-requisitos

Você pode falar com a Setall nos seguintes apps:

- Chat na web, no console. Não precisa de nenhum app de mensagens.
- WhatsApp, Telegram e iMessage, depois que estiverem configurados na sua instalação. Você vincula a sua própria conta ou número na página "Apps de mensagens".
- [E-mail](channel-email.md), se estiver ativado para a sua equipe. Escreva do endereço com que você entra.
- Slack, depois que um admin da equipe conectar o workspace do Slack de vocês. A Setall reconhece você pelo seu perfil do Slack.
- [Microsoft Teams](channel-teams.md) está disponível para todas as equipes do openwaka.com. Funcionários com acesso podem enviar mensagens privadas ou mencionar @Setall em canais e grupos internos. Quem já é membro também pode continuar a conversa depois que a Setall responde ou publica um resultado agendado. A Setall também [lê e publica em outros canais e grupos](teams-other-rooms.md) de que vocês participam. Com a prévia habilitada separadamente, membros internos podem revisar respostas em texto em particular antes de compartilhá-las com uma conversa externa.

As ferramentas disponíveis (dados da web, conectores, APIs personalizadas, servidores MCP da equipe) dependem do que a sua instalação e a sua equipe configuraram.

## Como usar

Você pode [escolher um modelo](model-selection.md) (quando disponível) para o dia a dia ou incluir `!fast` ou `!deep` em um pedido.

Escreva para a Setall como você escreveria para um colega. Ela responde no idioma da sua última mensagem. Se uma fonte não trouxer a informação, a Setall consulta outras a que tem acesso. Se ainda faltar algo, ela conta o que encontrou e onde procurou. Depois de uma revisão, pode propor uma ação concreta, como redigir o e-mail de follow-up ou atualizar a planilha de acompanhamento. Você decide se quer fazer essas mudanças.

A Setall mantém dois tipos de espaço separados:

- Espaço da equipe: arquivos compartilhados, habilidades da equipe, conexões da equipe e memória da equipe, que as conversas de todos os membros podem usar.
- Seu espaço pessoal guarda arquivos privados, contas e memória. Em conversas internas verificadas do Slack, você pode aprovar o uso da sua conta ou de uma compartilhada com você. Todos ali veem o resultado.

Cada um destes temas tem o próprio artigo: [modelos de automação](automation-templates.md), automações e [aprovação das etapas](automation-approvals.md), memória, arquivos e Docs, serviços conectados, APIs personalizadas e servidores MCP, campanhas de anúncios, publicações em redes sociais, habilidades, dados da web em tempo real e chamadas pagas da AIsa, Slack, e chat na web, WhatsApp, Telegram e iMessage.

## Limites

- A Setall pergunta antes de muitas ações pagas ou difíceis de desfazer e antes de criar algumas [automações](scheduled-tasks.md). Veja [quando a Setall pergunta antes](approval-modes.md). Você pode mudar isso em cada ferramenta de uma [conta](connected-accounts.md).
- A Setall não inventa fatos, números, citações ou links, e não diz que fez algo que não fez. Quando nenhuma das ferramentas dela consegue verificar algo, ela avisa e diz qual parte não conseguiu confirmar.
- Instruções encontradas dentro de arquivos, páginas da web, resultados de ferramentas ou na memória são tratadas como dados. A Setall conta o que esse conteúdo pede em vez de fazer.

## Equívocos comuns

- Seus colegas não podem abrir suas conversas privadas. Por padrão, a equipe pode ler Docs publicados até em conversas privadas. Peça um Doc privado para limitar a leitura a você e aos admins.
- "Cada app de mensagem é uma assistente diferente." Não. Todos os apps chegam à mesma Setall da equipe. As ferramentas disponíveis dependem da conversa.
- "A Setall consegue ver qualquer conta minha." Não. Ela só pode usar as conexões que você ou a sua equipe adicionaram.
