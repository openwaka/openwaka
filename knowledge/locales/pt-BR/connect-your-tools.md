---
id: connect-your-tools
title: Conecte suas ferramentas
summary: Conecte contas de serviços externos na página "Integrações" para a Waka ler e agir nelas quando você pedir no chat.
source: 637838094958
---

## O que faz

Depois que uma conta é conectada, a Waka consegue trabalhar dentro de serviços externos, como lojas, redes de anúncios e apps de negócios. Quando você pede algo, ela encontra a ação certa no serviço, confere do que a ação precisa e a executa com uma conta que você pode usar.

## Disponibilidade e pré-requisitos

Tudo é configurado na página "Integrações" do console web da Waka. Os serviços conectados só funcionam se a sua instalação tiver o catálogo de integrações configurado. Se não tiver, a página "Integrações" mostra "O catálogo de integrações não está configurado nesta implantação" e a Waka não consegue usar nenhum serviço. Servidores MCP personalizados continuam funcionando sem ele.

Qualquer membro pode conectar uma conta privada e depois compartilhá-la com pessoas específicas ou com toda a equipe. Só admins podem conectar uma conta da equipe diretamente. Veja [Contas privadas, compartilhadas e da equipe](connected-accounts.md).

## Como usar

Você também pode começar no diretório de integrações do site. Ao escolher um serviço e entrar na sua conta, você verá um rascunho do pedido de conexão no chat web. Você pode editar ou apagar o texto. A Waka só pode usar a conta depois da sua autorização.

1. Abra "Integrações" no console web. Busque o serviço, ou filtre a lista por categoria (como "Comércio eletrônico", "Marketing" ou "Finanças") e ordene por "Populares" ou por nome. Os serviços que você já usa aparecem em "Conectadas".
2. Abra o serviço e escolha "Adicionar conta". Defina quem pode usar a conta (só você, ou a equipe toda, se você for admin) e dê um nome a ela.
3. Conecte de uma das formas que o serviço oferece:
   - Autorização com um clique: abre uma janela no serviço, você autoriza o acesso lá e a janela fecha. Se o navegador bloquear a janela, use o link de autorização que a página mostra.
   - Chave de API: cole uma chave do serviço.
   - Credenciais: preencha os campos que o serviço pede.
4. Peça no chat na web, por exemplo “Confira os pedidos de ontem na nossa loja”.

Peça para conectar um serviço no chat web, Slack, Telegram ou WhatsApp. Salas internas verificadas do Slack usam contas da equipe por padrão. Canais habilitados do Slack Connect só usam contas da equipe marcadas como **External** (desativado por padrão e indisponível se **Contas da equipe nos canais do Slack** estiver desativado) e não permitem conectar nem desconectar contas. Outras salas externas, com convidados ou público não verificado ficam sem acesso. No chat direto, se o admin não especificar o tipo de conta, a Waka pergunta se é privada ou da equipe. Para adicionar uma conta da equipe, quem não é admin recebe a orientação de procurar um admin e não recebe link. Se a única conta do tipo escolhido expirou, a Waka a reconecta, a menos que você peça outra. O link de login é só seu e vale por uma hora. Em canais do Slack com revisão de respostas, chega por DM. Abra o link e autorize o acesso. Se você já entrou no console com sua conta, vai direto ao serviço. Caso contrário, confira a conta e escolha Continuar. O cartão é atualizado ao concluir ou cancelar. A conta funciona na hora e a Waka retoma o pedido.

Você também pode desconectar uma integração de terceiros pelo chat (por exemplo, "desconecte minha conta do Linear"). A Waka sempre pede confirmação antes, mostrando o serviço, o nome da conta e se ela é pessoal ou da equipe, e só quem fez o pedido pode confirmar. Você pode desconectar as contas que gerencia; admins podem desconectar qualquer conta da equipe. Desconectar revoga o acesso da Waka no serviço. Apps de mensagens (WhatsApp, Telegram, iMessage e Slack) continuam sendo desconectados na página "Apps de mensagens".

Alguns serviços exigem um app registrado no serviço para a autorização com um clique. Se a implantação fornece um, as configurações do serviço mostram "Usando o aplicativo OAuth fornecido por esta implantação" e qualquer pessoa pode conectar. Caso contrário, ou para usar o app da própria equipe, um admin informa o client ID e o secret desse app nas configurações do serviço, usando o endereço de callback que a página mostra, e escolhe as permissões a solicitar; depois, os membros autorizam as próprias contas. Até isso ser feito, os membros veem "Entre em contato com um administrador da equipe". Copie o secret completo: um secret mascarado, como os asteriscos ou pontos que o console do serviço mostra, é recusado. Depois, um admin pode escolher "Substituir aplicativo" ou "Remover aplicativo"; sem o app da equipe, o serviço usa o app da implantação ou da plataforma, se houver, e caso contrário precisa dessa configuração de novo. Nos dois casos, todas as contas conectadas pelo app antigo da equipe, inclusive as contas privadas dos membros, aparecem como "Sessão expirada" até serem reconectadas.

Preencha os outros campos do app que o serviço solicitar. No QuickBooks Online, mantenha o ambiente em `production` para chaves de produção ou digite `sandbox` para chaves de desenvolvimento. Nas listas, insira um item por linha. Ao substituir o app, informe os segredos novamente.

No [Teams](channel-teams.md), use o chat privado para entrar e usar contas pessoais. Canais e grupos internos verificados podem usar contas já conectadas da equipe. Conversas externas e tarefas agendadas em canais ou grupos não têm acesso a essas contas.

## Limites

- Serviços que exigem chave de API ou credenciais são conectados na página "Integrações"; um link do chat não consegue adicioná-los.
- Se a Waka não reconhecer o serviço, confira o nome em Integrações. Peça outro link se o seu expirou ou já foi usado. Tarefas agendadas nunca enviam links de login.
- A Waka só usa ações oferecidas pelo serviço. Envios e ações destrutivas pedem aprovação por padrão. Veja as [permissões por conta](connected-accounts.md).
- Se uma alteração passar do tempo limite, a Waka não tem como saber se ela foi feita. Ela confere o resultado antes de tentar de novo.
- Chaves de API e credenciais vão para o provedor de integração que cuida do login e das ações. A Waka não as guarda.

## Equívocos comuns

- "Conectar pelo chat significa mandar minha senha ou chave para a Waka." O chat só dá um link: você entra no próprio serviço, e chaves são informadas na página "Integrações", nunca no chat.
- "Todo serviço do catálogo já está pronto para uso." Um serviço só funciona depois que alguém conecta uma conta nele.
- "Serviços conectados e servidores MCP personalizados são a mesma coisa." Servidores MCP personalizados são adicionados à parte pelos admins, na aba "MCP personalizado".
