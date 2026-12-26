---
id: credits-and-billing
title: Créditos e cobrança
summary: Consulte o saldo da equipe, o plano e o uso de créditos em Cobrança ou no chat. Veja quem pode consultar os detalhes, o que consome créditos e o que acontece ao chegar a zero.
source: 03fdd2962970
---

## O que faz

Quando a cobrança está ativada, cada equipe gasta de um único saldo compartilhado de créditos pré-pagos. Todo o trabalho que a Waka faz para qualquer pessoa da equipe sai desse saldo, seja qual for o app de mensagem usado.

Consomem créditos:

- O trabalho do modelo de IA em cada pedido: cada resposta, os passos com ferramentas no caminho e a transcrição de áudios no WhatsApp.
- As sugestões de próxima mensagem no [chat da web](web-chat.md), uma pequena quantidade cada.
- Chamadas pagas da AIsa (dados, imagens, vídeo, [posts em redes sociais](social-media.md)), pelo custo real.
- As execuções e [prévias de automações do tipo Agente](event-triggers.md), pessoais e da equipe, do mesmo jeito que um pedido no chat.
- As [verificações e respostas de cobertura](proactive-updates.md) da própria Waka no Slack, mesmo quando ela não envia nada.
- A verificação de cada post novo em canais do Slack com [respostas sem menção](channel-slack.md), mesmo sem resposta.

Automações e prévias que usam um [script](event-triggers.md) não consomem créditos.

Um pedido custa mais quando dá mais trabalho, como conversas longas, arquivos grandes ou muitos passos. Só a primeira equipe que você cria pode receber créditos iniciais. Eles nunca expiram e são liberados em quatro etapas, por padrão até US$ 25 no total:

- US$ 2,50 ao começar.
- Mais US$ 10 ao conectar o Slack ou o Microsoft Teams (se disponível). Conectar ambos libera o valor uma só vez.
- Mais US$ 2,50 quando um membro vincula um app de mensagem (WhatsApp, Telegram ou iMessage).
- Mais US$ 10 quando um segundo membro entra na equipe ou a equipe assina um plano pago.

As etapas podem ser liberadas em qualquer ordem, e uma etapa liberada continua valendo mesmo que depois você desconecte o Slack ou o app de chat, ou o membro saia. Cada workspace do Slack, organização do Microsoft Teams ou conta de chat libera a etapa uma única vez: conectar o mesmo workspace, organização ou conta a outra equipe não dá novos créditos. A página de configuração mostra o que cada passo libera, e a página "Cobrança" lista as etapas que faltam. Quem administra a instalação pode alterar os valores ou desativar o bônus. As equipes seguintes começam com saldo zero, mesmo que você exclua a primeira equipe ou exclua e recrie sua conta.

## Disponibilidade e pré-requisitos

A cobrança está ativa em openwaka.com. Com a cobrança desativada, o uso do espaço não é medido, não é preciso recarregar e a página de Cobrança e os créditos ficam ocultos. Outros serviços ainda podem cobrar. Planos, recargas e faturas exigem pagamentos online (Stripe). Sem o Stripe, a página mostra o saldo e o uso, e o administrador da instalação adiciona os créditos.

Onde ver seus créditos:

- O menu da conta, no fim da barra lateral, mostra o saldo atual da equipe.
- A página "Cobrança", em "Configurações", mostra o saldo dividido em créditos acumulados do mês anterior, do plano deste mês, de recarga e grátis, com a data em que cada parte expira ou é renovada. Com base no uso dos últimos 7 dias, ela estima quando os créditos vão acabar.

Todos da equipe podem abrir a página "Cobrança". Membros veem o saldo, o plano atual com os créditos mensais e a data de renovação ou de término, e um botão "Pedir mais a um administrador". Admins também escolhem e trocam o plano, compram créditos, configuram recargas automáticas e veem as faturas.

## Como usar

