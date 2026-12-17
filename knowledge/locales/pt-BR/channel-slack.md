---
id: channel-slack
title: A Waka no Slack
summary: Como conectar o Slack (admins da equipe, "Adicionar ao Slack") e usar a Waka lá: DMs e @menções, threads que ela acompanha por 7 dias, mensagem de apresentação nos canais e quem pode usar.
source: 020f2a9ba9f3
---

## O que faz

Membros podem enviar uma DM à Waka, mencioná-la com @ nos canais em que ela está ou responder nas threads que ela acompanha. A Waka lê a thread e mantém uma sessão separada para cada pessoa.

Uma nova @menção fora de uma thread pode incluir até 20 mensagens das últimas 24 horas. Apps de várias equipes sem aprovação no Marketplace podem ler até 15 mensagens uma vez por minuto. Você também pode perguntar sobre mensagens ou threads anteriores do mesmo canal. A Waka sabe quando o Slack limita ou nega a leitura.

Ao entrar em um canal, a Waka se apresenta no idioma da equipe (inglês por padrão). Envie `help` por DM ou `@Waka help` no canal para receber instruções e links. Em threads acompanhadas, participantes externos autorizados também podem enviar `help`. A ajuda e a apresentação não consomem créditos e funcionam com saldo zero.

## Disponibilidade e pré-requisitos

- O Slack precisa estar configurado na instalação, como em openwaka.com. Caso contrário, Apps de mensagens indica que falta configurar.
- Só admins da equipe conectam ou desconectam o workspace, com permissão para instalar apps no Slack. Cada workspace se conecta a uma equipe e vice-versa. Todos veem o status.
- Se o e-mail verificado do Slack corresponder a uma conta da equipe, a Waka usa essa conta. Caso contrário, membros plenos do workspace ganham uma conta só do Slack na equipe na primeira DM ou @menção. Convidados precisam de uma conta com e-mail verificado correspondente.
- A apresentação requer o evento `member_joined_channel`. Apps antigos podem ativá-lo sem reinstalar.
- O selo de agente, sugestões em DMs, status ao vivo e o botão Parar exigem `agent_view` e `agent_session_stopped`. As mensagens funcionam mesmo sem esses recursos.

## Como usar

1. Como admin, peça à Waka no chat da web para conectar o Slack ou escolha **Adicionar ao Slack** em Apps de mensagens. Aprove no Slack em até 10 minutos no mesmo navegador. Se precisar, pergunte à Waka quem são os admins.
2. Convide a Waka com `/invite @Waka` nos canais desejados. DMs dispensam o convite.
3. Envie uma DM ou mencione a Waka. **Abrir chat** leva ao Slack. Qualquer membro interno verificado da equipe na thread pode clicar em **Parar** para interromper a resposta em andamento. A Waka informa quem a interrompeu. Tarefas agendadas continuam.
4. A Waka acompanha a thread por 7 dias após cada resposta, arquivo, apresentação ou resultado agendado que envia. Nesse período, você pode responder sem @menção. Ela responde a perguntas dirigidas a ela e não interfere nas conversas entre pessoas.
5. Se o canal exigir revisão, procure os botões de aprovação e login nas DMs. Tarefas agendadas entregam os resultados na thread ou DM de origem.

Para desconectar, um admin escolhe Desconectar no cartão do Slack ou remove o app no Slack. A Waka para de responder e limpa o cache. DMs e threads relevantes mantêm até 50 mensagens por 30 dias (7 dias para uma mensagem isolada). Reinstalar atualiza a conexão.

## Limites

- DMs verificadas podem usar recursos pessoais e da equipe. Canais internos e DMs em grupo verificados podem usar arquivos da equipe, tarefas, Docs, servidores MCP e habilidades.
- Em Apps de mensagens, admins podem desativar **Contas da equipe nos canais do Slack**. Canais autorizados passam a usar só as [contas pessoais](connected-accounts.md) de quem pediu. Outras pessoas podem ver as respostas.
- Consulte saldos e transações no Slack. Para pagamentos, transferências, reembolsos, cobranças, saques, emissão de cartões e trocas de criptomoedas, use o chat da Waka na web.
- Por padrão, Slack Connect, salas com convidados e salas não verificadas usam arquivos temporários. Revise rascunhos, arquivos e novos Docs por DM em até 24 horas. Ao publicar, qualquer pessoa com o link pode ler os novos Docs. **Rejeitar** descarta o rascunho e os novos Docs.
- Desconecte o workspace da equipe anterior antes de conectá-lo. Se cancelar ou o prazo expirar, comece de novo.
- Só membros plenos do workspace que já estão na equipe podem iniciar uma conversa sem @menção numa thread acompanhada. A Waka ignora bots e mensagens sem menção fora de threads. Respostas sem menção não interrompem uma resposta ou aprovação pendente.
- Membros só do Slack não têm acesso ao console, função de admin ou memória pessoal. Podem usar a memória da equipe e do canal. Quando uma conta web com o mesmo e-mail verificado entra na equipe, a Waka passa a usá-la.
- Onde houver permissões do Slack Connect, admins podem pausar canais externos ou permitir recursos da equipe. Respostas e publicações agendadas vão para revisão por DM por padrão. Cada opção pode ser automática.
- Com **+ Externo**, a Waka responde na thread. Participantes externos podem usar ferramentas permitidas e créditos da equipe, aprovar as próprias ações, publicar Docs, atualizar a memória da equipe e do canal e gerenciar tarefas da equipe. Não ganham vaga, acesso ao console ou contas pessoais.
- Avisos de acesso são privados por padrão. Com avisos públicos, a primeira recusa na thread é pública e as demais são privadas por 10 minutos. Avisos não prolongam o acompanhamento.
- A Waka se apresenta só quando ela mesma entra no canal, sem repetir a tentativa em caso de falha.

## Equívocos comuns

- Um admin conecta o Slack para todos, sem código.
- A Waka só responde a DMs, @menções e respostas em threads acompanhadas.
- Cada pessoa mantém sua sessão e suas aprovações.
- Desconectar mantém os membros só do Slack na equipe.
- Se o Slack não avisar que a Waka entrou, a apresentação pode faltar. DMs e menções continuam funcionando.
