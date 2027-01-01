---
id: connected-accounts
title: Contas privadas, compartilhadas e da equipe
summary: Use uma conta conectada só você, compartilhe com pessoas específicas ou abra para toda a equipe; um serviço pode ter várias contas nomeadas, e você pode conectar ou desconectar no chat.
---

## O que faz

Toda conta conectada pertence à sua equipe. Ela pode ser usada por:

- **Somente eu** (privada). Qualquer membro pode adicionar uma. Ninguém mais consegue vê-la, nem os admins.
- **Pessoas específicas** (compartilhada). O titular escolhe até 50 pessoas. Os demais, até admins, não a veem. A remoção do acesso é imediata.
- **Meu departamento** (compartilhada). Quem um admin confirmou no departamento pode [ler com ela](department-accounts.md), só em conversas privadas.
- **Toda a equipe** (da equipe). Todos os membros e as automações da equipe podem usá-la. Qualquer membro pode adicionar uma ou transformar a própria conta em conta da equipe.

O titular gerencia uma conta privada ou compartilhada: acesso, nome, login e permissões das ferramentas. Os admins gerenciam as contas da equipe. Quem adicionou uma também a gerencia, até que um admin a reconecte. Mudar quem pode usar a conta mantém as permissões das ferramentas.

Um serviço pode ter várias contas, por exemplo duas lojas. Cada uma tem um nome de 1 a 40 caracteres, único para aquele serviço na equipe. A Setall usa o nome para escolher a conta certa.

## Disponibilidade e pré-requisitos

Ao voltar, você vê as contas e o total anteriores em **Conectadas** (**Adicionados** na prévia) até a atualização terminar. Se a lista de contas de redes sociais ou de anúncios estiver incompleta, o total fica oculto.

Em **Integrações**, **Todas** e **Conectadas** contam contas ativas por serviço e tipo. Abra o serviço para ver o status e quem adicionou ou compartilhou cada conta. Totais por grupo incluem **Reconectando** e **Sessão expirada**.

Ao mudar uma conta da equipe que gerencia para uma das três primeiras opções, ela vira sua e perde acesso externo. Com permissões externas, só admins podem ativar ou desativar **Permitir em canais externos** pelo chat ou em **Acesso** (padrão desligado, selo **External**).

## Como usar

- Ao conectar ou reconectar, confira o nome da equipe. Se estiver usando a conta de outra pessoa na Setall, troque de conta primeiro.
- Diga o nome da conta quando fizer diferença: "publique isto na conta da loja da UE".
- Se o Gmail puder trocar o remetente solicitado pelo endereço da conta, a Setall informa esse endereço e pede que você escolha antes da aprovação. Você pode confirmar que o endereço solicitado é um alias verificado.
- Em **Acesso**, selecione colegas por nome ou e-mail e salve, ou peça por DM. Confirme **Toda a equipe** com **Compartilhar com toda a equipe**. Você e os admins podem mudar isso.
- Uma conta compartilhada com você mostra de quem ela é. Você pode ver as permissões das ferramentas. **Remover da minha lista**, ou um pedido em uma conversa direta, encerra o acesso dado a você pelo nome.
- Se mais de uma conta servir e a escolha fizer diferença, a Setall pergunta qual usar.
- Chats diretos aceitam todos os tipos. Em canais internos verificados e DMs de grupo do Slack, diga “minha caixa de entrada” para usar sua conta ou uma compartilhada com você. Sem indicação, a Setall prefere a conta da equipe e usa a sua se for a única opção. O [Slack Connect](channel-slack.md) permite apenas contas da equipe **External**. Salas não verificadas ficam sem acesso.
- Em Integrações, renomeie, reconecte ou desconecte. No chat, renomeie até 20 por serviço ou desconecte uma, com sua aprovação. Gerencie contas pessoais e permissões por DM. Renomear mantém o acesso. Desconectar remove a conta e seus dados em [sites](sites.md).

