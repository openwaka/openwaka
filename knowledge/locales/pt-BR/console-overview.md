---
id: console-overview
title: O console da Waka
summary: Um tour pelo console web da Waka: cada página da barra lateral e de "Configurações", em que idioma a Waka responde e quais configurações só os admins da equipe podem mudar.
source: a5b98bc32b1b
---

## O que faz

Converse com a Waka no navegador. A engrenagem ao lado do seu nome abre as configurações. Use Voltar à Waka para retornar.

Páginas principais:

- "Chat": sua conversa privada com a Waka na web, na equipe atual.
- "Apps de mensagens": vincule sua própria conta do WhatsApp, do Telegram ou do iMessage e veja a conexão da equipe com o Slack.
- Tarefas agendadas: veja tarefas pessoais e da equipe na lista ou no calendário. Crie uma tarefa do zero ou com [modelos](automation-templates.md), edite, duplique, pause, retome ou cancele.
- "Integrações": conecte serviços externos, escolha quem pode usar cada conta e veja os servidores MCP personalizados da equipe.
- "Documentos": os Docs online que sua equipe publicou com a Waka. Busque, filtre, abra, baixe ou compartilhe.
- Habilidades: consulte e baixe as nativas e as da equipe. Admins veem também o uso recente.

Páginas de "Configurações":

- Equipe: nome, avatar, nome da Waka, idioma das respostas, fuso horário, [estilo, instruções e kit de marca](personalization-and-brand-kit.md).
- "Membros": todos da equipe, com a função, a data de entrada e se vincularam o WhatsApp, o Telegram ou o iMessage.
- "Cobrança": os créditos e o plano da equipe. Só aparece quando a cobrança está ativada na sua instalação.
- Perfil: nome, e-mail, idioma, fuso horário e equipes. Você pode sair da equipe, excluir a conta ou encerrar a sessão.

Para começar, adicione a Waka ao Slack, ao [Microsoft Teams](channel-teams.md) ou a outro app de mensagens. Conecte uma ferramenta e convide colegas. Se os dois primeiros passos forem obrigatórios, até concluí-los os admins veem cadeados no Chat, nas Tarefas, nos Documentos e nas Habilidades e não veem apps pessoais. O cartão de configuração mostra o progresso e os créditos. Se for opcional, clique em × para ocultá-lo. Veja [Primeiros passos](getting-started.md).

Em Tarefas agendadas, selecione [Respostas a eventos](event-triggers.md) para criar respostas a webhooks e gerenciá-las na lista, junto com seus canais monitorados do Slack.

## Disponibilidade e pré-requisitos

Quem tem acesso ao console vê todas as páginas. Só admins gerenciam conexões da equipe. Quem usa apenas o Teams não tem acesso. Quem usa o Slack pode entrar pelo Slack, convite ou link. Configure os apps de mensagens, o catálogo de integrações e a cobrança para usá-los.

No menu superior, troque de equipe ou crie outra se permitido. No inferior, veja créditos quando disponíveis, perfil, idioma e a opção de sair.

## Como usar

O que os membros podem fazer e o que é reservado aos admins:

- "Apps de mensagens": cada pessoa vincula e desvincula só as próprias contas. Só admins conectam ou desconectam o workspace do Slack da equipe.
- Um admin da Waka com acesso de administrador global da Microsoft pode vincular uma organização e baixar o [pacote do Teams](channel-teams.md). Configure o bot. Os proprietários aprovam o acesso às mensagens na instalação ou atualização. Arquivos privados exigem o app pessoal atualizado. Admins controlam arquivos compartilhados e a entrada automática, ativa por padrão. Desativá-la mantém os membros.
- Tarefas: todos gerenciam as próprias e podem pausar as da equipe. Outras mudanças exigem o criador ou um admin.
- Integrações: todos podem gerenciar e compartilhar as próprias contas. Só admins gerenciam todas as contas da equipe e servidores MCP personalizados.
- "Documentos": quem criou o Doc ou um admin pode renomear, excluir ou mudar quem pode vê-lo.
- Habilidades: só admins gerenciam as da equipe e ativam ou desativam as nativas.
- Em Equipe, todos podem escolher o [modelo pessoal](model-selection.md). Só admins alteram configurações compartilhadas, transferem a função de admin ou excluem a equipe.
- Membros: todos veem a lista. Só admins gerenciam convites, links, funções e remoções.
- Cobrança: todos veem saldo, plano e uso pessoal e podem pedir créditos. Só admins veem uso da equipe e faturas, mudam o plano, compram créditos e ativam recargas automáticas.
- Perfil → Contexto pessoal: edite as notas que a Waka usa para responder aos seus pedidos nesta equipe. Em canais internos, ela adapta o estilo sem revelar detalhes privados. Colegas e administradores não podem ver as notas. Com a cobrança ativa, Uso mostra seu consumo. Veja também [como mudar configurações no chat](change-settings-in-chat.md).

## Limites

- O chat na web aceita texto e arquivos anexados de até 25 MB cada. Só o WhatsApp transcreve áudios.
- Tudo o que você vê é da equipe atual.
- O responsável pela instalação configura WhatsApp, Telegram, iMessage e Slack. Se um app não estiver disponível, fale com o admin.
- Excluir a equipe ou a conta exige verificação adicional e é imediato e permanente. Veja regras de verificação, último admin e cobrança em [Dados e privacidade](data-and-privacy.md).

## Equívocos comuns

- Admins veem as mesmas páginas com opções extras.
- Documentos lista os Docs publicados. Peça os demais arquivos no chat.
- A Waka responde no idioma da última mensagem. Para tarefas agendadas, mensagens fixas do Slack e pedidos sem idioma claro, usa o idioma de resposta da equipe ou, se não houver, o seu.
