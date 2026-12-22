---
id: data-and-privacy
title: Dados e privacidade
summary: O que colegas e admins podem ver na Waka, como equipes e espaços pessoais ficam separados, telemetria padrão em auto-hospedagem e como excluir sua conta ou equipe.
source: b1f173cb3856
---

## O que faz

Cada equipe tem um espaço separado. Cada membro tem um espaço privado.

Por padrão, a Waka pode usar mensagens e resultados anteriores de ferramentas para responder a colegas na mesma thread de um canal ou de uma DM em grupo do [Slack](channel-slack.md). Publicações e cartões de aprovação em uma thread do Slack ficam visíveis ali. Ao publicar em outro canal ou em outra conversa, a Waka inclui seu nome, se disponível. Só você pode aprovar seus pedidos. Silenciar uma thread mantém o histórico. A Waka pede sua aprovação antes de repassar uma resposta por DM.

Privado para você (colegas e admins não conseguem abrir):

- Seu histórico de conversas individuais.
- Arquivos privados, tarefas agendadas e memória pessoal. A Waka só usa essa memória em chats individuais.
- Suas contas conectadas, exceto para as pessoas com quem você [compartilhar uma](connected-accounts.md).

Compartilhado com a equipe toda:

- Arquivos, habilidades, contas conectadas, tarefas agendadas e memória da equipe. A Waka pode ler essa memória em todo chat interno.
- As [instruções do espaço de trabalho e o kit de marca](personalization-and-brand-kit.md) são compartilhados. Use um chat privado para preferências individuais.
- Docs ficam visíveis para a equipe por padrão. Só o autor, admins e colegas escolhidos leem Docs restritos. Links públicos, inclusive após aprovação no Slack, permitem a leitura por qualquer pessoa.
- Em "Membros", nome, e-mail, função, data de entrada e vínculos com WhatsApp, Telegram ou iMessage (só sim ou não, sem número ou nome de usuário).
- Em conversas e tarefas internas verificadas fora do Microsoft Teams, o [diretório](team-members-and-roles.md) pode mostrar nomes, e-mails e IDs do Slack de colegas, inclusive membros plenos do workspace do Slack que ainda não entraram na Waka.
- Em grupos e canais internos verificados do Teams, a Waka pode mostrar apenas os nomes e os e-mails disponíveis das pessoas daquela conversa.

Só você vê seus canais monitorados do Slack. A equipe compartilha webhooks.

## Disponibilidade e pré-requisitos

Vale para web, WhatsApp, Telegram, iMessage, Slack e no piloto do Teams. Manter arquivos e memória entre sessões exige armazenamento configurado.

Consulte a Política de Privacidade em openwaka.com. Na instalação própria, o administrador responde pelos dados conforme o aviso de privacidade da organização. A exportação de análises e telemetria vem desativada até ele habilitá-la.

Quando a análise de uso está ativa, a Waka mede por equipe o uso de recursos, as aprovações, os resultados das entregas e as etapas de pagamento. Esses eventos registram categorias, contagens e duração. Não incluem texto das conversas, nomes de arquivos ou credenciais. Desativar apenas os rastros do agente não desativa a análise de uso. O total selecionado na aprovação em lote independe do sucesso do envio. Ao salvar notas confidenciais, a Waka pode confirmar o destino e quem tem acesso sem repetir o conteúdo.

Se você chegar por um anúncio do Google ou da Meta, o aviso indica a plataforma. Você pode recusar a medição e continuar usando a Waka. Se permitir, a Waka pode associar seu cadastro, nova assinatura e compras manuais de créditos ao anúncio por até 90 dias.

## Como usar

- Peça à Waka que salve dados privados nos seus arquivos ou na memória pessoal. Conecte contas privadas em "Integrações".
- Para compartilhar, use os arquivos ou a memória da equipe, publique um Doc ou peça a um admin para conectar uma conta da equipe.
- Diga "Esqueça o formato do meu relatório". A remoção vale em todos os chats que usam essa memória.
- Cancele tarefas ou exclua seus Docs (admins podem excluir qualquer Doc). Desconecte suas contas em "Integrações" ou pelo chat com sua confirmação. Desvincule WhatsApp, Telegram ou iMessage em "Apps de mensagens".
- Sair em "Perfil" ou ser removido por um admin em "Membros" desfaz os vínculos de WhatsApp, Telegram e iMessage com a equipe.
- Só admins podem excluir equipes. Em "Equipe", escolha "Excluir equipe", digite o nome e faça a verificação secundária. Isso desinstala o app do Slack e remove os membros só do Slack exclusivos da equipe.
- Em "Perfil", escolha "Excluir conta", confira o impacto e faça a verificação secundária. Nas equipes mantidas, a Waka apaga suas conversas, arquivos, memória, tarefas e conexões privadas, revisões pendentes no Slack e rascunhos de Docs sem alterações. Outros Docs compartilhados, habilidades e chats em grupo ficam com autoria anônima. Equipes em que você é o único membro do console, mesmo com membros só do Slack, são excluídas com a conta.
- A exclusão é imediata e permanente. Use o código de 6 dígitos enviado por e-mail, se configurado (exceto contas só do WhatsApp). Sem e-mail, use sua senha, se tiver. Nos demais casos, é preciso ter feito login nos últimos 15 minutos e, para excluir a conta, digite também DELETE.

