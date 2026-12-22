---
id: console-overview
title: O console da Waka
summary: Um tour pelo console web da Waka: cada página da barra lateral e de "Configurações", em que idioma a Waka responde e quais configurações só os admins da equipe podem mudar.
source: cd1b0686662d
---

## O que faz

O console web é onde você conversa com a Waka no navegador e configura tudo ao redor dela. A barra lateral tem as páginas do dia a dia. A engrenagem ao lado do seu nome, na parte de baixo, abre "Configurações", com as páginas da equipe, dos membros, da cobrança e do seu perfil; "Voltar à Waka" volta para as páginas principais.

Páginas principais:

- "Chat": sua conversa privada com a Waka na web, na equipe atual.
- "Apps de mensagens": vincule sua própria conta do WhatsApp, do Telegram ou do iMessage e veja a conexão da equipe com o Slack.
- "Tarefas agendadas": suas tarefas e as da equipe, em lista ou calendário. Em Nova tarefa, escolha um [modelo de automação](automation-templates.md) ou personalize a tarefa. Você pode editar, duplicar, pausar, retomar ou cancelar tarefas.
- "Integrações": conecte serviços externos, escolha quem pode usar cada conta e veja os servidores MCP personalizados da equipe.
- "Documentos": os Docs online que sua equipe publicou com a Waka. Busque, filtre, abra, baixe ou compartilhe.
- "Habilidades": navegue pelas habilidades nativas e da equipe e baixe-as.

Páginas de "Configurações":

- "Equipe": o nome e o avatar da equipe, o nome que a Waka usa nos chats, o idioma de resposta dela e o fuso horário da equipe. Defina o [estilo de comunicação e as instruções do espaço de trabalho ou crie um kit de marca](personalization-and-brand-kit.md).
- "Membros": todos da equipe, com a função, a data de entrada e se vincularam o WhatsApp, o Telegram ou o iMessage.
- "Cobrança": os créditos e o plano da equipe. Só aparece quando a cobrança está ativada na sua instalação.
- "Perfil": seu nome, e-mail, idioma (inglês, chinês simplificado, português do Brasil ou alemão) e fuso horário, as equipes de que você faz parte, "Sair da equipe", "Excluir conta" e "Sair".

Uma equipe nova começa na página de configuração, com três passos e o que cada um traz: adicionar a Waka ao Slack ou, no [piloto](channel-teams.md), ao Microsoft Teams (sem nenhum dos dois, vincular um app de mensagens), conectar uma ferramenta e convidar seus colegas. Algumas instalações exigem os dois primeiros passos: até que ambos estejam prontos, os admins de uma equipe nova veem um cadeado em Chat, Tarefas agendadas, Documentos e Habilidades, que levam de volta à configuração, e nenhum app pessoal em "Apps de mensagens". Enquanto faltar um passo, um cartão "Configure a Waka" no fim da barra lateral mostra quantos já foram feitos e os créditos que faltam desbloquear, e abre a configuração de novo; onde os passos não são exigidos, o × esconde o cartão para essa equipe no seu navegador. Veja [Primeiros passos](getting-started.md).

Em Tarefas agendadas, selecione [Respostas a eventos](event-triggers.md) para criar respostas a webhooks e gerenciá-las na lista, junto com seus canais monitorados do Slack.

## Disponibilidade e pré-requisitos

Quem tem acesso ao console pode abrir todas as páginas. As permissões de edição dependem da função. Membros só do Teams não têm acesso ao console. Membros só do Slack não têm acesso ao console até escolherem "Continuar com Slack" na página de login ou entrarem na equipe por convite ou link de convite. Algumas páginas dependem do que a sua instalação configurou: "Apps de mensagens" mostra o WhatsApp, o Telegram, o iMessage ou o Slack como não configurados até que a instalação os configure, "Integrações" precisa do catálogo de conexões para serviços externos, e "Cobrança" só existe quando a cobrança está ativada.

O menu da equipe, no topo da barra lateral, mostra a equipe atual. Use-o para trocar de equipe, criar uma nova onde a sua instalação permite várias equipes ou gerenciar sua conta e suas equipes. O menu da sua conta, na parte de baixo, mostra os créditos da equipe (quando a cobrança está ativada), "Perfil", o idioma do console e "Sair".

## Como usar

