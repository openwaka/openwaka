---
id: event-triggers
title: Responder a webhooks, mensagens do Slack e aplicativos conectados
summary: A Waka ou um pequeno script age quando chega um pedido, um e-mail, um comentário em arquivo ou uma mensagem no Slack. Veja uma prévia, escolha o destino e corrija falhas.
source: e53d0295f411
---

## O que faz

A Waka pode agir quando outro aplicativo enviar uma atualização, alguém escrever no Slack ou algo novo aparecer em um aplicativo conectado. A origem indica onde acompanhar os eventos. Cada resposta define o que fazer. Por exemplo, a Waka pode destacar os pedidos que exigem uma ligação.

Estes aplicativos conectados podem acionar uma resposta:

- **Gmail**: novos e-mails, ou só os que correspondem a uma busca do Gmail.
- **Google Drive**: comentários, respostas e edições, em todos os arquivos ou em um que você indicar.
- **Linear**: atualizações de issues, ou só as de uma equipe.
- **GitHub**: suas notificações, ou só as de um repositório.

O resultado chega somente a quem criou a resposta, no chat privado na web ou na própria mensagem direta do Slack.

Escolha um de dois tipos para cada resposta:

- **Agente**: a Waka lê cada evento e decide o que dizer. Use quando for preciso avaliar a situação, como perceber um cliente insatisfeito. Cada evento consome créditos como um pedido normal.
- **Script**: um pequeno programa em Python confere cada evento, e você recebe o texto que ele gerar. Use para eventos frequentes com regras fixas, como pedidos acima de US$ 500. A Waka pode escrever o script para você. Nenhum modelo de IA é usado, por isso não há consumo de créditos.

## Disponibilidade e pré-requisitos

Use um chat interno em que você entrou ou vinculou sua conta. Para acompanhar o Slack ou usar sua conta privada, use um chat privado. Conecte o Slack e convide a Waka para o canal. Para outro aplicativo, primeiro [conecte a conta](connected-accounts.md). Só você pode ver e gerenciar os canais do Slack que acompanha e as respostas das suas contas privadas, mesmo que outra pessoa administre a equipe. Todos da equipe veem as respostas a webhooks e a contas da equipe, incluindo os scripts e os erros mais recentes. Quem as criou e os administradores podem gerenciá-las. Só quem criou a resposta vê o que o script enviou por último.

## Como usar

1. Peça “Quando chegar um pedido, avise se a entrega levar mais de uma semana”, “Acompanhe pedidos de orçamento em #vendas” ou “Avise no Slack quando alguém me mencionar em um comentário na tabela de preços”. Para um script, peça “Escreva um script que me avise sobre pedidos acima de US$ 500 e ignore os demais”. Confira a origem e as instruções antes de aprovar. A Waka testa o script antes, e a aprovação o mostra por inteiro. Se ele for longo demais para o aplicativo de chat, a Waka pede que você continue no chat na web.
2. Para um webhook, abra o link de configuração no chat privado na web. Entre na conta e escolha **Mostrar credencial**. Copie os dados para o aplicativo de origem. Se ele não puder assinar as atualizações, peça um link com token compartilhado ao criar o webhook. Mantenha o endereço completo em sigilo.
3. Peça um teste com um pedido de exemplo. A prévia mostra a resposta ou o resultado do script sem enviar mensagens, acessar a internet nem alterar outros aplicativos. Um teste real exige aprovação.
4. Em **Tarefas agendadas**, escolha **Respostas a eventos**. **Nova resposta** cria ali uma resposta a webhook. Em **Testar script**, escolha **Executar prévia** para testar um script seu com um exemplo. Escolha **DM no Slack** ou **Chat na web** como destino dos resultados. Expanda uma linha para ler o script, conferir a última execução, pausar, retomar ou excluir. **Novo link de configuração** substitui o link anterior. Cada link funciona uma vez em até 30 minutos.
5. Se um script falhar, peça “Por que meu aviso de pedidos parou? Corrija e teste com um pedido de exemplo”. Aprove o script corrigido e depois retome a resposta.

## Limites

A Waka verifica os aplicativos conectados cerca de uma vez por minuto e avisa só sobre o que for novo depois da criação da resposta, até 20 itens por vez. O que acontece durante uma pausa é ignorado. O Google Drive informa alguns comentários com atraso ou não os informa, por isso indique o arquivo se os comentários forem importantes.

No Slack, escolha um canal ou todos os canais permitidos que você pode ler. A Waka ignora robôs, mensagens diretas, canais compartilhados com outras empresas, canais com convidados e canais que não consegue verificar. Cada origem aceita até 240 atualizações por minuto. Cada equipe pode ter até 240 execuções na fila ou em andamento, incluindo até 10 execuções de script ao mesmo tempo e 30 por minuto.

Um script pode rodar por até 10 minutos a cada evento. Algumas instalações o interrompem antes. Ele roda sozinho em um espaço isolado, sem acesso aos seus arquivos, contas conectadas ou memória. Execuções reais podem acessar a internet, enquanto prévias rodam sem acesso à internet. Não coloque senhas em um script. O script pode ter até 16.000 caracteres e enviar até 8.000 por evento. Se ele não gerar texto, nada é enviado.

Após três falhas seguidas, a resposta é pausada. Um script que passa do tempo conta como falha, mas uma indisponibilidade temporária do sistema não pausa uma resposta saudável. Confira o erro e corrija o problema antes de retomar. Se o acesso de uma conta conectada expirar, reconecte-a e a resposta continuará. Para receber resultados no Slack, sua conta do Slack precisa ter o mesmo e-mail da sua conta da Waka.

## Equívocos comuns

Excluir uma resposta apaga seu histórico e mantém as demais respostas da mesma origem. Desconectar uma conta exclui as respostas dela. Um novo link permite ver a mesma credencial novamente. A credencial salva no aplicativo continua válida.

Um script segue as regras à risca. Ele não avalia o tom de uma mensagem nem usa as ferramentas da Waka. Para isso, escolha **Agente**. Para trocar o tipo, crie outra resposta e exclua a antiga.
