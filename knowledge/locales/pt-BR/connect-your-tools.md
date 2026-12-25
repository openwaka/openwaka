---
id: connect-your-tools
title: Conecte suas ferramentas
summary: Conecte contas de serviços externos na página "Integrações" para a Waka ler e agir nelas quando você pedir no chat.
source: 11a854ba4e53
---

## O que faz

Depois que uma conta é conectada, a Waka consegue trabalhar dentro de serviços externos, como lojas, redes de anúncios e apps de negócios. Quando você pede algo, ela encontra a ação certa no serviço, confere do que a ação precisa e a executa com uma conta que você pode usar.

## Disponibilidade e pré-requisitos

Tudo é configurado na página "Integrações" do console web da Waka. Os serviços conectados só funcionam se a sua instalação tiver o catálogo de integrações configurado. Se não tiver, a página "Integrações" mostra "O catálogo de integrações não está configurado nesta implantação" e a Waka não consegue usar nenhum serviço. Servidores MCP e [APIs personalizadas](custom-integrations.md) continuam funcionando sem ele.

Qualquer membro pode conectar uma conta privada e depois compartilhá-la com pessoas específicas ou com toda a equipe. Só admins podem conectar uma conta da equipe diretamente. Veja [Contas privadas, compartilhadas e da equipe](connected-accounts.md).

## Como usar

Se a Waka escreveu para você no Slack, escolha **Começar** na mensagem para conectar as suas ferramentas sem entrar na Waka e receber um [primeiro resumo](proactive-updates.md). A página funciona por 30 dias, e só você pode usar essas contas.

O diretório público de Integrações também abre um rascunho no chat web após escolher o serviço e entrar. Edite ou descarte. Ainda é preciso autorizar o acesso.

1. Em Integrações no console, busque por nome ou filtre por categoria. Populares mostra primeiro os serviços mais usados; também dá para ordenar por nome. Role a página para ver mais. Serviços em uso ficam em Conectados.
2. Abra o serviço, escolha Adicionar conta, dê um nome e escolha acesso privado ou, se for admin, para a equipe.
3. Autorize na janela do serviço, que fecha ao concluir. Se bloqueada, use o link exibido. Conforme o serviço, também pode colar a chave de API ou preencher as credenciais.
4. Peça no chat web os pedidos de ontem da sua loja, por exemplo. Depois de adicionar a conta de um app como Gmail ou Notion, a página sugere eventos que a Waka pode [acompanhar](event-triggers.md). Escolha um para editar e enviar no chat web. No chat, a Waka pode sugerir isso uma vez.

Também pode pedir conexão pelo chat web, Slack, Telegram ou WhatsApp. Em salas internas verificadas do Slack, admins conectam por padrão contas da equipe se permitidas, os demais conectam contas pessoais. Login e gestão pessoal por DM, cartão da equipe na conversa. Confirme o primeiro uso mesmo após entrar. No Slack Connect habilitado, só funcionam contas da equipe marcadas como **Externo** (inicialmente desligado, exige **Contas da equipe nos canais do Slack**). Não se conecta nem desconecta ali. Outras salas externas, com convidados ou sem verificação ficam sem acesso.

Para conta da equipe os demais são encaminhados ao admin sem link. Se a única conta daquele tipo expirou, a Waka reconecta, salvo pedido de outra. O link privado vale uma hora e chega por DM em salas do Slack com revisão. Abra, confira o nome sugerido e autorize no serviço. A página também oferece contas que já funcionam. Em DMs, admins que não indicaram o tipo escolhem ali quem pode usar a conta. Ao reconectar uma conta já tendo entrado com a sua, essa página é pulada. O cartão reflete conclusão ou cancelamento. A conta funciona na hora e a Waka retoma o pedido.

Para desconectar pelo chat, confira serviço, nome e tipo da conta. Só quem pediu confirma. Pode desconectar contas que gerencia, e admins qualquer conta da equipe. Isso revoga o acesso da Waka no serviço. Desconecte WhatsApp, Telegram, iMessage e Slack em Apps de mensagens.

Alguns serviços exigem app OAuth registrado. Se as configurações do serviço indicarem app da instalação, todos podem conectar. Caso contrário, ou para usar app próprio, um admin informa o ID do cliente e o segredo completo sem máscara, usa o endereço de retorno indicado e escolhe permissões. Até lá, membros veem o aviso para procurar o admin. Depois autorizam as próprias contas.

Trocar ou remover o app da equipe expira o login de todas as contas ligadas por ele, inclusive privadas. Reconecte. Sem app próprio, vale o da instalação ou plataforma se houver. Senão refaça a configuração.

A Microsoft pode dizer que um administrador precisa aprovar a Waka, por exemplo no OneDrive ou no Outlook. Feche essa página. A página do serviço mostra então **Copiar link de aprovação**, assim como a página aberta pelo link de login do chat. Envie-o ao administrador da Microsoft da sua organização. Com uma aprovação, todos podem se conectar. Se não houver link, o administrador conecta primeiro a própria conta e consente em nome da organização.

Complete campos extras, listas com um item por linha e segredos novamente ao substituir. No QuickBooks Online use `production` com chaves de produção e `sandbox` com chaves de desenvolvimento.

No [Teams](channel-teams.md), login e contas pessoais só no privado. Canais e grupos internos verificados, e as automações neles, usam contas existentes da equipe. Salas externas usam só contas da equipe com o selo **External**, depois que um admin permitir.

## Limites

- Serviços do catálogo que exigem chave de API ou credenciais são conectados na página "Integrações"; um link do chat não consegue adicioná-los.
- Se a Waka não reconhecer o serviço, confira o nome em Integrações. Peça outro link se o seu expirou ou já foi usado. Automações nunca enviam links de login.
- A Waka só usa ações oferecidas pelo serviço. Envios e ações destrutivas pedem aprovação por padrão. Veja as [permissões por conta](connected-accounts.md).
- Se uma alteração passar do tempo limite, a Waka não tem como saber se ela foi feita. Ela confere o resultado antes de tentar de novo.
- No catálogo, chaves de API e credenciais vão para o provedor de integração que cuida do login e das ações. A Waka não as guarda.

## Equívocos comuns

- "Conectar pelo chat significa mandar minha senha ou chave para a Waka." O chat só dá um link: você entra no próprio serviço, e chaves são informadas na página "Integrações", nunca no chat.
- "Todo serviço do catálogo já está pronto para uso." Um serviço só funciona depois que alguém conecta uma conta nele.
- "Serviços conectados e servidores MCP personalizados são a mesma coisa." Servidores MCP personalizados são adicionados à parte pelos admins, em "Adicionar integração".
