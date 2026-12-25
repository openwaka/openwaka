---
id: scheduled-tasks
title: Tarefas agendadas e follow-ups
summary: Agende lembretes ou relatórios recorrentes. Os resultados voltam ao chat por padrão. No Slack, você pode escolher um canal para novas publicações.
source: 36cecd348b54
---

## O que faz

A Waka pode executar uma instrução salva mais tarde, como um lembrete ou um relatório semanal. Por padrão, o resultado volta ao chat, à thread ou à DM de origem. No Slack, peça “Publique o relatório de vendas em #vendas toda segunda às 9h”. Uma nova mensagem nesse ou em outro canal do qual a Waka participa sempre exige aprovação como tarefa da equipe. Confira o canal antes de aprovar.

Os agendamentos podem ser únicos, semanais (em dias escolhidos ou todo dia), mensais (do dia 1 ao 31; meses mais curtos usam o último dia) ou a cada N minutos. Os horários seguem o seu fuso horário no momento da criação (o da conta; se não houver, o da equipe; se não houver, UTC).

Tarefas pessoais são o padrão em conversas diretas e só você as vê. Em conversas compartilhadas do Slack e do Teams, o padrão é a tarefa da equipe, visível a todos os membros e limitada aos recursos da equipe. Tarefas pessoais podem usar suas contas e seus arquivos privados. Em conversas internas verificadas, tarefas da equipe podem [atualizar Docs da equipe](online-docs.md) e, fora do Teams, consultar colegas.

Uma tarefa pessoal pode continuar a conversa ou rodar separadamente. As da equipe sempre rodam separadamente. Uma execução separada começa com a instrução, a memória da tarefa e os três últimos resultados. Os [modelos de automação](automation-templates.md) orientam a configuração no chat. Tarefas criadas em Personalizar são pessoais e rodam separadamente. O resultado vai para o chat na web ou para o WhatsApp, Telegram ou iMessage vinculado que você escolher.

No Slack interno, as tarefas podem [resumir mensagens e arquivos de canais](channel-slack.md). Para incluir outro canal privado ou compartilhado, crie a tarefa na sua DM. Se faltar um relatório ou uma resposta, a Waka pode agendar uma nova consulta e avisar quando.

Para webhooks e mensagens do Slack, veja [Respostas a eventos](event-triggers.md). Para as verificações da própria Waka, veja [Rotinas do sistema](proactive-updates.md).

## Disponibilidade e pré-requisitos

Disponível no chat na web com login, nos chats vinculados do WhatsApp, do Telegram e do iMessage, no Slack, no [piloto do Microsoft Teams](channel-teams.md) e na página "Tarefas agendadas" do app web. Cada execução conta como um pedido normal. No WhatsApp, um resultado enviado mais de 24 horas depois da sua última mensagem pode ficar esperando até você escrever de novo.

## Como usar

- Criar: "Todo dia útil às 9, resuma as pendências abertas de ontem." A Waka mostra os detalhes e salva depois que você aprovar.
- Amostra: peça uma amostra à Waka no app em que a tarefa é executada. Para mantê-la privada, use um chat direto.
- Confira a próxima execução, o fuso e o destino no cartão ao criar, retomar, mover ou reagendar uma tarefa. Ao criar, editar ou duplicar no app, confira esses dados acima do botão de salvar. Se a hora passar antes da aprovação de uma tarefa recorrente, a Waka informa o próximo horário. O cartão de execução imediata mostra o destino. Em acompanhamentos sem cartão, a Waka pode confirmar o horário e a conversa privada na resposta.
- Listar: "Quais tarefas eu tenho?" Ou “Mostre todas as tarefas da equipe”. Conversas compartilhadas não mostram as instruções.
- Edite, pause ou retome uma tarefa no chat. No Slack, peça “Mude meu relatório semanal para #vendas”. Ao aprovar o canal, você mantém a tarefa e o histórico de execuções. O novo destino usa uma memória separada. A Waka precisa estar no canal. Em canais privados ou compartilhados, você também precisa participar.
- Cancelar: é definitivo e precisa de aprovação. Para parar por enquanto, pause; os horários perdidos são pulados.
- E-mail: quando o e-mail está configurado na instalação, uma tarefa que entrega no chat web também envia por e-mail o início de cada novo resultado e um aviso quando uma execução falha. Veja [E-mails da Waka](email-notifications.md).
- Clique em Executar agora ou peça no chat e confirme. Se repetir em menos de um minuto, a Waka poderá mostrar a mesma execução e seu resultado. Aguarde um minuto antes de tentar de novo. A aba Execuções atualiza a execução selecionada por até dois minutos enquanto ela estiver em andamento. A tarefa precisa continuar ativa e você ainda precisa ter permissão para gerenciá-la.
- Se a Waka não conseguiu entregar um resultado, corrija o problema e selecione Enviar novamente na execução ou peça no chat e confirme. A Waka envia só o resultado salvo ao destino atual da tarefa, sem repetir o trabalho nem cobrar mais créditos. Se houver dúvida sobre a entrega, confira o chat. Nesse caso, a Waka não reenvia.
- Ao atingir o limite (em geral 25 minutos), só quem criou a tarefa pode [continuar a execução](approvals.md). A espera aparece no histórico e a próxima execução continua no horário.
- Se a entrega no Telegram falhar, abra Apps de mensagens pelo histórico. Restabeleça o vínculo ou peça a um administrador para configurar o bot se ele estiver ausente.
- Se uma execução parar ou deixar algo por fazer, a mensagem traz o link dessa execução. Ela também avisa quando falta uma aprovação.
- Em Execuções, cada execução tem um único status. Se aparecer “Parcialmente concluída” ou “Tarefa bloqueada”, veja na mensagem o que a Waka não conseguiu verificar.
- Exportar CSV inclui as últimas 50 execuções e também a selecionada, se for mais antiga. No chat web, o histórico mostra os nomes dos arquivos entregues, inclusive PDFs exportados. No Slack e em chats privados de outros apps, mostra apenas o status e o motivo, sem mensagens nem nomes de arquivos.
- Editar outro campo preserva o orçamento exato. Use até seis casas decimais em USD. A cópia de uma tarefa única futura mantém o instante original. Ao mudar o horário de verão, confira o fuso exibido no formulário.

