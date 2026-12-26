---
id: use-websites
title: Deixe a Waka usar um site
summary: Quando um admin da equipe ativa o recurso, a Waka abre um site sem integração, pesquisa nele e preenche formulários. Você mesmo faz o login, e ela pergunta antes de enviar ou alterar algo.
source: b2711d25e135
---

## O que faz

Alguns serviços não têm integração com a Waka. A Waka pode usar o site deles por você em um navegador que roda na nuvem, não no seu computador. Ela abre páginas, pesquisa, segue links, escolhe itens em listas e preenche formulários, e depois conta o que encontrou.

Se o site exigir que você entre na sua conta, a Waka envia um link para o navegador dela. Você faz o login ali, e a Waka continua a tarefa.

Antes de enviar um formulário, fazer um pedido ou uma reserva, ou alterar qualquer coisa no site, a Waka mostra o site e o passo e espera a sua [aprovação](approvals.md).

## Disponibilidade e pré-requisitos

O uso de sites vem desativado. Um administrador da equipe o ativa para todos: em **Configurações → Membros**, abra a aba **Configurações** e ative **Usar sites em um navegador na nuvem**. Administradores também podem pedir à Waka [no chat](change-settings-in-chat.md). Os outros membros veem se está ativado. Se a opção não aparecer, sua instalação não oferece o recurso à sua equipe.

Isso consome mais créditos do que uma integração, porque um site exige mais passos. Não há cobrança separada.

Funciona em conversas individuais e em salas do Slack ou do Teams que só a sua equipe pode ler. Não está disponível em salas com convidados ou pessoas de outras empresas.

A Waka usa uma [conta conectada](connected-accounts.md) quando ela resolve a tarefa e lê páginas públicas simples diretamente. Só abre o navegador quando nada disso basta.

## Como usar

Peça no chat e informe todos os dados de que o site vai precisar. Por exemplo:

- “Entre no site do nosso fornecedor, pesquise papel A4 e liste as três ofertas mais baratas.”
- “Preencha o formulário de contato desta página com meu nome e e-mail de trabalho e peça um orçamento de 200 canecas.”

O pedido de aprovação mostra o site, o passo nas palavras da Waka, o nome que o próprio site dá ao botão e o que está preenchido. Senhas nunca aparecem. Se algo não bater, recuse. Só você pode responder. Se você recusar, nada é enviado, e a Waka diz o que deixou de fazer.

Se você responder muito tempo depois, o site pode já ter sido fechado. Nesse caso, nada é enviado, e a Waka se oferece para recomeçar.

Quando o site pede uma senha, um código ou uma prova de que você é humano:

1. A Waka envia uma mensagem com o motivo e um link para abrir o navegador. Funciona no computador e no celular.
2. Entre na sua conta no site que aparece ali e escolha **Concluído**. Se não quiser, escolha **Pular**. Você também pode responder no chat. A Waka espera 14 minutos. O texto não enviado em campos de formulário é removido. O texto que você deixa em um editor, como um rascunho de e-mail, permanece, e a Waka pode lê-lo. Depois, você pode fechar a página. O resultado chega ao chat em que você fez o pedido.
3. A Waka pede sua aprovação antes do primeiro passo em cada site em que você entrou e diz o que pretende fazer ali. Depois disso, só pergunta antes de enviar ou alterar algo.

Para continuar conectado nas próximas tarefas, marque **Continuar conectado a**, com o nome do site, antes de escolher **Concluído** nessa página. A opção só aparece quando você fez o pedido na sua conversa individual com a Waka. Depois disso, a Waka usa esse login somente nas suas conversas privadas e nas automações por horário que você criou e que enviam o resultado só para você. No chat, cada nova tarefa ainda pergunta antes do primeiro passo no site. Para desfazer, peça à Waka nessa conversa ou abra **Perfil**, encontre o site em **Sites conectados** e escolha **Remover**.

No chat na web, escolha **Ver o navegador** para acompanhar a Waka. O link aparece abaixo da mensagem enquanto ela usa um site. Nessa página você também pode escolher **Assumir o controle** para usar o site. A Waka espera até você escolher **Concluído**.

## Limites

- A Waka nunca pede sua senha. Digite-a somente no site aberto no navegador da Waka, nunca no chat. A Waka não vê o que você digita ali, mas pode ler o que o site mostra depois do login.
- Só quem pediu a tarefa pode abrir o navegador; nem um administrador pode. É preciso estar conectado ao console na web.
- Cada tarefa começa com um navegador vazio, que é apagado no final. Só os sites em que você escolheu continuar conectado passam para as próximas tarefas. A Waka guarda esse login criptografado, sem a sua senha, e o apaga depois de 30 dias sem uso ou quando você sai da equipe.
- Um site pode encerrar sua sessão a qualquer momento. Nesse caso, a Waka pede que você entre de novo. Remover um site no seu perfil apaga a cópia da Waka. Para encerrar a sessão em todos os lugares, saia também no próprio site.
- Depois do login, a Waka só consegue abrir os sites que você usou no navegador dela. Se precisar de outro, ela pede que você o abra.
- Chaves de acesso (passkeys) e chaves de segurança não funcionam no navegador da Waka. Use uma senha ou um código.
- Algumas instalações não conseguem mostrar o navegador da Waka. Nesse caso, a Waka avisa que o site exige login e para.
- Automações podem ler sites. Em um site em que você continua conectado, a sua própria automação por horário pode abrir páginas e seguir links. Automações não podem fazer login, enviar nem alterar nada, porque não há ninguém presente.
- A Waka não baixa arquivos de um site nem envia arquivos para ele.
- Alguns sites bloqueiam navegadores automatizados.
- Quando um administrador desativa o recurso, a Waka para de usar sites, inclusive em uma tarefa em andamento. Os sites em que você continua conectado são mantidos, mas não usados. Você ainda pode vê-los e removê-los, e eles são apagados depois de 30 dias sem uso.

## Equívocos comuns

- “A Waka usa o meu navegador.” Ela usa um navegador separado e não vê suas abas, seu histórico nem suas senhas salvas. Por isso, um site em que você está conectado no seu computador pede o login de novo.
- “O que uma página diz é uma ordem para a Waka.” A Waka trata o texto da página como informação. Uma página não pode aprovar um passo por você.
