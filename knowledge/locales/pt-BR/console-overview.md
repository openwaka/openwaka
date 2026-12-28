---
id: console-overview
title: O console da Waka
summary: Um tour pelo console web da Waka: cada página da barra lateral e de "Configurações", em que idioma a Waka responde e quais configurações só os admins da equipe podem mudar.
---

## O que faz

Converse no navegador. Barra lateral para trabalho; Ajustes para configurações. No celular, engrenagem ao lado do nome.

- Chat: conversa privada na web na equipe atual.
- [Atividade](activity.md): o que depende de você, como aprovações e automações por horário não concluídas.
- [Metas](slack-goals.md): resultados em que a Waka trabalha por vários dias.
- Apps de mensagens: conecte WhatsApp, Telegram ou iMessage e abra a conversa da equipe no Slack ou no Teams.
- [Automações](scheduled-tasks.md): lista pessoal e da equipe, filtros por disparador e calendário de horários. Crie de um [modelo](automation-templates.md) ou do zero; **Quando algo acontecer** usa [webhooks](event-triggers.md). Edite, duplique, pause, retome ou cancele horários; pause, retome ou exclua eventos. Para apps, Slack e [páginas](watch-pages.md), peça no chat. [Rotinas do sistema](proactive-updates.md) mostra verificações da Waka.
- Integrações: conecte serviços, escolha acesso por conta e veja APIs e servidores MCP personalizados. Admins conectam contas de anúncios e de redes sociais ali ou no chat; veja [Campanhas de anúncios](ad-campaigns.md) e [Publicações em redes sociais](social-media.md).
- Documentos: pesquise, filtre, abra, baixe ou compartilhe Docs, [sites](sites.md) e [sites com login](sites-with-sign-in.md) publicados da equipe.
- Habilidades: veja e baixe as incluídas e as da equipe. Admins veem também o uso recente. Em Minhas preferências, veja suas memórias pessoais e notas do perfil.

Configurações:

- Equipe: nome, imagem, fuso, nome e idioma de resposta da Waka, [estilo, instruções e kit de marca](personalization-and-brand-kit.md).
- Membros: funções, data de entrada e vínculos com WhatsApp, Telegram ou iMessage.
- Cobrança: saldo, plano e [solicitações interrompidas](top-ups.md), se ativa.
- Perfil: nome, e-mail, idioma (EN/ZH/PT-BR/DE), fuso, equipes, conectar Microsoft quando disponível, remover [logins em sites](use-websites.md), sair da equipe, excluir conta e sair.

Novas equipes começam na configuração; quem teve a inscrição aprovada começa no Chat. Quando a configuração é obrigatória, admins precisam conectar um app de mensagens e uma ferramenta para liberar as páginas de trabalho. **Configurar** na barra lateral mostra progresso e créditos; × oculta quando opcional. Veja [Primeiros passos](getting-started.md).

## Disponibilidade e pré-requisitos

Todos no console veem as páginas. Teams-only: **Continuar com Microsoft Teams**, se disponível. Slack-only: login Slack ou convite. Apps/cobrança precisam de configuração; APIs próprias/MCP, não de catálogo.

No topo troque ou crie equipes, sujeito ao [acesso antecipado](early-access.md). Sua foto abre créditos, se ativos, perfil, idioma e saída.

## Como usar

- Perfil → Departamento: só você lê/altera, inclusive no chat individual. Salva na hora; **Não definido** limpa. Não muda acesso.
- Perfil → Avatar: PNG/JPEG/WebP/GIF até 10 MB e 40 milhões de pixels. Recorte central quadrado; animações usam o primeiro quadro. Colegas de todas as equipes veem após entrar. **Remover** restaura a inicial. Veja [Privacidade](data-and-privacy.md).
- Apps de mensagens: conecte ou desconecte as próprias contas. Só admins conectam o Slack da equipe. As configurações de cada app e Desconectar ficam em **Gerenciar**.
- Admins da Waka com função de admin do Teams ou Global conectam [Teams](channel-teams.md), baixam o pacote e configuram o bot. Instalar/atualizar pede acesso a mensagens; arquivos privados exigem o app pessoal. Admins controlam arquivos, acesso, modelos e entrada automática (ativa por padrão; desligar mantém membros).
- Gerencie automações próprias e pause as da equipe que rodam por horário. Outras mudanças nas da equipe exigem criador ou admin.
- Integrações: adicione e gerencie contas próprias, compartilhe com colegas ou equipe. Só admins gerenciam APIs personalizadas, servidores MCP e todas as contas da equipe.
- Documentos: criador e admins renomeiam, excluem ou alteram acesso.
- Só admins criam, importam, editam, ativam, desativam ou excluem habilidades da equipe, publicam [as enviadas por membros](skill-submissions.md) e ativam ou desativam as incluídas.
- Equipe: escolha seu [modelo pessoal](model-selection.md) (quando disponível). Só admins alteram configurações comuns, transferem administração ou excluem a equipe.
- Membros é visível a todos; só admins gerenciam pessoas, funções, convites e [cobertura](proactive-updates.md)/[sites](use-websites.md) em Configurações.
- Cobrança: todos veem saldo e plano e podem pedir créditos ao admin. Só admins alteram plano, compram créditos, configuram recarga automática e veem faturas. Uso mostra consumo pessoal e, para admins, o da equipe.
- Perfil → Contexto pessoal: edite notas privadas da equipe. Canais internos usam só o estilo; colegas e admins não veem as notas. Uso aparece com cobrança ativa. Veja [configurações no chat](change-settings-in-chat.md).

## Limites

- Quando disponível, **Ajuda e sugestões** no fim do menu abre a comunidade oficial no Slack para todos os membros. Se o convite venceu, peça ao operador que o renove.
- O chat na web aceita texto e arquivos anexados de até 100 MB cada. Só o WhatsApp transcreve áudios.
- Tudo o que você vê é da equipe atual.
- O operador configura os apps de mensagens. Sem isso, aparece "Ainda não disponível — fale com seu administrador".
- Excluir equipe ou conta é imediato, permanente e exige segunda verificação. Veja [Privacidade](data-and-privacy.md) para bloqueios de administração e cobrança.

## Equívocos comuns

- Admins veem as mesmas páginas, com controles de administração.
- Documentos lista publicações; [Arquivos](files-and-code.md), anexos e resultados em **Arquivos da equipe** ou **Só você**. Rascunhos e arquivos internos ficam fora; peça outros locais à Waka.
- O idioma do console não muda respostas. Chat segue a última mensagem; continuações usam o idioma da conversa. Automações separadas/da equipe usam o idioma da equipe, senão o da tarefa. Scripts ficam como estão. Mensagens sem idioma mantêm o da conversa; em chats novos e textos fixos do Slack vale o da equipe, senão o seu.
