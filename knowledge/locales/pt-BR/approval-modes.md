---
id: approval-modes
title: Modos de aprovação
summary: Um admin escolhe quando a Waka pergunta antes de mudar algo em contas conectadas: Padrão, Autônomo, Rigoroso ou Manual. Veja o que cada modo pergunta e o que sempre exige aprovação.
source: 8a33b7b47cc0
---

## O que faz

O modo de aprovação é uma configuração única para toda a equipe. Ele define quando a Waka pergunta antes de agir em uma conta conectada, como um e-mail, uma agenda ou um CRM. Vale para todas as ferramentas que ninguém configurou individualmente, nas contas atuais e nas que você conectar depois.

| Modo | Faz diretamente | Pergunta antes |
| --- | --- | --- |
| **Padrão** | Alterações como atualizar um registro ou salvar um rascunho | Enviar, convidar, compartilhar, publicar e excluir |
| **Autônomo** | As mesmas alterações, além de mensagens comuns e convites para poucas pessoas | Tudo o que está em “O que sempre pergunta”, abaixo |
| **Rigoroso** | Salvar um rascunho de mensagem | Todas as outras alterações |
| **Manual** | Nada | Todas as alterações, incluindo rascunhos |

A leitura funciona igual em todos os modos. Uma equipe que nunca escolheu um modo usa o Padrão.

**O que sempre pergunta.** A menos que alguém tenha definido a ferramenta como Auto, a Waka pergunta em todos os modos antes de excluir algo, publicar, compartilhar arquivos ou acessos, solicitar, capturar ou reembolsar um pagamento, comprar algo, enviar uma fatura, emitir um documento fiscal, enviar uma campanha, mencionar um canal inteiro ou escrever para 10 pessoas ou mais. Ela também pergunta quando não consegue ver quem recebe a mensagem: um rascunho salvo, uma resposta a todos, uma lista de contatos, um grupo ou uma equipe, ou um evento alterado cujos convidados são notificados sem serem listados. O mesmo vale quando não consegue identificar o tipo de mensagem que uma ferramenta envia.

## Disponibilidade e pré-requisitos

Todos os membros podem ver o modo atual. Só admins podem mudá-lo.

## Como usar

- Abra **Membros**, depois **Configurações**, e escolha um **Modo de aprovação**.
- Ou peça no chat: “Mude nossa equipe para aprovação manual.” A Waka mostra o modo atual e o novo e faz a mudança depois da sua aprovação.
- Qualquer membro pode perguntar: “Qual modo de aprovação usamos?”
- Para abrir uma exceção, abra uma conta em Integrações e defina uma ferramenta como Auto, Perguntar ou Desativar em **Ferramentas**. Veja [contas conectadas](connected-accounts.md).
- Para conferir uma ação antes, diga “deixe eu aprovar primeiro”. A Waka pergunta em todos os modos, mesmo para uma ferramenta em Auto.
- Para voltar a como a Waka funcionava antes, escolha **Padrão**.

O novo modo vale a partir do próximo pedido.

## Limites

- Ferramentas definidas individualmente como Auto, Perguntar ou Desativar mantêm essa configuração em todos os modos. Isso inclui as definidas com **Sempre aprovar esta ferramenta**.
- No modo Manual, os cartões de aprovação não oferecem mais **Sempre aprovar esta ferramenta**. Quem gerencia a conta ainda pode definir uma ferramenta como Auto em **Ferramentas**.
- [Automações](scheduled-tasks.md) não podem perguntar, então só fazem o que não exige aprovação. O modo Autônomo não permite que elas enviem mais do que no Padrão. No Manual, elas só podem fazer alterações com ferramentas em Auto. No Rigoroso, uma automação por horário também pode fazer as alterações [aprovadas no cartão dela](automation-approvals.md).
- Automações criadas no Padrão não têm aprovação para alterações que não perguntavam naquele modo. Depois de mudar para Rigoroso ou Manual, elas pulam essas etapas até alguém definir a ferramenta como Auto. No Rigoroso, você também pode editar no chat uma automação por horário e aprovar as etapas.
- Quando a Waka trabalha sozinha em uma [meta](slack-goals.md), ou para alguém que você adicionou a uma meta na web, o modo Autônomo funciona como o Padrão: ela ainda pergunta antes de cada mensagem.
- O modo vale só para contas conectadas. Mensagens do Slack, Docs, sites, anúncios, redes sociais, [integrações personalizadas](custom-integrations.md) e dados pagos mantêm [suas próprias aprovações](approvals.md).
- Várias ações em um cartão, canais externos e o primeiro uso de uma conta pessoal em uma conversa do Slack continuam exigindo aprovação, também no Autônomo.
- A Waka conta os destinatários que consegue ver. Um endereço de e-mail de grupo ou uma conversa em grupo conta como um.

## Equívocos comuns

- "No Autônomo, a Waka nunca pergunta." Ela ainda pergunta antes das ações listadas acima.
- "O Manual substitui as ferramentas que defini como Auto." As configurações individuais continuam. Restaure o padrão da ferramenta para que ela siga o modo.
- "Cada membro pode escolher seu modo." Há um só modo para a equipe, e só admins o mudam.
