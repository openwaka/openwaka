---
id: connected-accounts
title: Contas privadas, compartilhadas e da equipe
summary: Use uma conta conectada só você, compartilhe com pessoas específicas ou abra para toda a equipe; um serviço pode ter várias contas nomeadas, e você pode conectar ou desconectar no chat.
source: e345512a0d20
---

## O que faz

Toda conta conectada pertence à sua equipe. Ela pode ser usada por:

- **Somente eu** (privada). Qualquer membro pode adicionar uma. Ninguém mais consegue vê-la, nem os admins.
- **Pessoas específicas** (compartilhada). O titular escolhe até 50 pessoas, que podem usá-la em chats diretos e nas próprias tarefas agendadas pessoais. Outros membros e admins não a veem. O titular pode mudar a lista quando quiser, e o acesso termina na hora.
- **Toda a equipe** (da equipe). Todos os membros e as tarefas agendadas da equipe podem usá-la. Admins podem adicionar uma, e qualquer membro pode transformar a própria conta em conta da equipe.

O titular gerencia uma conta privada ou compartilhada: acesso, nome, login e permissões das ferramentas. Os admins gerenciam as contas da equipe. Quem adicionou uma também a gerencia, até que um admin a reconecte. Mudar quem pode usar a conta mantém as permissões das ferramentas.

Um serviço pode ter várias contas, por exemplo duas lojas. Cada uma tem um nome de 1 a 40 caracteres, único para aquele serviço na equipe. A Waka usa o nome para escolher a conta certa.

## Disponibilidade e pré-requisitos

Em **Integrações**, as abas **Todas** e **Conectadas** mostram um cartão por serviço. O cartão mostra separadamente quantas contas da equipe, compartilhadas e privadas estão ativas. Abra o serviço para ver o status de cada conta e quem a adicionou ou compartilhou. Os totais dos grupos **Equipe**, **Compartilhado** e **Privado** também incluem contas com status **Reconectando** ou **Sessão expirada**.

Você pode mudar uma conta da equipe que gerencia de volta para **Somente eu** ou **Pessoas específicas**. Ela passa a ser sua, e o uso em canais externos termina. Onde as permissões externas estiverem ativadas para a equipe, só admins podem abrir a aba **Acesso** de uma conta da equipe em Integrações e ativar **Permitir em canais externos** (desativado por padrão); contas liberadas exibem o selo **External**. Desative ali mesmo ou pelo chat.

## Como usar

- Diga o nome da conta quando fizer diferença: "publique isto na conta da loja da UE".
- Para mudar quem pode usar sua conta, abra-a em Integrações e escolha uma opção em **Acesso**. Em **Pessoas específicas**, busque por nome ou e-mail, selecione as pessoas e salve, ou peça à Waka em uma conversa direta para adicioná-las. Em **Toda a equipe**, confirme com **Compartilhar com toda a equipe**. Você e os admins podem mudar isso quando quiserem.
- Uma conta compartilhada com você mostra de quem ela é. Você pode ver as permissões das ferramentas. **Remover da minha lista**, ou um pedido em uma conversa direta, encerra seu acesso.
- Se mais de uma conta servir e a escolha fizer diferença, a Waka pergunta qual usar.
- Chats diretos podem usar os três tipos. Salas internas verificadas do Slack usam só contas da equipe; se um admin desativar **Contas da equipe nos canais do Slack**, elas usam apenas as contas privadas de quem perguntou. [Canais do Slack Connect](channel-slack.md) habilitados usam só contas da equipe com o selo **External**, e nenhuma quando essa opção está desativada. Salas não verificadas não têm acesso.
- Abra a conta em Integrações para renomear, reconectar ou desconectar. A conta continua funcionando com o novo nome. No chat, peça à Waka para renomear até 20 contas que você gerencia no mesmo serviço ou para desconectar uma delas e confirme. Desconectar remove a conta e os dados dela nos [sites](sites.md).

Se a Waka não encontrar o serviço, confira o nome em Integrações. Reconecte ali ou no chat as contas que você gerencia. Para as outras, a Waka diz quem pode fazer isso e não envia link de login. Se a única conta do tipo escolhido expirou, a Waka a reconecta com o mesmo nome e acesso, a menos que você peça outra. Se várias expiraram, indique qual deseja reconectar. Conclua o login em andamento em até uma hora.

Se um relatório exigir o ID do projeto, a Waka pode indicar o que falta antes de consultar o serviço. Se faltar permissão, escolha uma conta com acesso ou reconecte em Integrações uma que você gerencia. Nos outros casos, peça ao titular ou, para uma conta da equipe, a um administrador. Se a equipe usa um aplicativo próprio para entrar nesse serviço, antes de reconectar a conta, peça a um administrador que habilite a permissão necessária nas configurações de conexão do serviço em Integrações.

## Limites

- Contas compartilhadas nunca funcionam em canais do Slack, chats em grupo ou tarefas agendadas da equipe, nem para o titular. Suas tarefas agendadas pessoais podem usar suas contas e as compartilhadas com você. A Waka verifica isso a cada execução.
- Em grupos e canais internos do [Teams](channel-teams.md), use contas já conectadas pela equipe. Entre pelo chat privado. As tarefas agendadas nesses locais também podem usá-las. Conversas externas usam só contas com o selo **External**, se um admin permitir.
- A Waka nunca troca sozinha para outro tipo de conta. Se não houver conta disponível do tipo que você pediu, ela pergunta antes de usar uma diferente.
- Em **Integrações**, abra a conta e escolha **Ferramentas**. Pesquise e ajuste uma ou todas de uma vez. **Restaurar padrões** remove as personalizações. Por padrão, envios, convites e ações destrutivas pedem aprovação. Um evento privado pode ser automático e ainda exigir aprovação ao incluir convidados.
- **Desativar** bloqueia a ferramenta em todos os lugares. **Perguntar** exige aprovação até para ler. **Auto** permite ações individuais sem perguntar, inclusive em tarefas agendadas. Lotes ainda exigem revisão.
- No chat privado do Teams ou em um chat interno verificado de outro app, pergunte “Quais ferramentas podem rodar na conta da loja?” ou peça “Desative os reembolsos na conta da loja da equipe”. Só quem gerencia a conta pode mudar as configurações. Confira e aprove as mudanças no chat.
- Remover um membro da equipe remove as contas privadas e compartilhadas dele e o acesso dele às contas de outras pessoas. Excluir a equipe remove todas as contas dela.

## Equívocos comuns

- "Um admin pode usar minha conta privada ou compartilhada." Só você e as pessoas que você escolher podem vê-la ou usá-la.
- "Se minha conta privada expirar, a Waka usa a conta da equipe no lugar." A Waka não troca sozinha para outro tipo de conta; ela pergunta antes.
- "As pessoas podem alterar uma conta que eu compartilho." Elas só podem usá-la ou removê-la da própria lista.
- "Um admin pode transformar minha conta em conta da equipe." Só você pode.
- "Compartilhar com toda a equipe entrega minha conta aos admins." Você continua gerenciando a conta, a menos que um admin a reconecte ou a torne dele.
- "Qualquer membro pode corrigir uma conta da equipe expirada." Só quem gerencia a conta pode reconectá-la.