O que os membros podem fazer e o que é reservado aos admins:

- "Apps de mensagens": cada pessoa vincula e desvincula só as próprias contas. Só admins conectam ou desconectam o workspace do Slack da equipe.
- Se a opção **Conectar Microsoft Teams** aparecer em Apps de mensagens, um administrador da Waka pode entrar como Administrador Global da Microsoft. Cada organização Microsoft pode ser vinculada a apenas uma equipe da Waka e vice-versa. Baixe o pacote para o administrador do Teams. Para conversar, a equipe também precisa de [acesso ao piloto do Teams](channel-teams.md), do app instalado e do bot configurado. Na instalação ou atualização, o proprietário da equipe ou do chat em grupo autoriza o acesso às novas mensagens naquele espaço. Para usar arquivos no chat privado, também é preciso instalar ou atualizar o app pessoal. Aqui, administradores gerenciam a leitura de arquivos compartilhados e a entrada automática, ativada por padrão em cada instalação. Desativá-la mantém os membros atuais, inclusive quem usa apenas o Teams.
- "Tarefas agendadas": cada pessoa gerencia as próprias tarefas pessoais e pode pausar uma tarefa da equipe. Outras mudanças numa tarefa da equipe exigem quem a criou ou um admin.
- "Integrações": qualquer pessoa pode adicionar contas, compartilhá-las com pessoas específicas ou com toda a equipe e gerenciar as próprias contas. Só admins gerenciam servidores MCP personalizados e todas as contas da equipe.
- "Documentos": quem criou o Doc ou um admin pode renomear, excluir ou mudar quem pode vê-lo.
- "Habilidades": só admins adicionam, importam, editam, ativam ou desativam e excluem habilidades da equipe, e ativam ou desativam habilidades nativas.
- Em Equipe, todos podem escolher o [modelo pessoal](model-selection.md). Só admins alteram configurações compartilhadas, transferem a função de admin ou excluem a equipe.
- "Membros": todos veem a lista. Só admins convidam pessoas, gerenciam convites e o link de entrada, mudam funções e removem pessoas.
- "Cobrança": todos veem o saldo e o plano atual, e membros podem pedir mais créditos a um admin. Só admins mudam o plano, compram créditos, configuram recargas automáticas e veem as faturas. A aba Uso mostra seu consumo e, para admins, o da equipe inteira.
- "Perfil": é sempre o seu; cada pessoa edita só o próprio perfil. Com a cobrança ativada, a aba Uso mostra seu próprio uso. Muitas configurações também [mudam pelo chat](change-settings-in-chat.md).

## Limites

- Acesse o Programa de Criadores no rodapé do site. Selecione a plataforma e confira qual perfil marcar. Inclua #openwaka e informe logo no início que pode ganhar créditos. O formulário do Lark coleta o e-mail da sua conta Waka e os dados do post. Oculte dados privados nas capturas e gravações.
- O chat na web aceita texto e arquivos anexados de até 25 MB cada. Só o WhatsApp transcreve áudios.
- Tudo o que você vê é da equipe atual.
- O console não configura o WhatsApp, o Telegram, o iMessage nem o próprio app do Slack; isso é feito por quem administra a sua instalação. Quando um app não está configurado, os membros veem "Ainda não disponível — fale com seu administrador".
- Excluir uma equipe na página "Equipe" ou excluir sua conta em "Perfil" é imediato e permanente e exige verificação secundária; veja [Dados e privacidade](data-and-privacy.md) para os métodos de verificação, regras de admin único e bloqueios de cobrança.

## Equívocos comuns

- "Admins veem um console diferente." Admins veem as mesmas páginas, com controles extras, como "Convidar pessoas", as configurações da equipe e as mudanças de plano.
- "A página Documentos guarda todos os meus arquivos." Ela lista os Docs publicados. Os arquivos que a Waka guarda para você ou para a equipe são acessados pela Waka no chat.
- "Mudar o idioma do console muda as respostas da Waka." Muda o idioma do console. No chat, a Waka responde no idioma da sua última mensagem. O idioma de resposta da equipe (ou o seu próprio idioma, se a equipe não tiver um) é usado nos resultados de tarefas agendadas, nas mensagens fixas da Waka no Slack e em mensagens sem idioma claro, como só um link, um arquivo ou um emoji.
