---
id: scheduled-tasks
title: Automações por horário e follow-ups
summary: Automações são trabalhos que a Waka começa sozinha. Agende lembretes ou relatórios, escolha o destino e pause, retome ou cancele.
---

## O que faz

Uma automação é um trabalho que a Waka começa sozinha, em um horário ou quando algo acontece. Este artigo trata das de horário. [As iniciadas por um evento](event-triggers.md) funcionam de outro jeito. Por horário, a Waka executa uma instrução salva mais tarde, como um lembrete ou um relatório semanal. Por padrão, o resultado volta ao chat, à thread ou à DM de origem. No Slack, peça “Publique o relatório de vendas em #vendas toda segunda às 9h”. Uma nova mensagem nesse ou em outro canal do qual a Waka participa sempre exige aprovação como automação da equipe. Confira o canal antes de aprovar.

Os agendamentos podem ser únicos, semanais (em dias escolhidos ou todo dia), mensais (do dia 1 ao 31; meses mais curtos usam o último dia) ou a cada N minutos. Os horários seguem o seu fuso horário no momento da criação (o da conta; se não houver, o da equipe; se não houver, UTC).

Automações pessoais são o padrão em conversas diretas e só você as vê. Em conversas compartilhadas do Slack e do Teams, o padrão é a automação da equipe, visível a todos os membros e limitada aos recursos da equipe. Automações pessoais podem usar suas contas e seus arquivos privados. Em conversas internas verificadas, automações da equipe podem [atualizar Docs da equipe](online-docs.md) e, fora do Teams, consultar colegas.

Uma automação pessoal pode continuar a conversa ou rodar separadamente. As da equipe sempre rodam separadamente. Uma execução separada começa com a instrução, a memória da tarefa e os três últimos resultados. Os [modelos de automação](automation-templates.md) orientam a configuração no chat. Automações criadas em Personalizar são pessoais e rodam separadamente. O resultado vai para o chat na web ou para o WhatsApp, Telegram ou iMessage vinculado que você escolher.

No Slack interno, as automações podem [resumir mensagens e arquivos de canais](channel-slack.md). Para incluir outro canal privado ou compartilhado, crie a automação na sua DM. Se faltar um relatório ou uma resposta, a Waka pode agendar uma nova consulta e avisar quando.

Para as verificações da própria Waka, veja [Rotinas do sistema](proactive-updates.md).

## Disponibilidade e pré-requisitos

O console ainda não oferece a escolha de destino no Slack. Automações já configuradas podem entregar resultados da equipe em um canal interno ou resultados pessoais apenas na DM de quem as criou. O primeiro relatório pode chegar imediatamente; uma entrega não confirmada não é reenviada automaticamente.

Disponível no chat na web com login, nos chats vinculados do WhatsApp, do Telegram e do iMessage, no Slack, no [Microsoft Teams](channel-teams.md) e na página "Automações" do app web. Cada execução conta como um pedido normal. No WhatsApp, um resultado enviado mais de 24 horas depois da sua última mensagem pode ficar esperando até você escrever de novo.

## Como usar

