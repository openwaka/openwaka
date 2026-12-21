---
id: proactive-updates
title: Atualizações proativas
summary: Gerencie rotinas do sistema, ative respostas para colegas ausentes no Slack e gere um relatório de uso da equipe.
source: 8ebd7147f59f
---

## O que faz

O Pulso da equipe procura tarefas bloqueadas por volta das 9h e das 15h no fuso da equipe. Sem mensagens novas desde a última verificação, ele pula a execução. A Descoberta de fluxos identifica trabalhos repetidos, como revisar o mesmo documento ou executar manualmente uma tarefa da equipe. Começa após cerca de dois dias úteis e aumenta o intervalo após cada sugestão.

## Disponibilidade e pré-requisitos

Todos podem ver as rotinas. Só administradores podem pausá-las ou retomá-las, ativar a cobertura no Slack e ver relatórios. A cobertura começa desativada. Os relatórios exigem cobrança ativa.

## Como usar

Em **Tarefas agendadas → Rotinas do sistema**, escolha **Pausar** ou **Retomar** em cada linha. Os avisos chegam ao chat na web do primeiro administrador. Antes de criar uma automação, a Waka pergunta o que incluir, quando executar e para quem enviar.

Em **Membros**, ative **Responder por colegas ausentes**. Em um canal interno verificado do Slack, pergunte a alguém cujo status indique ausência, por exemplo “@Ana Onde está o Manual de vendas?”. Use o título do documento. A Waka identifica a cobertura, cita o documento da equipe e explica os limites. Quando Ana tirar o status e enviar outra mensagem, pode receber um resumo privado com até cinco links de conversas recentes.

Em **Faturamento → Relatórios**, escolha **Gerar relatório**. **Gerar novamente** substitui o relatório anterior. Ele mostra execuções, canais, tarefas recorrentes e créditos dos últimos 30 dias. A estimativa considera cinco minutos economizados por execução agendada.

## Limites

As duas rotinas pausam após três dias sem atividade humana em equipes do Slack com até duas pessoas e instalação feita há pelo menos quatro dias. Um administrador pode retomá-las. Equipes gratuitas pulam verificações após 21 dias de inatividade e pausam após 84. A próxima mensagem reativa o agendamento, exceto em pausas manuais ou por equipe pequena. Os prazos de 21 e 84 dias não valem para equipes pagas.

## Equívocos comuns

Não é possível editar nem excluir rotinas. Pausar uma não afeta a outra. Uma sugestão não cria nada sozinha. A Waka nunca aprova pedidos nem decide por alguém. Sem uma fonte clara, ela não responde.
