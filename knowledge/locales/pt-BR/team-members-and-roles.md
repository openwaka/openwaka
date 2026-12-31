---
id: team-members-and-roles
title: Membros da equipe e funções
summary: Como consultar o e-mail ou ID do Slack de colegas, entrar numa equipe, convidar ou remover pessoas, gerenciar funções e trocar de equipe.
---

## O que faz

A equipe compartilha habilidades, arquivos, conexões e memória.

- Admins gerenciam pessoas, funções, configurações, Slack, habilidades da equipe, contas da equipe, APIs REST da equipe e servidores MCP da equipe. Com cobrança, mudam planos e compram créditos. Admins que são Administradores do Teams ou Administradores Globais da Microsoft conectam organizações habilitadas. Qualquer admin da Setall pode desconectá-las ou gerenciar a [entrada automática](channel-teams.md) em Apps de mensagens.
- Membros conversam na web e nos apps, veem membros e configurações, adicionam e [compartilham](connected-accounts.md) contas próprias, adicionam seus próprios [servidores MCP](custom-mcp-servers.md) e [APIs REST](custom-integrations.md) pessoais quando permitido, e gerenciam suas automações. Todos veem permissões das ferramentas da equipe. Admins e quem conectou por último definem essas permissões. Só você altera as das suas contas, servidores MCP e APIs REST pessoais.
- Só admins decidem se a Setall [cobre colegas ausentes](proactive-updates.md), [usa sites](use-websites.md) ou permite servidores MCP e APIs REST pessoais de membros, na aba "Configurações" de "Membros".
- Todos veem [saldo e uso próprio](credits-and-billing.md), leem [estilo e instruções](personalization-and-brand-kit.md) e ajudam no kit de marca. Só admins veem o detalhamento da equipe e alteram estilo e instruções.

Quem cria vira admin. Deve ficar ao menos um. Para conectar o Slack ou o Teams, pagar ou configurar o app OAuth de um serviço, a página mostra os nomes dos admins, e **Copiar link** copia o endereço para você enviar. Em chats internos verificados, peça sua função, nomes e e-mails de admins ou e-mails e IDs do Slack de colegas. Automações também buscam colegas. Use nome, e-mail ou identificador do Slack, inclusive de membros plenos fora da Setall. Listas podem ser incompletas e não comprovam participação no canal. Sem busca em Slack Connect ou salas com convidados ou sem verificação.

No [Teams](channel-teams.md) só há busca interna verificada de participantes por nome ou e-mail, com nome e e-mail disponível. Não vale em chat privado, externo ou automação.

## Disponibilidade e pré-requisitos

Em "Configurações" (Ajustes, no fim da barra lateral), use "Membros" para pessoas e funções, "Equipe" para ajustes e transferência de administração e "Perfil" para suas equipes.

Com o e-mail configurado, a Setall envia cada convite. Caso contrário, o admin copia o link e o envia em particular.

## Como usar

- Admins usam Membros → Convidar pessoas. Em E-mail, cole até 20 endereços separados por vírgula, espaço ou linha e escolha a função. Também pode convidar ou gerenciar convites [no chat](change-settings-in-chat.md). Um convite pendente por endereço.
- Crie link para qualquer conta Setall entrar como membro. Redefinir ou desativar (também pelo chat) invalida o antigo na hora sem remover membros. Saída ou remoção desativa o link.
- Convites mostra função, remetente e validade. No menu da linha, copie, revogue ou reenvie se houver e-mail. Saída ou remoção de qualquer parte ou perda de administração do remetente invalida pendências.
- Abra o link, entre ou crie conta ali para entrar na equipe ao voltar. Convite por e-mail exige o endereço convidado. Troque de conta ou recuse. Se o convite expirou, peça outro a um admin.
- Admins mudam função na linha da pessoa (tornar alguém admin pede confirmação) e confirmam ali o [departamento](department-accounts.md), ou confirmam remoção pelo menu. Cessam acesso e vínculos de WhatsApp, Telegram e iMessage. Admins podem ler e [assumir](slack-goals.md) as metas da pessoa em aberto na web. Pode convidar de novo.
- Em Equipe transfira a administração para virar membro. Em Perfil saia da equipe. Vale o mesmo que na remoção, e voltar exige novo convite.
- Troque de equipe no Perfil ou menu lateral. Onde permitido (inclusive setall.com), Criar equipe torna você admin até o limite (três por padrão, outras participações não contam). Chats, arquivos, memória e configurações são separados.

## Limites

- Uma equipe pode ter até 100 membros. Membros só do Slack ou do Teams não contam para esse limite. Quem usa apenas o Teams aparece com o rótulo Teams e não pode se tornar administrador.
- Uma instalação que a sua organização roda tem uma só equipe, a menos que quem opera a instalação ative várias equipes. Nela, "Criar equipe" não aparece, e as pessoas entram na equipe por convite, link de convite ou login com o Slack ou o Teams. Uma instalação pode exigir [acesso antecipado](early-access.md) para criar equipes. Convites e a entrada automática não são afetados.
- Um link de convite sempre adiciona as pessoas como membros. Só um convite por e-mail pode tornar alguém admin diretamente.
- O último admin não pode sair, ser removido nem virar membro. Passe o papel de admin antes. Excluir sua conta da Setall em "Perfil" segue a mesma regra de admin único quando há outros membros no console; veja [Dados e privacidade](data-and-privacy.md).
- Você não pode mudar a própria função nem se remover na página "Membros"; use "Transferir administração" ou "Sair da equipe".
- Quando o e-mail está configurado, uma equipe pode enviar até 50 e-mails de convite a cada 24 horas, contando os reenvios. O link de convite continua funcionando além disso.
- Membros plenos do Slack sem conta correspondente entram na equipe na primeira DM, resposta a um formulário, @menção ou [publicação elegível no canal](channel-slack.md). Têm a marca Slack em "Membros", sem acesso ao console nem à função de admin. Se escolherem "Continuar com Slack" para fazer login na Setall, entram na equipe com a própria conta, como membros.
- Após a remoção ou saída da equipe, uma DM, uma @menção ou o login com o Slack não restaura o acesso. Peça um novo convite ao admin e aceite com uma conta que corresponda ao seu e-mail do Slack.

## Equívocos comuns

- "Admins podem ler meus arquivos privados ou usar minhas contas privadas." Não. Os direitos de admin valem para as configurações da equipe e os recursos compartilhados, não para os seus arquivos privados, contas que você não compartilhou com eles, servidores MCP pessoais, APIs REST pessoais ou memória pessoal.
- “Só admins podem usar a página Equipe.” Todos podem ver as configurações e escolher seu [modelo pessoal](model-selection.md) (quando disponível).
- "Sair de uma equipe apaga a equipe." Não. A equipe e os arquivos compartilhados continuam para todo mundo; só um admin pode excluir uma equipe, na página "Equipe".
- "Desconectar o Slack remove na hora os membros só do Slack." Não. Eles são removidos em até 14 dias úteis, a menos que o Slack seja reconectado.
