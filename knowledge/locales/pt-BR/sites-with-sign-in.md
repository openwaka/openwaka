---
id: sites-with-sign-in
title: Sites com login
summary: Peça um site em que sua equipe ou seus clientes entram por e-mail e registram dados que ficam guardados. Veja quem acessa o quê e como mudar, restaurar ou excluir o site.
---

## O que faz

A Waka pode criar um site em que as pessoas entram e registram dados, por exemplo um portal de clientes, um formulário de pedidos internos ou uma lista de encomendas que os fornecedores mantêm em dia. Você diz no chat o que precisa. A Waka cria o site, publica e responde com o link. O que as pessoas registram fica guardado e continua lá quando você muda o site depois.

O site aparece na página "Documentos", com a marca **Site**, e tem um endereço próprio na web. Ao criar ou atualizar o site, Waka usa o idioma do conteúdo na tela de login e mantém o idioma que você escolher. Se você preferir o idioma do navegador, se o idioma do site for incerto ou não tiver suporte ou se restaurar uma versão sem idioma definido, a tela usa o idioma do navegador e, em último caso, o inglês.

Para mostrar números de uma conta conectada sem que ninguém registre nada, peça um [site com dados ao vivo](sites.md).

## Disponibilidade e pré-requisitos

- Sites com login ficam disponíveis automaticamente para equipes elegíveis (todas as equipes ou planos Team pagos, conforme a instalação). Se a Waka disser que não pode criar um, confira seu plano em [Cobrança](credits-and-billing.md) ou fale com quem cuida da instalação. A hospedagem e o banco de dados não descontam créditos extras além das conversas que criam ou atualizam o site; o operador pode definir um limite de sites por equipe.
- Peça em uma conversa direta com a Waka ou em uma sala que só a sua equipe pode ler. Salas com convidados ou outras empresas e automações não podem criar nem mudar esses sites.
- Quem criou o site e os admins da equipe podem mudar, restaurar, compartilhar ou excluir o site, e cuidar dos clientes e dos dados pelo chat.

## Como usar

**Peça um site.** “Crie um site em que os clientes veem seus projetos, aprovam cada entrega e deixam comentários. O contato do Studio A é ana@studio-a.example.” Diga quem vai usar e o que cada pessoa deve ver e preencher. A Waka mostra um cartão com o título, os clientes e a conversa que recebe as mensagens. Nada é publicado antes da sua aprovação.

**Entrar.** Abra o endereço, informe o e-mail e digite o código recebido. Não há senha. Colegas usam o e-mail da conta na Waka. Clientes usam o e-mail que você informou à Waka e não precisam de conta na Waka.

**Quem vê o quê.** Colegas que podem abrir o site veem e mudam todos os dados. Um cliente vê e muda só os dados da própria conta, em geral a empresa dele. Várias pessoas podem fazer parte da mesma conta.

**Adicione ou remova um cliente.** “Dê acesso a leo@studio-b.example pelo Studio B.” “Remova Ana do portal de clientes.” A Waka pede a sua aprovação. Quem é removido perde o acesso na hora, mesmo que esteja conectado. Se um e-mail não estiver na lista de clientes, a Waka avisa.

**Escolha os colegas.** Use **Compartilhar** na página "Documentos" para abrir o site a toda a equipe ou a pessoas específicas. Quem sai da equipe perde o acesso.

**Mostre dados ao vivo de uma conta conectada.** Diga à Waka qual conta conectada e quais campos mostrar, como “Mostre a cada cliente os gastos dos últimos 7 dias junto com o formulário de aprovação”. A Waka testa a leitura e lista a conta, os campos e o escopo por cliente no cartão de aprovação. Cada cliente vê apenas os dados da própria conta; colegas veem tudo. Se a atualização falhar, a página mostra o horário dos dados; se a conta for desconectada, avisa que as atualizações pararam, sem erro. Para dados de planilhas, selecione um intervalo por vez, com os dados em linhas e os nomes das colunas na primeira linha. Cada coluna exibida ou usada para identificar clientes precisa de um nome em texto, não vazio, sem ponto e que apareça só uma vez.

**Conecte seu próprio domínio.** Use **Domínio personalizado** em **Compartilhar** na web ou peça à Waka no chat (“Conecte portal.example.com ao portal de clientes”). Copie os registros DNS para o provedor do domínio e clique em **Verificar novamente** (ou peça à Waka para verificar) em até duas horas. O certificado e o login funcionam automaticamente. Remover um domínio mantém o endereço próprio do site. Cada equipe compartilha o limite de 20 domínios entre documentos e sites.

**Mude o site (com prévia).** “Inclua um prazo em cada entrega.” A Waka implanta primeiro uma prévia em um endereço próprio com banco de dados separado. Só quem criou o site e os admins da equipe podem abrir a prévia; clientes e outros colegas continuam vendo a versão no ar e os dados reais ficam intactos. Depois de testar, publique a prévia no ar ou descarte pela página "Documentos" ou no chat. Você também pode pedir à Waka para publicar direto no ar. Os dados guardados continuam lá. Você pode pedir um novo nome ao atualizar o site ou gerar uma prévia. Confira o nome atual e o novo no mesmo cartão de aprovação. O nome da prévia só entra em vigor no site publicado quando você publica a prévia.

**Use os dados no chat.** “Quais clientes ainda não aprovaram a entrega?” A Waka consulta para você. Antes de mudar qualquer dado, ela pede a sua aprovação.

**Use a sua marca.** “Use o nosso verde e uma fonte com serifa nos títulos.” O site começa com o visual simples da própria Waka e segue o [kit de marca](personalization-and-brand-kit.md) da equipe, se houver. A página de entrada muda junto.

**Receba mensagens.** O site pode escrever na conversa em que você o pediu, por exemplo quando um cliente aprova uma entrega. Diga à Waka sobre o que você quer ser avisado. Para parar as mensagens, exclua a automação por evento. O site continua funcionando e você ainda pode mudá-lo.

**Restaure uma versão anterior.** Abra o site na página "Documentos", escolha uma versão em **Histórico de versões** e depois **Restaurar esta versão**. Você também pode pedir à Waka. Só o site em si volta atrás. Os dados guardados ficam como estão agora. Isso leva até dois minutos.

**Exclua o site.** A exclusão remove o site, todas as versões e todos os dados que as pessoas registraram. É definitiva.

## Limites

- Todos precisam entrar com e-mail, inclusive no domínio personalizado. Esses sites não têm link público.
- Não podem ser baixados em PDF ou HTML.
- Os dados ao vivo de contas conectadas no site são somente leitura; visitantes não podem alterar a conta conectada pelo portal.
- Cada site mantém apenas uma prévia por vez. Uma nova prévia substitui a anterior, e publicar ou restaurar a versão no ar limpa qualquer prévia pendente. Se a publicação falhar, a versão anterior continua no ar.
- Não é possível abrir versões anteriores. O endereço sempre mostra a mais recente.
- Um colega sem e-mail confirmado na Waka não consegue entrar.

## Equívocos comuns

- “Os clientes precisam de uma conta na Waka.” Não. Basta o e-mail que você informou à Waka.
- “Restaurar uma versão antiga traz de volta os dados antigos.” Não. Os dados mudados ou removidos continuam assim.
- “Mudar o site apaga o que as pessoas registraram.” Não. Só a exclusão do site apaga.
- “Eu adiciono clientes em Compartilhar.” Compartilhar serve para colegas. Peça à Waka no chat para adicionar ou remover um cliente.
