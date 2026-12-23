---
id: channel-slack
title: A Waka no Slack
summary: Adicione a Waka ao Slack, ative respostas sem @menção, encontre canais, consulte mensagens e arquivos, publique novidades e aprove DMs.
source: 7374fe5fb437
---

## O que faz

Mande uma DM, mencione a Waka num canal onde ela entrou ou responda numa conversa acompanhada. Por padrão colegas compartilham conversas em canais e DMs de grupo e podem acrescentar detalhes durante o pedido.

Uma menção fora da conversa pode incluir até 20 mensagens das últimas 24 horas (15 por minuto em algumas instalações). Peça mensagens antigas, conversas, imagens ou arquivos. A Waka recebe e envia até 100 MB por arquivo.

A Waka cumprimenta canais novos e lista ferramentas em canais internos verificados com contas da equipe ativas. Quem instala e membros plenos que abrem ou escrevem numa DM vazia recebem uma saudação por DM. O idioma automático segue quem convidou ou o membro, depois um admin, depois inglês. Saudações, acenos, `help` em DM, `!stop` e `!mute` são grátis. No canal, `help` conta como pedido.

## Disponibilidade e pré-requisitos

Veja a disponibilidade em Apps de mensagens. Funciona em openwaka.com. Só admins conectam (exige permissão de instalação no Slack) ou desconectam. Membros veem o status. Cada equipe liga a um workspace e vice-versa. Recursos novos podem exigir reconexão.

O e-mail verificado no Slack identifica a conta da equipe. Sem correspondência, membros plenos recebem acesso só pelo Slack na primeira DM, menção ou publicação elegível em um canal com respostas sem menção.

## Como usar

Por padrão, mencione @Waka em novos posts. Um admin pode pedir no próprio canal “Responda aqui sem menção” ou “em todos os canais”, ou em uma conversa direta citando o canal, e aprovar. Ou, em **Apps de mensagens → Slack → Gerenciar canais**, usar no topo **Responder sem @menção em todos os canais internos**, que inclui os canais em que a Waka entrar depois. **Editar** cria uma exceção para um canal, mantida quando a opção geral muda. Canais com convidados ou pessoas de fora sempre exigem @menção. Conversa informal e avisos evidentes são ignorados sem custo. A Waka lê os demais posts, que consomem créditos mesmo sem resposta. Ela responde na conversa do post quando puder ajudar com perguntas, pedidos, erros ou feedback. Não interfere em mensagens dirigidas a outra pessoa.

Admins escolhem o [modelo do canal](model-selection.md). Para uma resposta use `!fast` ou `!deep`.

1. Na página da Waka para Slack, escolha **Adicionar ao Slack**. [Sem conta prévia](who-can-use-waka.md), a Waka faz login, configura a equipe e conecta todos. Admins também podem usar o chat web ou Apps de mensagens. Aprove no mesmo navegador em 30 minutos.
2. Após configurar ou em **Gerenciar canais → Adicionar a canais**, escolha canais públicos (compartilhados um a um), [peça à Waka para entrar](slack-channel-management.md) ou use `/invite @Waka` em canais privados. DMs dispensam convite.
3. Membros plenos da equipe interrompem a resposta mais recente com **Parar** ou `!stop`. Em DM, só a própria. A Waka indica quem parou. Tarefas agendadas continuam.
4. Após cada post, arquivo ou saudação a Waka acompanha a conversa por 7 dias sem nova menção. No canal, `!mute` pausa respostas por 7 dias mantendo o contexto. Mencione para retomar.
5. Veja revisões e login na DM. Respostas e [resultados agendados](scheduled-tasks.md) ficam na conversa ou DM por padrão.
6. Na DM ou canal, peça uma publicação ou cole o link de uma conversa para responder. Posts em outro lugar levam seu nome se conhecido. Confira a prévia na DM. A Waka precisa participar, você também em canais privados ou compartilhados. Externos só publicam ali com envio automático ativo.
7. Peça a lista de canais ou resumo diário de #vendas. Canais privados e compartilhados só aparecem para quem participa, no próprio canal ou em DM individual. Na DM, indique o canal. Na sua DM com a Waka, ela pode consultar as conversas anteriores dali, como o relatório do mês passado. Tarefas seguem a mesma regra, exigem criador verificado para ler outros canais e nunca leem DMs individuais ou de grupo.
8. Para enviar DM, confira texto e destinatário. Use identificadores para homônimos. Outros membros plenos veem seu nome. Pode escrever para si ou aprovar o repasse de respostas. Slack Connect, salas com convidados ou sem verificação não permitem buscar canais ou enviar DMs a colegas. Ali, só chats interativos leem o histórico local. Outras DMs ficam privadas.

Desconectar em Apps de mensagens ou desinstalar interrompe respostas e limpa o cache (até 30 dias). Sem reconexão a Waka exclui chats, gatilhos, memória do canal e membros só do Slack em 14 dias úteis. Trocar de workspace tem o mesmo efeito, exceto para chats de membros com console.

## Limites

- @Nome único pode notificar no canal interno. Em DMs, prévias e Slack Connect fica em texto.
- DMs usam recursos pessoais e da equipe. Salas internas verificadas usam arquivos, tarefas, Docs, MCP e habilidades da equipe. Desativar **Contas da equipe nos canais do Slack** (em Apps de mensagens ou no chat) limita contas nas salas internas elegíveis às [privadas](connected-accounts.md) de quem pediu e desativa contas da equipe externas. Respostas podem ser públicas.
- Slack Connect, salas com convidados ou sem verificação usam arquivos temporários por padrão. Revise texto, arquivos e novos Docs por DM em 24 horas. Publicar abre os novos Docs a quem tiver o link. Mudanças exigem nova revisão. Recusar descarta rascunho e Docs novos intactos.
- Desconecte a equipe anterior antes. Tente de novo ou use o chat web.
- Só membros plenos da equipe podem responder sem menção em conversas acompanhadas. A Waka ignora bots. A [cobertura de ausências](proactive-updates.md) tem prioridade.
- Enquanto aguarda aprovação, resposta ou login, peça ajustes sem menção. Para aprovar, clique ou mencione apenas @Waka. Respostas sem menção não aprovam nada.
- Membros só do Slack têm memória da equipe e do canal, sem console, administração ou memória pessoal. Login com Slack na Waka dá acesso regular. Convidados precisam de convite de admin e e-mail verificado correspondente.
- Admins podem pausar Slack Connect ou permitir recursos da equipe. Respostas e posts passam por DM por padrão. Só contas da equipe, [APIs](custom-integrations.md) e [MCP](custom-mcp-servers.md) marcados como **Externo** (inicialmente desligado). Sem contas privadas ou conexão e desconexão pelo chat.
- **Publicar e não perguntar mais aqui** ou o pedido de um admin em conversa direta encerra revisões mesmo após renomear. Outras aprovações continuam.
- **+ Externo** ativa respostas automáticas. Externos usam ferramentas e créditos permitidos, aprovam, publicam Docs, mantêm memória de equipe e canal e gerenciam tarefas da equipe sem vaga, console ou contas pessoais.
- Avisos de acesso são privados por padrão. No modo público, primeira recusa pública por conversa, depois privadas por 10 minutos.

## Equívocos comuns

DM individual, usuários externos e salas só com contas privadas separam sessões por pessoa. Só quem pediu decide. Sem saudação, talvez o Slack não tenha avisado a Waka.
