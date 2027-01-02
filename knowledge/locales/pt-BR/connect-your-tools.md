---
id: connect-your-tools
title: Conecte suas ferramentas
summary: Conecte contas de serviços externos na página "Integrações" para a Setall ler e agir nelas quando você pedir no chat.
checked: 2026-12-31
---

## O que faz

Depois que uma conta é conectada, a Setall consegue trabalhar dentro de serviços externos, como lojas, redes de anúncios e apps de negócios. Quando você pede algo, ela encontra a ação certa no serviço, confere do que a ação precisa e a executa com uma conta que você pode usar.

Na maioria das plataformas de redes sociais e anúncios, um admin faz login para toda a equipe. As contas de aplicativo já conectadas continuam funcionando. Para posts no Reddit e TikTok Shop, use a conexão comum do aplicativo.

## Disponibilidade e pré-requisitos

Tudo é configurado na página "Integrações" do console web da Setall. Os serviços conectados só funcionam se a sua instalação tiver o catálogo de integrações configurado. Se não tiver, a página "Integrações" mostra "O catálogo de integrações não está configurado nesta implantação". Servidores MCP e [APIs personalizadas](custom-integrations.md) continuam funcionando sem ele.

Qualquer membro pode conectar uma conta privada ou uma para toda a equipe, e compartilhar a privada depois. Você gerencia as contas que conecta. Admins gerenciam todas as contas da equipe. Veja [Contas privadas, compartilhadas e da equipe](connected-accounts.md).

## Como usar

Você pode explorar os apps e as integrações personalizadas enquanto as contas de redes sociais e anúncios carregam. Se uma lista falhar, selecione **Tentar novamente**.

Se a [habilidade](skills.md) listar o serviço, você também pode selecionar **Conectar** nos detalhes dela. Se o acesso a uma conta de rede social expirar, o administrador pode selecionar **Reconectar**. Se houver várias contas com acesso expirado, escolha uma delas primeiro.

O diretório público de Integrações também abre um rascunho no chat web após escolher o serviço e entrar. Edite ou descarte. Ainda é preciso autorizar o acesso.

Na prévia, a equipe vê **Plugins** em vez de **Integrações**. **Adicionados** mostra os plugins instalados, as contas disponíveis para você e as conexões que precisam de atenção. Em **Mais plugins**, abra um cartão para ver ferramentas e habilidades. Um administrador pode instalar. Os outros membros podem pedir a instalação. Busque pelo nome ou serviço e limpe a busca para ver tudo de novo. Se nada aparecer, confira a pasta pública no GitHub ou o conteúdo do ZIP. Para API ou MCP, escolha **Adicionar plugin**.

Você pode enviar um pedido de instalação por e-mail ou copiar o link do plugin sem enviar nada. A página do app mostra as habilidades que indicam esse app, sem definir uma conta específica. Contas de redes sociais e de anúncios são distintas. Cada exemplo abre um rascunho em outra aba para você editar e enviar. Quando há suporte a eventos, a página do Gmail separa os alertas, como reclamações de clientes, dos outros exemplos. Escolha um alerta para abrir um rascunho em uma nova aba, sem selecionar uma caixa de entrada. Edite e envie o pedido para iniciar a configuração.

1. Em Integrações no console, busque por nome ou filtre por categoria. Populares mostra primeiro os serviços mais usados; também dá para ordenar por nome. Role a página para ver mais. Serviços em uso ficam em Conectados.
2. Abra o serviço, escolha Adicionar conta, dê um nome e escolha acesso privado ou para a equipe.
3. Autorize na janela do serviço, que fecha ao concluir. Se bloqueada, use o link exibido. Conforme o serviço, também pode colar a chave de API ou preencher as credenciais.
4. Peça no chat web os pedidos de ontem da sua loja, por exemplo. Depois de adicionar a conta de um app como Gmail ou Notion, a página sugere eventos que a Setall pode [acompanhar](event-triggers.md). Escolha um para editar e enviar no chat web. No chat, a Setall pode sugerir isso uma vez.

Se o serviço recusar a chave de API ou as credenciais e informar o motivo, só você verá o motivo na página.

