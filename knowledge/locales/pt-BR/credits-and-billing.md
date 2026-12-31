---
id: credits-and-billing
title: Créditos e cobrança
summary: Consulte o saldo da equipe, o plano e o uso de créditos em Cobrança ou no chat. Veja quem pode consultar os detalhes, o que consome créditos e o que acontece ao chegar a zero.
---

## O que faz

A equipe divide um saldo pré-pago em todos os apps. Respostas do modelo, ferramentas, [transcrição de voz](files-and-code.md), sugestões, chamadas pagas da AIsa (dados, imagens, vídeos e [posts em redes sociais](social-media.md) pelo custo real), automações, [prévias do agente](event-triggers.md), [verificações da Setall](proactive-updates.md) e análises de [posts no Slack](channel-slack.md) consomem créditos. Execuções e prévias de [scripts](event-triggers.md) são grátis. Conversas longas e arquivos grandes custam mais.

Cada conta recebe créditos iniciais uma vez (aliases de ponto e `+` no Gmail contam como a mesma conta). Domínios conhecidos de e-mail temporário, alias ou redirecionamento ficam de fora, e também e-mails ocultados pela Apple. Até duas equipes novas por IP podem receber a oferta em 24 horas. Em domínios de empresa ou escola, só a primeira pessoa a resgatar recebe. Colegas ainda podem entrar nessa equipe. E-mails públicos, como Gmail ou Outlook, não têm esse limite de domínio. O operador também pode definir um teto global por hora que pausa novas concessões em picos. Você ainda pode criar uma equipe. Se ela ficar de fora por esses motivos, não receberá a oferta depois, mas a conta mantém a chance de usá-la em outra equipe.

Os créditos iniciais não expiram. Instalações próprias liberam até US$ 25 por padrão em qualquer ordem (no setall.com hospedado, confira Preços ou Cobrança da equipe para a oferta atual):

- US$ 2,50 no início.
- US$ 10 ao conectar Slack ou Microsoft Teams, onde disponível. Conectar os dois só conta uma vez.
- US$ 2,50 quando alguém vincular WhatsApp, Telegram ou iMessage.
- US$ 10 quando dois membros confirmarem seus e-mails ou a equipe assinar um plano. Contas de chat sem e-mail real não contam.

Os créditos ficam mesmo se alguém sair ou desconectar um app. Cada workspace, organização do Teams ou conta de chat só conta uma vez entre equipes. A configuração mostra todas as etapas e Cobrança mostra as pendentes. O operador pode mudar ou desativar os valores. Excluir a conta ou a equipe não renova a oferta.

## Disponibilidade e pré-requisitos

Onde oferecido, o [acesso antecipado](early-access.md) dá US$ 200 em créditos após a aprovação, a ativação da conta e a criação da primeira equipe elegível. Eles substituem todas as etapas iniciais dessa equipe e futuras ofertas iniciais de quem a criou, mas não as dos colegas. Contas mais antigas mantêm o acesso, sem essa oferta.

A cobrança está ativa em setall.com. Sem cobrança, o uso não é medido e a página Cobrança fica oculta. Serviços externos podem cobrar. Planos, recargas e faturas exigem Stripe. Sem ele, o operador adiciona créditos.

Equipes no plano grátis usam Claude Sonnet 5.6. Fazer upgrade para o plano Team libera a [escolha de modelos](model-selection.md), inclusive `!fast` e `!deep`.

A hospedagem de [sites com login](sites-with-sign-in.md) (o site e o banco de dados) é coberta pelo operador e não desconta créditos — apenas as conversas que criam, atualizam ou consultam o site consomem créditos. Conforme a instalação, o recurso pode estar liberado para todas as equipes ou para planos Team, com eventual limite de sites por equipe.

## Como usar

