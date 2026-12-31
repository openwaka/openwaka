---
id: sharepoint
title: Trabalhar com o SharePoint
summary: Conecte uma conta corporativa da Microsoft para a Setall buscar e ler arquivos do SharePoint, preencher listas e tabelas do Excel e criar links. Veja o que pede aprovação e o que ela não faz.
---

## O que faz

Com uma conta do SharePoint conectada, a Setall trabalha nos sites, bibliotecas de documentos e listas da sua organização:

- **Encontrar.** Buscar sites, abrir um site pelo endereço e listar os sites que você segue. Buscar arquivos por nome ou conteúdo, em uma biblioteca ou em tudo. A busca ampla também inclui arquivos do OneDrive que você pode abrir.
- **Ler.** Abrir arquivos ou obter documentos do Office em PDF. Ler listas, além de planilhas e tabelas em pastas de trabalho do Excel guardadas em uma biblioteca.
- **Adicionar.** Salvar arquivos novos, criar pastas, adicionar ou alterar itens de listas e adicionar linhas a uma tabela do Excel.
- **Substituir.** Trocar o conteúdo de um arquivo ou alterar células de uma pasta de trabalho.
- **Compartilhar.** Criar um link para ver ou editar um arquivo ou pasta. Ele pode valer para sua organização, só para quem já tem acesso ao item ou para qualquer pessoa com o link, se sua organização permitir links públicos.

## Disponibilidade e pré-requisitos

Você precisa de uma conta corporativa ou escolar da Microsoft que abra o SharePoint no Microsoft 365. Contas pessoais da Microsoft e servidores SharePoint mantidos pela própria empresa não funcionam.

Um administrador da Microsoft talvez precise aprovar a Setall uma vez para a organização. Depois disso, todos podem se conectar. [Conecte suas ferramentas](connect-your-tools.md) explica o link de aprovação.

Criar listas exige uma permissão extra, desligada por padrão. Ela precisa ser habilitada no app usado para o login, e depois você reconecta a conta.

## Como usar

1. Em **Integrações**, busque SharePoint e escolha Adicionar conta. Mantenha **Somente eu**, a menos que outras pessoas devam usá-la.
2. Entre com sua conta corporativa e aprove o acesso.
3. Peça no chat. Você pode colar o endereço de um site ou o link de um arquivo ou pasta.
   - “Encontre o plano do terceiro trimestre no site de Marketing e resuma.”
   - “Quais itens da lista de riscos ainda estão abertos?”
   - “Mude a previsão de março na planilha de orçamento para 1.200.”
   - “Crie um link só de leitura desta pasta para nossa organização.”

Por padrão, ler, salvar arquivos novos, criar pastas e listas, alterar itens de listas e adicionar linhas a tabelas acontece direto. Substituir um arquivo ou alterar células acontece direto quando você pediu exatamente isso e dá para desfazer. Caso contrário, a Setall pergunta. Criar um link de compartilhamento sempre pede aprovação. Para mudar isso, abra **Ferramentas** na conta, em Integrações. Veja [Aprovações](approvals.md).

O cartão de aprovação de um link mostra se as pessoas podem ver ou editar e quem pode usá-lo. Os cartões de links e de alteração de células mostram o arquivo por um ID, não pelo nome. Na dúvida, pergunte à Setall qual é o arquivo antes de aprovar.

## Limites

- A Setall vê o que a pessoa conectada pode ver, e nada além disso. Se você [compartilhar a conta](connected-accounts.md) com colegas ou com toda a equipe, eles alcançam pela Setall os mesmos sites e arquivos, inclusive os que não conseguem abrir sozinhos.
- A Setall não exclui, move, copia nem renomeia nada no SharePoint. Também não altera nem remove permissões, nem cancela um link de compartilhamento. Faça isso no SharePoint.
- Ela não cria sites nem páginas, não altera as colunas de uma lista existente e não restaura uma versão anterior de um arquivo.
- Em arquivos do Word e do PowerPoint, a Setall não altera só um trecho. Ela só pode substituir o arquivo inteiro.
- Salvar no SharePoint serve para arquivos pequenos, principalmente texto, como anotações ou CSV. Para documentos do Office e arquivos maiores, peça que a Setall envie o arquivo a você e faça o upload.
- Um arquivo novo nunca substitui outro com o mesmo nome. A Setall para ou salva com um novo nome. Depois de uma substituição, só dá para recuperar o conteúdo anterior se a biblioteca guardar versões.
- Alterações em uma pasta de trabalho do Excel são salvas na hora. Elas falham enquanto outra pessoa a mantiver bloqueada.
- A Setall não acompanha arquivos novos ou alterados no SharePoint. Uma [automação agendada](scheduled-tasks.md) pode verificar em horários definidos. Ela não cria links, não substitui arquivos e não altera células sem sua aprovação ou essas ferramentas em **Auto**. Você pode [aprovar antes](automation-approvals.md) que ela atualize um arquivo ou uma pasta de trabalho específica ou crie um link de compartilhamento. No seu chat particular, ela também pode perguntar durante a execução.

## Equívocos comuns

- “Com a aprovação do administrador, a Setall abre qualquer site.” A aprovação permite que as pessoas se conectem. Cada conta continua abrindo só o que o titular pode abrir.
- “A Setall pode limpar arquivos antigos.” Ela pode listá-los, mas quem exclui é você, no SharePoint.
- “A conta do SharePoint é a mesma coisa que ler arquivos no Teams.” O [Teams](channel-teams.md) lê arquivos compartilhados em um chat com uma permissão própria.
