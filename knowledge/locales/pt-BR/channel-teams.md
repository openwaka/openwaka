---
id: channel-teams
title: Waka no Microsoft Teams
summary: Veja como usar a Waka no Teams em conversas privadas ou internas e revisar uma resposta antes de compartilhá-la com participantes externos.
source: 7fb9e3ff2dc0
---

## O que faz

Funcionários de equipes que participam do piloto podem enviar mensagens em particular ou mencionar @Waka em um canal ou chat em grupo interno. A resposta volta à conversa original. Em canais, ela fica na mesma discussão da pergunta.
A Waka usa IA e pode errar. Confira as informações importantes. Para denunciar uma resposta inadequada, envie o link da mensagem ao e-mail indicado nas boas-vindas, na primeira resposta privada ou em `help`.

## Disponibilidade e pré-requisitos

A página pública do Microsoft Teams no site da Waka tem links para este guia e para o suporte.

O piloto precisa estar habilitado para a sua equipe da Waka. Abra a página de configuração ou **Apps de mensagens**. Um administrador da Waka que também seja Administrador do Teams ou Administrador Global da Microsoft conecta a organização. Em seguida, um administrador do Teams envia o pacote do app e pode instalá-lo para todos. A página mostra as etapas, com links para os guias da Microsoft. A página de configuração mostra **Instalada no Teams** depois que alguém adiciona o app ou envia a primeira mensagem. Quem cuida da instalação precisa configurar o bot para encaminhar as mensagens à Waka. Na instalação ou atualização, o proprietário da equipe ou do chat em grupo autoriza a Waka a receber todas as novas mensagens nos canais daquela equipe ou naquele chat, inclusive as que não a mencionam. Para enviar arquivos em conversas privadas, é preciso instalar ou atualizar o app pessoal com o pacote mais recente. Ao instalar ou atualizar, o proprietário também precisa permitir que a Waka leia os membros dos canais dessa equipe. Sem verificar todos os participantes, a Waka não envia resultados ao canal.

Por padrão, funcionários elegíveis podem ingressar como membros exclusivos do Teams ao escrever à Waka em particular ou mencioná-la em uma conversa interna. Em **Apps de mensagens**, um administrador da Waka pode restringir o acesso aos [membros atuais](who-can-use-waka.md), inclusive quem só usa o Teams. Também pode liberar a Waka no Teams só para pessoas escolhidas ou bloquear algumas.

Se a sua equipe também tiver acesso à prévia para conversas externas, quem já é membro da equipe da Waka e foi identificado como funcionário pode mencionar **@Waka** com uma pergunta em texto em um grupo ou canal com participantes externos, inclusive um canal compartilhado verificado. A Waka precisa verificar todos os participantes. Convidados e pessoas de outras organizações não podem fazer pedidos.

Um administrador da equipe pode ativar a leitura direta em Apps de mensagens. Um administrador da Microsoft precisa autorizar o aplicativo a ler arquivos de toda a organização. Desativar a leitura na Waka interrompe o recurso para a equipe. Para revogar a permissão da Microsoft, um administrador também precisa removê-la no Microsoft Entra. Uma conta conectada do [SharePoint](sharepoint.md) é independente disso.

## Como usar

