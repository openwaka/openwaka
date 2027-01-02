---
id: slack-notices
title: Cartões, rascunhos e avisos no Slack
summary: Onde aparecem no Slack os cartões de aprovação, os rascunhos e os avisos privados da Setall, o que um botão fez e por que ela não respondeu ou não publicou.
---

## O que faz

A Setall responde onde você perguntou. Se o próximo passo for em outro lugar, ou se ela não puder fazer o que você pediu, você vê um aviso curto no mesmo lugar. Em geral, só você vê esse aviso.

## Disponibilidade e pré-requisitos

Não é preciso configurar nada. Em um canal que só a sua equipe lê, os cartões de aprovação e os rascunhos ficam na conversa. Se pessoas de fora da equipe puderem ler o canal, ou se a Setall não conseguir confirmar quem pode, eles chegam à sua DM com a Setall. A exceção é um canal do Slack Connect em que um administrador ativou as respostas automáticas. Ali, os cartões e as respostas aparecem na conversa, onde todos podem ver.

## Como usar

- **Faça outra pergunta.** Ao terminar uma tarefa, a Setall pode mostrar até três botões. Em canais internos verificados, cada membro pode usar cada botão de pergunta uma vez. A conversa mostra quem perguntou e o texto do botão. A Setall responde com as permissões de quem clicou. Os botões ficam disponíveis por sete dias ou até que quem fez o pedido envie outra mensagem ou agende a tarefa nesse cartão. Só essa pessoa pode agendar ou usar os botões em mensagens diretas. As regras de aprovação continuam iguais. Se a Setall ainda estiver esperando você na conversa, conclua essa etapa antes de clicar. Admins podem desativar as sugestões em Membros → Configurações.
- **Abrir um cartão que está na sua DM.** Use o link do aviso que a Setall deixa na conversa em que você fez o pedido. As outras pessoas não veem o aviso nem o cartão.
- **Publicar em um canal com pessoas de fora.** Peça em um canal interno: “Publique este resumo em #partner-launch.” O cartão com o texto aparece na mesma conversa, e só você pode aprovar. **Ver tudo** mostra o restante de um texto longo. Depois, a Setall responde ali com o link da mensagem.
- **Saber o que um botão fez.** Uma linha substitui o rascunho na sua DM: publicado, com o link, ou descartado. Se a Setall não conseguiu publicar, ela explica o motivo e o rascunho continua lá. Resolva a causa, por exemplo convidando @Setall para o canal, e clique de novo.
- **Continuar enquanto a Setall espera um colega.** Se você mencionar a Setall em uma conversa em que outra pessoa ainda precisa concluir uma etapa, ela diz quem é. Se for urgente, mencione a Setall em uma nova conversa.
- **Parar ou silenciar.** Se não houver resposta que a Setall possa interromper, ou se ela não estiver acompanhando a conversa, `!stop` e `!mute` avisam você. Automações e metas continuam. Você pode pausá-las nas páginas delas.
- **Descobrir por que uma automação não publicou.** Se uma [automação](scheduled-tasks.md) não puder rodar ou publicar no canal do Slack, quem a criou recebe uma DM com o motivo e o link da execução. Para receber os resultados nessa DM a partir de agora, responda como a mensagem sugere. Se um rascunho não chegou à DM, **Enviar novamente** na execução envia um novo. Os anexos não são salvos; se precisar deles, execute a automação de novo.

## Limites

- Um rascunho na sua DM vale por 24 horas. Depois disso, a Setall informa que ele expirou e não foi publicado. Peça um novo, se precisar.
- O Slack pode remover avisos privados, por exemplo quando você reabre o app. O cartão continua na sua DM com a Setall.
- Se você não puder usar a Setall em um canal, o aviso diz o que ajuda, como um convite de um administrador.
- Se faltar uma permissão do Slack, a Setall informa a quais administradores pedir e envia o link de Apps de mensagens, onde um administrador pode reconectar o Slack.
- A Setall avisa uma vez sobre o mesmo problema de uma automação, até que uma execução dê certo. Se você usar Executar agora, ela avisa todas as vezes. O rascunho de uma automação chega só à DM de quem a criou, sem aviso no canal.
- Se o Slack também não aceitar a DM, o histórico de execuções da automação mostra o problema.

## Equívocos comuns

- “A Setall me ignorou.” Procure na conversa um aviso que só você vê e confira sua DM com a Setall. Em uma conversa que ela não acompanha, mencione @Setall.
- “Se eu não fizer nada, a Setall publica o rascunho.” Não. Sem a sua aprovação, ele nunca é publicado.
