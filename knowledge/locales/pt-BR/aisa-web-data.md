---
id: aisa-web-data
title: Consultas na web e de dados em tempo real (AIsa)
summary: A Waka busca informações externas atuais, como busca na web, empresas, preços, redes sociais e finanças, por chamadas de dados pagas da AIsa, e informa o preço antes.
source: 85525967267b
---

## O que faz

Quando a resposta depende de informações externas atuais, a Waka pode consultá-las pela AIsa, um catálogo integrado de serviços de web e de dados em tempo real. Ele cobre busca na web e leitura de páginas públicas, notícias, clima, produtos, preços e marketplaces, empresas e pessoas, SEO, finanças e ações, e redes sociais. A Waka cita as fontes com exatidão e diz o que não conseguiu verificar.

## Disponibilidade e pré-requisitos

A AIsa já vem integrada: ninguém precisa conectar uma conta. Ela só funciona se a instalação tiver uma chave da AIsa configurada. Sem ela, a Waka não consegue buscar na web nem puxar dados em tempo real, mas ainda consegue ler um link público que você mandar.

Encontrar um serviço de dados, ver do que ele precisa e pedir um orçamento é grátis. Rodar uma consulta é pago por chamada. Onde a cobrança está ativada, o custo sai do saldo de créditos compartilhado da equipe.

## Como usar

Faça sua pergunta com palavras simples, por exemplo "quais são as mesas de pé mais vendidas na Amazon agora?". A Waka encontra um serviço de dados adequado, confere as entradas exatas que ele pede, faz um orçamento das chamadas que pretende fazer e depois roda essas chamadas. Ela escolhe a menor chamada que consegue responder à pergunta.

Consultas pequenas rodam sem interromper você. A Waka pede sua aprovação antes quando um novo lote levaria o total do seu pedido acima do limite automático, US$ 0,30 por padrão. Esse total inclui os lotes anteriores do mesmo pedido. O cartão mostra o custo total estimado do novo lote e até cinco consultas, com detalhes como domínios ou exemplos de palavras-chave. Se houver mais de cinco consultas, o cartão também indica quantas ficaram fora da prévia. Só o membro que fez o pedido pode aprovar.

Escolha **Aprovar** para liberar só este lote, **Aprovar até US$1** (ou o valor indicado) para definir um orçamento total ou **Recusar**. Também dá para pedir um valor específico de até US$ 100, por exemplo “Use US$ 3 para esta pesquisa”. Confirme o valor no cartão.

O orçamento vale só para você nesta conversa ou thread do Slack por sete dias. Inclui gastos anteriores e consultas em andamento. Dentro desse orçamento, os limites padrão deixam de valer. Se o próximo lote passar do saldo, a Waka mostra quanto já foi usado e pede nova aprovação. Alterar o orçamento mantém os gastos anteriores. Tarefas agendadas têm orçamentos separados.

## Limites

- A Waka só pode rodar chamadas que orçou no mesmo pedido, com exatamente as mesmas entradas.
- Um lote tem no máximo 20 chamadas.
- O orçamento é uma estimativa, e o custo final pode ser maior.
- Tarefas agendadas não podem responder a aprovações na hora. Por padrão, consultas que levariam a execução acima de US$ 0,30 são recusadas em execuções agendadas, a menos que você pré-aprove um orçamento de dados AIsa por execução ao criar ou editar a tarefa. Definir o orçamento da tarefa como US$ 0,00 bloqueia consultas pagas ou sem teto garantido.
- Com a cobrança ativada, a Waka recusa uma consulta cujo orçamento passa dos créditos que restam à equipe e avisa que a equipe não tem créditos suficientes. Quando o saldo chega a zero, a Waka não aceita pedidos até que créditos sejam adicionados. Admins recebem um link para a página "Cobrança"; os outros membros são orientados a falar com um admin.
- Se uma chamada paga passar do tempo limite, ela pode ter rodado e sido cobrada mesmo assim. No chat e em execuções agendadas com orçamento, a Waka bloqueia repetir a mesma chamada que atingiu o tempo limite e interrompe novas chamadas pagas após dois lotes sem teto com tempo limite excedido na mesma execução.
- Se o serviço de dados rejeitar uma chamada, a Waka diz que não conseguiu verificar em vez de chutar.

## Equívocos comuns

- "Toda consulta na web custa créditos." Ler um link público que você manda não usa a AIsa; buscas e dados em tempo real usam.
- "A Waka pode pular a aprovação se eu pedir." Acima dos limites, a aprovação é sempre exigida de quem fez o pedido.
- "Um orçamento é um preço fixo." É uma estimativa.
- "A AIsa precisa de uma conta conectada." Ela precisa só da chave da instalação, não de uma conexão por membro.
