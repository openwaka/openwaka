---
id: channel-slack
title: A Waka no Slack
summary: Adicione a Waka ao Slack, encontre canais, consulte mensagens e arquivos, publique novidades, responda em uma conversa específica e aprove DMs para colegas.
source: 4a7939f49f37
---

## O que faz

Membros plenos podem enviar uma DM à Waka, mencioná-la com @ nos canais em que ela está ou responder nas threads que ela acompanha. Por padrão, colegas compartilham o contexto de cada thread em canais e DMs em grupo. Você pode acrescentar detalhes antes da primeira resposta da Waka.

Uma nova @menção fora de uma thread pode incluir até 20 mensagens das últimas 24 horas (15 por minuto em algumas instalações). Pergunte sobre mensagens, threads, imagens e arquivos anteriores. A Waka pode receber, ler e enviar arquivos de até 100 MB cada.

Ao entrar em um canal, a Waka se apresenta com um resumo do que pode fazer (conectores, Docs, skills, memória, pesquisa e arquivos e tarefas agendadas) e, em canais internos verificados com contas da equipe ativadas, também lista as ferramentas já conectadas da equipe. Quando um membro pleno abre pela primeira vez uma DM vazia com a Waka, ela envia uma mensagem de boas-vindas com exemplos e as ferramentas já conectadas da equipe. Quem instala a Waka recebe uma DM de boas-vindas logo depois, e a primeira DM de um membro pleno também pode receber uma saudação breve. Cada pessoa é recebida só uma vez. Ela usa o idioma de resposta da equipe; quando estiver em Automático, segue o idioma da conta de quem a convidou (ou de quem abriu a DM), depois o de um admin da equipe e, por fim, inglês. Quando outra pessoa entra em um canal em que a Waka já está, ela reage ao aviso de entrada com um aceno. Envie `help` por DM para receber instruções e links sem consumir créditos, mesmo com saldo zero; a apresentação, as boas-vindas na DM e a reação de entrada também são gratuitas. Nos canais, `help` segue para a Waka como qualquer outra mensagem para usar o contexto da conversa.

## Disponibilidade e pré-requisitos

- O Slack precisa estar configurado na sua instalação (no openwaka.com está); se não estiver, a página "Apps de mensagens" mostra o Slack como não configurado.
- Quem conecta precisa de permissão no Slack para instalar apps. Em uma equipe que já existe, só admins podem conectar ou desconectar. Os membros veem o status da conexão.
- Um workspace do Slack se conecta a uma equipe, e uma equipe a um workspace.
- Não há código de vinculação. A Waka confere o seu perfil do Slack: se o e-mail verificado corresponde a uma conta que já está na equipe, a Waka usa essa conta. Caso contrário, para um membro pleno do workspace, a primeira DM ou @menção cria uma participação só pelo Slack na equipe.
- Apps do Slack configurados antes de alguns recursos mais novos podem não tê-los até que um admin atualize as configurações do app no Slack (e reconecte o Slack para permissões adicionadas depois): a mensagem de apresentação quando a Waka é adicionada a um canal, as boas-vindas na primeira abertura da DM, a reação de aceno quando alguém entra em um canal e os recursos de agente do Slack (o selo Agent, os prompts iniciais nas DMs, o status em tempo real de execução e o botão Parar durante uma resposta). DMs, @menções e threads acompanhadas funcionam de qualquer forma.

## Como usar

Admins podem definir o [modelo do canal](model-selection.md). Use `!fast` ou `!deep` para uma resposta.

1. Clique em **Adicionar ao Slack** na página da Waka para o Slack. [Não é preciso ter conta](who-can-use-waka.md): a Waka faz seu login, cria sua equipe e conecta o Slack para todos. Admins também podem pedir à Waka no chat da web ou usar Apps de mensagens. Aprove no Slack em até 30 minutos no mesmo navegador. Se precisar, pergunte à Waka quem são os admins.
2. Após a instalação ou em **Gerenciar canais → Adicionar a canais**, admins podem buscar canais públicos ou selecionar todos (selecione os compartilhados um a um), [pedir para a Waka entrar](slack-channel-management.md) em um canal público ou usar `/invite @Waka` (inclusive em canais privados). DMs dispensam convite.
3. Membros plenos do workspace que fazem parte da equipe podem clicar em **Parar** ou enviar apenas `!stop` para interromper a resposta mais recente em andamento na thread. Na sua DM, só você pode fazer isso. A Waka informa quem interrompeu a resposta. As tarefas agendadas continuam.
4. Por 7 dias após cada mensagem, arquivo ou saudação da Waka, você pode responder na thread sem mencionar a Waka. Membros plenos podem enviar `!mute` na thread de um canal para pausar respostas automáticas por 7 dias. Uma nova menção a @Waka por um membro retoma as respostas com o histórico da conversa. Os dois comandos são gratuitos.
5. Confira suas DMs para aprovar ou entrar. Por padrão, as respostas e os [resultados agendados](scheduled-tasks.md) voltam à thread ou DM de origem.
6. Em uma DM ou canal, peça “Publique este resumo em #vendas” ou cole o link de uma mensagem do Slack e peça “Responda nesta conversa”. Ao publicar em outro canal ou em outra conversa, a Waka inclui seu nome, se disponível. Se precisar de aprovação, confira a conversa de destino e o rascunho na sua DM antes de aprovar. A Waka precisa estar no canal. Se for privado ou compartilhado, você também precisa participar. Pessoas externas só podem publicar no canal atual se a publicação automática de novas mensagens estiver ativada.
7. Pergunte “De quais canais você participa?” ou peça “Resuma o canal #vendas todos os dias”. Em conversas internas verificadas do Slack, tarefas podem ler mensagens e arquivos do canal de destino. A Waka só lista e lê canais privados e compartilhados dentro do próprio canal ou na sua DM individual com ela, para que as mensagens e os arquivos deles não sejam compartilhados em outros canais. Você também precisa participar desses canais. As tarefas seguem a mesma regra. Para listar ou consultar outros canais dos quais a Waka participa, quem criou a tarefa precisa ser um membro verificado do workspace. Na sua DM com a Waka, ela pode consultar as conversas anteriores de vocês ali, como o relatório do mês passado. Para ler um canal, indique qual. Tarefas nunca leem DMs individuais ou em grupo.
8. Tente “Envie o resumo para a Ana por DM”. Confira o destinatário e a prévia antes de aprovar. Se houver nomes iguais, especifique o nome de usuário. A Waka inclui seu nome ao escrever a outro membro pleno do mesmo workspace. Você também pode enviar para si. Em salas externas, com convidados ou não verificadas, só é possível consultar o canal atual em uma conversa interativa, sem buscar canais ou enviar DMs a colegas. A Waka não pode consultar outras DMs. Se receber uma DM de um colega pela Waka, peça que ela envie sua resposta de volta. Você aprova antes do envio.

