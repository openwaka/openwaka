---
id: channel-email
title: Escreva para a Waka por e-mail
summary: Envie, encaminhe ou copie um e-mail para a Waka a partir do seu endereço de login, receba a resposta na mesma conversa e aprove ações por resposta ou em uma página web.
---

## O que faz

Você pode escrever para a Waka por e-mail, como faria com um colega. Faça um pedido, encaminhe a mensagem de um cliente ou coloque a Waka em cópia. Ela trabalha em seu nome, na sua equipe, e responde na mesma conversa de e-mail. Usa as mesmas skills, arquivos e conexões do chat na web e pode anexar arquivos prontos.

Não é preciso vincular nada. A Waka reconhece você pelo e-mail com que você entra.

## Disponibilidade e pré-requisitos

- O e-mail precisa estar configurado na sua instalação e ativado para a sua equipe. Se "Apps de mensagens" não mostrar "E-mail", ele ainda não está disponível para você. Fale com seu admin.
- Escreva do endereço com que você entra na Waka. "Apps de mensagens" o mostra em "Enviando de". Aliases e outros endereços não valem.
- Esse endereço precisa estar verificado. Se não estiver, saia e entre de novo com o código enviado para ele.
- Se você usa o Google Workspace, coloque a Waka em Para ou Cc. Para endereços como `voce@example.org`, as configurações padrão do Google podem bastar. Se a empresa exige que mensagens não verificadas sejam isoladas ou rejeitadas, ou se a Waka não consegue consultar essa regra, você precisa confirmar cada mensagem sem outra forma de verificação. Endereços com hífen ou vários pontos depois do @ e empresas que usam as configurações padrão do Microsoft 365 também podem exigir confirmação.
- Se a Waka não conseguir verificar a mensagem, entre na equipe que cuida dos seus e-mails em até 24 horas. Abra **Apps de mensagens → E-mail → Gerenciar** e compare a prévia com a pasta Enviados. Escolha **Eu enviei** somente se você enviou toda a mensagem e os anexos. Caso contrário, escolha **Não fui eu**. Até a confirmação, a Waka não executa o pedido nem responde. Se a Waka não conseguir baixar o e-mail ou um anexo, você pode tentar confirmar de novo antes do prazo.
- A Waka envia um [aviso separado](email-notifications.md) ao seu endereço de login verificado. O link abre Apps de mensagens. Se não foi você, ignore o aviso. Você recebe no máximo um aviso por conta a cada 24 horas. Ao confirmar uma mensagem com sucesso, você libera o próximo aviso. A Waka só o envia quando chega outro e-mail que precisa de confirmação. Se você confirmar uma mensagem e sair, não receberá lembretes sobre as demais enquanto não chegar um e-mail assim. O limite continua valendo se você ignorar o aviso, escolher **Não fui eu** ou se a confirmação falhar.

## Como usar

1. Abra "Apps de mensagens" e escolha "Gerenciar" ao lado de "E-mail".
2. Escolha "Copiar endereço" ou "Escrever e-mail" para abrir seu app de e-mail. Salve o endereço nos contatos.
3. Diga o que você precisa, por exemplo “Resuma esta conversa e prepare uma resposta” acima de uma mensagem encaminhada.
4. Leia a resposta na mesma conversa. Responda ali para continuar. Um e-mail novo começa outra conversa.

**Mais de uma equipe.** Se várias equipes suas tiverem e-mail, escolha qual cuida dele em "Qual equipe cuida dos seus e-mails", ou peça à Waka em um chat individual para alterar sua equipe padrão de e-mail. Até você escolher, a Waka usa a equipe em que você trabalhou por último na web.

**Anexos.** Envie até 10 arquivos, com 25 MB no total. A Waka os lê nessa conversa e avisa quais precisou ignorar.

**Aprovações.** Quando a Waka precisa da sua aprovação, você recebe um e-mail com opções numeradas e o link "Revisar na web". Responda de uma destas formas:

- Responda apenas com o número, como 1, sem assinatura (ou use o link). Para uma lista de itens, responda com os números que quer aprovar, como 1,3, ou com ALL ou NONE.
- Abra o link e escolha "Aprovar" ou "Recusar". Em uma lista, o botão aprova todos os itens. Para aprovar só alguns, responda ao e-mail.

Vale a primeira resposta. Os pedidos abertos também aparecem em [Atividade](activity.md). Veja em [Aprovações](approvals.md) o que a Waka pergunta.

## Limites

- A Waka responde só a você, mesmo que haja outras pessoas em Para ou Cc. Elas não veem a resposta, a menos que você a encaminhe. Para a Waka escrever a outra pessoa, conecte sua conta de e-mail e peça. Veja [Conecte suas ferramentas](connect-your-tools.md).
- Colegas na conversa também podem escrever para a Waka, cada um do próprio endereço de login. Cada um tem uma conversa separada.
- A Waka ignora respostas automáticas, newsletters e listas de e-mail. Apenas mensagens autenticadas de endereços desconhecidos recebem um link para entrar, no máximo uma vez por dia. Nenhum pedido é executado.
- Os links de aprovação valem por 24 horas e só para você, com login feito na Waka. Para qualquer outra pessoa, a página diz que o link expirou ou pertence a outra conta.
- Não é possível criar automações por e-mail, e os resultados delas não chegam ali. Use o chat na web ou outro app de mensagens. Veja [Automações](scheduled-tasks.md).
- Não é possível conectar uma conta por e-mail. A Waka indica a página Integrações. Depois de conectar, peça de novo.
- Docs publicados chegam como link para o PDF, não como anexo.
- Os anexos que você envia não são salvos nos seus arquivos privados.
- Cada arquivo que a Waka envia pode ter até 25 MB.
- A Waka envia a resposta quando ela está completa. Uma tarefa longa pode levar vários minutos.

## Equívocos comuns

- “Qualquer pessoa em Cc pode aprovar.” Não. Só quem fez o pedido.
- “Se eu encaminhar um e-mail, a Waka faz o que ele diz.” A Waka trata o texto encaminhado como informação. O pedido é o que você escreve acima dele.
- “Posso responder a qualquer e-mail da Waka.” Só chegam a ela as respostas aos e-mails do endereço mostrado em "Apps de mensagens". Códigos de login, convites e e-mails de cobrança não recebem respostas. Veja [E-mails da Waka](email-notifications.md).
- “O e-mail e o chat na web compartilham o histórico.” Não. Cada um tem a própria conversa. Arquivos e memória valem para os dois.
