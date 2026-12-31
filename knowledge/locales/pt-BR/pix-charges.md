---
id: pix-charges
title: Cobranças Pix com o Asaas
summary: Conecte a conta Asaas da sua empresa, crie uma cobrança Pix pelo chat, confira se foi paga e cancele. O que precisa de aprovação e o que a Setall não faz.
---

## O que faz

A Setall cria cobranças Pix na conta Asaas da sua própria empresa. Você recebe a imagem do QR code e o código copia e cola para enviar ao cliente. Também pode perguntar se uma cobrança foi paga, listar as mais recentes e cancelar uma que ainda não foi paga. O dinheiro vai direto para a sua conta Asaas. A Setall nunca fica com ele.

## Disponibilidade e pré-requisitos

Este é um teste limitado. Se o Asaas não aparece em Integrações, sua instalação ainda não o oferece à sua equipe.

- Sua empresa precisa ter uma conta Asaas própria e aprovada, com uma chave Pix cadastrada.
- Um administrador da equipe faz a conexão uma vez. Depois, toda a equipe pode usar no chat da web, no WhatsApp, no Telegram, no iMessage e em conversas internas do Slack. Não funciona por e-mail, no Microsoft Teams nem em canais do Slack com pessoas de fora.
- O Asaas exige o nome e o CPF ou CNPJ de cada pagador.

## Como usar

1. Um administrador cria no Asaas uma chave de API só para a Setall, com os saques via API desativados. Se o Asaas mostrar uma lista de permissões, a chave precisa ler e alterar clientes e cobranças e ler os dados da conta, sem transferências, pagamento de contas, transações Pix nem recargas de celular.
2. O administrador abre **Integrações → Asaas → Conectar o Asaas**, escolhe o ambiente e informa a chave. Nunca cole uma chave no chat.
3. Peça no chat, por exemplo: “Cobre R$ 350 da Maria por Pix pelo pedido 1042, com vencimento na sexta”. Informe o CPF ou CNPJ se for um pagador novo.
4. Confira o cartão e aprove. Ele mostra a conta que recebe, o pagador, o valor, o vencimento e a finalidade. Depois a Setall entrega o QR code e o código copia e cola.
5. Mais tarde, pergunte “A Maria pagou o pedido 1042?” ou peça “Cancele a cobrança do pedido 1042”.

## Limites

- Cada cobrança pode ser de no máximo R$ 5.000. Um administrador pode aumentar ou reduzir esse valor na página do Asaas, que sempre mostra o que está valendo. A Setall recusa uma cobrança maior e informa o valor máximo.
- Cadastrar um pagador, criar uma cobrança e cancelar uma cobrança sempre precisam da sua aprovação. Não é possível deixar isso automático, e as automações só podem consultar.
- Um novo pedido com o mesmo pagador, valor, vencimento e número de pedido devolve a primeira cobrança. Para criar uma segunda, informe outro número de pedido.
- Se a sua conta não tiver no Asaas uma chave Pix que funcione, ele cria a cobrança, mas não gera o código. A Setall avisa. Cadastre uma chave Pix no Asaas e depois peça à Setall o código da mesma cobrança.
- Se o Asaas não responder, a Setall avisa que o resultado é desconhecido e não envia a cobrança de novo. Peça para conferir alguns minutos depois.
- Todos na equipe que podem usar o Asaas no chat veem os nomes dos pagadores e as cobranças. A Setall mostra só os últimos dígitos de um CPF ou CNPJ.
- A Setall não avisa por conta própria quando um pagamento chega. Peça para ela conferir.
- A Setall não faz estornos, transferências nem saques, não cria cobranças por cartão ou boleto, não parcela e não configura o Pix Automático. Use o Asaas para isso.
- Ao desconectar, a chave é apagada da Setall. As cobranças já criadas continuam no Asaas e ainda podem ser pagas. Exclua a chave também no Asaas.

## Equívocos comuns

Uma captura de tela ou um comprovante não prova o pagamento. A Setall só diz que uma cobrança foi paga quando o Asaas informa que o dinheiro foi recebido. Um pagamento que o Asaas ainda retém para análise não conta. Cancelar uma cobrança não devolve dinheiro. Apenas impede que um código não pago seja usado.
