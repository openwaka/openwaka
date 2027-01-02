---
id: event-triggers
title: Automações que respondem a apps, webhooks, Slack e Teams
summary: Peça à Setall para responder a novos e-mails no Gmail, linhas de planilhas, pedidos ou mensagens do Slack e do Teams. Confira a prévia e gerencie cada automação.
---

## O que faz

Uma [automação](scheduled-tasks.md) pode começar quando algo acontece: uma atualização de app, um webhook, uma [página que mudou](watch-pages.md) ou uma mensagem em um canal do Slack ou do Teams. A origem indica onde acompanhar os eventos, e suas instruções definem o que fazer. Experimente “Quando fecharmos uma venda, publique um resumo em #sales”.

Escolha um de dois tipos:

- **Agente**: a Setall lê cada evento e decide o que dizer. Use quando for preciso avaliar a situação, como perceber um cliente insatisfeito. Execuções e prévias consomem créditos como um pedido normal.
- **Script**: um pequeno programa em Python confere cada evento, e só o texto gerado é enviado. Use para eventos frequentes com regras fixas, como pedidos acima de US$ 500. A Setall pode escrever o script para você. Nenhum modelo de IA é usado, por isso não há consumo de créditos.

Todos os remetentes de uma automação de webhook compartilham a [memória da tarefa](memory.md) do agente por destino. Defina regras nas instruções. A memória serve para formatos e unidades dos campos, nunca para dados de clientes.

## Disponibilidade e pré-requisitos

Conecte a conta em **Integrações**. Para apps como Gmail ou Notion, a página então sugere pedidos para abrir no chat na web. Ou peça no chat “Quando um cliente enviar um e-mail para meu Gmail, resuma a mensagem para mim”. Você também pode acompanhar novas linhas no Google Sheets ou alterações no Linear ou GitHub. As opções dependem do app e das suas permissões. Confira conta, evento, filtros e instruções antes de aprovar. Se a origem já existir, adicione outra automação a ela.

O Gmail envia o assunto e o ID da mensagem sem o corpo do e-mail. Escolha **Agente** para a Setall ler a mensagem por essa conta se tiver permissão. Um script só usa os campos enviados pelo app.

Para contas pessoais ou compartilhadas com algumas pessoas, use um chat privado. Só você vê e gerencia a automação. Para contas de toda a equipe, todos veem a automação, e quem a criou e os administradores podem gerenciá-la.

Use um chat interno em que você entrou ou vinculou sua conta. Para acompanhar o Slack ou o Teams, use um chat privado. No Slack, faça a conexão e convide a Setall para o canal. No Teams, faça a conexão, adicione a Setall à equipe do Teams e use o mesmo e-mail na Setall e no Teams ou conecte sua conta Microsoft no seu perfil, se a opção aparecer. Só você pode ver e gerenciar os canais que acompanha, mesmo que outra pessoa administre a equipe. Todos da equipe veem as automações compartilhadas de webhooks, incluindo os scripts e os erros mais recentes. Quem as criou e os administradores podem gerenciá-las. Só quem criou a automação vê a última saída do script.

Por padrão, os resultados vão para o chat em que você fez o pedido. Ao criar um webhook, escolha um chat privado existente do Teams ou um canal padrão interno. Cada resultado inicia uma publicação. Para responder em uma conversa ou usar um chat em grupo, peça à Setall ali. No console, **Enviar resultados para** começa com **Chat na web**. Escolha sua DM no Slack, WhatsApp, Telegram, iMessage ou um canal do Slack do qual você e a Setall participem. Vincule os apps ausentes em **Apps de mensagens**. Para mudar, quem criou a automação pede à Setall ou escolhe **Alterar destino** no menu dela. Quem usa a Setall só pelo Teams não recebe DMs do Slack. Se a opção “Continuar com Microsoft Teams” não estiver ativa, essa pessoa recebe os resultados apenas no Teams e pede a um administrador que abra o link de configuração do webhook.

Todos no canal ou no grupo podem ler os resultados, inclusive mensagens privadas e dados da conta de origem. O agente pode consultar essa conta enquanto você tiver acesso. Suas outras contas pessoais, arquivos, notas e memórias ficam de fora. Canais e grupos do Teams recebem só automações da equipe, e nada enquanto houver alguém de fora. Em canais externos do Slack, aprove a prévia em particular antes da publicação, a menos que o envio automático esteja ativo. Uma pausa no espaço de trabalho bloqueia o envio.

Para enviar avisos de um aplicativo a um canal externo do Slack, use uma conta da equipe liberada para canais externos. Resultados de contas pessoais e de monitoramentos privados ficam na equipe. O Setall verifica a permissão antes de enviar, mesmo com o envio automático ativado.

Se a verificação de acesso falhar, a Setall interrompe o envio e avisa uma vez pelo chat na web e pela DM do Slack vinculada. Se os resultados vão para o Teams, avisa também no seu chat privado de lá. Quando a janela de 24 horas do WhatsApp fechar, responda a um único aviso para receber os resultados pendentes em ordem, com seus títulos. Eles expiram em sete dias.

## Como usar