- Em Cobrança, abra Uso para ver créditos, execuções e dias ativos em 7, 30 ou 90 dias ou no ciclo atual. Sem ciclo ativo, aparecem os últimos 30 dias. Visão geral divide o gasto por canal e modelo, Atividade lista conversas e automações recentes e Automações lista cada uma que gastou créditos. Admins veem a equipe inteira e, em Equipe, o gasto por membro. As conversas e automações privadas de outras pessoas nunca mostram o nome. Membros veem apenas o próprio uso. Gastos antigos podem não ter o nome da automação ou do modelo.
- Para ver seu próprio uso na equipe atual, abra Uso em Perfil. Lá aparecem também os horários em que você trabalha e os modelos usados.
- Em uma conversa interna verificada, pergunte ao Waka pelo saldo, plano ou detalhamento do uso. Valem as mesmas permissões. Em conversas compartilhadas, os nomes das automações privadas ficam ocultos. A consulta não está disponível no Slack Connect, em conversas com convidados ou sem verificação, nem em automações. Se o saldo acabar, abra Cobrança.
- Planos: a equipe começa no plano Grátis. Um admin pode fazer upgrade para o Team, que adiciona créditos todo mês. A página "Cobrança" lista os tamanhos de plano com preços e créditos mensais. Os preços são em dólares americanos, ou em reais para equipes no Brasil.
- Para uma equipe no plano Grátis, a quantidade mensal de créditos escolhida na página inicial ou na página de preços já aparece selecionada em Cobrança, se estiver disponível. Um admin pode conferir o preço local, mudar a seleção e confirmar o upgrade. A escolha por si só não inicia uma assinatura.
- Abra o link da oferta no e-mail e entre na sua conta se necessário. A página de pagamento aplica o desconto automaticamente. Confira a equipe, o preço do primeiro mês e o valor da renovação. Se você só tem o código, selecione **Tem um código promocional?** em Preços ou cole o código junto aos planos em Cobrança. O Waka verifica o código enquanto você digita.
- Um admin pode alterar a quantidade mensal de créditos e conferir o desconto antes de ir para a Stripe. Confira o valor final lá. Alguns códigos só valem uma vez por equipe, mesmo que outro admin refaça a assinatura. Os códigos não valem para recargas nem mudanças de plano.
- No teste do Team, a equipe compartilha os créditos do menor plano Team, sem cartão nem renovação automática. A página de cobrança mostra o saldo e o fim do teste. Mesmo após um upgrade, os créditos do teste vencem na data original.
- Acúmulo: os créditos não usados do plano Team ficam acumulados por um mês e depois expiram.
- A Waka usa primeiro os créditos que vencem mais cedo, depois os de recarga e por último os grátis.
- Mudança de tamanho: um plano maior começa na hora, com valor proporcional aos dias que faltam no ciclo. Um tamanho menor começa na próxima renovação.
- Cancelamento: o plano Team continua até o fim do período. Aí os créditos do plano e os acumulados deixam de valer; os de recarga continuam. A troca de cartão ou de forma de pagamento e o cancelamento são feitos no portal de cobrança da Stripe.
- Membros com pouco saldo escolhem "Pedir mais a um administrador" ou [pedem à Waka no chat](change-settings-in-chat.md) e confirmam. A Waka manda um e-mail para os admins da equipe que têm e-mail verificado. Cada membro pode enviar um pedido a cada 10 minutos.
- Consulte [Recargas e avisos para admins no Slack](top-ups.md).

## Limites

- Com zero créditos, a Waka pausa para a equipe toda. Pedidos novos recebem um aviso curto em vez de resposta: admins recebem um link para "Cobrança", e membros são orientados a falar com um admin, citado pelo nome na maioria dos apps de mensagens. Um pedido que já está em andamento para no próximo passo, com um aviso no chat. Quando os créditos chegam, um pedido no chat [continua automaticamente](top-ups.md) se o aviso no chat disser isso. **Solicitações interrompidas**, em "Cobrança", lista os seus e mostra só a quantidade dos colegas. No Teams, o aviso não traz link: admins abrem "Cobrança" no console web.
- Quando o saldo da equipe está igual ou abaixo de US$ 0,50 e a recarga automática no cartão está desativada, apenas um pedido roda por vez nessa equipe. Um pedido paralelo orienta a tentar novamente quando o anterior terminar ou adicionar créditos.
- Automações por horário que vencem enquanto a equipe está sem créditos são puladas, não executadas depois. Quem criou a automação recebe uma mensagem dizendo que ela não pôde rodar.
- A Waka volta a funcionar assim que créditos são adicionados. Retome as automações por evento que foram pausadas.
- Vídeos, trabalhos parecidos e posts agendados reservam créditos até terminarem. A página "Cobrança" mostra quanto você pode usar agora.
- Enquanto uma fatura de renovação do Team não é paga, a Waka libera apenas uma carência temporária limitada (10% dos créditos mensais do plano, com teto de US$ 25) por até 7 dias e mostra um aviso com o prazo em "Cobrança". O pagamento adiciona o restante dos créditos do plano e restaura o prazo normal; sem pagamento, a carência não usada expira. Um reembolso parcial ou contestação de pagamento limita o saldo restante da fatura à parcela não reembolsada e não contestada. Um reembolso total, contestação total, fatura anulada ou marcada como incobrável retira os créditos restantes dessa fatura.
- Pedir créditos a um admin exige e-mail configurado na instalação e pelo menos um admin com e-mail verificado.
- Uma equipe com assinatura Stripe pendente ou ativa ou fatura Pix de upgrade pendente não pode ser excluída (inclusive por exclusão de conta de admin único) até cancelar a assinatura em "Cobrança"; veja [Dados e privacidade](data-and-privacy.md).
- Por padrão, a Waka faz uma pausa após 25 minutos de trabalho em um pedido. Escolha **Aprovar** para continuar ou **Parar** para encerrar o pedido. Os limites de custo do modelo por pedido e por conversa vêm desativados. Quem administra a instalação pode alterar essas opções. Aprovar a continuação não adiciona créditos nem autoriza consultas pagas. Veja [Aprovações](approvals.md).

## Equívocos comuns

- "Cada membro tem os próprios créditos." Não. O saldo é da equipe, e os pedidos de todos saem dele.
- "Só mensagens no chat gastam créditos." A maioria das automações e as chamadas pagas da AIsa também gastam.
- "Membros podem comprar créditos." Só admins trocam o plano ou compram créditos. Membros podem pedir a um admin na página "Cobrança" ou no chat.
- "A Waka pode adicionar créditos para mim." Não. Os créditos são adicionados por um admin na página "Cobrança".
