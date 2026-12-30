---
id: channel-slack
title: A Waka no Slack
summary: Adicione a Waka ao Slack, gerencie respostas sem @menção, encontre canais, consulte mensagens e arquivos, publique novidades e envie DMs a colegas.
---

## O que faz

Envie DM, mencione a Waka ou responda na conversa. Canais e DMs de grupo compartilham o histórico por padrão. Use [formulários](slack-forms.md) para coletar respostas. Para editar em conjunto, use um [canvas do Slack](slack-canvas.md). Para acompanhar tarefas, use [listas do Slack](slack-lists.md). [Pesquise canais públicos](slack-search.md).

Ao mencionar o Waka em uma nova publicação, ele pode ver até 20 publicações anteriores (às vezes 15 por minuto). Em canais internos verificados, elas podem ser de dias atrás. Nos demais, o limite é de 24 horas. Peça mensagens antigas, imagens ou arquivos de até 100 MB. Veja [quais mensagens são guardadas](data-and-privacy.md).

A Waka saúda canais e lista ferramentas em canais internos verificados. Quem instala ou abre uma DM vazia recebe boas-vindas. Idioma de quem convidou ou do membro, depois do admin e inglês. Saudações, acenos, `help` em DM, `!stop` e `!mute` são grátis. No canal, `help` custa créditos.

Em DMs e conversas internas verificadas, o cartão de progresso aparece após 10 segundos de espera se a Waka já iniciou uma ação, como uma busca. Sem @Waka, isso só vale para respostas em uma conversa de canal interno. O tempo conta a partir do envio ou da edição da resposta. Posts novos sem @Waka não exibem o cartão. Nos dois casos, a Waka não reage com 👀 nem envia uma mensagem inicial. O cartão some quando a Waka responde, decide não responder, para ou aguarda sua confirmação. Ao retomar o trabalho, a contagem recomeça.

## Disponibilidade e pré-requisitos

Um convite solicitado por um admin chega em uma DM fixa que o identifica. Só inclui membros plenos do Slack, nunca convidados, bots ou pessoas removidas da equipe. Cabe um lembrete após um dia; o limite reinicia sete dias após a última tentativa de envio. Envios incertos não são repetidos automaticamente. O console ainda não oferece esse convite.

Veja o status em Apps de mensagens. Disponível em openwaka.com. Só admins instalam ou removem. Exige permissão no Slack. Um workspace por equipe e vice-versa. Novos recursos podem exigir reconexão.

O e-mail verificado no Slack identifica a conta da equipe. Sem correspondência, membros plenos recebem acesso só pelo Slack na primeira DM, resposta a um formulário, menção ou publicação elegível em um canal com respostas sem menção. Se faltar uma permissão, um admin reconecta o Slack em **Gerenciar**.

## Como usar

Envie uma [mensagem de voz](files-and-code.md) por DM ou mencione @Waka com o áudio em um canal interno verificado.

Canais internos verificados respondem sem @menção por padrão (incluindo canais em que a Waka entrar depois). Para exigir @menção em um canal específico, um admin pode pedir no chat ou desativar em **Apps de mensagens → Slack → Gerenciar → Editar** (salvo na hora). Em canais com convidados ou pessoas de fora, mencione a Waka ao iniciar um tópico. Todo post novo consome créditos, mesmo sem resposta. Conversa informal e avisos evidentes custam só uma verificação rápida. A Waka responde na conversa do post quando puder ajudar com perguntas, pedidos, erros ou feedback. Não interfere em mensagens dirigidas a outra pessoa. Em DMs ou com @menção, a Waka pode dizer primeiro o que vai verificar.

Admins escolhem o [modelo do canal](model-selection.md) (quando disponível). Para uma resposta use `!fast` ou `!deep`.

1. **Adicionar ao Slack** conecta a equipe [sem conta prévia](who-can-use-waka.md). Admins podem usar chat web ou Apps de mensagens. Aprove no mesmo navegador em 30 minutos. Se a instalação exigir [acesso antecipado](early-access.md), uma nova equipe só pode ser criada após a aprovação.
2. Após configurar ou em **Apps de mensagens → Slack → Gerenciar → Adicionar a canais**, escolha canais públicos (compartilhados um a um), [peça à Waka para entrar](slack-channel-management.md) ou use `/invite @Waka` em canais privados. DMs dispensam convite.
3. Membros plenos da equipe interrompem a resposta mais recente com **Parar** ou `!stop`. Em DM, só a própria. A Waka indica quem parou. `!stop` também cancela seu pedido que [espera créditos](top-ups.md). Automações por horário continuam.
4. Membros plenos podem continuar sem menção por 7 dias após cada post, arquivo ou saudação da Waka. No canal, `!mute` pausa respostas por 7 dias mantendo o contexto. Mencione para retomar.
5. O cartão de login só abre para você. Ele, as respostas e [resultados](scheduled-tasks.md) geralmente ficam na conversa. Depois de concluir uma tarefa em DM ou sala interna verificada, a Waka também pode mostrar até três botões clicáveis abaixo da resposta (para continuar ou transformar um pedido recorrente em automação). Só quem fez o pedido pode clicar; o clique atualiza a mensagem mostrando quem escolheu o quê, e enviar uma nova mensagem limpa os botões. Não aparecem em salas externas, com convidados ou sem verificação; admins podem desativá-los em Membros → Configurações.
6. Peça um post ou cole o link da conversa. Outros destinos levam seu nome se disponível. Confira a prévia na mesma conversa se o pedido foi feito em uma conversa interna, senão na DM. A Waka precisa participar e você também em canais privados ou compartilhados. Externos só postam ali com envio automático.
7. Liste e leia canais privados ou compartilhados só como participante ali ou em DM. Indique o canal. Histórico da DM só nela. Automações por horário exigem criador verificado para outros canais e nunca leem DMs. Em conversas internas, pergunte “Quem reagiu com ✅?”. A lista do Slack pode ser parcial e mostra até 20 pessoas por emoji.
8. Peça “Pergunte à Ana por DM se sexta funciona”. A Waka envia direto ou, na dúvida, mostra um cartão. Diga “quero aprovar antes” para conferir primeiro. Use identificadores para homônimos. Colegas veem seu nome e, se puderem abrir o canal, o link da conversa. Se você perguntar em uma conversa de canal, a pessoa diz à Waka se a resposta vai para essa conversa ou só para você, ou escolhe em um cartão com o texto exato. Nos outros casos, ela pode pedir à Waka que responda a você. Também pode enviar DMs a si. No Slack Connect e em salas com convidados ou sem verificação, sem busca ou DM a colegas. Histórico local só no chat interativo. Para uma DM em grupo, indique os colegas. A Waka inclui você automaticamente, totalizando de 2 a 7 membros plenos.

