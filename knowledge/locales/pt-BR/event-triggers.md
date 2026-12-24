---
id: event-triggers
title: Configurar respostas a eventos de apps, webhooks, Slack e Teams
summary: Monitore páginas públicas e feeds e responda a novos e-mails, linhas de planilhas, pedidos ou mensagens do Slack e Teams. Confira e gerencie as respostas.
source: d236a81a9c3a
---

## O que faz

Peça “Acompanhe esta página e me avise se o preço mudar” ou envie um feed RSS ou Atom para receber novas publicações. Use um link público que funcione sem login nem JavaScript. A equipe vê o monitoramento. Aprove uma vez o endereço, o intervalo e o destino. Em seguida, a Waka avisa se a parte que interessa a você não aparece no que ela leu. A verificação é feita a cada hora por padrão. Escolha de 10 minutos (30 em algumas instalações) a 7 dias.

Uma página sem mudanças não gasta créditos, mesmo quando “há 5 minutos” avança. Um agente avalia todas as outras mudanças, o que consome créditos, e não envia nada se não for o que você pediu. Após 10 avaliações seguidas sem mensagem, você recebe um aviso privado. Verifique com menos frequência ou pare o monitoramento se estiver gastando demais. Três falhas de leitura seguidas também geram um aviso privado. Os dois avisos chegam ao chat na web, à DM do Slack vinculada e ao chat privado que você escolheu para os resultados. As verificações continuam. Se uma execução falhar, a próxima verificação informa a mudança de novo. Ao retomar, a versão atual só é o ponto de partida se a pausa foi feita por você.

A Waka pode reagir a atualizações de apps, webhooks e mensagens em canais do Slack e do Teams. A origem indica onde acompanhar os eventos. Cada resposta define o que fazer. Experimente “Quando fecharmos uma venda, publique um resumo em #sales”.

Escolha um de dois tipos para cada resposta:

- **Agente**: a Waka lê cada evento e decide o que dizer. Use quando for preciso avaliar a situação, como perceber um cliente insatisfeito. Cada evento consome créditos como um pedido normal.
- **Script**: um pequeno programa em Python confere cada evento, e só o texto gerado é enviado. Use para eventos frequentes com regras fixas, como pedidos acima de US$ 500. A Waka pode escrever o script para você. Nenhum modelo de IA é usado, por isso não há consumo de créditos.

## Disponibilidade e pré-requisitos

Conecte a conta em **Integrações**. Para apps como Gmail ou Notion, a página então sugere pedidos para abrir no chat na web. Ou peça no chat “Quando um cliente enviar um e-mail para meu Gmail, resuma a mensagem para mim”. Você também pode acompanhar novas linhas no Google Sheets ou alterações no Linear ou GitHub. As opções dependem do app e das suas permissões. Confira conta, evento, filtros e instruções antes de aprovar. Se a origem já existir, adicione outra resposta.

O Gmail envia o assunto e o ID da mensagem sem o corpo do e-mail. Escolha **Agente** para a Waka ler a mensagem por essa conta se tiver permissão. Um script só usa os campos enviados pelo app.

Para contas pessoais ou compartilhadas com algumas pessoas, use um chat privado. Só você vê e gerencia a resposta. Para contas de toda a equipe, todos veem a resposta, e quem a criou e os administradores podem gerenciá-la.

Use um chat interno em que você entrou ou vinculou sua conta. Quem usa a Waka só pelo Microsoft Teams não tem acesso a este recurso. Para acompanhar o Slack ou o Teams, use um chat privado. No Slack, faça a conexão e convide a Waka para o canal. No Teams, faça a conexão, adicione a Waka à equipe do Teams e use o mesmo e-mail na Waka e no Teams ou conecte sua conta Microsoft no seu perfil, se a opção aparecer. Só você pode ver e gerenciar os canais que acompanha, mesmo que outra pessoa administre a equipe. Todos da equipe veem as respostas compartilhadas a webhooks, incluindo os scripts e os erros mais recentes. Quem as criou e os administradores podem gerenciá-las. Só quem criou a resposta vê a última saída do script na lista.

Por padrão, os resultados vão para o chat em que você fez o pedido. No console, **Enviar resultados para** começa com **Chat na web**. Escolha sua DM no Slack, WhatsApp, Telegram, iMessage ou um canal do Slack do qual você e a Waka participem. Vincule os apps ausentes em **Apps de mensagens**. Para mudar, peça à Waka ou abra a resposta e escolha **Alterar destino**.

Todos no canal podem ler os resultados, inclusive mensagens privadas e dados da conta de origem. O agente pode consultar essa conta enquanto você tiver acesso. Suas outras contas pessoais, arquivos, notas e memórias ficam de fora. Em canais externos, aprove a prévia em particular antes da publicação, a menos que o envio automático esteja ativo. Uma pausa no espaço de trabalho bloqueia o envio.