## Limites

- Tarefas pessoais no Slack exigem uma DM verificada. Membros podem agendar tarefas da equipe em canais internos verificados, DMs em grupo e [canais do Slack Connect](channel-slack.md) habilitados. No Slack Connect, quem criou a tarefa recebe uma prévia por DM por padrão. Com pedidos externos e envio automático habilitados, participantes externos só podem agendar e gerenciar tarefas da equipe nesse canal, no fuso do workspace. Voltar à prévia bloqueia essas postagens até que um membro crie uma tarefa ou o envio automático seja reativado. Destinos externos pausados ou não verificados bloqueiam a entrega.
- Até 30 tarefas ativas ou pausadas por membro em cada equipe, ao criar pelo chat.
- Repetição a cada N minutos: no mínimo 10 minutos (30 minutos em algumas instalações próprias) e no máximo 31 dias.
- Títulos de até 60 caracteres e instruções de até 2.000.
- Um follow-up só é salvo sem aprovação se for pessoal, único, para este chat, com prazo de até 7 dias, sem orçamento personalizado de dados AIsa, e se você tiver menos de 5 tarefas pessoais únicas ativas.
- Uma tarefa pode ter um orçamento pré-aprovado de dados AIsa por execução, definido com sua aprovação no chat ou na página "Tarefas agendadas". Consultas pagas da AIsa dentro desse orçamento rodam automaticamente em cada execução agendada; aumentar ou habilitar o orçamento, ou alterar a instrução, o agendamento, a visibilidade ou retomar a tarefa no chat pede sua aprovação. Voltar uma tarefa da equipe para pessoal também exige informar a instrução completa para você revisar o que rodará em seu nome.
- Uma tarefa agendada não pode criar tarefas nem aprovar ações. Só ferramentas em modo automático podem ser executadas. A tarefa pode cancelar a própria tarefa pessoal ou adiar uma tarefa única (até 3 vezes dentro de 7 dias após a criação, quando a tarefa não tem orçamento positivo explícito de dados AIsa).
- Onde há acesso à conta, ferramentas em **Auto** podem rodar. **Perguntar** e **Desativar** impedem a execução.
- Só quem criou uma tarefa pessoal pode gerenciá-la. Qualquer membro pode pausar uma tarefa da equipe; as outras alterações precisam de quem a criou ou de um admin.
- Só quem criou uma tarefa no WhatsApp, Telegram, iMessage ou Slack pode mudar a instrução. Essas tarefas não podem ser executadas manualmente nem movidas pela web. No Slack, quem criou uma tarefa de equipe do Slack pode mudar a entrega para novas mensagens neste ou em outro canal do qual a Waka participa. Participantes externos só podem fazer isso no canal original. Para receber em uma DM ou em outro app, crie uma tarefa lá e cancele a anterior separadamente.
- Tarefas no Teams enviam arquivos e resultados à conversa original ou a [um lugar que você indicar](teams-other-rooms.md). Crie tarefas pessoais no chat privado. Grupos e canais internos só aceitam tarefas da equipe, que podem usar contas conectadas da equipe. Só quem criou a tarefa pode editar a instrução. Essas tarefas não podem ser executadas manualmente e o histórico oculta o conteúdo enviado. Membros podem continuar a conversa no grupo ou na discussão por sete dias após o resultado. Mencione a Waka se o canal exigir.

## Equívocos comuns

- Uma execução sem nada a relatar pode não mandar mensagem. Silêncio não é falha.
- Uma execução que não conseguiu verificar algo (uma fonte falhou, uma conta expirou) diz quais verificações não fez; ela nunca trata isso como se nada tivesse mudado.
- A Waka não "lembra de checar depois" a menos que tenha agendado um follow-up.
- Responder a um resultado de execução separada continua o seu chat normal, que não viu essa execução.
- Mudar o seu fuso horário não muda o horário das tarefas existentes.
