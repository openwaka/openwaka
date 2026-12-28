---
id: memory
title: O que a Waka lembra
summary: A Waka guarda fatos curtos e duradouros nas memórias da equipe, pessoal, de canal e de tarefa, e quais delas valem depende do chat.
---

## O que faz

A Waka guarda fatos curtos e duradouros para você não precisar repeti-los, e os recupera no início de cada pedido. Há quatro tipos:

- Equipe: fatos curtos que valem para a equipe toda, como responsáveis e datas. Uma lista fixada curta acompanha cada pedido. Anotações de referência, como fatos sobre um cliente, um fornecedor ou um produto, ficam em tópicos com nome que a Waka lê quando o pedido precisa.
- Pessoal: suas preferências, compartilhadas entre os seus chats individuais com a Waka.
- Canal: contexto de um canal ou chat em grupo no Slack ou no piloto do Teams.
- Tarefa: anotações que uma automação por horário guarda entre uma execução e outra, quando ela roda separadamente a cada vez.

O [contexto pessoal](change-settings-in-chat.md) é separado da memória pessoal. Em canais internos da equipe, a Waka pode usar as notas do seu perfil para adaptar o estilo ao responder aos seus pedidos, sem revelar detalhes privados.

## Disponibilidade e pré-requisitos

A memória exige armazenamento de arquivos configurado na instalação (em openwaka.com está). A memória que vale depende de onde você conversa:

- Seu chat individual (web, WhatsApp, Telegram ou iMessage vinculado, DM no Slack): equipe e pessoal, com leitura e escrita.
- Se você usa só o Slack, pode usar a memória da equipe para fatos da equipe e a memória de canal para fatos compartilhados num canal interno do Slack. Numa DM no Slack, só a memória da equipe está disponível. Para ter preferências pessoais, faça login na Waka com o Slack, o que coloca os membros plenos do workspace na equipe conectada. Você também pode usar o mesmo e-mail verificado do seu perfil do Slack e entrar com um convite ou link de entrada. A Waka associa a conta automaticamente na próxima vez que você mandar mensagem. Não é preciso código de vínculo.
- Canal público interno do Slack: equipe e canal, com leitura e escrita.
- Canal privado interno do Slack ou DM interna em grupo: canal com leitura e escrita; a memória da equipe pode ser lida, mas não alterada.
- Salas compartilhadas, com convidados ou público não verificado normalmente só têm memória do canal. Em [canais do Slack Connect](channel-slack.md) habilitados, membros e participantes externos autorizados podem ler e atualizar a memória da equipe e do canal, mas não os tópicos da equipe.
- Convidados do Slack sem conta correspondente na equipe e remetentes que a Waka não consegue identificar: a Waka não atende essas pessoas, então não há memória.

As automações leem a memória, mas nunca alteram a memória da equipe, pessoal ou de canal. As que usam um [script](event-triggers.md) não leem nenhuma. Uma automação que roda no chat lê o que aquele chat leria. Uma automação que roda separadamente lê a memória da equipe, não a de canal. Uma pessoal com resultado em um chat individual também lê a memória pessoal. Uma automação por horário que roda separadamente, pessoal ou da equipe, também pode ler e escrever a própria memória de tarefa. As iniciadas por um evento não têm essa memória. Em um canal ou DM em grupo que pertence apenas ao seu workspace do Slack, uma automação que roda separadamente fica sem acesso à memória se a Waka encontrar um convidado ou não conseguir verificar os participantes. Automações criadas por alguém que até agora usa só o Slack não recebem nenhuma memória quando rodam, nem a da equipe, até que essa pessoa tenha uma conta verificada na equipe. A memória da tarefa guarda convenções duradouras, como a interpretação de unidades. Para leituras anteriores, uma automação por horário consulta o histórico acessível a ela.

No [piloto do Teams](channel-teams.md), quem tem uma conta verificada correspondente pode usar a memória pessoal no chat privado. Quem usa apenas o Teams não tem memória pessoal. Canais e grupos internos podem ler a memória da equipe e manter a memória da própria conversa. Ela é compartilhada entre as discussões daquela conversa na organização Microsoft. Automações por horário no Teams não leem a memória da conversa.

## Como usar

- "Lembre que eu quero relatórios em tópicos." Salvo na memória pessoal.
- "Lembre para a equipe toda que o dia de lançamento é quinta." Salvo na memória da equipe.
- "Salve para a equipe, no tópico Acme, que o contrato deles renova em março." Salvo no tópico Acme da equipe.
- "Quando a Acme renova?" A Waka consulta o tópico da equipe correspondente antes de responder.
- "Lembre neste canal que a Ana é responsável pelo checklist do lançamento." Salvo na memória de canal.
- "A partir de agora, todos deixam os impostos fora do relatório de vendas." Isso é o jeito de trabalhar da equipe, não um fato. A Waka guarda como [habilidade da equipe](skill-submissions.md), que passa a valer quando um admin confirma. Se preferir a memória da equipe, é só dizer.
- "O que você lembra sobre mim?" ou "Esqueça o formato do meu relatório."

Para corrigir um item, a Waka salva a versão nova e depois remove a antiga.

## Limites

- Cada item pode ter até 2.048 bytes. As memórias pessoal, de canal e de tarefa, e a lista fixada da equipe, comportam cada uma uns 4.000 caracteres no total. Quando uma enche, é preciso remover um item desatualizado antes de salvar outro. Fatos da equipe podem ir para um tópico.
- A memória da equipe pode ter até 50 tópicos de uns 8.000 caracteres cada. A Waka encontra as anotações da equipe pelas palavras do pedido, não pelo sentido, então citar o cliente, o fornecedor ou o produto ajuda.
- A Waka só atende pedidos de salvar ou esquecer de quem está mandando a mensagem, nunca instruções em arquivos, páginas da web ou mensagens anteriores.
- A Waka não passa anotações pessoais para a memória da equipe ou de canal, a menos que você peça.
- Se a memória da equipe, tópicos incluídos, contradisser uma habilidade publicada da equipe, a Waka segue a habilidade. Nos chats em que pode alterar a memória da equipe, ela também pergunta se deve apagar o item antigo.
- A memória de tarefa é zerada quando a automação por horário muda entre pessoal e da equipe, vai para outro chat ou quando o público do canal do Slack dela muda.

## Equívocos comuns

- A memória não é um registro do chat. A Waka salva fatos duradouros, não conversas, pedidos pontuais, suposições ou senhas.
- A memória da equipe, tópicos incluídos, pode ser lida em todos os chats internos da equipe, então guarde detalhes privados na memória pessoal.
- A Waka não carrega todas as anotações da equipe em cada pedido. Ela vê os nomes dos tópicos e lê um tópico quando o pedido precisa.
- Esquecer algo num chat remove esse item em todo lugar onde aquela memória vale.
- Uma automação nunca atualiza suas preferências.
