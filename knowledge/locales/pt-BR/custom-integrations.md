---
id: custom-integrations
title: APIs REST personalizadas
summary: Conecte um serviço da equipe ou pessoal pelo endereço HTTPS público, informe as credenciais em particular e decida quais pedidos exigem aprovação.
checked: 2026-12-31
---

## O que faz

Um admin pode conectar um serviço da equipe fora do catálogo, como o sistema de pedidos, para os membros consultarem ou atualizarem com o acesso da equipe. Quando **Membros podem adicionar servidores MCP e APIs REST pessoais** está ativado em **Membros → Configurações** (ativado por padrão para novas equipes; admins podem ativá-lo para equipes existentes), qualquer membro também pode conectar APIs REST pessoais para suas conversas diretas e automações pessoais agendadas entregues no próprio chat direto.

## Disponibilidade e pré-requisitos

Abra **Integrações → Personalizadas**. Admins adicionam, alteram ou excluem APIs da equipe; qualquer membro pode adicionar, alterar ou excluir suas próprias APIs pessoais (**Só eu**) enquanto a configuração da equipe estiver ativada. Colegas e admins não conseguem ver suas APIs pessoais, nomes, endereços ou credenciais. Se um admin desativar a opção, as APIs pessoais existentes são pausadas imediatamente, mantendo as configurações para você consultar ou excluir. Peça ao provedor a URL base HTTPS pública, os métodos necessários e uma credencial com as permissões mínimas. Nunca inclua credenciais em nomes, endereços, links da documentação ou no chat.

## Como usar

1. Escolha **Adicionar integração → API**. Admins podem escolher **Equipe** ou **Só eu**; outros membros adicionam APIs **Só eu**. Informe um nome exclusivo (na sua lista pessoal ou na da equipe) e a URL base sem parâmetros ou fragmentos. Marque pelo menos um método. Informe um token Bearer ou a chave da API e o nome do cabeçalho. O link da documentação é opcional. Na prévia de plugins, os administradores encontram essa opção em **Plugins → Adicionar plugin**.
2. Também é possível pedir à Setall no chat que adicione a API (admins podem adicionar APIs da equipe em chats internos; qualquer membro pode adicionar uma API pessoal em conversa direta quando permitido). Essa opção aceita ainda usuário e senha, chave na URL ou chave de assinatura HMAC. Abra o link de uso único em até 24 horas. Entre, confira o endereço e os métodos e informe as credenciais. Depois, a Setall continua no chat em que você pediu. Em uma API da equipe, só quem criou e ainda é membro ou um admin pode concluir; em uma API pessoal, só o dono pode concluir. Se o link expirar, também é possível concluir em **Configurações → Editar API**.
3. Em **Ferramentas**, DELETE começa em Perguntar e os demais em Auto. Uma alteração que você pede é feita diretamente. A menos que você mesmo escolha Auto, a Setall ainda [pergunta](approval-modes.md) antes de movimentar dinheiro, alcançar pessoas de fora da empresa, perder algo de vez ou enviar uma solicitação que não mostra o que faz. Escolha Perguntar para confirmar sempre. Desativar um método bloqueia seu uso em todos os lugares. Restaurar os padrões remove todas as exceções. Admins gerenciam permissões de APIs da equipe; donos gerenciam suas APIs pessoais.
4. Nas configurações, deixe as credenciais em branco para mantê-las. Ao mudar o destino ou a autenticação, informe novas credenciais. Desativar preserva a configuração. Admins também podem renomear, ativar ou desativar uma API da equipe [no chat](change-settings-in-chat.md). Excluir remove permanentemente configurações, credenciais e permissões.

Administradores podem permitir ou bloquear o uso de uma API da equipe em canais externos pelo chat. Confira a conexão. Pessoas externas podem ver os resultados. Altere um método para Perguntar, Automático, Desativado ou Padrão.

## Limites

Automações podem ler com GET. Só usam outro método se quem gerencia a API o definir como Auto. APIs REST pessoais funcionam apenas nas suas conversas diretas e em automações pessoais agendadas entregues no seu chat direto — nunca em canais compartilhados, canais externos, metas, automações por evento ou dados ao vivo de Docs/Sites. O acesso de APIs da equipe em canais externos do Slack Connect e em [conversas externas do Teams](channel-teams.md) começa desativado. Mesmo quando um admin o libera, as gravações ainda pedem aprovação. Só funcionam endereços públicos, sem redirecionamentos.

## Equívocos comuns

Salvar não testa as credenciais. Se houver falha, confira o endereço e as permissões do provedor. Cada método vale para todos os caminhos sob a URL base. Escolha uma URL específica para limitar o acesso.
