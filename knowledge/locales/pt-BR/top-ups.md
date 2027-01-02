---
id: top-ups
title: Recargas e recarga automática
summary: Como admins compram créditos com cartão ou Pix, definem recarga automática ou lembrete por Pix com limite de gasto, recebem avisos e encontram faturas. O que continua depois da recarga.
---

## O que faz

As recargas adicionam créditos ao saldo da equipe entre as renovações do plano. Os créditos de recarga nunca expiram, e a Setall só os usa depois dos créditos acumulados e dos créditos do plano.

Há três jeitos de adicionar créditos, todos na página "Cobrança":

- "Recarregar": comprar um pacote de créditos agora.
- Recarga automática (equipes que pagam com cartão): escolha um saldo mínimo, um pacote e um limite de gasto por período. A Setall compra um pacote quando o gasto leva o saldo de um valor acima do mínimo até esse mínimo ou abaixo dele.
- Lembrete de recarga (equipes que pagam com Pix): em vez de cobrar automaticamente, a Setall envia aos admins, por e-mail, um código Pix do pacote escolhido.

## Disponibilidade e pré-requisitos

- Só admins da equipe podem comprar créditos ou mudar essas configurações. Membros podem usar "Pedir mais a um administrador" na página "Cobrança", que envia um e-mail aos admins.
- As recargas e a recarga automática vêm com o plano Team e exigem que ele esteja ativo e pago. No plano Grátis, a página "Cobrança" oferece "Mudar para o Team", e a Setall pausa quando os créditos grátis acabam.
- O botão "Recarregar" só aparece onde a instalação oferece recargas avulsas.
- Os pacotes e os preços aparecem na página "Cobrança", em dólares americanos ou, para equipes no Brasil, em reais. A janela de recarga também mostra quanto custam, aproximadamente, 1.000 créditos numa recarga e como parte de um plano.

## Como usar

- Recarga: escolha "Recarregar" no cartão "Créditos" (ele também aparece no aviso de créditos esgotados), escolha um pacote, confira os créditos que você vai ter depois da recarga e pague. Um cartão salvo é cobrado na hora, e os créditos são adicionados. Se o seu banco pedir uma confirmação extra, ou se a equipe pagar com Pix, você vai para uma página de pagamento do Stripe; com Pix, você paga com um QR code ou um código Pix no app do banco. Ao tentar novamente na mesma janela, a compra usa a mesma fatura. Se o preço do pacote mudar, confira o novo valor e confirme de novo.
- Recarga automática: em "Recarga automática", ative a opção e escolha abaixo de qual limite os créditos disparam a recarga, qual pacote comprar e o máximo a gastar com recargas automáticas por período de cobrança. A página mostra quanto desse limite já foi usado no período e quando ele reinicia.
- Lembrete de recarga: equipes com Pix definem o mesmo limite mínimo e o mesmo pacote. Os admins recebem o código Pix por e-mail, e os créditos chegam alguns segundos depois que um deles paga. O Pix permite uma cobrança automática por mês, e o plano já usa essa cobrança; para recarregar sem que alguém pague manualmente, adicione um cartão, confira o limite por período em Cobrança e ative a recarga automática no cartão. Ao trocar o Pix por um cartão, o lembrete fica pausado.
- Faturas: admins veem uma lista "Faturas" com cada plano Team, mudança de plano, recarga e recarga automática, os créditos adicionados e se está paga, em aberto ou anulada. Pague uma fatura em aberto pela lista ou baixe qualquer fatura em PDF.

## Limites

- Se a resposta consumir os últimos créditos, você pode fazer outra pergunta sobre ela após a recarga. A Setall mantém a resposta e não a repete.
- Um pedido no chat que parou por falta de créditos continua automaticamente na mesma conversa se o saldo passar de US$ 0,50 em até 24 horas (22 no WhatsApp). A Setall avisa antes, não repete etapas concluídas e continua pedindo as aprovações. Para cancelar, envie `!stop` ou um novo pedido nessa conversa, ou apague sua mensagem no Slack. Se o aviso da Setall disser para você pedir que ela continue, faça isso depois da recarga, por exemplo quando uma etapa ainda estava em andamento ou pessoas de fora podem ler a conversa. Automações e metas nunca continuam dessa forma.
- O saldo mínimo deve ser menor que a quantidade de créditos do pacote. Se o saldo já estiver no mínimo ou abaixo dele ao salvar uma alteração, a Setall também compra um pacote ou envia uma fatura Pix. Gastos adicionais enquanto o saldo continua baixo não repetem a compra ou o lembrete.
- O limite por período deve cobrir pelo menos um pacote. Os admins recebem um e-mail quando as recargas no cartão atingem 80% do limite. Se o próximo pacote ultrapassaria o limite, recebem apenas o aviso de pausa. As recargas podem voltar no próximo período ou se um admin aumentar o limite.
- Os admins recebem um e-mail quando a equipe já usou 70% e 90% dos créditos que tinha após a última recarga ou renovação, e quando os créditos acabam. Adicionar créditos reinicia a contagem. Se um gasto cruzar vários níveis, o aviso indica o mais alto. Com um pacote disponível configurado para recarga automática ou lembrete Pix, o aviso de uso só chega quando os créditos acabam.
- A Setall também envia esses avisos de uso e de orçamento por mensagem direta no Slack, mesmo sem envio de e-mail. Ela seleciona até cinco admins com e-mail verificado, por ordem de entrada na equipe. Seu e-mail precisa corresponder ao de uma conta ativa de membro pleno no espaço do Slack conectado à equipe. Membros comuns e canais não recebem esses avisos.
- O e-mail e a mensagem de uso começam pelo que a Setall fez desde a última adição de créditos: quantas solicitações atendeu e de quantas pessoas, quantos documentos escreveu e quantas automações executou. Essa parte não aparece quando ainda há pouco a contar. Depois mostram os créditos restantes e por quanto tempo eles devem durar. Nenhum membro ou automação é citado pelo nome.
- Na mensagem, "Ver uso" abre o detalhamento completo de em que os créditos foram gastos. Os outros botões abrem Cobrança para adicionar créditos ou gerenciar a recarga automática. Receber a mensagem não gasta créditos.
- Se algum dos admins selecionados não receber a mensagem aos 70%, aos 90% ou quando a recarga automática atingir o limite e pausar, a próxima resposta a um admin no chat web ou por mensagem direta (WhatsApp, Telegram, iMessage ou Slack) inclui o saldo e um link para Cobrança uma única vez. Adicionar créditos antes cancela o aviso.
- O maior pacote não está disponível para recarga automática; compre-o com "Recarregar".
- Se uma cobrança no cartão precisar de confirmação extra, a recarga automática é desativada, e os admins recebem a fatura por e-mail para pagar.
- As recargas não mudam o plano. Encerrar o plano Team mantém os créditos de recarga, mas novas recargas exigem um plano ativo.
- Os e-mails para os admins exigem que o e-mail esteja configurado na instalação e que haja um admin com endereço verificado.

## Equívocos comuns

- "Os créditos de recarga expiram como os créditos do plano." Não. Os créditos de recarga nunca expiram.
- "A recarga automática não tem teto." Ela nunca gasta mais do que o limite por período de cobrança que um admin definiu.
- "Membros podem fazer recarga." Só admins podem. Membros podem pedir a um admin pela página "Cobrança".
- "A Setall pode comprar créditos se eu pedir no chat." Não. Os créditos são comprados na página "Cobrança".
