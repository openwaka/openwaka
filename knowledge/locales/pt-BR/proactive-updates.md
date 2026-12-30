---
id: proactive-updates
title: Atualizações proativas e cobertura de ausências
summary: Quando a Setall escreve no Slack ou no Teams sem ser chamada, como admins pausam ou ativam as Rotinas do sistema e como ela responde a perguntas factuais para colegas ausentes.
---

## O que faz

Estas três funções são independentes das [respostas sem @menção](channel-slack.md). A cobertura de ausências tem prioridade.

- **Heartbeat** procura trabalho parado: uma automação da equipe por horário que continua falhando, uma pergunta que ninguém respondeu ou um Doc que mensagens recentes mostram estar desatualizado. Antes de escrever, a Setall pesquisa o que puder, como um fato que falta na web, e diz o que encontrou.
- **Descoberta de rotinas** (Workflow Discovery) procura trabalho que as pessoas repetem à mão, como um relatório que alguém escreve toda sexta-feira. A Setall conta a essa pessoa o que notou e se oferece para assumir.
- **Cobertura de ausências** responde a uma pergunta factual na thread quando o colega mencionado está ausente. Fica desativada até um admin ativá-la.

A maioria das verificações termina em silêncio. A Setall só escreve quando encontra algo concreto.

## Disponibilidade e pré-requisitos

O Heartbeat e a Descoberta de rotinas funcionam no [Slack](channel-slack.md) e no [Teams](channel-teams.md); a cobertura, só no Slack. As três usam os créditos da equipe, mesmo quando a verificação termina em silêncio. Quando os créditos acabam, elas param até haver créditos de novo.

Heartbeat e Descoberta de rotinas, chamadas juntas de Rotinas do sistema, começam de formas diferentes. O Heartbeat fica ativo em toda equipe com Slack ou Teams até um admin pausá-lo. A Descoberta de rotinas fica desativada até um admin ativá-la. Toda a equipe pode vê-las. Só admins podem ativá-las, pausá-las, retomá-las ou ativar a cobertura.

A Setall lê as automações da equipe por horário, os Docs da equipe e os canais públicos internos do Slack em que entrou. No Teams, cada verificação fica em uma única equipe do Teams: lê os canais padrão dela e escreve só lá ou para membros dela. A próxima vai para outra equipe em que alguém escreveu. A cobertura de ausências também pode ler o canal privado em que a pergunta foi feita. Quando o Slack limita a leitura, as verificações podem usar [mensagens salvas](data-and-privacy.md), incluindo respostas novas em tópicos antigos. Mensagens anteriores podem ficar de fora.

## Como usar

1. Ver as rotinas: abra "Automações" e escolha "Rotinas do sistema". Cada linha mostra a próxima verificação ou por que a rotina não está rodando.
2. Admins podem ativar, pausar ou retomar uma rotina na linha correspondente. A pausa impede novos envios mesmo durante uma verificação. Só um admin pode desfazer uma pausa manual.
3. Aceitar uma oferta: responda na mesma thread ou DM, por exemplo “Sim, pode configurar.” A Setall pergunta o que não estiver claro, como o horário ou o canal, e depois cria a automação. Nada é criado antes do seu sim. Se ela publicar fora da equipe ou incluir consultas pagas ou etapas aprovadas antes, também precisa da [sua aprovação](approvals.md). Veja [Automações](scheduled-tasks.md).
4. Ativar a cobertura (admins): em "Configurações → Membros", abra a aba "Configurações" e ative "Cobrir colegas ausentes". Admins também podem mudar as duas configurações [pelo chat](change-settings-in-chat.md).
5. Ter cobertura: use um status do Slack que mostre sua ausência, como “Férias”, “Fora do escritório” ou 🌴. Quando um colega mencionar você em um canal, a Setall pode responder na thread. A resposta diz que é em seu lugar, traz o link da fonte e avisa que a Setall não pode aprovar nem decidir nada por você.
6. Voltar: remova o status. Depois da sua próxima mensagem em um canal em que a Setall está, ela envia uma DM com links de até cinco threads que respondeu nos últimos 30 dias.

Quando as verificações acontecem, no fuso horário da equipe ou, se não houver um definido, no de quem conectou o Slack ou o Teams:

- O Heartbeat faz verificações de segunda a sexta, por volta das 9h e das 15h. Ele pula a verificação se ninguém escreveu desde a anterior.
- A Descoberta de rotinas roda pela primeira vez em até cerca de dois dias úteis depois de ativada. A cada oferta, ela espera mais: 5, 10 e depois 20 dias úteis.
- A Setall pula verificações com mais de uma hora de atraso. Se não estiver em nenhum canal público, também pula a verificação, exceto no caso do Heartbeat quando há automações da equipe. Verificações puladas não gastam créditos.

Quando a equipe fica sem atividade:

- Em um workspace do Slack com uma ou duas pessoas, as duas rotinas são pausadas após três dias sem atividade, mas não nos primeiros quatro dias. Um admin pode retomá-las.
- No plano gratuito, as verificações param após 21 dias sem mensagens e voltam quando alguém escreve. Após 84 dias, as rotinas são pausadas e voltam sozinhas com a próxima mensagem.

## Limites

- Uma verificação envia no máximo uma mensagem em canal e cinco DMs. Cada DM trata só do trabalho da própria pessoa. Um canal recebe no máximo uma mensagem por dia dessas verificações. Quando a mensagem trata de algo que as pessoas escreveram, a Setall responde naquela thread.
- O Heartbeat pode pesquisar na web, abrir páginas públicas e conferir se um domínio está registrado. Os termos de busca vão para um serviço de pesquisa. A Setall tem instruções para não incluir clientes, pessoas, projetos internos nem números. Um nome que vocês pensam em usar publicamente pode ser pesquisado sozinho. A Setall só abre páginas dos resultados de busca ou citadas nas suas mensagens e nos seus Docs.
- As Rotinas do sistema nunca leem canais privados, DMs, canais com convidados ou outras empresas, canais do Teams com `follow-ups off`, automações pessoais, arquivos privados ou memória pessoal.
- A Setall não cria automações, não edita Docs nem altera outros apps durante uma verificação ou resposta de cobertura. Se o trabalho termina em algo sensível, como e-mails a clientes ou pagamentos, ela oferece um rascunho para uma pessoa revisar.
- A cobertura só responde com fatos encontrados em Docs da equipe ou mensagens de canais. Ela fica em silêncio diante de aprovações, decisões, opiniões, promessas e assuntos confidenciais, e quando não encontra uma fonte.
- A cobertura responde uma vez por thread, e só se a mensagem mencionar um colega ausente e mais ninguém. Não funciona em DMs, DMs em grupo nem em canais com convidados ou outras empresas. Se o colega ausente já respondeu, a Setall não interfere.
- Se uma verificação for interrompida, a Setall não a repete. Ela continua na próxima.

## Equívocos comuns

- “A Setall está quieta, então deve estar com defeito.” O silêncio é o resultado normal. "Rotinas do sistema" mostra a próxima verificação. Se ali disser que a Setall não entrou em nenhum canal público do Slack, um admin pode usar "Adicionar a canais".
- “As Rotinas do sistema são minhas automações.” Não. Você não pode mudar o horário nem as instruções delas. Para um relatório fixo, crie uma [automação](scheduled-tasks.md).
- “A Setall pode aprovar algo enquanto um gestor está fora.” Não. Ela só repete o que a equipe já registrou.
- “Pausar as rotinas também desativa a cobertura.” Não. A cobertura tem um controle próprio em "Membros".
