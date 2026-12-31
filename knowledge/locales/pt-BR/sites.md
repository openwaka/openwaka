---
id: sites
title: Sites com dados ao vivo
summary: Peça um site ou painel com dados ao vivo de uma conta conectada, escolha os campos visíveis, compartilhe e saiba quando os dados são atualizados ou param.
---

## O que faz

Um site com dados ao vivo é um [Doc online](online-docs.md) cuja versão atual mostra dados de uma conta conectada. Peça à Setall um site, um painel ou uma página de acompanhamento, por exemplo com os pedidos da sua loja ou as negociações abertas do seu CRM. A página atualiza os dados enquanto as pessoas a consultam.

Quem abre o site não precisa ter conta naquele serviço. A pessoa vê só os campos que você aprovou, nunca a conta nem o acesso a ela.

Para que as pessoas entrem e registrem dados que ficam guardados, peça um [site com login](sites-with-sign-in.md).

## Disponibilidade e pré-requisitos

Você pode publicar sites onde pode publicar Docs. Os dados precisam vir de uma conta conectada, de uma [API personalizada](custom-integrations.md) ou de um [servidor MCP personalizado](custom-mcp-servers.md).

- Em qualquer conversa interna verificada, um site pode usar as contas da equipe. Em uma conversa direta, também pode usar as suas. Uma conta que um colega compartilhou com você não pode aparecer em um site.
- Um site novo com dados da sua própria conta começa visível só para você e os admins da equipe. Depois você pode compartilhar.
- Salas externas ou com convidados no Slack e automações não podem adicionar nem mudar dados ao vivo. Uma automação por horário pode atualizar o resto da página.

## Como usar

- “Crie um site com os pedidos mais recentes da nossa loja.” “Monte um painel com dados ao vivo do nosso CRM.” A Setall lê a conta uma vez e mostra um cartão com a conta, o que será lido, os campos e quem pode abrir a página. Nada é publicado antes da sua aprovação. Para dados de planilhas, selecione um intervalo por vez, com os dados em linhas e os nomes das colunas na primeira linha. Cada coluna exibida ou usada para identificar clientes precisa de um nome em texto, não vazio, sem ponto e que apareça só uma vez.
- “Atualize os dados a cada 30 minutos.” O padrão é a cada hora. Você pode escolher de 5 minutos a um dia.
- “Aumente o gráfico” muda só a página. “Inclua a cidade do cliente” muda o que as pessoas veem, então a Setall pergunta de novo.
- Encontre o site na página "Documentos", onde ele tem a marca **Site**. A linha abaixo do título mostra quando os dados foram atualizados.
- Para liberar o acesso a mais pessoas, use **Compartilhar**. Você vê os campos e até três linhas do que elas verão e escolhe **Compartilhar dados ao vivo**. Em uma conversa direta, você pode adicionar colegas específicos. O cartão mostra os campos antes.
- Baixe em PDF para guardar os dados daquele momento.

## Limites

- Sites com dados ao vivo só leem dados. Não enviam formulários nem mudam nada no serviço conectado. Ferramentas em Perguntar ou Desativar e consultas pagas não podem ser usadas.
- Os dados são atualizados quando alguém abre a página ou está com ela aberta, não em segundo plano. Cada atualização repete o mesmo pedido, então um período com datas fixas não avança. Mais visitas não geram mais pedidos ao serviço.
- Se o serviço não responder, os últimos dados continuam na página, com o aviso de que estão desatualizados. Após sete dias sem atualização, os dados são excluídos.
- Os dados somem quando a ferramenta passa para Perguntar ou Desativar, ou quando a API ou o servidor é desativado. Eles voltam quando isso é desfeito. Se a conta for desconectada, se outra pessoa a reconectar, se um admin trocar as credenciais da API ou do servidor ou se quem aprovou os dados sair da equipe, peça à Setall para configurá-los de novo. Até lá, a página avisa que os dados ao vivo estão indisponíveis.
- Se você mesmo reconectar a conta, os sites continuam sendo atualizados. Entre na mesma conta externa, ou os sites mostrarão os dados da outra.
- Só quem é dono de uma conta pessoal pode compartilhar com mais pessoas um site que a usa.
- Quem pode abrir o site consegue obter todos os campos aprovados, mesmo os que a página não mostra. Deixe de fora o que essas pessoas não devem ter.
- Um link no site só abre depois que você confirma o endereço completo. O PDF baixado mantém os dados mesmo quando você para de compartilhar.
- Versões anteriores mostram a página sem os dados. Ao restaurar uma delas, você confirma os dados e a Setall os lê de novo.
- Um site pode reunir até 10 listas de dados, cada uma com até 40 campos. Abra os sites em um navegador atual. O Chrome, o Edge e outros navegadores baseados no Chromium precisam da versão 152 ou mais recente.

## Equívocos comuns

- “Meus clientes precisam de um login da nossa loja para ver o site.” Basta ter acesso à página.
- “Uma página já aberta continua atualizando depois que paro de compartilhar.” Não. A próxima atualização é recusada e a página se fecha para essa pessoa.
- “Um site com dados ao vivo tem endereço próprio.” Ele tem o mesmo tipo de link de qualquer Doc. Um site público também pode usar o [seu próprio domínio](online-docs.md).
- “Todo painel tem dados ao vivo.” Só se você pedir. Caso contrário, ele mostra os números do momento da publicação.