- Em uma conversa privada, peça “Se ninguém responder à fatura que enviei pelo Gmail em três dias, me lembre”. Quando alguém responder na mesma conversa do Gmail, o Waka cancela o lembrete único e avisa você. Respostas automáticas e devoluções não contam. “Pago na semana que vem” não comprova pagamento. Se não conseguir ativar os alertas, o Waka verifica no horário marcado. Se mudar só o horário, os alertas continuam ativos. Se mudar as instruções, o Waka só verifica se houve resposta no horário marcado.
- Criar: "Todo dia útil às 9, resuma as pendências abertas de ontem." A Waka salva e informa o que foi criado, o horário e o destino. Algumas automações pedem sua aprovação antes (veja os limites abaixo).
- Amostra: peça uma amostra à Waka no app em que a automação é executada. Para mantê-la privada, use um chat direto.
- Confira a próxima execução, o fuso e o destino na resposta ou no cartão ao criar, retomar, mover ou reagendar uma automação. Ao criar, editar ou duplicar no app, confira esses dados acima do botão de salvar. Se a hora passar antes da aprovação de uma automação recorrente, a Waka informa o próximo horário. O cartão de execução imediata mostra o destino. Sem cartão, a Waka informa o horário, o fuso e o destino na resposta.
- Listar: "Quais automações eu tenho?" Ou “Mostre todas as automações da equipe”.
- Edite, pause ou retome uma automação no chat. No Slack, peça “Mude meu relatório semanal para #vendas”. Ao mudar o canal, você mantém a automação e o histórico de execuções. O novo destino usa uma memória separada. A Waka precisa estar no canal. Em canais privados ou compartilhados, você também precisa participar.
- Cancelar: é definitivo e precisa de aprovação. Para parar por enquanto, pause; os horários perdidos são pulados.
- E-mail: quando o e-mail está configurado na instalação, uma automação que entrega no chat web também envia por e-mail o início de cada novo resultado e um aviso quando uma execução falha. Veja [E-mails da Waka](email-notifications.md).
- A cada 7 dias, a Waka verifica suas automações recorrentes e envia um único resumo privado apenas quando há algo para revisar: falhas repetidas de canal ou permissão, alto consumo de créditos ou falta de reação em tarefas que rodam mais de uma vez por semana (WhatsApp e grupos/canais do Teams ficam de fora). A IA usa até 16 créditos da equipe por resumo. Se indisponível, as sugestões seguem regras gratuitas. Na DM do Slack, você pode mudar para semanal, pausar, manter por 90 dias ou editar no console. Tarefas sem leitura passam a rodar semanalmente após 7 dias sem resposta até haver interação. Tarefas que falham 5 vezes seguidas por canal ou acesso inválido (nunca por falta de créditos ou falha temporária) pausam automaticamente após dois resumos sem resposta em duas semanas. Quando quem criou sai da equipe, tarefas pessoais param em silêncio e as da equipe pausam com aviso aos admins para recriá-las se precisarem. Você pode desativar os resumos nas configurações da conta ou no chat privado. Outros canais oferecem links para as automações.
- Clique em Executar agora ou peça no chat. Se repetir em menos de um minuto, a Waka poderá mostrar a mesma execução e seu resultado. Aguarde um minuto antes de tentar de novo. A aba Execuções atualiza a execução selecionada por até dois minutos enquanto ela estiver em andamento. A automação precisa continuar ativa e você ainda precisa ter permissão para gerenciá-la.
- Se a Waka não conseguiu entregar um resultado (no Slack, [uma DM explica o motivo](slack-notices.md)), corrija o problema e selecione Enviar novamente na execução ou peça no chat. A Waka envia só o resultado salvo ao destino atual da automação, sem repetir o trabalho nem cobrar mais créditos. Se houver dúvida sobre a entrega, confira o chat. Nesse caso, a Waka não reenvia.
- Ao atingir o limite (em geral 25 minutos), só quem criou a automação pode [continuar a execução](approvals.md). A espera aparece no histórico e a próxima execução continua no horário.
- Se a entrega no Telegram falhar, abra Apps de mensagens pelo histórico. Restabeleça o vínculo ou peça a um administrador para configurar o bot se ele estiver ausente.
- Se uma execução parar ou deixar algo por fazer, a mensagem traz o link dessa execução. Ela também avisa quando falta uma aprovação.
- Em Execuções, cada execução tem um único status. Se aparecer “Parcialmente concluída” ou “Bloqueada”, veja na mensagem o que a Waka não conseguiu verificar.
- Exportar CSV inclui as últimas 50 execuções e também a selecionada, se for mais antiga. No chat web, o histórico mostra os nomes dos arquivos entregues, inclusive PDFs exportados. No Slack e em chats privados de outros apps, mostra apenas o status e o motivo, sem mensagens nem nomes de arquivos.
- A cópia de uma automação única futura mantém o instante original. Ao mudar o horário de verão, confira o fuso exibido no formulário.