Também pode pedir conexão pelo chat web, Slack, Teams, Telegram, WhatsApp ou iMessage. Em salas internas verificadas do Slack, o cartão fica na conversa e só abre para você. Lá você escolhe quem pode usar a conta: para admins começa em equipe, para os demais em só você. Gestão de contas pessoais por DM. Ao escolher só você, a Setall também pode ler essa conta ali, e todos veem os resultados. A primeira alteração ainda pede confirmação. No Slack Connect habilitado, só funcionam contas da equipe marcadas como **Externo** (inicialmente desligado). Não se conecta nem desconecta ali. Outras salas externas, com convidados ou sem verificação ficam sem acesso.

Se a única conta daquele tipo expirou, a Setall reconecta, salvo pedido de outra. O link privado vale uma hora e chega por DM em salas do Slack com revisão. Abra, confira o nome sugerido e autorize no serviço. A página também oferece contas que já funcionam. Quem não indicou o tipo escolhe ali quem pode usar a conta. Ao reconectar uma conta expirada já tendo entrado com a sua, essa página é pulada. Depois, a Setall retoma o pedido. Se você escreveu outra coisa antes, ela avisa quando a conta estiver conectada e pergunta se deve continuar. Se o login falhar ou expirar, diga “tentar de novo”.

Para desconectar pelo chat, confira serviço, nome e tipo da conta. Só quem pediu confirma. Pode desconectar contas que gerencia, e admins qualquer conta da equipe. Isso revoga o acesso da Setall no serviço. Desconecte WhatsApp, Telegram, iMessage e Slack em Apps de mensagens. Conecte os serviços de mensagens em Apps de mensagens. Se uma conexão antiga em Integrações expirar, não será possível entrar novamente. Depois de desconectá-la, não será possível adicioná-la de novo. A página Apps de mensagens não restaura essa conexão.

Alguns serviços exigem app OAuth registrado. Se as configurações do serviço indicarem app da instalação, todos podem conectar. Caso contrário, ou para usar app próprio, um admin informa o ID do cliente e o segredo completo sem máscara, usa o endereço de retorno indicado e escolhe permissões. Até lá, a página mostra a qual admin pedir e tem **Copiar link**. Depois autorizam as próprias contas.

Trocar ou remover o app da equipe expira o login de todas as contas ligadas por ele, inclusive privadas. Reconecte. Sem app próprio, vale o da instalação ou plataforma se houver. Senão refaça a configuração.

A Microsoft pode dizer que um administrador precisa aprovar a Setall, por exemplo no OneDrive, no Outlook ou no [SharePoint](sharepoint.md). Feche essa página. A página do serviço mostra então **Copiar link de aprovação**, assim como a página aberta pelo link de login do chat. Envie-o ao administrador da Microsoft da sua organização. Com uma aprovação, todos podem se conectar. Se não houver link, o administrador conecta primeiro a própria conta e consente em nome da organização.

Complete campos extras, listas com um item por linha e segredos novamente ao substituir. No QuickBooks Online use `production` com chaves de produção e `sandbox` com chaves de desenvolvimento.

No [Teams](channel-teams.md), você pode conectar e usar contas da equipe em canais e grupos internos verificados. As automações neles também as usam. Contas pessoais só no privado. Salas externas usam só contas da equipe com o selo **External**, depois que um admin permitir.

## Limites

- Se a Setall não reconhecer o serviço, confira o nome em Integrações. Peça outro link se o seu expirou ou já foi usado. Se a página disser que você entrou em outra conta, troque ali mesmo. Automações nunca enviam links de login. O resultado delas traz o link da página do serviço.
- A Setall só usa ações oferecidas pelo serviço. A Setall [pergunta antes de etapas arriscadas](approval-modes.md). Veja as [permissões por conta](connected-accounts.md).
- Se uma alteração passar do tempo limite, a Setall não tem como saber se ela foi feita. Ela confere o resultado antes de tentar de novo.
- No catálogo, chaves de API e credenciais vão para o provedor de integração que cuida do login e das ações. A Setall não as guarda.

## Equívocos comuns

- "Conectar pelo chat significa mandar minha senha ou chave para a Setall." O chat só dá um link: você entra no próprio serviço ou informa a chave ou as credenciais na página que ele abre, nunca no chat.
- "Todo serviço do catálogo já está pronto para uso." Um serviço só funciona depois que alguém conecta uma conta nele.
- "Serviços conectados e servidores MCP personalizados são a mesma coisa." Servidores MCP personalizados são adicionados à parte em "Adicionar integração" (servidores da equipe por admins, ou servidores pessoais por qualquer membro quando permitido). A Setall pode usar os dois.