Se a verificação de acesso falhar, a Waka interrompe o envio e avisa uma vez pelo chat na web e pela DM do Slack vinculada. Quando a janela de 24 horas do WhatsApp fechar, responda a um único aviso para receber os resultados pendentes em ordem, com seus títulos. Eles expiram em sete dias.

## Como usar

1. Peça “Quando chegar um pedido, avise se a entrega levar mais de uma semana” ou “Acompanhe pedidos de orçamento em #vendas”. Para um script, peça “Escreva um script que me avise sobre pedidos acima de US$ 500 e ignore os demais”. Confira a origem e as instruções antes de aprovar. A aprovação mostra o script inteiro. Se ele for longo demais para o aplicativo de chat, a Waka pede que você continue no chat na web.
2. Para um webhook, abra o link de configuração no chat privado na web. Entre na conta e escolha **Mostrar credencial**. Copie os dados para o aplicativo de origem. Se ele não puder assinar as atualizações, peça um link com token compartilhado ao criar o webhook. Mantenha o endereço completo em sigilo.
3. Peça um teste com um pedido de exemplo. A prévia mostra a resposta ou o resultado do script sem enviar mensagens, acessar a internet nem alterar outros aplicativos. Um teste real exige aprovação.
4. Em **Tarefas agendadas**, escolha **Respostas a eventos**. **Nova resposta** cria ali uma resposta a webhook, inclusive com um script seu. Expanda uma linha para ler o script, conferir a última execução, pausar, retomar ou excluir. **Novo link de configuração** substitui o link anterior. Cada link funciona uma vez em até 30 minutos.
5. Ao escolher **Script**, abra **Testar script** antes de salvar. Edite o evento de exemplo em JSON e selecione **Executar prévia**. Em até 30 segundos, você verá a saída, um aviso de que o evento seria ignorado ou um erro do Python. A prévia não acessa a internet, envia mensagens, salva execuções nem consome créditos.
6. Se um script falhar, peça “Por que meu aviso de pedidos parou? Corrija e teste com um pedido de exemplo”. Aprove o script corrigido e depois retome a resposta.

## Limites

Alguns apps verificam a cada poucos minutos e só enviam novos itens após a primeira verificação. Cada entrega pode ter custo extra, mesmo com scripts. Uma tarefa agendada custa menos para um resumo diário. Pergunte à Waka por que parou ou veja o último evento e o erro na lista. Novos eventos voltam a ser processados quando o acesso retorna. Ao reconectar uma conta expirada, confira qual conta escolheu e retome cada uma das respostas a eventos pausadas. Se removeu a conexão, crie uma nova resposta. Pausar todas as respostas pausa a assinatura. Excluir a última encerra a assinatura.

No Slack, escolha um canal ou todos os canais permitidos que você pode ler. No Teams, cada origem acompanha um canal padrão, incluindo as respostas. Edições, exclusões, chats em grupo e reuniões não contam. Desconectar o Teams exclui essas respostas a eventos. Não peça que a resposta publique no mesmo canal por uma conta conectada, ou ela será acionada de novo. A Waka ignora robôs, mensagens diretas, canais compartilhados com outras empresas, canais com convidados e canais que não consegue verificar. Cada origem aceita até 240 atualizações por minuto. Cada equipe pode ter até 240 execuções na fila ou em andamento, incluindo até 10 execuções de script ao mesmo tempo e 30 por minuto.

Um script pode rodar por até 10 minutos a cada evento, ou 30 segundos ao acompanhar uma página. Algumas instalações o interrompem antes. Ele roda sozinho em um espaço isolado, sem acesso aos seus arquivos, contas conectadas ou memória. Execuções reais podem acessar a internet, enquanto prévias rodam sem acesso à internet. Não coloque senhas em um script. O script pode ter até 16.000 caracteres e enviar até 8.000 por evento. Se ele não gerar texto, nada é enviado.

Após três falhas seguidas, a resposta independente é pausada. Um script que passa do tempo conta como falha, mas uma indisponibilidade temporária do sistema não pausa uma resposta saudável. Confira o erro e corrija o problema antes de retomar.

## Equívocos comuns

Excluir uma resposta apaga seu histórico e mantém as demais respostas da mesma origem. Um novo link permite ver a mesma credencial novamente. A credencial salva no aplicativo continua válida.

Um script segue as regras à risca. Ele não avalia o tom de uma mensagem nem usa as ferramentas da Waka. Para isso, escolha **Agente**. Para trocar o tipo, crie outra resposta e exclua a antiga. O endereço e o intervalo de um monitoramento não mudam. Para usar outros, peça à Waka para criá-lo de novo e exclua o antigo.