1. Peça “Quando chegar um pedido, avise se a entrega levar mais de uma semana” ou “Acompanhe pedidos de orçamento em #vendas”. Para um script, peça “Escreva um script que me avise sobre pedidos acima de US$ 500 e ignore os demais”. Confira a origem e as instruções antes de aprovar. A aprovação mostra o script inteiro. Se ele for longo demais para o aplicativo de chat, a Setall pede que você continue no chat na web.
2. Para um webhook, abra o link de configuração no seu chat privado com a Setall. Entre na conta e escolha **Mostrar credencial**. Copie os dados para o aplicativo de origem. Se ele não puder assinar as atualizações, peça um link com token compartilhado ao criar o webhook. Mantenha o endereço completo em sigilo.
3. Peça um teste com um pedido de exemplo. A prévia mostra a resposta ou o resultado do script sem enviar mensagens, acessar a internet nem alterar outros aplicativos. Prévias de agente consomem créditos; prévias de script não. Um teste real exige aprovação.
4. Em **Automações**, escolha **Nova automação** e depois **Webhook** para criar uma que começa com um webhook, inclusive com um script seu. Abra uma linha para ler o script e conferir a última execução. No menu dela, pause, retome ou exclua. **Novo link de configuração** substitui o link anterior. Cada link funciona uma vez em até 30 minutos.
5. Ao escolher **Script**, abra **Testar script** antes de salvar. Edite o evento de exemplo em JSON e selecione **Executar prévia**. Em até 30 segundos, você verá a saída, um aviso de que o evento seria ignorado ou um erro do Python. A prévia não acessa a internet, envia mensagens, salva execuções nem consome créditos.
6. Se um script falhar, peça “Por que meu aviso de pedidos parou? Corrija e teste com um pedido de exemplo”. Aprove o script corrigido e depois retome a automação.

Escolha o destino dos resultados. A equipe vê a automação e as instruções. Para usar uma integração, indique o app, a ação e o destinatário. Só é possível usar contas da equipe. Ações que exigem aprovação são ignoradas.

Em uma meta privada, peça à Setall para acompanhar um webhook diretamente. Compartilhe um exemplo sem credenciais. Para acompanhar o envio de um pedido, confira o número e o evento no cartão. A meta recebe os valores correspondentes e alguns IDs. Para ler a mensagem inteira, use uma automação.

Depois de salvar, abra o link de configuração em particular e revele a credencial. Copie o exemplo em Python 3 com ou sem a chave. Mantenha a chave em segredo. Executar o exemplo dispara a automação e pode gastar créditos. Confira o recebimento e o resultado na automação. Use um novo ID por evento, exceto ao reenviar o mesmo evento. As metas ignoram repetições do mesmo ID por 24 horas. Sem ID, só ignoram mensagens idênticas por 10 minutos. Mudar apenas a hora do envio já conta como novo evento.

Se **Metas** também incluir automações, concluir um monitoramento no chat o coloca em pausa. Você pode retomá-lo depois.

## Limites

Alguns apps verificam a cada poucos minutos e só enviam novos itens após a primeira verificação. Cada entrega pode ter custo extra, mesmo com scripts. Para um resumo diário, um horário fixo custa menos. Pergunte à Setall por que parou ou abra a automação para ver o último evento e o erro. Novos eventos voltam a ser processados quando o acesso retorna. Ao reconectar uma conta expirada, confira qual conta escolheu e retome cada automação pausada. Se removeu a conexão, crie uma nova automação. Pausar todas as automações pausa a assinatura. Excluir a última encerra a assinatura.

No Slack, escolha um canal ou todos os canais permitidos que você pode ler. No Teams, cada origem acompanha um canal padrão, incluindo as respostas. Edições, exclusões, chats em grupo e reuniões não contam. Desconectar o Teams exclui essas automações. Não peça que a automação publique no mesmo canal por uma conta conectada, ou ela será acionada de novo. A Setall ignora robôs, mensagens diretas, canais compartilhados com outras empresas, canais com convidados e canais que não consegue verificar. Cada origem aceita até 240 atualizações por minuto. Cada equipe pode ter até 240 execuções na fila ou em andamento, incluindo até 10 execuções de script ao mesmo tempo e 30 por minuto.

Um script pode rodar por até 10 minutos a cada evento. Algumas instalações o interrompem antes. Ele roda sozinho em um espaço isolado, sem acesso aos seus arquivos, contas conectadas ou memória. Execuções reais podem acessar a internet, enquanto prévias rodam sem acesso à internet. Não coloque senhas em um script. O script pode ter até 16.000 caracteres e enviar até 8.000 por evento. Se ele não gerar texto, nada é enviado. Se o ambiente isolado retornar mais de 64 KiB de texto e erros somados, a execução termina sem enviar mensagem.

Após três falhas seguidas, a automação é pausada, e a Setall avisa em particular quem a criou. Um script que passa do tempo conta como falha, mas uma indisponibilidade temporária do sistema não pausa uma automação saudável. Confira o erro e corrija o problema antes de retomar. Pausar de novo zera a contagem de falhas e mantém o erro. Durante a pausa, resultados atrasados não alteram a contagem.

## Equívocos comuns

Excluir uma automação apaga seu histórico e mantém as demais da mesma origem. Um novo link permite ver a mesma credencial novamente. A credencial salva no aplicativo continua válida.

Um script segue as regras à risca. Ele não avalia o tom de uma mensagem nem usa as ferramentas da Setall. Para isso, escolha **Agente**. Para trocar o tipo, crie outra automação e exclua a antiga.
