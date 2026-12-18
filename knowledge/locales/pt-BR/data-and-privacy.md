---
id: data-and-privacy
title: Dados e privacidade
summary: O que colegas e admins podem ver na Waka, como equipes e espaços pessoais ficam separados, telemetria padrão em auto-hospedagem e como excluir sua conta ou equipe.
source: a739456f75ef
---

## O que faz

A Waka mantém um espaço pessoal para cada membro e um espaço compartilhado para a equipe, e mantém cada equipe separada de todas as outras.

Privado para você (colegas e admins não conseguem abrir):

- Conversas privadas e aprovações pendentes. No Slack e no Teams, os demais participantes veem respostas publicadas. Confira se canais compartilhados exigem revisão privada.
- Seus arquivos privados.
- Suas contas conectadas privadas.
- Sua memória pessoal, que a Waka usa só nos seus chats individuais.
- Suas tarefas agendadas pessoais.

Compartilhado com a equipe toda:

- Arquivos da equipe, habilidades da equipe e contas conectadas da equipe.
- A memória da equipe, que a Waka pode ler em todos os chats internos da equipe.
- As tarefas agendadas da equipe.
- Novos Docs ficam restritos à equipe até que o autor ou um admin os torne públicos, inclusive ao aprovar um rascunho no Slack ou Teams. Qualquer pessoa com o link poderá lê-los.
- A página "Membros": nome, e-mail, função e data de entrada de cada membro, e se vinculou o WhatsApp, o Telegram ou o iMessage (só sim ou não, nunca o número ou o nome de usuário).

## Disponibilidade e pré-requisitos

Essas regras valem no chat na web, no WhatsApp, no Telegram, no iMessage, no Slack e no Microsoft Teams. Guardar arquivos e memória entre sessões exige armazenamento configurado na sua instalação.

O serviço hospedado em openwaka.com segue a Política de Privacidade, com link no site. Se a sua organização roda a própria instalação, as exportações externas de análise e telemetria vêm desativadas por padrão até que o administrador da instalação as configure, e esse administrador é responsável pelos seus dados, conforme o aviso de privacidade dele.

## Como usar

- Para manter algo privado: peça para a Waka salvar nos seus arquivos privados ou na sua memória pessoal, ou conecte uma conta privada na página "Integrações".
- Para compartilhar algo: peça para a Waka salvar nos arquivos da equipe ou na memória da equipe, publique como Doc ou peça para um admin adicionar uma conta da equipe.
- Para apagar uma memória: "Esqueça o formato do meu relatório." Remover num chat remove em todo lugar onde essa memória vale.
- Para remover outras coisas: cancele tarefas agendadas, exclua os Docs que você criou (admins podem excluir qualquer Doc), desconecte contas privadas em "Integrações" ou pelo chat (com sua confirmação) e desvincule o WhatsApp, o Telegram ou o iMessage em "Apps de mensagens".
- Saia de uma equipe em "Perfil". Um admin também pode remover você em "Membros". Nos dois casos, seus vínculos de WhatsApp, Telegram e iMessage com essa equipe são removidos.
- Admins podem excluir uma equipe em **Equipe** ao confirmar o nome e a identidade. A Waka desinstala o Slack, desconecta o Teams e remove as contas exclusivas dessa equipe criadas pelo Slack ou Teams.
- Para excluir a conta, confira o impacto em **Perfil** e confirme sua identidade. Equipes sem outro membro do console são excluídas. As demais removem seus chats privados, arquivos, memória, tarefas e conexões pessoais, revisões pendentes no Slack e Teams e Docs não aprovados do Slack. Outros Docs compartilhados, habilidades e chats em grupo mantêm a autoria anônima.
- A exclusão é imediata e permanente. A verificação secundária usa um código de 6 dígitos por e-mail quando o e-mail está configurado (exceto contas só do WhatsApp), a senha da conta quando não há e-mail configurado e você tem senha, ou um login feito nos últimos 15 minutos nos demais casos (para excluir a conta, esse terceiro modo também exige digitar DELETE).

## Limites

- Após a saída ou remoção, a Waka guarda o e-mail e a identidade conhecida no Teams para impedir o retorno automático. Excluir a equipe apaga esses registros.
- Se a sua conta recebeu créditos iniciais, após a exclusão da conta a Waka mantém uma marca irreversível do seu e-mail verificado ou do seu login, só para impedir que os créditos iniciais sejam resgatados de novo, e não o e-mail nem o ID de login em si.
- Os admins da equipe gerenciam a equipe, não o seu espaço privado. Na Waka, eles não podem abrir seus arquivos privados, usar suas contas privadas, ler sua memória pessoal nem ler suas conversas.
- Todos no canal do Slack podem ver o que você publica ali. A Waka pode consultar mensagens anteriores e threads do mesmo canal para entender o contexto. O histórico não vale como aprovação. Faça pedidos privados por DM.
- Canais do Slack e do Teams nunca usam memória pessoal. [Canais do Slack e do Teams Connect](channel-slack.md) habilitados podem usar recursos da equipe, inclusive para ler e atualizar a memória da equipe.
- As tarefas agendadas da equipe rodam em nome da equipe e nunca usam arquivos ou contas privadas de ninguém.
- A memória da equipe pode ser lida em todos os chats internos da equipe, então não salve detalhes privados nela.
- Quando uma conta do WhatsApp ou um número do iMessage é desvinculado ou levado para outra equipe, o histórico de conversa guardado é apagado, para que a próxima equipe nunca o veja. Desconectar o Slack apaga o acesso ao Slack guardado para o seu workspace.
- Se você for o único admin de uma equipe que tem outros membros no console, a exclusão da conta fica bloqueada até você promover outro membro em "Membros" ou excluir essa equipe em "Equipe".
- Excluir uma equipe (ou excluir uma conta que apagaria uma equipe individual) fica bloqueado enquanto houver uma assinatura Stripe pendente ou ativa — incluindo uma marcada para cancelar ao fim do período — ou uma fatura Pix de upgrade pendente; cancele a assinatura em "Cobrança" primeiro. Se não for possível verificar o status da cobrança (por exemplo, se a Stripe estiver temporariamente indisponível), a exclusão é recusada com aviso para tentar novamente mais tarde. Após a confirmação, as sessões de Checkout abertas são encerradas e as faturas de recarga em aberto são anuladas antes da última verificação das assinaturas.
- Mensagens já enviadas para servidores externos do Slack, Teams, WhatsApp, Telegram ou iMessage, e qualquer telemetria encaminhada para serviços externos configurados pelo administrador da instalação, não podem ser apagadas retroativamente pela Waka.
- Não mande senhas no chat. As contas são conectadas na página "Integrações" ou por um link privado de login no chat, e a Waka não salva senhas na memória.

## Equívocos comuns

- "Um admin consegue ver tudo." Não. Os direitos de admin cobrem só as configurações da equipe e os recursos compartilhados.
- "Meu chat na web fica visível para a minha equipe." Não. A conversa de cada membro é privada. Só o que é salvo no espaço da equipe, na memória da equipe ou num Doc é compartilhado.
- "Sair de uma equipe apaga o que coloquei nos arquivos da equipe." Não. Arquivos compartilhados e Docs ficam com a equipe.
- "Dados de uma equipe podem aparecer em outra." Não. Cada equipe tem os próprios arquivos, memória, habilidades, conexões e conversas, mesmo que você faça parte de várias equipes.