- Em **Apps de mensagens**, escolha **Abrir conversa**. Adicione a Waka à sua conversa privada para receber uma única mensagem de boas-vindas com três ideias para experimentar. Você também pode recebê-la quando um administrador instala a Waka para você. Pessoas sem acesso não recebem a mensagem.
- Se sua organização ainda não estiver conectada, a Waka pode responder com um link de configuração para um administrador, no máximo uma vez por hora em cada conversa.
- Chats privados e conversas internas verificadas podem usar arquivos da equipe, [Docs](online-docs.md), [habilidades](skills.md), [servidores MCP personalizados](custom-mcp-servers.md) e consultar o [saldo de créditos](credits-and-billing.md). Seus arquivos privados só abrem no chat privado. Links de Docs da equipe exigem login na Waka pela web. Sem esse acesso, peça um PDF no chat privado.
- Em um grupo ou canal interno verificado, pergunte “Quem aqui se chama Alex?” para [encontrar participantes](team-members-and-roles.md). Pergunte “O que a Waka pode fazer aqui?” para conferir as opções. Ela pode responder diretamente na conversa e enviar publicações agendadas. Você pode pedir que a Waka use uma conta já conectada pela equipe. Todos na conversa podem ver a resposta.
- Depois de perguntar em uma conversa externa, confira o rascunho no seu chat privado do Teams. Selecione **Ver conversa** para conferir o destino. Se ele não chegar, envie uma mensagem privada à Waka. Você tem 24 horas para aprovar o envio do texto à discussão original. Na conversa externa aparece apenas que a Waka respondeu a você em particular. Se a lista de participantes mudar ou não puder ser verificada, a Waka não publica o texto.
- No chat privado, anexe um arquivo ou cole uma imagem PNG, JPEG, GIF ou WebP. Você pode enviar o anexo sozinho ou com uma pergunta. Cada mensagem aceita até 10 arquivos que somem no máximo 25 MB. Se a Waka não conseguir ler um arquivo, envie-o de novo ou carregue-o no chat na web.
- Para perguntar sobre um arquivo em um canal ou grupo interno, mencione **@Waka** e anexe o arquivo ou cole o link de compartilhamento completo do SharePoint em uma linha separada. Se o Teams enviar apenas o caminho do arquivo, use o cartão de envio ou cole o link de compartilhamento. Com a leitura direta habilitada, a Waka pode responder na discussão se o link de compartilhamento permitir que pessoas da sua organização Microsoft baixem o arquivo e ela confirmar que todos na conversa são da organização. Caso contrário, oferece um cartão de envio. Para receber uma resposta privada, reenvie o arquivo no chat particular. Para receber a resposta na discussão original, abra o cartão de envio e entre na Waka. Só quem fez a menção pode usar o link, uma única vez, em até 15 minutos. Envie de 1 a 10 arquivos que somem no máximo 25 MB. A Waka guarda uma cópia na caixa de entrada do seu espaço pessoal e confere quem ainda participa da conversa antes de responder nela. Se você não conseguir entrar na Waka pela web, use o chat privado.
- Peça à Waka um arquivo pronto, como uma planilha. No chat privado, aceite o cartão em até 24 horas para salvar o arquivo no seu OneDrive (até 25 MB). Aguarde o arquivo. Se a entrega não for confirmada, confira o OneDrive antes de pedir de novo. Em um grupo ou canal interno, abra o cartão de download e entre na Waka para baixar o arquivo (até 100 MB). O cartão de download expira em sete dias. O download começa automaticamente após o login. Se necessário, selecione **Tentar baixar novamente** ou **Abrir área de trabalho**.
- Imagens em PNG, JPEG, GIF ou WebP aparecem na conversa. As grandes aparecem como uma prévia menor, seguida de um cartão com o arquivo original.
- Faça sua pergunta em particular ou selecione **@Waka** no menu de menções para falar diretamente com ela em um grupo ou canal interno.
- Depois que a Waka responde ou publica um resultado agendado em uma conversa interna, quem já faz parte da equipe da Waka pode continuar sem mencioná-la na mesma discussão do canal ou no mesmo chat em grupo. O prazo de sete dias começa na última publicação desse tipo feita pela Waka. Ela pode ficar em silêncio. Mencione-a para fazer uma pergunta diretamente ou edite uma mensagem enviada nas últimas 24 horas para incluir **@Waka**. Cada mensagem é atendida uma única vez. Um administrador da equipe Waka pode enviar `@Waka follow-ups off` em um canal interno para exigir menção em todas as discussões desse canal. Envie `@Waka follow-ups on` para voltar a permitir respostas sem menção.
- Para interromper seu pedido em andamento, envie apenas `!stop` na mesma conversa privada, no mesmo chat em grupo interno ou na mesma conversa do canal interno. Você pode mencionar @Waka. Envie a mensagem sem anexos. Se não houver um pedido seu em andamento ali, Waka fica em silêncio. As ações já concluídas e as próximas execuções por horário não são afetadas.
- Um 👀 na sua mensagem mostra que a Waka está trabalhando nela. Ele some quando a resposta chega ou quando o pedido é interrompido ou falha.
- Se você fizer um pedido diretamente à Waka e o trabalho continuar após 30 segundos, poderá receber um único aviso breve, sem detalhes sobre a tarefa.
- Se a resposta da Waka para você terminar com uma pergunta, reaja com 👍 ou ✅ para dizer sim. Reações não aprovam ações. Use o cartão ou, para uma ação, responda diretamente à Waka na conversa original.
- Para ver dicas, envie apenas `help` em particular ou mencione @Waka e acrescente apenas `help` no grupo ou canal interno. As dicas e as boas-vindas seguem o idioma de resposta da equipe (inglês, chinês, português do Brasil ou alemão), com inglês como padrão.
- Em um canal ou grupo interno, os cartões de aprovação e o de login para uma conta da equipe ficam na própria conversa. Todos ali podem ler, mas só você pode responder. Os outros cartões chegam no seu chat privado com a Waka, com um aviso curto na conversa original e um link para abrir o cartão. O cartão de aprovação lista a conta, os destinatários, o assunto e a mensagem. Em mensagens longas, selecione **Mostrar texto completo**. Depois da decisão, o cartão mostra seu nome e o resultado. Se o cartão não chegar, envie uma mensagem privada à Waka. Se a Waka não conseguir mais verificar o acesso à conversa original, ela não enviará o aviso nem tentará reenviar o cartão pendente. Use o chat privado para contas pessoais.
- Administradores podem definir o [modelo padrão de um canal](model-selection.md) em **Apps de mensagens → Microsoft Teams → Gerenciar**. Muitas configurações também podem ser alteradas [pedindo à Waka](change-settings-in-chat.md).
- Crie uma [automação](scheduled-tasks.md) por horário onde quiser receber o resultado. O chat privado aceita automações pessoais. Canais e grupos internos aceitam automações da equipe, com entrega na discussão original ou em um lugar que você indicar.
- Se alguém de fora entrar depois da sua pergunta, a Waka responde a você no chat privado ou pede que você pergunte de novo por lá.
- A Waka também pode [ler e publicar em outros canais e grupos e escrever a colegas](teams-other-rooms.md).

