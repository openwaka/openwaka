---
id: data-and-privacy
title: Dados e privacidade
summary: O que colegas e admins podem ver na Setall, como equipes e espaços pessoais ficam separados, telemetria padrão em auto-hospedagem e como excluir sua conta ou equipe.
---

## O que faz

Em canais e DMs de grupo do [Slack](channel-slack.md), colegas compartilham histórico da conversa e resultados por padrão. Cartões são visíveis, mas só quem pediu aprova. Posts em outro lugar incluem seu nome se conhecido. Silenciar mantém histórico. Se você pedir, em uma conversa de canal, que a Setall pergunte algo a um colega por DM, ela guarda a pergunta, os dois nomes e o local da conversa por até 30 dias ou até a resposta. A resposta só é enviada quando o colega decide.

Mesmo sem menção, a Setall pode guardar até 20 mensagens principais por canal do Slack de que participa. Em canais internos públicos, pode guardar mais 20 respostas por canal, no máximo 3 por tópico, inclusive em tópicos antigos. Essas cópias ficam criptografadas e são apagadas após 24 horas.

Privados até para admins:

- Seu departamento opcional em cada equipe, consultável em Perfil ou na conversa individual. Não definido limpa o campo. Sair, ser removido ou excluir a conta ou a equipe também apaga essa informação. A análise conta salvamentos e remoções, nunca o departamento escolhido.
- Conversas individuais, gatilhos pessoais do Slack, automações, arquivos e memória pessoais. Só conversas individuais usam memória pessoal. Se você sair da equipe, admins podem ler e [assumir](slack-goals.md) suas metas em aberto na web.
- Contas que você não [compartilhou](connected-accounts.md) e sua página [Atividade](activity.md).
- Pedidos que [esperam créditos](top-ups.md), guardados por até 24 horas. As outras pessoas veem só a quantidade.

Compartilhados na equipe:

- Sua imagem de perfil escolhida, em todas as suas equipes no app web após entrar. A Setall guarda só uma cópia quadrada pequena, sem metadados como localização. Imagens de provedores de login não são importadas. Docs públicos e convites mantêm sua inicial. Remova a imagem em Perfil ou exclua sua conta para apagar a cópia. A imagem dos apps de mensagens não muda.
- Webhooks, automações da equipe, arquivos, habilidades, contas conectadas, de anúncios e de redes sociais, memória, [instruções e kit de marca](personalization-and-brand-kit.md) da equipe. Use um chat privado para preferências individuais.
- Docs ficam visíveis para a equipe por padrão. A Setall registra por 30 dias quando um Doc foi aberto pela última vez, nunca por quem, e por 14 dias quem pediu acesso e a resposta. Só o autor, admins e colegas escolhidos leem Docs restritos. Links públicos, inclusive após aprovação no Slack, permitem a leitura por qualquer pessoa.
- [Sites](sites.md) mostram campos aprovados de uma conta. Em [sites com login](sites-with-sign-in.md), colegas com acesso veem todos os dados e clientes só os seus.
- Membros mostra nomes, e-mails, funções, datas de entrada e vínculos de WhatsApp, Telegram e iMessage sem números ou nomes de usuário.
- O [diretório](team-members-and-roles.md) mostra nomes, e-mails e IDs do Slack em chats internos verificados e automações, até de membros plenos fora da Setall. No Teams, só nomes e e-mails disponíveis das pessoas de canais e grupos internos de que você e a Setall participam.

## Disponibilidade e pré-requisitos

Vale em todos os chats. Arquivos e memória dependem de armazenamento. Consulte a política de privacidade de setall.com ou do operador da instalação própria. Nesta, análise e exportação de telemetria vêm desligadas. O prazo de retenção das solicitações está em [Acesso antecipado](early-access.md).

A análise do produto mede uso da equipe, aprovações, entrega e cobrança separadamente dos rastros técnicos. Eventos levam categorias, contagens e tempos, nunca conversas, nomes de arquivo ou credenciais. Decisões contam mesmo com falha de entrega. Confirmações podem indicar o público sem citar notas privadas.

Com consentimento, a Setall pode associar cadastro, novas assinaturas e recargas manuais a cliques em anúncios do Google ou Meta por até 90 dias.

## Como usar