Confira o serviço em Integrações. Reconecte contas que gerencia ali ou no chat. Para outras, a Setall diz quem pode e dá o link da página. Uma única conta expirada mantém nome e acesso, salvo pedido de outra. Se várias expiraram, escolha uma. Conclua o login em uma hora. Se só alguns itens do pedido precisam de uma conta não conectada, a Setall entrega os outros primeiro e depois oferece a conexão. Conecte os serviços de mensagens em Apps de mensagens. Se uma [conexão de chat antiga](old-chat-connections.md) em Integrações expirar, não será possível entrar novamente. Depois de desconectá-la, não será possível adicioná-la de novo. A página Apps de mensagens não restaura essa conexão.

A Setall pode pedir dados como o ID do projeto. Se faltar uma permissão, a Setall pode enviar um link de login ou dizer quem pode ajudar.

Entrar de novo não concede uma permissão que o app não pede. Peça o conteúdo à Setall para fazer a alteração por conta própria ou peça a um admin que habilite a permissão no app da equipe. Nesse caso, adicione a conta de novo.

Em particular, peça para retirar uma pessoa, compartilhar sua conta com toda a equipe ou tornar pessoal uma conta de equipe que você gerencia. Administradores podem liberar o uso externo no chat. Confira antes quem terá acesso. Pela Setall, essas pessoas veem tudo o que há na conta: em um e-mail, também códigos de acesso e mensagens de redefinição de senha; no [SharePoint](sharepoint.md), todos os sites que você pode abrir.

## Limites

- Em cada conversa do Slack, confirme o primeiro uso de cada conta pessoal, até para ler. Conectar a conta naquela conversa já libera a leitura. Todos no canal veem o resultado. Nomes só aparecem para escolher entre contas. O cartão identifica quem compartilhou a conta. Depois valem as regras da ferramenta.
- Automações pessoais verificam o acesso às suas contas e às compartilhadas com você a cada execução. Automações da equipe não as usam. Dessas contas, as iniciadas por um evento que publicam em um canal leem só a de origem.
- Em grupos e canais internos do [Teams](channel-teams.md), você pode conectar e usar contas da equipe. As automações nesses locais também podem usá-las. Conversas externas usam só contas com o selo **External**, se um admin permitir.
- A Setall nunca troca sozinha para outro tipo de conta. Se não houver conta disponível do tipo que você pediu, ela pergunta antes de usar uma diferente.
- Em **Integrações**, abra a conta e escolha **Ferramentas**. Pesquise e ajuste uma ou todas de uma vez. **Restaurar padrões** remove as personalizações. Nas ferramentas sem ajuste próprio, a Setall decide [quando perguntar](approval-modes.md): em um convite da agenda, sim; em um evento privado, não.
- **Desativar** bloqueia. **Perguntar** sempre exige aprovação, exceto em [etapas aprovadas antes](automation-approvals.md). **Auto** executa o que você pede, também em automações. Lotes, contas pessoais ainda não aprovadas na conversa do Slack e ações que você quer [aprovar antes](approvals.md) exigem aprovação.
- Em chat interno verificado, peça “Desative reembolsos na loja da equipe”. Só quem gerencia a conta pode aprovar mudanças.
- Remover um membro da equipe remove as contas privadas e compartilhadas dele e o acesso dele às contas de outras pessoas. Excluir a equipe remove todas as contas dela.

## Equívocos comuns

- "Um admin pode usar minha conta privada ou compartilhada." Só você e com quem você compartilha podem.
- "Se minha conta privada expirar, a Setall usa a conta da equipe no lugar." A Setall não troca sozinha para outro tipo de conta; ela pergunta antes.
- "As pessoas podem alterar uma conta que eu compartilho." Elas só podem usá-la ou removê-la da própria lista.
- "Um admin pode transformar minha conta em conta da equipe." Só você pode.
- "Compartilhar com toda a equipe entrega minha conta aos admins." Você continua gerenciando a conta, a menos que um admin a reconecte ou a torne dele.
- "Qualquer membro pode corrigir uma conta da equipe expirada." Só quem gerencia a conta pode reconectá-la.
