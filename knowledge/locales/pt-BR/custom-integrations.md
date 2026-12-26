---
id: custom-integrations
title: APIs REST personalizadas
summary: Conecte um serviço da equipe pelo endereço HTTPS público, informe as credenciais em particular e decida quais pedidos exigem aprovação.
source: b71ff6d68767
---

## O que faz

Um admin pode conectar um serviço fora do catálogo, como o sistema de pedidos. Os membros podem pedir à Waka que consulte ou atualize um pedido com o mesmo acesso da equipe.

## Disponibilidade e pré-requisitos

Abra **Integrações → Personalizadas**. Só admins adicionam, alteram ou excluem APIs. Peça ao provedor a URL base HTTPS pública, os métodos necessários e uma credencial com as permissões mínimas. Nunca inclua credenciais em nomes, endereços, links da documentação ou no chat.

## Como usar

1. Escolha **Adicionar integração → API**. Informe um nome exclusivo e a URL base sem parâmetros ou fragmentos. Marque pelo menos um método. Informe um token Bearer ou a chave da API e o nome do cabeçalho. O link da documentação é opcional.
2. Também é possível pedir à Waka em um chat interno que adicione a API. Essa opção aceita ainda usuário e senha, chave na URL ou chave de assinatura HMAC. Abra o link de uso único em até 24 horas. Entre, confira o endereço e os métodos e informe as credenciais. Depois, a Waka continua no chat em que você pediu. Só quem criou a API e ainda é membro ou um admin pode concluir. Se o link expirar, um admin pode concluir em **Configurações → Editar API**.
3. Em **Ferramentas**, DELETE começa em Perguntar e os demais em Auto. Uma alteração que você pede é feita diretamente. A menos que você mesmo escolha Auto, a Waka ainda [pergunta](approval-modes.md) antes de movimentar dinheiro, alcançar pessoas de fora da empresa, perder algo de vez ou enviar uma solicitação que não mostra o que faz. Escolha Perguntar para confirmar sempre. Desativar um método bloqueia seu uso em todos os lugares. Restaurar os padrões remove todas as exceções.
4. Nas configurações, deixe as credenciais em branco para mantê-las. Ao mudar o destino ou a autenticação, informe novas credenciais. Desativar preserva a configuração. Admins também podem renomear, ativar ou desativar uma API [no chat](change-settings-in-chat.md). Excluir remove permanentemente configurações, credenciais e permissões.

Administradores podem permitir ou bloquear o uso em canais externos pelo chat. Confira a conexão. Pessoas externas podem ver os resultados. Altere um método para Perguntar, Automático, Desativado ou Padrão.

## Limites

Automações podem ler com GET. Só usam outro método se um admin o definir como Auto. O acesso em canais externos do Slack Connect e em [conversas externas do Teams](channel-teams.md) começa desativado. Mesmo quando um admin o libera, as gravações ainda pedem aprovação. Só funcionam endereços públicos, sem redirecionamentos.

## Equívocos comuns

Salvar não testa as credenciais. Se houver falha, confira o endereço e as permissões do provedor. Cada método vale para todos os caminhos sob a URL base. Escolha uma URL específica para limitar o acesso.