Para desconectar, um admin escolhe Desconectar no cartão do Slack ou remove o app no Slack. A Waka para de responder e limpa o cache. DMs e threads relevantes mantêm até 50 mensagens por 30 dias (7 dias para uma mensagem isolada). Se você não reconectar, a Waka exclui em até 14 dias úteis as conversas do Slack, os gatilhos, a memória dos canais e os membros só do Slack. Conectar outro workspace faz o mesmo com o anterior, exceto com as conversas de membros com acesso ao console. Reinstalar atualiza a conexão.

## Limites

- Em canais internos, um `@nome` ou nome de usuário que identifica um único colega pode gerar uma notificação. Nomes ambíguos ficam como texto simples, assim como os nomes em DMs, prévias e no Slack Connect.
- DMs verificadas podem usar recursos pessoais e da equipe. Canais internos e DMs em grupo verificados podem usar arquivos da equipe, tarefas, Docs, servidores MCP e habilidades.
- Em Apps de mensagens, admins podem desativar **Contas da equipe nos canais do Slack**. Salas internas elegíveis passam a usar só as [contas privadas](connected-accounts.md) de quem pediu, e contas da equipe liberadas para canais externos também ficam desativadas. Outras pessoas podem ver as respostas.
- Por padrão, Slack Connect, salas com convidados e salas não verificadas usam arquivos temporários. Revise rascunhos, arquivos e novos Docs por DM em até 24 horas. Ao publicar, qualquer pessoa com o link pode ler os novos Docs. Se um Doc mudar, peça outra revisão. **Rejeitar** descarta o rascunho e os novos Docs sem alterações.
- Desconecte o workspace da equipe anterior antes de conectá-lo. Se cancelar ou o prazo expirar, tente novamente ou use o chat na web, se disponível.
- Só membros plenos do workspace que já fazem parte da equipe podem responder sem @menção. A Waka ignora bots e mensagens sem @Waka fora de threads.
- Depois de mencionar a Waka, você pode acrescentar detalhes na thread antes da primeira resposta. Enquanto ela aguarda sua aprovação, resposta ou login, você pode pedir alterações sem usar @Waka. Se você responder só “sim” ou “ok” ou mencionar um colega ou grupo, o cartão continua aberto.
- Membros só do Slack não têm acesso ao console, função de admin ou memória pessoal. Podem usar a memória da equipe e do canal. Ao fazer login na Waka com o Slack, passam a ser membros regulares, com acesso ao console e memória pessoal.
- Onde houver permissões do Slack Connect, admins podem pausar canais externos ou permitir recursos da equipe (respostas e novas publicações vão para revisão por DM por padrão). Canais externos só usam contas da equipe e [servidores MCP personalizados](custom-mcp-servers.md) marcados como **External** (desativado por padrão), nunca contas pessoais nem conexão/desconexão pelo chat.
- Admins podem encerrar a revisão em um canal externo: toque em **Publicar e não perguntar mais aqui** no cartão de revisão ou peça à Waka por DM. A mudança vale para o canal original mesmo que ele mude de nome. As demais aprovações continuam valendo.
- Com **+ Externo**, a Waka responde automaticamente na thread; participantes externos usam ferramentas e créditos permitidos da equipe, aprovam ações, publicam Docs, atualizam a memória da equipe e do canal e gerenciam tarefas da equipe (sem vaga, acesso ao console nem contas pessoais).
- Avisos de acesso são privados por padrão. Com avisos públicos, a primeira recusa na thread é pública e as demais são privadas por 10 minutos. Avisos não prolongam o acompanhamento.
- A Waka envia sua mensagem de apresentação apenas quando ela mesma entra no canal. Quando outra pessoa entra em um canal em que a Waka está, ela adiciona uma reação de aceno ao aviso de entrada (bots, DMs, DMs em grupo e canais externos pausados são ignorados). Apresentações ou reações que falharem não são repetidas.

## Equívocos comuns

- Um admin conecta o Slack para todos, sem código.
- A Waka responde a DMs, @menções e respostas em threads das quais participa.
- Em DMs individuais e em canais ou DMs em grupo que permitem apenas contas pessoais, cada pessoa tem sua própria conversa. Participantes externos também ficam separados. Só quem fez o pedido pode responder à pergunta ou aprovar a ação.
- Se o Slack não avisar que a Waka entrou ou que alguém abriu a DM, a apresentação ou as boas-vindas podem faltar. DMs e menções continuam funcionando.
