---
id: aisa-web-data
title: Dados da web em tempo real e chamadas pagas da AIsa
summary: A Setall busca na web por conta própria e usa chamadas pagas da AIsa para dados em tempo real (empresas, preços, redes sociais, finanças) e para gerar imagens ou vídeos, informando o preço antes.
---

## O que faz

A Setall pode buscar na web pública e ler páginas públicas por conta própria. Para informações mais aprofundadas ou estruturadas, ela usa a AIsa, um catálogo integrado de serviços pagos de dados em tempo real: notícias, clima, produtos, preços e marketplaces, empresas e pessoas, SEO, finanças e ações, e redes sociais. A AIsa também oferece serviços pagos de geração, como imagens e vídeos curtos. A Setall cita as fontes com exatidão e diz o que não conseguiu verificar.

Ao fazer várias consultas, o Setall informa o que encontrou em cada uma e quais resultados não conseguiu verificar. Um resultado vazio significa que o serviço concluiu a consulta sem encontrar correspondências. Se algumas consultas falharem, você ainda recebe os outros resultados. O Setall indica quais consultas podem ser repetidas depois de corrigir os dados, recuperar o acesso, adicionar saldo ou aguardar o fim do limite temporário de solicitações. Se o serviço enviar respostas conflitantes para uma consulta ou omitir seu estado, o valor cotado conta para o orçamento enquanto a cobrança real permanece sem confirmação. O Setall bloqueia uma nova tentativa paga na mesma conversa ou na mesma execução de uma automação por horário com orçamento.

## Disponibilidade e pré-requisitos

A AIsa já vem integrada: ninguém precisa conectar uma conta. Ela só funciona se a instalação tiver uma chave da AIsa configurada. Sem ela, a Setall ainda consegue buscar na web e ler um link público que você mandar, mas não consegue usar os serviços de dados e de geração da AIsa. Gerenciar as contas de anúncios e de redes sociais da equipe usa a mesma chave, mas um admin da equipe precisa conectar cada conta antes; veja [Campanhas de anúncios](ad-campaigns.md) e [Publicações em redes sociais](social-media.md).

Encontrar um serviço de dados, ver do que ele precisa e pedir um orçamento é grátis. Rodar uma consulta é pago por chamada. Onde a cobrança está ativada, o custo sai do saldo de créditos compartilhado da equipe.

## Como usar

Faça sua pergunta com palavras simples, por exemplo "quais são as mesas de pé mais vendidas na Amazon agora?". A Setall encontra um serviço de dados adequado, confere as entradas exatas que ele pede, faz um orçamento das chamadas que pretende fazer e depois roda essas chamadas. Ela escolhe a menor chamada que consegue responder à pergunta.

Consultas pequenas rodam sem interromper você. A Setall pede sua aprovação antes quando um novo lote levaria o total do seu pedido acima do limite automático, US$ 0,30 por padrão. Esse total inclui os lotes anteriores do mesmo pedido. O cartão mostra o custo total estimado do novo lote e até cinco consultas, com detalhes como domínios ou exemplos de palavras-chave. Se houver mais de cinco consultas, o cartão também indica quantas ficaram fora da prévia. Só o membro que fez o pedido pode aprovar. Se uma consulta paga for apenas um complemento, a Setall primeiro envia o que já encontrou e depois oferece a consulta com o preço.

Escolha **Aprovar** para liberar só este lote, **Aprovar até 400 créditos** (ou o valor indicado) para definir um orçamento total ou **Recusar**. Também dá para pedir um valor específico de até US$ 100, por exemplo “Use 1.000 créditos para esta pesquisa”. Confirme o valor no cartão. Com a cobrança ativada, os cartões e orçamentos mostram créditos. Sem ela, mostram dólares.

O orçamento vale só para você nesta conversa ou thread do Slack por sete dias. Inclui gastos anteriores e consultas em andamento. Dentro desse orçamento, os limites padrão deixam de valer. Se o próximo lote passar do saldo, a Setall mostra quanto já foi usado e pede nova aprovação. Alterar o orçamento mantém os gastos anteriores. Automações por horário têm orçamentos separados.

## Limites

- A Setall só pode rodar chamadas que orçou no mesmo pedido, com exatamente as mesmas entradas. Se uma nova cotação para a mesma consulta falhar, a Setall precisa obter um novo preço antes de executá-la.
- Um lote tem no máximo 20 chamadas.
- A geração de vídeo e outras tarefas demoradas terminam depois que a Setall responde e são cobradas quando terminam, não quando começam. A Setall reserva o valor cotado no início; ele conta uma única vez no seu orçamento, e consultar o andamento é gratuito. A equipe paga o custo final, que pode ser menor ou maior que o valor reservado. Em caso de falha ou cancelamento, vale o custo final. Créditos reservados não podem ser gastos e não acionam a recarga automática. Se eles cobrirem todos os créditos restantes, novos pedidos ficam pausados até as tarefas terminarem ou até que créditos sejam adicionados. A página Cobrança mostra o saldo antes dos valores reservados.
- Se alguma consulta não tiver preço máximo, o cartão de aprovação avisa que o custo real pode ser maior, mesmo quando a estimativa é zero.
- Automações não podem pedir sua aprovação para uma consulta paga. Por padrão, consultas que levariam a execução acima de US$ 0,30 são recusadas em automações por horário, a menos que você pré-aprove um orçamento de dados AIsa por execução ao criar ou editar a automação. Definir o orçamento da automação como 0 bloqueia consultas pagas ou sem teto garantido. Automações iniciadas por um evento não podem fazer consultas pagas.
- Com a cobrança ativada, a Setall recusa uma consulta cujo orçamento passa dos créditos que restam à equipe e avisa que a equipe não tem créditos suficientes. Quando o saldo chega a zero, a Setall não aceita pedidos até que créditos sejam adicionados. Admins recebem um link para a página "Cobrança"; os outros membros são orientados a falar com um admin.
- Se uma chamada paga passar do tempo limite, ela pode ter rodado e sido cobrada mesmo assim. No chat e em automações com orçamento, a Setall bloqueia repetir a mesma chamada que atingiu o tempo limite e interrompe novas chamadas pagas após dois lotes sem teto com tempo limite excedido na mesma execução.
- Se você parar a Setall enquanto uma consulta paga está em andamento, a consulta ainda pode terminar e é cobrada pelo custo real. A Setall bloqueia a mesma consulta até a primeira terminar, por até cerca de quatro minutos. Rodá-la de novo depois disso gera uma nova cobrança.
- Se um serviço recusar uma consulta ou um pedido de preço, a Setall pode explicar o motivo quando o serviço fornecer uma explicação que possa ser compartilhada. Caso contrário, a Setall informa o que não conseguiu verificar.

## Equívocos comuns

- "Toda consulta na web é uma chamada paga da AIsa." Buscas comuns na web e a leitura de um link público não usam a AIsa; as chamadas de dados e de geração da AIsa usam.
- "A Setall pode pular a aprovação se eu pedir." Acima dos limites, a aprovação é sempre exigida de quem fez o pedido.
- "Um orçamento é um preço fixo." É uma estimativa.
- "A AIsa precisa de uma conta conectada." Ela precisa só da chave da instalação, não de uma conexão por membro.