Em um chat interno, administradores podem consultar a entrada automática, os aplicativos conectados em conversas externas e a leitura de arquivos compartilhados. Alterar essas opções ou desconectar o Teams só é possível em **Apps de mensagens → Microsoft Teams → Gerenciar**. Peça as listas em particular.

## Limites

Em conversas externas, mencione a Waka a cada pergunta e use apenas texto. Nos outros casos, a Waka envia um link para o chat privado. Avisos de progresso, `!stop`, anexos, perguntas sem menção, automações, memória, Docs e arquivos salvos estão indisponíveis. Aplicativos conectados ficam bloqueados até um admin ativar **Permitir apps conectados em conversas externas do Teams** em **Apps de mensagem**. Depois disso, a Waka usa só contas da equipe, APIs personalizadas e servidores MCP com **Permitir em canais externos** ativado. Alterações precisam da sua aprovação no chat privado.

Mesmo que você recuse o cartão no chat privado, a cópia fica no seu workspace pessoal. Para apagá-la, informe o nome do arquivo à Waka nesse chat. Downloads de grupos e canais expiram após sete dias. A Waka remove as cópias vencidas em entregas compartilhadas posteriores ou quando a equipe é excluída.

Em canais e grupos internos, a Waka pode ler a memória da equipe e guardar fatos para aquela conversa. As discussões de um mesmo canal compartilham a memória do canal. Quem usa apenas o Teams não tem memória pessoal. Para abrir o console, escolha [Continuar com Microsoft Teams](who-can-use-waka.md). Em uma conversa interna, você pode pedir à Waka para “organizar o que foi dito acima”. Ela usa até 20 mensagens recentes do grupo, da discussão ou, em uma nova publicação, das publicações anteriores do canal. A Waka guarda por 24 horas trechos das mensagens recebidas após a instalação e nunca os trata como instruções. Quando alguém entra no grupo, a Waka passa a usar só as mensagens posteriores. Editar ou excluir uma mensagem atualiza o trecho. Desconectar o Teams ou excluir a equipe da Waka apaga todos os trechos.

A Waka lê os arquivos na conversa privada sem salvá-los automaticamente no espaço de trabalho.

## Equívocos comuns

Conectar a organização Microsoft e baixar o pacote são etapas de configuração. Para conversar, a equipe também precisa ter acesso ao piloto, instalar o app do Teams e configurar o bot.
