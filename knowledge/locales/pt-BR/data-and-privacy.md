---
id: data-and-privacy
title: Dados e privacidade
summary: O que colegas e admins podem ver na Waka, como equipes e espaços pessoais ficam separados, telemetria padrão em auto-hospedagem e como excluir sua conta ou equipe.
---

## O que faz

No [Slack](channel-slack.md), canais e DMs de grupo compartilham histórico, resultados e cartões; só quem pede aprova. Posts em outros locais podem incluir seu nome. Silenciar mantém histórico. Perguntas encaminhadas por DM guardam pergunta, nomes e conversa por até 30 dias ou até a resposta; o destinatário decide enviá-la.

Privados, inclusive para admins:

- Departamento por equipe, visível só no Perfil/chat individual. **Não definido**, saída, remoção ou exclusão limpa o campo. Análise conta alterações, nunca o conteúdo.
- Chats, gatilhos do Slack, automações, arquivos e memória pessoais. Só chats individuais usam memória pessoal. Admins podem [assumir metas](slack-goals.md) abertas de quem saiu.
- Contas não [compartilhadas](connected-accounts.md), [Atividade](activity.md) e pedidos [aguardando créditos](top-ups.md) por até 24 horas. Outros veem só a quantidade desses pedidos.

Compartilhados:

- Avatar em todas as suas equipes após login. Guarda-se pequeno recorte sem metadados, não imagens do provedor de login. Docs públicos/convites mantêm a inicial. Remover no Perfil ou excluir conta apaga a cópia, sem alterar apps de mensagens.
- Webhooks, automações, arquivos, habilidades, contas de apps/anúncios/redes sociais, memória, [instruções e marca](personalization-and-brand-kit.md) da equipe. Preferências privadas ficam no chat individual.
- Docs são da equipe por padrão; restritos só para autor, admins e escolhidos. Links públicos permitem qualquer leitor, inclusive após aprovação no Slack. Última abertura sem leitor fica 30 dias; pedidos de acesso com pessoa/decisão, 14 dias.
- [Sites](sites.md) mostram campos autorizados. Em [sites com login](sites-with-sign-in.md), colegas autorizados veem tudo, clientes só seus dados.
- Membros mostra nome, e-mail, função, entrada e vínculos de chat, sem números/usuários. O [diretório](team-members-and-roles.md) interno também lista membros plenos do Slack fora da Waka. No Teams, só nomes/e-mails disponíveis em canais/grupos internos compartilhados com você e Waka.

## Disponibilidade e pré-requisitos

Vale em todos os chats; arquivos e memória exigem armazenamento. Consulte o operador e a [retenção de solicitações](early-access.md). Telemetria vem desligada em instalações próprias.

Análise registra categorias, contagens e tempos de uso, aprovações, entrega e cobrança, separada de rastros técnicos. Não inclui conversas, arquivos ou credenciais. Decisões contam apesar de falha de entrega. Confirmações podem indicar público sem notas privadas. Com consentimento, cadastro, assinaturas e recargas podem ser associados a cliques Google/Meta por até 90 dias.

## Como usar

- Compartilhe arquivos, memória, Docs ou contas conscientemente: quem usa sua conta vê seu acesso, inclusive em [SharePoint](sharepoint.md). Peça para esquecer uma memória onde se aplicar.
- Cancele/exclua automações e Docs próprios com dados de sites (admins, todos). Desconecte contas em Integrações ou confirme no chat; apps pessoais em Apps de mensagens/chat individual. Sair ou ser removido também desfaz WhatsApp/Telegram/iMessage da equipe.
- Admins excluem equipe em Equipe, digitando o nome e verificando. Slack é desinstalado; contas exclusivas só do Slack são removidas.
- **Perfil → Excluir conta** remove dados privados, automações, conexões, revisões Slack e rascunhos intactos. Docs, habilidades e grupos compartilhados ficam anônimos. Equipes sem outro membro com console são excluídas.
- Exclusão é imediata e definitiva. Verifique por código de 6 dígitos (exceto contas só WhatsApp); sem e-mail, senha cadastrada ou login nos últimos 15 minutos. Para conta, digite também DELETE.

## Limites

- Saída/remoção/exclusão mantém e-mail em minúsculas para bloquear reentrada Slack até readmissão ou exclusão da equipe.
- Créditos iniciais usam marca irreversível de IP por 24 horas. Contra repetição ficam marcas de e-mail confirmado, domínio ou login, sem IDs legíveis; também de workspaces Slack, organizações Teams e chats que liberaram créditos, mesmo desconectados.
- Histórico público Slack pode aparecer internamente/em relatórios; privado ou compartilhado só ali/na sua DM. Histórico não aprova ações. IA vê nomes; e-mails de membros via diretório, de admins também para ajuda/permissões/contato.
- Canais não usam memória pessoal. Slack Connect autorizado pode ler/alterar memória da equipe; não guarde segredos nela. Automações da equipe não usam arquivos/contas pessoais. [Rotinas](proactive-updates.md) leem horários/Docs da equipe e canais públicos; cobertura de ausência também lê o canal privado onde responde.
- Desconectar/mover WhatsApp ou iMessage apaga histórico. Slack perde acesso imediatamente e dados em até 14 dias úteis.
- [Teams](channel-teams.md) registra organização, instalador e data, verifica membros e exige consentimento organizacional para arquivos. DMs não são salvas automaticamente; uploads vão à caixa de entrada, aceitos ao OneDrive. Downloads exigem login, rascunhos externos revisão privada. Desconectar/excluir limpa vínculos, listas, trechos e acompanhamentos; desinstale no Teams.
- Admin único com outros membros deve transferir a função ou excluir a equipe antes da conta. Assinaturas Stripe abertas/ativas e upgrades Pix pendentes bloqueiam exclusão da equipe, mesmo via conta. Cancele em Cobrança; indisponibilidade exige nova tentativa. Confirmar encerra pagamentos e recargas pendentes antes de rever assinaturas.
- Mensagens já entregues e telemetria externa não são apagadas. Senhas só em Integrações/links privados. Credenciais de [API](custom-integrations.md) ficam protegidas fora da memória até excluir a API. [Logins em sites](use-websites.md) só ficam se escolhidos.

## Equívocos comuns

Admins não veem tudo. Sair não apaga arquivos/Docs compartilhados. Equipes não compartilham dados entre si.
