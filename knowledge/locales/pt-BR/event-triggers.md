---
id: event-triggers
title: Configurar respostas a eventos de apps, webhooks e Slack
summary: Peça à Waka para responder a novos e-mails no Gmail, linhas de planilhas, pedidos ou mensagens do Slack. Confira a prévia e gerencie as respostas a eventos.
source: daf9673f2ed7
---

## O que faz

A Waka pode agir quando outro aplicativo enviar uma atualização ou alguém escrever no Slack. A origem indica onde acompanhar os eventos. Cada resposta define o que fazer. Por exemplo, a Waka pode destacar os pedidos que exigem uma ligação. Por padrão, quem criou a resposta recebe os resultados em uma conversa privada no **Chat na web**. Escolha **DM no Slack** para recebê-los em particular no Slack ou peça à Waka para alterar a entrega depois.

Escolha um de dois tipos para cada resposta:

- **Agente**: a Waka lê cada evento e decide o que dizer. Use quando for preciso avaliar a situação, como perceber um cliente insatisfeito. Cada evento consome créditos como um pedido normal.
- **Script**: um pequeno programa em Python confere cada evento, e você recebe o texto que ele gerar. Use para eventos frequentes com regras fixas, como pedidos acima de US$ 500. A Waka pode escrever o script para você. Nenhum modelo de IA é usado, por isso não há consumo de créditos.

## Disponibilidade e pré-requisitos

Conecte a conta em **Integrações**. Para apps como Gmail ou Notion, a página então sugere pedidos para abrir no chat na web. Ou peça no chat “Quando um cliente enviar um e-mail para meu Gmail, resuma a mensagem para mim”. Você também pode acompanhar novas linhas no Google Sheets ou alterações no Linear ou GitHub. As opções dependem do app e das suas permissões. Confira conta, evento, filtros e instruções antes de aprovar. Se a origem já existir, adicione outra resposta.

O Gmail envia o assunto e o ID da mensagem sem o corpo do e-mail. Escolha **Agente** para a Waka ler a mensagem por essa conta se tiver permissão. Um script só usa os campos enviados pelo app.

Para contas pessoais ou compartilhadas com algumas pessoas, use um chat privado. Só você vê e gerencia a resposta. Para contas de toda a equipe, todos veem a resposta, e quem a criou e os administradores podem gerenciá-la. Só quem criou recebe os resultados.

Use um chat interno em que você entrou ou vinculou sua conta. Quem usa a Waka só pelo Microsoft Teams não tem acesso a este recurso, porque os resultados chegam no chat na web. Para acompanhar o Slack, use um chat privado. Conecte o Slack e convide a Waka para o canal. Só você pode ver e gerenciar os canais que acompanha, mesmo que outra pessoa administre a equipe. Todos da equipe veem as respostas compartilhadas a webhooks, incluindo os scripts e os erros mais recentes. Quem as criou e os administradores podem gerenciá-las. Só quem criou a resposta vê o que o script enviou por último.

Conecte o Slack antes de escolher **DM no Slack**. A cada execução, a Waka verifica a conta do Slack de quem criou a resposta. Se a verificação falhar ou o Slack estiver desconectado, a entrega falhará. Ao abrir uma conversa, a Waka pode enviar primeiro o título da resposta.

## Como usar

1. Peça “Quando chegar um pedido, avise se a entrega levar mais de uma semana” ou “Acompanhe pedidos de orçamento em #vendas”. Para um script, peça “Escreva um script que me avise sobre pedidos acima de US$ 500 e ignore os demais”. Confira a origem e as instruções antes de aprovar. A aprovação mostra o script inteiro. Se ele for longo demais para o aplicativo de chat, a Waka pede que você continue no chat na web.
2. Para um webhook, abra o link de configuração no chat privado na web. Entre na conta e escolha **Mostrar credencial**. Copie os dados para o aplicativo de origem. Se ele não puder assinar as atualizações, peça um link com token compartilhado ao criar o webhook. Mantenha o endereço completo em sigilo.
3. Peça um teste com um pedido de exemplo. A prévia mostra a resposta ou o resultado do script sem enviar mensagens, acessar a internet nem alterar outros aplicativos. Um teste real exige aprovação.
4. Em **Tarefas agendadas**, escolha **Respostas a eventos**. **Nova resposta** cria ali uma resposta a webhook, inclusive com um script seu. Expanda uma linha para ler o script, conferir a última execução, pausar, retomar ou excluir. **Novo link de configuração** substitui o link anterior. Cada link funciona uma vez em até 30 minutos.
5. Ao escolher **Script**, abra **Testar script** antes de salvar. Edite o evento de exemplo em JSON e selecione **Executar prévia**. Em até 30 segundos, você verá a saída, um aviso de que o evento seria ignorado ou um erro do Python. A prévia não acessa a internet, envia mensagens, salva execuções nem consome créditos.
6. Se um script falhar, peça “Por que meu aviso de pedidos parou? Corrija e teste com um pedido de exemplo”. Aprove o script corrigido e depois retome a resposta.

## Limites

Alguns apps verificam a cada poucos minutos e só enviam novos itens após a primeira verificação. Cada entrega pode ter custo extra, mesmo com scripts. Uma tarefa agendada custa menos para um resumo diário. Pergunte à Waka por que parou ou veja o último evento e o erro na lista. Novos eventos voltam a ser processados quando o acesso retorna. Ao reconectar uma conta expirada, confira qual conta escolheu e retome cada uma das respostas a eventos pausadas. Se removeu a conexão, crie uma nova resposta. Pausar todas as respostas pausa a assinatura. Excluir a última encerra a assinatura.

Escolha um canal ou todos os canais permitidos que você pode ler. A Waka ignora robôs, mensagens diretas, canais compartilhados com outras empresas, canais com convidados e canais que não consegue verificar. Cada origem aceita até 240 atualizações por minuto. Cada equipe pode ter até 240 execuções na fila ou em andamento, incluindo até 10 execuções de script ao mesmo tempo e 30 por minuto.

Um script pode rodar por até 10 minutos a cada evento. Algumas instalações o interrompem antes. Ele roda sozinho em um espaço isolado, sem acesso aos seus arquivos, contas conectadas ou memória. Execuções reais podem acessar a internet, enquanto prévias rodam sem acesso à internet. Não coloque senhas em um script. O script pode ter até 16.000 caracteres e enviar até 8.000 por evento. Se ele não gerar texto, nada é enviado.

Após três falhas seguidas, a resposta é pausada. Um script que passa do tempo conta como falha, mas uma indisponibilidade temporária do sistema não pausa uma resposta saudável. Confira o erro e corrija o problema antes de retomar.

## Equívocos comuns

Excluir uma resposta apaga seu histórico e mantém as demais respostas da mesma origem. Um novo link permite ver a mesma credencial novamente. A credencial salva no aplicativo continua válida.

Um script segue as regras à risca. Ele não avalia o tom de uma mensagem nem usa as ferramentas da Waka. Para isso, escolha **Agente**. Para trocar o tipo, crie outra resposta e exclua a antiga.
