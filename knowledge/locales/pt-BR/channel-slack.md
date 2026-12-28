---
id: channel-slack
title: A Waka no Slack
summary: Adicione a Waka ao Slack, ative respostas sem @menção, encontre canais, consulte mensagens e arquivos, publique novidades e envie DMs a colegas.
---

## O que faz

Envie DM, @Waka ou responda na thread. Histórico compartilhado por padrão. Veja [formulários](slack-forms.md), [canvas](slack-canvas.md), [listas](slack-lists.md) e [busca](slack-search.md).

Uma menção inclui até 20 posts das últimas 24 horas (às vezes 15/minuto). Peça mensagens antigas, imagens ou arquivos de até 100 MB.

Boas-vindas listam ferramentas internas. Instaladores/membros recebem em DMs vazias. Idioma: convite/membro, admin, inglês. Saudações, DM-`help`, `!stop`, `!mute` grátis; `help` no canal custa.

## Disponibilidade e pré-requisitos

Convites de admins são DMs fixas para membros plenos, nunca convidados, bots ou removidos. Um lembrete após um dia; limite reinicia após sete dias. Envios incertos não se repetem. Ainda sem controle no console.

Status em Apps de mensagens. Admins instalam/removem com permissão Slack. Um workspace por equipe e vice-versa. Reconecte para novos recursos.

E-mail confirmado identifica a conta. Outros membros plenos entram por DM, formulário, menção ou post elegível. Sem permissão, reconecte em **Gerenciar**.

## Como usar

Novos posts precisam de @Waka. Admins liberam respostas sem menção no chat interno ou em **Apps de mensagens → Slack → Gerenciar → Acesso**. Todos os canais exige aprovação e inclui futuros; **Editar** salva exceções permanentes. Convidados/externos sempre precisam mencionar. Cada post custa créditos, conversa informal só uma verificação. A Waka responde perguntas, pedidos, erros e feedback na thread, não mensagens a outros. Trabalho longo começa com uma breve explicação.

Admins escolhem o [modelo do canal](model-selection.md) (quando disponível). Para uma resposta use `!fast` ou `!deep`.

1. **Adicionar ao Slack** sem conta, sujeito ao [acesso antecipado](early-access.md). Admins também usam Apps de mensagens. Aprove no mesmo navegador em 30 minutos.
2. Slack → Gerenciar → Adicionar a canais: públicos, compartilhados um a um. Ou [peça no chat](slack-channel-management.md); privados usam `/invite @Waka`. DMs sem convite.
3. Membros plenos param a última resposta com **Parar**/`!stop`, em DM só a própria. Waka identifica quem parou. Pedidos [aguardando créditos](top-ups.md) param; automações continuam.
4. Após cada post, arquivo ou saudação a Waka acompanha a conversa por 7 dias sem nova menção. No canal, `!mute` pausa respostas por 7 dias mantendo o contexto. Mencione para retomar.
5. O cartão de login só abre para você. Ele, as respostas e [resultados](scheduled-tasks.md) geralmente ficam na conversa.
6. Peça post ou cole link para responder. Outros destinos levam seu nome. Aprove internamente na mesma thread, senão por DM. Waka precisa participar, você também se privado/compartilhado. Externos só postam ali no modo automático.
7. Leia/liste canais privados e compartilhados só ali ou na sua DM, como participante. Automações exigem criador verificado para outros canais; nunca leem DMs. Histórico de DM fica nela. Consulte reações internamente: até 20 pessoas por emoji, lista possivelmente parcial.
8. “Pergunte à Ana por DM se sexta funciona” envia ou pede confirmação na dúvida. “Quero aprovar antes” exige revisão; use handles para homônimos. A DM identifica você e só liga a thread para quem pode abri-la. O destinatário decide responder na thread ou em particular por pedido/card. Pode enviar a si; grupos têm 2–7 membros plenos incluindo você. Slack Connect, convidados e salas não verificadas não têm busca/DM a colegas; histórico local só interativo.

Admins desconectam em **Apps de mensagens → Slack → Gerenciar → Conexão**, não no chat. Desconectar/desinstalar para respostas e limpa cache. Sem reconexão, chats, gatilhos, memória e membros só Slack somem em 14 dias úteis; trocar workspace preserva chats de membros do console.

## Limites

- @Nome único pode notificar no canal interno. Em DMs, prévias e Slack Connect fica em texto.
- DMs usam recursos pessoais/da equipe; salas internas usam arquivos, automações, Docs, MCP e habilidades da equipe, preferindo contas da equipe. [Contas pessoais/compartilhadas](connected-accounts.md) exigem primeira aprovação por thread, até para ler, exceto se conectadas ali. Todos veem resultados. Desligar **Contas da equipe nos canais do Slack** deixa só suas contas não compartilhadas.
- Salas externas/convidadas usam arquivos temporários. Revise texto, arquivos e Docs por DM em 24 horas, inclusive alterações. Publicar abre novos Docs; recusar descarta rascunhos intactos.
- Só membros plenos da equipe podem responder sem menção em conversas acompanhadas. A Waka ignora bots. A [cobertura de ausências](proactive-updates.md) tem prioridade.
- Peça ajustes em cards abertos sem mencionar. Aprovar exige clique ou só @Waka.
- Só Slack: memória de equipe/canal, sem console/administração/memória pessoal. Login Slack dá acesso regular. Convidados precisam de convite e e-mail confirmado correspondente.
- Admins pausam Slack Connect ou liberam contas da equipe, [APIs](custom-integrations.md) e [MCP](custom-mcp-servers.md) **Externos**, inicialmente desligados. Sem contas privadas ou alterações de conexão pelo chat. Posts pedidos internamente são aprovados ali, os demais por DM.
- Admins gerenciam acesso/publicação internamente. **Publicar e não perguntar mais aqui** encerra revisão local mesmo após renomear; outras aprovações continuam.
- **+ Externo** ativa respostas automáticas. Externos usam ferramentas e créditos permitidos, aprovam, publicam Docs, mantêm memória de equipe e canal e gerenciam automações da equipe por horário sem vaga, console ou contas pessoais.
- [Avisos](slack-notices.md) de acesso são privados por padrão. No modo público, primeira recusa pública por conversa, depois privadas por 10 minutos.
- Pedido externo bloqueado menciona até três admins do canal, senão envia DMs: **Ativar** responde ao pedido; **Agora não** recusa. Uma vez por canal/24 horas.

## Equívocos comuns

DMs, externos e salas privadas separam sessões. Quem pediu decide. Saudações exigem aviso Slack.