- O menu da conta mostra o saldo. Em **Configurações → Cobrança**, veja tipos de crédito, validade, plano, renovação e estimativa baseada nos últimos 7 dias. Admins gerenciam planos, compras, recargas automáticas e faturas.
- **Uso** mostra créditos, execuções e dias ativos em 7, 30 ou 90 dias ou no ciclo atual (30 dias sem ciclo). A visão geral agrupa por canal e modelo. Atividade lista chats e automações. Automações detalha cada uma que gastou créditos. Admins veem o total e o uso por pessoa. Membros veem o próprio uso. Nomes de chats e automações particulares de colegas ficam ocultos. Gastos antigos podem não indicar modelo ou automação.
- **Perfil → Uso** inclui seus horários e modelos nesta equipe.
- Pergunte à Setall sobre saldo, plano ou uso em chats internos verificados. Valem as mesmas permissões. Chats compartilhados ocultam nomes de automações privadas. A consulta não funciona no Slack Connect, com convidados ou em automações.
- Início e Preços apenas pré-selecionam uma cota mensal disponível. Admins confirmam em USD (BRL no Brasil). Ofertas por e-mail entram após o login. Use códigos em Preços ou Cobrança. Confira equipe, primeiro mês e renovação antes de pagar. Só valem para novas assinaturas, alguns uma vez por equipe, mesmo trocando de admin ou reassinando.
- O teste do Team compartilha a menor cota, sem cartão nem renovação automática. A assinatura mantém a validade do teste.
- Créditos do plano acumulam por um mês. Gastam-se primeiro os que vencem antes, depois recargas e créditos grátis.
- Aumentos valem na hora com preço proporcional. Reduções valem na renovação. Troque o cartão ou cancele no Stripe. Ao cancelar, créditos do plano e acumulados acabam no fim do ciclo. Recargas ficam.
- Peça créditos a um admin em Cobrança ou [no chat](change-settings-in-chat.md) e confirme. Com envio de e-mail ativo, a Setall avisa admins com e-mail verificado uma vez por membro a cada 10 minutos. Veja [Recargas e avisos no Slack](top-ups.md).

## Limites

- A zero, até consultas de saldo param. A Setall para no próximo passo. Admins recebem um link de cobrança (exceto no Teams) e membros veem quem procurar. Chats [retomam sozinhos](top-ups.md) após a recarga se o aviso disser isso. Cobrança lista seus pedidos interrompidos e conta os dos colegas. Execuções agendadas são puladas sem reposição e o criador recebe aviso. Retome manualmente automações de eventos pausadas.
- Até US$ 0,50 sem recarga automática por cartão, só roda um pedido por vez. Trabalhos pendentes, como vídeos, e posts agendados reservam créditos.
- Pedidos pagos podem reservar créditos. Se você parar após o envio, só cobramos custos confirmados. Sem resposta, a reserva temporária expira após 10 minutos. A reserva não aciona a recarga.
- Se os créditos disponíveis acabarem depois que você pedir um vídeo, não precisa pedir de novo. A Setall envia o link na mesma conversa quando o vídeo fica pronto. Se a geração falhar, a Setall avisa se houve cobrança pelo vídeo. Você precisa manter o acesso à conversa original.
- Renovação em aberto libera 10% da cota (até US$ 25) por até 7 dias. Cobrança mostra o prazo. Pagar restaura o restante e a validade. Sem pagamento, o saldo temporário vence. Reembolsos e contestações parciais limitam o saldo à parte intacta. Se totais, ou se a fatura for anulada ou incobrável, o saldo é retirado.
- Assinatura Stripe pendente ou ativa ou upgrade Pix em aberto impede excluir a equipe, inclusive pela conta do único admin. Cancele em Cobrança. Veja [Dados e privacidade](data-and-privacy.md).
- A pausa padrão ocorre após 25 minutos. Aprove para continuar ou pare. Limites de gasto do modelo por pedido e conversa vêm desligados. O operador pode ajustar tudo. [Aprovar](approvals.md) não dá créditos nem autoriza consultas pagas.

## Equívocos comuns

Só admins compram créditos. Membros podem pedir e a Setall pode avisar os admins. O saldo é comum.
