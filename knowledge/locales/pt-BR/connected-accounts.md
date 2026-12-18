---
id: connected-accounts
title: Contas privadas e da equipe
summary: Contas conectadas são privadas de um membro ou compartilhadas com a equipe; um serviço pode ter várias contas nomeadas, e você pode conectar ou desconectar no chat.
source: d667b883eb50
---

## O que faz

Toda conta conectada pertence à sua equipe e é privada ou compartilhada:

- Contas privadas. Qualquer membro pode adicionar uma. Só esse membro pode usá-la, e só ele pode reconectar, renomear ou desconectar a conta. Ninguém mais na equipe consegue vê-la, nem os admins.
- Contas da equipe. Só admins podem adicioná-las. Todos os membros podem usá-las, assim como as tarefas agendadas da equipe. Só admins reconectam, renomeiam ou desconectam essas contas.

Um serviço pode ter várias contas, por exemplo duas lojas. Cada uma tem um nome de 1 a 40 caracteres, único para aquele serviço na equipe, considerando contas privadas e da equipe. A Waka usa o nome para escolher a conta certa.

## Disponibilidade e pré-requisitos

As contas são gerenciadas na página "Integrações" do console web, na lista "Contas" de cada serviço. A lista mostra o escopo de cada conta, quem a adicionou e o status: "Ativa", "Reconectando" ou "Sessão expirada".

Admins também podem mudar uma conta que conseguem ver entre privada e da equipe: um admin pode transformar a própria conta privada em conta da equipe, ou transformar uma conta da equipe na própria conta privada (ao mudar de equipe para privada, o acesso em canais externos é desativado automaticamente). Um admin não pode converter a conta privada de outro membro, porque admins não a veem; para compartilhar o mesmo serviço com a equipe, o admin adiciona uma conta da equipe separada. Onde as permissões externas do Slack Connect estiverem ativadas para a equipe, admins podem abrir a aba **Acesso** de uma conta da equipe em Integrações e ativar **Permitir em canais externos** (desativado por padrão); contas liberadas exibem o selo **External**.

## Como usar

- Diga o nome da conta quando fizer diferença: "publique isto na conta da loja da UE".
- A Waka usa suas contas privadas no seu próprio trabalho e as contas da equipe no trabalho compartilhado. Se mais de uma conta servir e a escolha fizer diferença, a Waka pergunta qual usar.
- Chats diretos podem usar contas pessoais e da equipe. Salas internas verificadas usam só contas da equipe por padrão; se um admin desativar **Contas da equipe nos canais do Slack** em Apps de mensagens, só as contas pessoais de quem perguntou ficam disponíveis nas salas internas verificadas. [Canais do Slack Connect](channel-slack.md) habilitados não usam contas conectadas por padrão: só funcionam contas da equipe em que um admin ativou **Permitir em canais externos**, e desativar **Contas da equipe nos canais do Slack** também bloqueia essas contas nos canais externos. Canais externos, participantes externos e tarefas da equipe nunca usam contas pessoais. Salas não verificadas não têm acesso.
- No [Teams](channel-teams.md), canais internos e grupos usam contas da equipe por padrão. Se o admin desativar essa opção, só as contas de quem fez o pedido ficam disponíveis ali. Canais externos precisam de acesso à equipe e de uma conta liberada para uso externo.
- No Slack e no Teams, consulte saldos e faturas. Use o chat da Waka na web para pagamentos, transferências, cobranças, reembolsos, saques, emissão de cartões e trocas de criptomoedas.
- Para renomear, reconectar ou desconectar, abra a conta na página "Integrações". Ao renomear, a conta continua funcionando com o novo nome. Você também pode pedir para a Waka desconectar uma conta de terceiros pelo chat (a Waka pede sua confirmação antes; membros desconectam apenas as próprias contas privadas e admins desconectam contas da equipe). Ao desconectar, o acesso é revogado e a conta é removida; para usá-la de novo, adicione-a outra vez.

Se o login de uma conta expirou, a Waka manda no chat um link para reconectá-la, ou você a reconecta na página "Integrações". Você reconecta suas contas privadas; um admin reconecta as contas da equipe. A conta mantém o nome e quem pode usá-la. Se já houver um login em andamento, termine esse em vez de começar outro; um login não concluído é abandonado depois de uma hora.

## Limites

- Tarefas agendadas da equipe só usam contas da equipe, nunca a conta privada de alguém. Suas tarefas agendadas pessoais podem usar suas contas privadas.
- A Waka nunca troca sozinha para outro tipo de conta. Se não houver conta disponível do tipo que você pediu, ela pergunta antes de usar uma diferente.
- Ações como enviar um e-mail ou convidar alguém, e as que o serviço marca como destrutivas, esperam sua aprovação, seja qual for a conta que as executa.
- Remover um membro da equipe remove as contas privadas dele. Excluir a equipe remove todas as contas dela.

## Equívocos comuns

- "Um admin pode usar minha conta privada." Contas privadas só podem ser vistas e usadas pelo membro que as adicionou.
- "Se minha conta privada expirar, a Waka usa a conta da equipe no lugar." A Waka não troca sozinha para outro tipo de conta; ela pergunta antes.
- "Um admin pode transformar minha conta privada em conta da equipe." Admins não veem as contas privadas dos outros membros, então não podem convertê-las; o admin adiciona uma conta da equipe separada.
- "Um membro pode corrigir uma conta da equipe expirada." Só admins podem reconectar contas da equipe. Os membros veem "Somente um administrador pode gerenciar as conexões da equipe."