## Limites

- Após remoção, saída ou exclusão da conta, a equipe guarda o e-mail em minúsculas para impedir o retorno automático pelo Slack. A readmissão ou exclusão da equipe apaga o registro.
- Se recebeu créditos iniciais, após a exclusão a Waka guarda só uma marca irreversível do e-mail verificado ou login para evitar novo resgate. A marca não revela o e-mail ou ID de login.
- Admins não têm acesso a seus arquivos, contas, memória ou conversas privadas.
- O histórico de canais públicos do Slack pode aparecer em outra conversa interna ou em um relatório agendado. O de canais privados e compartilhados fica no próprio canal ou na sua DM. O histórico nunca vale como aprovação.
- A IA vê o nome de quem envia mensagens no Slack, mas não o e-mail. E-mails de membros só aparecem quando alguém pede para localizar um colega, e os de administradores ao responder sobre a Waka, verificar permissões da equipe ou informar contatos de administradores.
- Canais do Slack nunca usam memória pessoal. [Canais do Slack Connect](channel-slack.md) habilitados podem usar recursos da equipe, inclusive para ler e atualizar a memória da equipe.
- As tarefas agendadas da equipe rodam em nome da equipe e nunca usam arquivos ou contas privadas de ninguém.
- As [Rotinas do sistema](proactive-updates.md) leem só tarefas da equipe, Docs da equipe e canais públicos do Slack em que a Waka entrou. A cobertura de ausências também pode ler o canal privado em que responde.
- A memória da equipe pode ser lida em todos os chats internos da equipe, então não salve detalhes privados nela.
- Desvincular ou mover uma conta do WhatsApp ou um número do iMessage apaga o histórico salvo. Desconectar o Slack remove na hora o acesso salvo ao workspace e, em até 14 dias úteis, os [outros dados do Slack](channel-slack.md).
- O [piloto do Teams](channel-teams.md) guarda o ID da organização, quem fez a conexão e quando. Desconectar em Apps de mensagens ou excluir a equipe apaga o vínculo, os trechos recentes do canal e os registros usados para acompanhar a conversa. Remova o app separadamente no Teams. Quando você envia um arquivo no chat privado do Teams, a Waka pode lê-lo naquela conversa. O arquivo não é salvo automaticamente no espaço de trabalho. Os arquivos enviados pelo cartão de um canal ou grupo ficam na caixa de entrada do seu espaço pessoal. Ao aceitar um arquivo da Waka em um chat privado, você o salva no seu OneDrive. Para baixar arquivos pelos cartões em grupos e canais, é preciso entrar na Waka. A leitura direta exige permissão para ler arquivos de toda a organização Microsoft. Para revogar essa permissão, use o Microsoft Entra. Respostas em conversas externas exigem aprovação no chat privado de quem fez o pedido. A Waka verifica os membros dos canais na equipe em que o app foi instalado.
- Se for o único admin e houver outros membros no console, antes de excluir a conta promova alguém em "Membros" ou exclua a equipe em "Equipe".
- Se houver assinatura Stripe pendente ou ativa (mesmo com cancelamento ao fim do período) ou fatura Pix de upgrade em aberto, não será possível excluir a equipe nem uma conta cuja exclusão apagaria a equipe. Cancele primeiro em "Cobrança". Se a Stripe estiver indisponível, tente mais tarde. Após a confirmação, a Waka encerra sessões de Checkout e anula faturas de recarga em aberto antes de verificar novamente as assinaturas.
- A Waka não pode apagar mensagens já enviadas ao Slack, WhatsApp, Telegram ou iMessage nem a telemetria já enviada a serviços externos configurados pelo operador.
- Nunca envie senhas no chat. Conecte contas em "Integrações" ou por links privados no chat. A Waka nunca salva senhas na memória.

## Equívocos comuns

- "Admins veem tudo." Não. Só gerenciam configurações e recursos compartilhados da equipe.
- "A equipe vê meu chat na web." Não. Só vê o que você salva no espaço ou na memória da equipe ou em um Doc compartilhado.
- "Ao sair, apago meus arquivos da equipe." Não. Arquivos compartilhados e Docs ficam na equipe.
- "Os dados passam de uma equipe para outra." Não. Mesmo se você participar de várias, cada uma tem seus arquivos, memória, habilidades, conexões e conversas.