## Limites

- Automações pessoais no Slack exigem uma DM verificada. Membros podem agendar automações da equipe em canais internos verificados, DMs em grupo e [canais do Slack Connect](channel-slack.md) habilitados. No Slack Connect, quem criou a automação recebe uma prévia por DM por padrão. Com pedidos externos e envio automático habilitados, participantes externos só podem agendar e gerenciar automações da equipe nesse canal, no fuso do workspace. Voltar à prévia bloqueia essas postagens até que um membro crie uma automação ou o envio automático seja reativado. Destinos externos pausados ou não verificados bloqueiam a entrega.
- Até 30 automações por horário ativas ou pausadas por membro em cada equipe, ao criar pelo chat.
- Repetição a cada N minutos: no mínimo 10 minutos (30 minutos em algumas instalações próprias) e no máximo 31 dias.
- Títulos de até 60 caracteres e instruções de até 2.000.
- Novas automações com visibilidade padrão, sem orçamento próprio nem etapas pré-aprovadas, são salvas diretamente nesta conversa privada ou interna. Para execuções únicas após 7 dias ou novas mensagens em canais internos, a Waka verifica seu pedido. Ela pede confirmação em caso de dúvida, se um colega participar do pedido ou se você já tiver 5 automações únicas ativas e adicionar outra.
- Edições e retomadas internas com pedidos claros podem ser feitas diretamente. Mudar a visibilidade ou ativar ou aumentar o orçamento AIsa por execução para consultas pagas exige aprovação. Para passar a pessoal, informe a instrução completa. Veja [quando a Waka pede aprovação](approvals.md).
- Uma automação não pode criar automações. Só rodam ferramentas em modo automático e [etapas que você aprova](automation-approvals.md). Uma automação pessoal por horário pode cancelar a si mesma ou, se for única, se adiar (até 3 vezes dentro de 7 dias após a criação, quando a automação não tem orçamento positivo explícito de dados AIsa).
- Onde há acesso à conta, ferramentas em **Auto** podem rodar. **Perguntar** só roda em etapas aprovadas antes. **Desativar** impede a execução.
- Só quem criou uma automação pessoal pode gerenciá-la. Qualquer membro pode pausar uma automação da equipe por horário; as outras alterações precisam de quem a criou ou de um admin.
- Só quem criou uma automação no WhatsApp, Telegram, iMessage, Slack ou Teams pode executá-la agora ou mudar a instrução. Exceção: administradores também podem mudar a instrução de automações de equipe em canais e grupos do Slack ou do Teams que eles podem abrir. Não é possível movê-la pela web. No Slack, quem criou uma automação de equipe do Slack pode mudar a entrega para novas mensagens neste ou em outro canal do qual a Waka participa. Para receber em uma DM ou em outro app, crie uma automação lá e cancele a anterior separadamente.
- Automações no Teams enviam arquivos e resultados à conversa original ou a [um lugar que você indicar](teams-other-rooms.md). Crie automações pessoais no chat privado. Grupos e canais internos só aceitam automações da equipe, que podem usar contas conectadas da equipe. O histórico oculta o conteúdo enviado. Membros podem continuar a conversa no grupo ou na discussão por sete dias após o resultado. Mencione a Waka se o canal exigir.

## Equívocos comuns

- Uma execução sem nada a relatar pode não mandar mensagem. Silêncio não é falha.
- Uma execução que não conseguiu verificar algo (uma fonte falhou, uma conta expirou) diz quais verificações não fez; ela nunca trata isso como se nada tivesse mudado.
- A Waka não "lembra de checar depois" a menos que tenha agendado um follow-up.
- No chat da web, no WhatsApp e no Telegram, você pode perguntar na mesma conversa sobre os três últimos resultados pessoais de execuções separadas recebidos nas últimas 24 horas.
- Mudar o seu fuso horário não muda o horário das automações existentes.
