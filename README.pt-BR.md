<div align="center" id="openwaka">

# <img src="apps/web/app/icon.svg" width="40" height="40" align="absmiddle" alt=""> OpenWaka<br><sub><sup>A alternativa de código&nbsp;aberto&nbsp;ao&nbsp;Viktor</sup></sub>

Oi, eu sou a Waka, a funcionária de IA da sua equipe. Me contrate no chat que vocês já usam.<br>
Conecte seus apps e me diga do que precisa. Eu faço o trabalho e entrego o resultado.

<!-- GitHub removes the video element and the hidden attribute, leaving a linked poster. -->
<video src="docs/media/openwaka-demo.mp4" poster="docs/media/openwaka-poster.jpg" controls playsinline preload="metadata" width="800" style="max-width: 100%; height: auto;" aria-label="Demonstração do OpenWaka em inglês"></video>
<a hidden href="docs/media/openwaka-demo.mp4"><img src="docs/media/openwaka-poster.jpg" width="800" alt="Abrir o vídeo de demonstração do OpenWaka em inglês (4K, 1:03)"></a>

Se eu te ajudei, [**me dê uma estrela ⭐**](https://github.com/openwaka/openwaka) no GitHub. Isso faz toda a diferença!

<a href="https://discord.gg/2gqB7tdAzh"><img src="docs/media/join-discord-pt-BR.svg" width="220" height="44" alt="Entrar no Discord"></a>

[Experimente](https://openwaka.com/login) · [Primeiros passos](#como-contratar-uma-funcionária-de-ia) · [Rode localmente](#como-rodar-localmente) · [Documentação](#documentação) · [Integrações](#mais-de-1700-integrações-com-apps) · [English](README.md) · [简体中文](README.zh-CN.md)

![Next.js 16](https://img.shields.io/badge/Next.js-16-000?logo=nextdotjs)
![Node 26](https://img.shields.io/badge/Node-26-339933?logo=nodedotjs&logoColor=white)
![pnpm 12](https://img.shields.io/badge/pnpm-12-F69220?logo=pnpm&logoColor=white)
![Postgres 16+](https://img.shields.io/badge/Postgres-16%2B-4169E1?logo=postgresql&logoColor=white)

</div>

## Por que escolher o OpenWaka?

Com o OpenWaka, você tem acesso ao código de ponta a ponta, do agente ao console da equipe. Dá para adaptar a Waka à rotina da sua empresa e [hospedar sua própria versão](#como-publicar-na-vercel) na Vercel.

| O que comparar | OpenWaka | Viktor |
| --- | --- | --- |
| **Custo** | **100% código aberto · sem taxa de licença** para uma única equipe em instalação própria, conforme a [licença do OpenWaka](LICENSE). | Tem plano gratuito. A opção de US$ 100 por mês do plano Team inclui 40.000 créditos compartilhados. |
| **Código e personalização** | Faça um fork do repositório e personalize o agente e o console. | Configure o espaço de trabalho no serviço hospedado pelo Viktor. |
| **Pesquisa de mercado** | Cruze suas vendas com dados de preços, anúncios e buscas de [mais de 6.000 APIs de dados externos](#mais-de-6000-apis-de-dados-externos). | Pesquise na web e consulte os apps conectados. |
| **Onde conversar** | Navegador, Slack, WhatsApp e Telegram | Navegador, Slack, Microsoft Teams, Discord, Telegram e iMessage |

<sub>A hospedagem e o uso dos modelos são cobrados à parte. Mantenha a marca Waka e os avisos de direitos autorais na interface. Para atender mais de uma equipe na mesma instalação, é preciso ter autorização por escrito.</sub>

## Para quem usa <img src="docs/media/chat-apps.svg" width="84" height="24" align="absmiddle" alt="Slack, WhatsApp e Telegram">

Mencione a Waka em uma conversa no Slack ou mande uma mensagem no privado pelo WhatsApp ou Telegram. Ela entrega o resultado na mesma conversa.

- **Fundadores e líderes de operações** chegam à reunião de segunda com o resumo das receitas e despesas da semana anterior.
- **Equipes de e-commerce e atendimento** conferem o pedido, a política de devolução e o histórico da conversa antes de responder ao cliente.
- **Gestores de tráfego e equipes de growth** comparam suas campanhas com os anúncios e as ofertas da concorrência.
- **Equipes comerciais** sabem quais leads priorizar e por quê.
- **Agências e gerentes de contas** transformam a proposta assinada em um plano de entregas com prazos e responsáveis.

## O que a Waka pode fazer por você?

Faça uma pergunta ou envie um arquivo pelo [chat na web](docs/channels.md#web-chat). Em [Apps de mensagens](docs/channels.md#chat-apps-page), cada pessoa pode vincular seu WhatsApp ou Telegram. Quem administra a equipe pode conectar o Slack para todos.

<table width="100%">
  <thead>
    <tr><th align="left" width="34%">Situação e recursos</th><th align="left">O que pedir à Waka</th></tr>
  </thead>
  <tbody>
    <tr>
      <td><strong>Pendências no Slack</strong><br><sub><a href="docs/channels.md">Chat</a> · <a href="docs/scheduled-tasks.md">Tarefas agendadas</a></sub></td>
      <td>Resume essa conversa pra mim. Quem ficou de fazer o quê? O que ainda falta decidir? Amanhã às 10h, me lembra por aqui de acompanhar as pendências.</td>
    </tr>
    <tr>
      <td><strong>Relatório de segunda-feira</strong><br><sub><a href="docs/scheduled-tasks.md">Tarefas agendadas</a> · <a href="docs/integrations.md#setup">Integrações</a></sub></td>
      <td>Toda segunda às 9h, no horário de Brasília, compare os recebimentos pela Stripe e os gastos com Google Ads da última semana com os da semana anterior. Mande a planilha aqui nesta conversa do Slack.</td>
    </tr>
    <tr>
      <td><strong>Desempenho das campanhas</strong><br><sub><a href="docs/agent.md#files-and-sandbox">Arquivos e sandbox</a> · <a href="#mais-de-1700-integrações-com-apps">Google Ads</a></sub></td>
      <td>Rode um script no sandbox para comparar este CSV do Google Ads com o da semana passada, que está nos arquivos da equipe. Destaque as campanhas que gastaram mais e tiveram menos cliques. Me envie a planilha.</td>
    </tr>
    <tr>
      <td><strong>Análise da concorrência</strong><br><sub><a href="docs/architecture.md#published-docs">Documentos</a> · <a href="#mais-de-6000-apis-de-dados-externos">Dados externos</a></sub></td>
      <td>Compare os tênis de corrida da Nike e da Adidas vendidos no Brasil. Atualize o documento da equipe com preços em reais, promoções dos anúncios e reclamações dos clientes. Inclua os links das fontes e me envie a nova versão em PDF.</td>
    </tr>
    <tr>
      <td><strong>Prospecção de clientes</strong><br><sub><a href="docs/agent.md#files-and-sandbox">Arquivos e sandbox</a> · <a href="#mais-de-6000-apis-de-dados-externos">Dados de empresas</a></sub></td>
      <td>Quais empresas deste CSV vendem para pequenos lojistas no interior de São Paulo? Inclua uma fonte para cada empresa selecionada. Salve a lista e três rascunhos de e-mail nos meus arquivos pessoais.</td>
    </tr>
    <tr>
      <td><strong>Devoluções e reembolsos</strong><br><sub><a href="docs/integrations.md#setup">Integrações</a> · <a href="docs/security.md#actions-that-need-a-members-approval">Aprovações</a></sub></td>
      <td>Cruze os chamados do fim de semana no Zendesk com os pedidos da Shopify. Prepare as respostas com base na nossa política de devolução. Sinalize as exceções e espere minha aprovação antes de enviar qualquer mensagem.</td>
    </tr>
    <tr>
      <td><strong>Início de projetos com novos clientes</strong><br><sub><a href="docs/skills.md">Habilidades</a> · <a href="docs/architecture.md#published-docs">Documentos</a></sub></td>
      <td>Transforme o passo a passo que acabamos de usar em uma habilidade da equipe. A cada novo cliente, leia a proposta assinada e publique em Documentos o plano dos primeiros 30 dias, com prazos e responsáveis.</td>
    </tr>
  </tbody>
</table>

Quem administra a equipe pode [criar habilidades pelo chat](docs/skills.md#creating-and-changing-skills), enviar um arquivo ZIP ou instalar uma habilidade de um repositório público. Autores e administradores podem [restaurar versões anteriores](docs/architecture.md#published-docs) de um documento, restringir o acesso à equipe ou compartilhar o documento publicamente.

### Como configurar sua equipe

- **[Equipe](docs/auth-and-teams.md)** — Administradores podem convidar pessoas, atribuir funções e conectar ferramentas internas por meio de [servidores MCP personalizados](docs/integrations.md#custom-mcp-servers). Escolha os [métodos de login](docs/auth-and-teams.md#sign-in-methods) ao configurar a instalação.
- **[Créditos](docs/billing.md)** — Se a cobrança estiver ativa, consulte o saldo pré-pago da equipe e o consumo em **Cobrança**. Com a Stripe configurada, administradores também podem gerenciar as recargas.
- **[Idioma do console](knowledge/locales/pt-BR/console-overview.md)** — Em **Perfil**, escolha português do Brasil, inglês ou chinês simplificado. A Waka responde no idioma da sua última mensagem.

<details>
<summary><strong>Veja o chat na web, as tarefas agendadas e as integrações</strong></summary>

<p align="center">
  <img src="docs/images/web-chat.png" width="860" alt="No chat, a Waka responde a uma dúvida sobre um pedido e depois entrega o resultado de uma tarefa agendada." />
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/images/scheduled-tasks.png" alt="Página de tarefas agendadas com três tarefas" /></td>
    <td width="50%"><img src="docs/images/integrations.png" alt="Catálogo de conectores na página de integrações" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Tarefas agendadas</sub></td>
    <td align="center"><sub>Conectores e servidores MCP personalizados</sub></td>
  </tr>
</table>

</details>

## Apps e dados

### Mais de 1.700 integrações com apps

Conecte as contas que sua equipe usa em 14 categorias de apps. A Waka pode buscar pedidos na Shopify, conferir os pagamentos na Stripe e mandar o relatório semanal no Slack. Você escolhe quais contas ficam só com você e quais a equipe pode usar.

[![A Waka prepara um relatório semanal no Slack com dados de apps conectados. O diagrama mostra 56 exemplos em 14 categorias, entre elas e-commerce, finanças, marketing e análise de dados.](docs/media/app-integrations-pt-BR.svg)](docs/media/app-integrations-pt-BR.svg)

Se você hospeda o OpenWaka, siga o [guia de configuração dos conectores](docs/integrations.md#setup). As permissões de cada conta determinam quais ações a Waka pode executar.

### Mais de 6.000 APIs de dados externos

Faça uma pesquisa de mercado sem sair da conversa. Peça à Waka que compare preços na Amazon, confira as ofertas na Biblioteca de Anúncios da Meta e veja o que os consumidores estão dizendo no Reddit. Para conferir os dados, peça também os links das fontes.

[![A Waka compara duas marcas com dados de 48 fontes em 12 categorias, como buscas, anúncios, avaliações, perfis de empresas e registros públicos.](docs/media/data-sources-pt-BR.svg)](docs/media/data-sources-pt-BR.svg)

Em uma instalação própria, configure a [chave de API](https://github.com/openwaka/openwaka/blob/5b81a73/docs/deploy/env.md#L121) para habilitar as ferramentas de dados externos.

## Como contratar uma funcionária de IA

| Quero… | Por onde começar |
| --- | --- |
| Pedir uma tarefa à Waka agora | [**Comece grátis no OpenWaka.com →**](https://openwaka.com/login) Entre e abra o chat na web. A gente cuida da hospedagem e das atualizações. |
| Hospedar a versão de código aberto para a equipe | [**Publique na Vercel**](#como-publicar-na-vercel) para ter uma URL de produção e controlar o código, o armazenamento e as configurações. |
| Rodar localmente para explorar o console e testar alterações | [**Siga o passo a passo**](#como-rodar-localmente) para iniciar o OpenWaka em `localhost:3000`. |

### Como publicar na Vercel

A Vercel é a única plataforma com suporte para produção. Você pode publicar o projeto direto do GitHub, sem precisar rodá-lo no seu computador antes.

[![Implantar na Vercel](https://vercel.com/button)](https://openwaka.com/deploy?utm_source=github&utm_medium=readme&utm_campaign=launch&utm_content=pt-BR)

1. **Crie o projeto.** Escolha a equipe na Vercel e a conta Git. A Vercel copia o repositório. Mantenha `apps/web` em **Root Directory** e marque **Include files outside the root directory in the Build Step**.
2. **Conecte o banco e o armazenamento.** Quando a Vercel solicitar, adicione o Neon Postgres e o Amazon S3 pelo Vercel Marketplace. Eles fornecem as variáveis de ambiente para o build. Se faltarem variáveis `WAKA_S3_*`, [reconecte o bucket do S3](#como-corrigir-a-conexão-com-o-s3).
3. **Crie a conta de administrador.** O build aplica as migrações do banco. Ao terminar, abra a URL de produção e cadastre-se com uma senha. A primeira pessoa a se cadastrar passa a administrar a equipe.
4. **Ative as respostas da IA.** Confira se a equipe na Vercel tem créditos no AI Gateway. Se a conta for nova, cadastre um cartão em **AI Gateway**. O projeto usa OIDC para se autenticar, então você pode deixar `AI_GATEWAY_API_KEY` em branco.
5. **Mande a primeira mensagem** em `/chat`. Se quiser, conecte o Slack, o Telegram ou o [WhatsApp](#política-do-whatsapp-para-ia) e [configure o envio de e-mails](docs/deploy/self-host-on-vercel.md#set-up-email) para os códigos de acesso e os convites.

[Guia completo de instalação](docs/deploy/self-host-on-vercel.md) · [Variáveis de ambiente](docs/deploy/env.md)

### Como rodar localmente

Para mexer no código e testar o console em `localhost:3000`, instale o **Node.js 26**, o **pnpm 12.25.1** e o **Docker**. A Waka usa o Docker para executar o sandbox.

**1. Inicie o PostgreSQL.** Se já tiver o PostgreSQL 16 ou superior rodando em `localhost:5432`, use essa instância. Caso contrário, suba o banco com Docker.

```bash
docker run -d --name waka-postgres -p 5432:5432 \
  -e POSTGRES_USER=waka -e POSTGRES_PASSWORD=waka -e POSTGRES_DB=waka postgres:16
```

**2. Instale as dependências e inicie a aplicação.**

```bash
git clone https://github.com/openwaka/openwaka.git
cd openwaka
pnpm install --frozen-lockfile
pnpm dev:all                  # http://localhost:3000
```

Na primeira execução, `pnpm dev:all` gera o `.env` na raiz a partir do `.env.example`, com um valor aleatório para `BETTER_AUTH_SECRET`. O comando cria o banco se necessário, aplica as migrações e inicia o servidor de desenvolvimento. Os arquivos ficam em `.data/blobs`, a menos que você configure outro diretório ou o S3.

**3. Abra o [console local](http://localhost:3000/login)** e crie uma conta com senha. Dá para explorar o console sem uma chave de API. Para a Waka responder, adicione `AI_GATEWAY_API_KEY=...` ao `.env` na raiz do repositório e reinicie o servidor com `pnpm dev:all`.

[Obter uma chave do AI Gateway](https://vercel.com/docs/ai-gateway) · [Configuração manual](docs/deploy/self-host-on-vercel.md#run-locally) · [Credenciais de desenvolvimento](docs/deploy/env.md#development-and-production-instances)

## Guia de desenvolvimento

### Testes e build

Depois de [configurar o ambiente local](#como-rodar-localmente), rode os comandos na raiz do repositório.

```bash
pnpm lint        # ESLint na aplicação web e verificação de tipos nos pacotes
pnpm typecheck   # Verificação de tipos com TypeScript
pnpm test        # Testes unitários e de integração com bancos descartáveis
pnpm e2e         # Testes de ponta a ponta em ambiente local com serviços simulados
pnpm build       # Build de produção
```

O [guia de testes](docs/testing.md) explica como funciona o isolamento dos bancos de teste, quais testes executar e o que a integração contínua verifica.

### Estrutura do projeto

```
apps/web/                   Console e API em Next.js
apps/web/agent/             Agente Eve, canais, ferramentas, habilidades, agendamentos e sandbox
packages/db/                Esquema do Drizzle, migrações, armazenamento e acesso aos dados
packages/connector-client/  Cliente dos conectores da OOMOL
docs/                       Documentação
scripts/                    Scripts de desenvolvimento, testes, testes de ponta a ponta e build
```

## Documentação

Comece pelo [guia em português](knowledge/locales/pt-BR/getting-started.md). A documentação técnica abaixo está em inglês.

| Quero… | Guias |
| --- | --- |
| Começar com a equipe | [Canais de conversa](docs/channels.md) · [Contas e permissões](docs/auth-and-teams.md) |
| Automatizar tarefas | [Integrações e MCP](docs/integrations.md) · [Habilidades](docs/skills.md) · [Tarefas agendadas](docs/scheduled-tasks.md) |
| Gerenciar a instalação | [Vercel](docs/deploy/self-host-on-vercel.md) · [Variáveis de ambiente](docs/deploy/env.md) · [Cobrança](docs/billing.md) |
| Conferir o acesso aos dados | [Segurança e aprovações](docs/security.md) · [Privacidade e telemetria](docs/privacy.md) · [Observabilidade](docs/observability.md) |
| Trabalhar no código | [Arquitetura](docs/architecture.md) · [Agente e sandbox](docs/agent.md) · [Testes](docs/testing.md) · [AGENTS.md](AGENTS.md) |

## Como contribuir

Quer sugerir uma melhoria ou enviar uma correção? Abra uma issue ou um pull request. Confira as orientações em [CONTRIBUTING.md](CONTRIBUTING.md). Se encontrar uma falha de segurança, comunique o problema em particular seguindo as instruções de [SECURITY.md](SECURITY.md).

## Perguntas frequentes

### Por que só a Vercel? Posso usar Docker ou uma VPS em produção?

O Docker funciona para [desenvolvimento local](#como-rodar-localmente). Em produção, o OpenWaka depende de serviços da Vercel. O [Eve](https://www.npmjs.com/package/eve) executa cada interação em uma sessão durável no Vercel Workflow e agenda tarefas pelo Vercel Schedules. Outra plataforma precisaria oferecer recursos equivalentes, além da [montagem de arquivos no sandbox](apps/web/agent/sandbox.ts) e das credenciais para o AI Gateway e o S3. Ainda não há planos de oferecer suporte a outras plataformas de produção. Se precisar dessa opção, abra uma issue ou inicie uma discussão no GitHub.

<details>
<summary><strong>Compare a produção na Vercel com o desenvolvimento local</strong></summary>

| Serviço | Produção na Vercel | Desenvolvimento local |
| --- | --- | --- |
| Sandbox | O Vercel Sandbox executa `bash` e as ferramentas de arquivos com os arquivos da equipe e dos membros montados a partir do S3. | O Docker fornece apenas o diretório `/workspace`, sem essas montagens. |
| AI Gateway | O projeto usa OIDC. A variável `WAKA_MODEL` define o modelo do gateway. | Exige `AI_GATEWAY_API_KEY`. Não há suporte para conexão direta com o provedor. |
| OIDC | Dá acesso ao AI Gateway, permite assumir a função da AWS para usar o S3 e identifica o plano que define a frequência de execução das tarefas. | Indisponível. |
| Armazenamento | O Amazon S3 guarda os arquivos da equipe e dos membros, as habilidades e os documentos publicados. | Use um diretório local ou um bucket S3 de desenvolvimento com credenciais da AWS. |
| Tarefas agendadas | O Vercel Schedules verifica as tarefas mesmo com o seu computador desligado. | As tarefas rodam enquanto o servidor de desenvolvimento está ativo. |
| Proteção do login | BotID e [limites por IP](docs/auth-and-teams.md#rate-limiting-and-bot-protection) do WAF. | As proteções da Vercel ficam indisponíveis. |

</details>

### Como corrigir a conexão com o S3?

Se faltarem variáveis `WAKA_S3_*` no primeiro build, a instalação com um clique pode ter omitido o prefixo `WAKA`. Como o Neon também define `AWS_REGION`, o bucket do S3 pode ficar desconectado. No painel da Vercel, abra **Storage → `aws-s3-*` → Connect Project**, preencha **Connection Name** com **`WAKA`** e clique em **Redeploy**. [Confira a conexão](docs/deploy/self-host-on-vercel.md#recover-an-existing-s3-connection).

### O console abriu, mas a Waka não responde. O que faço?

**No ambiente local**, confira `AI_GATEWAY_API_KEY` no `.env` da raiz do repositório e reinicie o servidor com `pnpm dev:all`. **Na Vercel**, se aparecer “Waka’s AI needs a payment method before it can reply.”, peça a quem administra a equipe que cadastre um cartão em **AI Gateway** e confira os créditos disponíveis.

## Licença

O OpenWaka segue a [licença Apache 2.0 com duas condições adicionais](LICENSE). Para atender mais de uma equipe na mesma instalação, é preciso obter autorização por escrito da AIsa. Ao usar a interface web, mantenha o logotipo da Waka e os avisos de direitos autorais. O código e os demais recursos de terceiros mantêm suas respectivas licenças. Consulte [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Política do WhatsApp para IA

Se você hospeda o OpenWaka, antes de ativar o WhatsApp, confira se os [Termos da Solução do WhatsApp Business](https://www.whatsapp.com/legal/business-solution-terms) permitem o uso do seu assistente de IA em cada mercado atendido. Por padrão, o OpenWaka verifica o país do remetente e permite conversas com IA no Brasil, nos países da União Europeia, na Islândia, em Liechtenstein, na Noruega e na Turquia. Para desativar essa verificação, defina `WHATSAPP_AI_REGION_RESTRICTION=false`. O valor aceita letras maiúsculas e minúsculas. Consulte a [lista de mercados e as exceções por número](docs/channels.md#ai-region-allow-list).

<div align="center">
<sub>Feito pela <a href="https://aisa.one">AIsa</a>.</sub>
</div>