Admins desconectam em **Apps de mensagens → Slack → Gerenciar → Conexão**, não pelo chat. Isso ou desinstalar o app no Slack interrompe as respostas e limpa o cache (até 30 dias). Sem reconexão a Waka exclui chats, gatilhos, memória do canal e membros só do Slack em 14 dias úteis. Trocar de workspace tem o mesmo efeito, exceto para chats de membros com console.

## Limites

- @Nome único pode notificar colegas em canais internos; no Slack Connect habilitado, apenas colegas internos que já estejam nesse canal (ao publicar, nunca na prévia). Em DMs, prévias e salas com convidados ou sem verificação fica em texto.
- DMs usam recursos pessoais e da equipe. Salas internas verificadas usam arquivos, automações, Docs, MCP e habilidades da equipe. A Waka prefere contas da equipe. Confirme o primeiro uso de [cada conta pessoal ou compartilhada](connected-accounts.md) por conversa, até para ler. Conectá-la ali já libera a leitura. Todos veem o resultado.
- Slack Connect, salas com convidados ou sem verificação usam arquivos temporários por padrão. Revise texto, arquivos e novos Docs por DM em 24 horas. Publicar abre os novos Docs a quem tiver o link. Mudanças exigem nova revisão. Recusar descarta rascunho e Docs novos intactos.
- Desconecte a equipe anterior antes. Tente de novo ou use o chat web.
- Membros plenos da equipe podem responder sem menção em conversas acompanhadas. A Waka ignora bots. A [cobertura de ausências](proactive-updates.md) tem prioridade.
- Enquanto aguarda aprovação, resposta ou login, peça ajustes sem menção. Para aprovar, clique ou mencione apenas @Waka. Respostas sem menção não aprovam nada.
- Membros só do Slack têm memória da equipe e do canal, sem console, administração ou memória pessoal. Login com Slack na Waka dá acesso regular. Convidados precisam de convite de admin e e-mail verificado correspondente.
- Admins podem pausar Slack Connect, ativar **Permitir perguntas de externos por padrão** (no console **Acesso** ou no chat, para canais externos atuais e futuros sem regra própria) ou permitir recursos da equipe. Por padrão, respostas passam por DM. Posts pedidos em uma conversa interna são aprovados nela, os demais por DM. Só contas da equipe, [APIs](custom-integrations.md) e [MCP](custom-mcp-servers.md) marcados como **Externo** (inicialmente desligado). Sem contas privadas ou conexão e desconexão pelo chat.
- Em qualquer chat interno verificado, admins podem consultar ou mudar quem pode perguntar e o modo de publicação: com acesso só para membros, respostas e novas postagens compartilham um único modo; com **+ Externo**, respostas vão direto e o ajuste controla apenas novas postagens (prévia por padrão). **Publicar e não perguntar mais aqui** encerra revisões nesse canal, mesmo após renomeá-lo. Aprovações de ferramentas iniciadas por membros em canais externos vão sempre por DM, mesmo com envio automático ligado (sem fallback para o canal externo).
- **+ Externo** ativa respostas automáticas; em tópicos em que a Waka já respondeu, externos também podem continuar sem `@Waka` por 7 dias após a última menção à Waka por um membro pleno interno (exceto se silenciado com `!mute` ou com aprovação ou pergunta pendente; respostas diretas no tópico usando créditos da equipe). Externos usam ferramentas e créditos permitidos, aprovam, usam a memória do canal sem acesso aos arquivos, à memória ou às habilidades criadas pela equipe e gerenciam automações da equipe por horário sem vaga, console ou contas pessoais. Externos só gerenciam os Docs que criaram neste canal. Links públicos permitem apenas leitura.
- [Avisos](slack-notices.md) de acesso são privados por padrão. No modo público, primeira recusa pública por conversa, depois privadas por 10 minutos.
- Quando alguém de fora pergunta em um canal do Slack Connect fechado para externos, a Waka menciona na conversa até três administradores do canal, que escolhem **Ativar** ou **Agora não**. Ao ativar, a Waka responde à pergunta. Sem administradores ali, ela envia DM aos administradores. Uma vez por canal a cada 24 horas.

## Equívocos comuns

DM individual e usuários externos separam sessões por pessoa. Só quem pediu decide. Sem saudação, talvez o Slack não tenha avisado a Waka.