- Use arquivos e memória pessoais ou conta privada em Integrações. Compartilhe arquivos, memória, Docs ou contas. Quem usa sua conta vê o que você vê nela, por exemplo no [SharePoint](sharepoint.md). “Esqueça meu formato de relatório” remove essa memória onde se aplicar.
- Cancele ou exclua automações, exclua Docs seus, com os dados do site (admins podem excluir todos), desconecte contas em Integrações ou pelo chat após confirmar. Desconecte WhatsApp, Telegram ou iMessage em Apps de mensagens ou em uma conversa privada.
- Sair pelo Perfil ou ser removido por admin em Membros desfaz esses três vínculos na equipe.
- Para excluir a equipe, um admin escolhe Excluir equipe em Equipe, digita o nome e verifica. Isso desinstala o Slack e remove contas só do Slack exclusivas da equipe.
- Em Perfil, escolha Excluir conta, confira e verifique. Equipes mantidas e equipes das quais você já saiu apagam seus chats privados, arquivos, memória, automações, conexões, revisões pendentes do Slack e rascunhos de Docs intactos. Docs compartilhados, habilidades e conversas em grupo ficam com autoria anônima. Equipes sem outro membro com console são excluídas. Se não conseguir entrar, veja **Excluir conta** no rodapé de setall.com.
- A conta ou equipe é excluída imediatamente e de forma definitiva. Se arquivos ou memórias não puderem ser apagados na hora, a Setall tenta novamente em segundo plano. Verificação por código de 6 dígitos por e-mail (exceto contas só do WhatsApp), senha cadastrada sem e-mail ou login nos últimos 15 minutos (para contas digite também DELETE).

## Limites

- Após remoção, saída ou exclusão da conta, a equipe guarda seu e-mail em minúsculas para impedir reentrada automática pelo Slack até readmissão ou exclusão da equipe.
- Para créditos iniciais, a Setall verifica por 24 horas uma marca do IP que não contém o endereço original.
- Se recebeu créditos iniciais, fica uma marca irreversível do e-mail verificado, do domínio da empresa ou do login só para evitar nova concessão, sem guardar o endereço ou ID para esse fim. O mesmo vale, depois de desconectar, para o workspace do Slack, a organização do Microsoft Teams e as contas de chat que liberaram créditos.
- O histórico público do Slack pode aparecer em chats internos e relatórios. Se você e a Setall participam de um canal privado ou compartilhado, podem consultá-lo ali, em DM individual, no chat privado da web ou em metas da web que só você vê e cujos resultados só você recebe. O histórico não autoriza ações.
- A IA vê nomes de remetentes do Slack. E-mails de membros só em consultas ao diretório. Os de admins também em perguntas sobre ajuda, permissões ou contato.
- Canais do Slack não usam memória pessoal. No [Slack Connect](channel-slack.md) habilitado, os membros usam os arquivos e a memória da equipe. Participantes externos e suas automações podem enviar arquivos gerados na hora, mas não acessam os arquivos, a memória ou as habilidades criadas pela equipe. Chats internos também leem memória da equipe. Não guarde dados privados ali. Automações da equipe rodam sem arquivos ou contas pessoais.
- As [Rotinas do sistema](proactive-updates.md) leem só automações da equipe por horário, Docs da equipe e canais públicos do Slack ou canais padrão do Teams em que a Setall entrou. A cobertura de ausências também pode ler o canal privado em que responde. O Heartbeat também lê a web e envia os termos de busca a um serviço de pesquisa.
- Desconectar ou mover WhatsApp ou iMessage apaga o histórico. Desconectar Slack remove acesso agora e [dados](channel-slack.md) em até 14 dias úteis.
- [Teams](channel-teams.md) registra organização, instalador e data. A Setall confere membros do canal na equipe instalada. Leitura direta exige consentimento da organização. Arquivos de DM não são salvos automaticamente. Uploads vão à caixa de entrada, arquivos aceitos ao OneDrive. Downloads exigem login e rascunhos externos revisão privada. Desconectar o Teams ou excluir a equipe limpa vínculos, listas de acesso, trechos e acompanhamentos. Desinstale no Teams.
- Admin único com outros membros no console deve promover outro ou excluir a equipe antes de excluir a conta.
- Assinatura Stripe pendente ou ativa (mesmo cancelada para fim do período) ou fatura Pix de upgrade em aberto impede excluir a equipe, inclusive ao excluir conta individual. Cancele em Cobrança. Se Stripe indisponível, tente depois. Confirmar encerra pagamentos em andamento e anula faturas de recarga abertas antes de rever assinaturas.
- A Setall não apaga mensagens já enviadas a Slack, WhatsApp, Telegram ou iMessage nem telemetria externa.
- Nunca envie senhas no chat. Use Integrações ou links privados. Credenciais de [API](custom-integrations.md) ficam criptografadas fora da memória e são apagadas com a API. Os [logins em sites](use-websites.md) só são guardados se você escolher.

## Equívocos comuns

- "Admins veem tudo." Não. Só gerenciam configurações, recursos compartilhados e metas de quem saiu da equipe.
- "Ao sair, apago meus arquivos da equipe." Não. Arquivos compartilhados e Docs ficam na equipe.
- "Os dados passam de uma equipe para outra." Não. As equipes ficam separadas.
