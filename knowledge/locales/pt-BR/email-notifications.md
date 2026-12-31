---
id: email-notifications
title: E-mails da Setall
summary: Quais e-mails a Setall envia (códigos de acesso, convites, mudanças de equipe e conta, cobrança, automações, contas expiradas), quem recebe cada um e em qual idioma.
---

## O que faz

Quando o e-mail está configurado na instalação, a Setall envia e-mails curtos sobre sua conta, sua equipe e seu trabalho. Cada e-mail tem um título, algumas linhas e, em geral, um botão que abre a página certa no app web, e diz no final por que você o recebeu.

E-mails para você:

- Códigos de acesso e códigos de verificação adicional.
- Quando um [e-mail para a Setall](channel-email.md) precisa de confirmação, a Setall envia um aviso separado ao seu endereço de login verificado. Ele não inclui o conteúdo original e só abre Apps de mensagens. Se não foi você, ignore o aviso. Você recebe no máximo um aviso por conta a cada 24 horas. Ao confirmar uma mensagem com sucesso, você libera o próximo aviso. A Setall só o envia quando chega outro e-mail que precisa de confirmação. Se você confirmar uma mensagem e sair, não receberá lembretes sobre as demais enquanto não chegar um e-mail assim. O limite continua valendo se você ignorar o aviso, escolher **Não fui eu** ou se a confirmação falhar.
- Onde há [acesso antecipado](early-access.md), aprovação no idioma da solicitação, com data de validade. Ative a conta e crie a equipe elegível antes dessa data para receber US$ 200. Reenviar substitui o link sem estender o prazo. Recusar não envia e-mail.
- Um e-mail de boas-vindas quando você cria uma conta. Contas criadas com "Continuar com o Slack" ou "Adicionar ao Slack" não recebem esse e-mail.
- Uma confirmação depois que sua conta é excluída.
- Um convite quando um admin convida você para uma equipe.
- Quando um admin remove você de uma equipe, quando sua função muda entre Admin e Membro, ou quando uma equipe de que você faz parte é excluída.
- Quando alguém aceita um convite que você enviou.
- Nas automações agendadas que enviam resultados para o chat web, você recebe o início de cada resultado e um link quando a execução falha. Se a entrega falhar várias vezes, você recebe [sugestões de correção](task-summaries.md).
- Quando uma das suas próprias contas conectadas expira ou um dos seus servidores MCP pessoais precisa de um novo login.
- Quando um colega pede para ver um Doc que você criou e a Setall não consegue falar com você no Slack, Teams, Telegram ou iMessage. Se quem criou o Doc saiu da equipe, até cinco admins recebem este e-mail.
- Quando você recebe acesso a um Doc que pediu para ver e a Setall não consegue falar com você nesses apps.

E-mails para os admins da equipe:

- Quando alguém entra na equipe pelo link de convite.
- Quando uma conta conectada da equipe expira ou um servidor MCP personalizado da equipe precisa de um novo login.
- Cobrança: pagamento recebido (créditos do plano ou uma recarga), falha na renovação, um lembrete cerca de um dia antes do fim do período de carência de uma renovação não paga, uma assinatura encerrada, faturas e lembretes de recarga, alertas de orçamento e de uso, e pedidos de mais créditos feitos por membros.

Quando uma conta conectada expira e sua equipe usa a Setall no Slack, a Setall envia uma mensagem direta no Slack com um link para reconectar, em vez do e-mail. O e-mail só é enviado se essa mensagem não puder ser entregue.

## Disponibilidade e pré-requisitos

Os e-mails exigem que o e-mail esteja configurado na instalação; no serviço hospedado em setall.com ele está. Sem isso, a Setall não envia nenhum e-mail e todo o resto continua funcionando: os convites viram links para copiar, e os avisos listados aqui simplesmente não são enviados, exceto os de contas expiradas no Slack.

Os e-mails de cobrança vão para até cinco dos admins mais antigos da equipe com endereço de e-mail verificado. Os e-mails vão apenas para endereços reais, nunca para contas provisórias criadas para apps de mensagens.

## Como usar

- Idioma: cada e-mail usa o idioma salvo no seu "Perfil". Os códigos de acesso usam o idioma da página em que você estava, e o e-mail de boas-vindas também, quando ainda não há idioma salvo.
- Links: os botões abrem a página de que você precisa, como "Membros", "Cobrança", "Automações" ou "Integrações". Entre na sua conta se for solicitado.
- Imagens: o logotipo e as fontes da Setall são carregados do site da instalação. Se o seu app de e-mail bloquear imagens, o texto continua legível por completo.

## Limites

- Não é possível desativar e-mails individualmente. Códigos de acesso, convites e e-mails de cobrança são necessários para usar a Setall.
- O e-mail da automação contém cerca dos primeiros 400 caracteres do resultado, então essa parte fica guardada na sua caixa de entrada. O resultado completo continua no chat web.
- Os e-mails são enviados uma vez, quando as coisas acontecem. Se o envio falhar, a Setall não tenta de novo e a ação em si continua valendo.
- A Setall não envia e-mails de marketing, sequências de boas-vindas nem lembretes para você voltar.

## Equívocos comuns

- Uma resposta a estes e-mails não chega à Setall nem à sua equipe. Para escrever à Setall por e-mail, use o endereço em "Apps de mensagens", se sua equipe tiver esse recurso. Veja [Escreva para a Setall por e-mail](channel-email.md).
- Um e-mail não concede acesso. Um membro removido continua removido mesmo que abra um e-mail de convite antigo.
- Os resultados enviados para WhatsApp, Telegram, iMessage ou Slack chegam nesse chat, não por e-mail. Automações iniciadas por um evento não enviam e-mail.
