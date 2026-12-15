<div align="center">

<img src="apps/web/app/icon.svg" width="88" alt="OpenWaka" />

# OpenWaka

**开源的 AI 同事，整个团队共用一个。**

每个团队一个 agent，技能、Docs 和已接入的应用全队共享。每个人都能和它单独聊，在浏览器里，或在 WhatsApp、Telegram、Slack 上。一键部署到你自己的 Vercel 账号。

[![Deploy with Vercel](https://vercel.com/button)](https://openwaka.com/deploy?utm_source=github&utm_medium=readme&utm_campaign=launch&utm_content=zh-CN)

[官网](https://openwaka.com) · [架构](docs/architecture.md) · [在 Vercel 上自部署](docs/deploy/self-host-on-vercel.md) · [English](README.md)

![Next.js 16](https://img.shields.io/badge/Next.js-16-000?logo=nextdotjs)
![Node 26](https://img.shields.io/badge/Node-26-339933?logo=nodedotjs&logoColor=white)
![pnpm 12](https://img.shields.io/badge/pnpm-12-F69220?logo=pnpm&logoColor=white)
![Postgres 16+](https://img.shields.io/badge/Postgres-16%2B-4169E1?logo=postgresql&logoColor=white)

</div>

**WhatsApp AI 政策。** 自托管者在启用 WhatsApp 前，须自行确认 Meta 的 [WhatsApp 商业解决方案条款](https://www.whatsapp.com/legal/business-solution-terms)允许在每个服务市场运营自己的 AI 助手。OpenWaka 默认按发送者所属国家判断，允许欧盟各国、冰岛、列支敦士登、挪威、巴西和土耳其的用户使用 AI 聊天。设置 `WHATSAPP_AI_REGION_RESTRICTION=false`（不区分大小写）可关闭地区检查。[市场名单及单个号码的例外设置](docs/channels.md#ai-region-allow-list)

---

## 为什么选 OpenWaka

- **一个团队一个同事，而不是每人一个机器人。** 技能、Docs、文件和集成配置一次，所有成员的对话都能用上。
- **对话各归各人。** 每个成员在网页聊天或绑定的聊天应用里单独和它对话。聊天记录不会跨成员、跨团队，同一个 Slack 话题里也一样。
- **在大家常用的聊天工具里。** 每个部署共用一个 WhatsApp 号码和一个 Telegram 机器人，每个团队接入自己的 Slack 应用。成员各自绑定 WhatsApp 或 Telegram 账号，Slack 按已验证的邮箱识别团队成员。
- **你不在时也在干活。** 定时任务到点运行 agent，把结果发回对话。
- **自己掌控。** 一个开源的 Next.js 应用，跑在你自己的 Vercel、Neon Postgres 和 Amazon S3 账号上。

<p align="center">
  <img src="docs/images/web-chat.png" width="860" alt="网页聊天：Waka 回答订单问题，下方是定时任务发来的结果" />
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/images/scheduled-tasks.png" alt="定时任务页面上的三个任务" /></td>
    <td width="50%"><img src="docs/images/integrations.png" alt="集成页面上的连接器目录" /></td>
  </tr>
  <tr>
    <td align="center"><sub>定时任务</sub></td>
    <td align="center"><sub>集成：连接器和自定义 MCP 服务</sub></td>
  </tr>
</table>

## 功能

| | |
| --- | --- |
| 💬 **聊天** | 控制台网页聊天、WhatsApp（Business Platform Cloud API）、Telegram 和 Slack。成员在 **Chat apps** 页面绑定自己的 WhatsApp 或 Telegram 账号，团队管理员为团队接入 Slack。[渠道](docs/channels.md) |
| 📁 **文件与沙盒** | 团队和个人文件空间存放在对象存储里。agent 读写、发送文件，并在看得到同一批文件的沙盒里执行命令。[Agent](docs/agent.md) |
| 🧩 **技能** | 全队共享的 [Agent Skills](https://agentskills.io) 文件夹。管理员可以上传、从公开仓库安装，或者让 Waka 根据一段对话写出来。[技能](docs/skills.md) |
| 📄 **Docs** | Waka 把整理好的内容发布成带版本的团队 Doc，可以只给团队看，也可以公开，支持导出 PDF。[已发布的 Docs](docs/architecture.md#published-docs) |
| 🔌 **集成** | 接入 SaaS 应用的 OOMOL 连接器，每个账号可以授权给全队，也可以只给自己用；还有管理员为团队添加的自定义远程 MCP 服务。[集成](docs/integrations.md) |
| ⏰ **定时任务** | 在聊天或控制台里创建单次或周期任务，结果发到任务所在的对话：网页聊天的结果出现在成员自己的对话里，配置了邮件时还会发一封提醒。WhatsApp 结果错过 Meta 的 24 小时窗口时会先暂存，等通知模板把成员叫回来后再发（可选，需要审核通过的模板）。[定时任务](docs/scheduled-tasks.md) |
| 👥 **团队** | Better Auth：密码或邮箱验证码登录，可选 Google 和 AIsa 登录，角色与邀请。[登录与团队](docs/auth-and-teams.md) |
| 💳 **额度** | 团队预付额度支付模型用量，可选接入 Stripe 计费。[计费](docs/billing.md) |
| 🌐 **多语言控制台** | 英文、简体中文和巴西葡萄牙语。 |

## 部署

页首的 **Deploy with Vercel** 按钮会创建项目，并配好 Neon Postgres 和 Amazon S3。构建完成后打开网址，创建第一个账号，再接入聊天应用。[在 Vercel 上自部署](docs/deploy/self-host-on-vercel.md) · [环境变量](docs/deploy/env.md)

> **Vercel 一键部署提示**：Neon 现会自动注入 `AWS_REGION`，而 Vercel 一键克隆当前未带 `WAKA` 前缀去关联 Amazon S3，首次构建可能报缺少 `WAKA_S3_*`。遇到时打开 **Vercel 控制台 → Storage → `aws-s3-*` → Connect Project**，将 Connection Name 填为 **`WAKA`** 后点击 **Redeploy** 即可完成（[说明](docs/deploy/self-host-on-vercel.md#recover-an-existing-s3-connection)）。

## 要求与限制

OpenWaka 为 Vercel 构建，也只在 Vercel 上测试过。部署会用到以下 Vercel 服务：

| 服务 | 用途 | 离开 Vercel 时 |
| --- | --- | --- |
| Vercel Sandbox | agent 的 `bash` 和文件工具，团队和成员文件从 S3 挂载进来 | 改由 Docker 运行沙盒，只有它自己的 `/workspace`，不挂载团队和成员文件。 |
| AI Gateway | 所有模型调用；`WAKA_MODEL` 是 AI Gateway 的模型 ID | 需要 `AI_GATEWAY_API_KEY`，没有直连模型厂商的选项。 |
| OIDC | AI Gateway 访问、S3 使用的 AWS 角色、决定定时任务频率的套餐信息 | 不可用。 |
| AWS 集成（S3） | 团队和成员文件、技能、发布的 Docs | 任意 S3 桶加标准 AWS 凭证，或本地目录。 |
| Vercel Schedules | 运行定时任务 | 开发服务器运行期间由它执行。 |
| BotID 和 WAF | 登录接口的机器人检查和按 IP 限流（[详情](docs/auth-and-teams.md#rate-limiting-and-bot-protection)） | 不可用。 |

不支持把生产构建跑在其他主机上（容器、VPS 或其他云）。本地开发用 Docker 代替 Vercel Sandbox、用本地目录代替 S3，模型回复仍需要 AI Gateway 密钥。

## 本地运行

需要：

- Node.js 26 和 pnpm 12.25.1。
- Docker，用来跑 Postgres 和 agent 的沙盒。
- `localhost:5432` 上的 PostgreSQL 16 或更新版本。用 Docker 启动：

  ```bash
  docker run -d --name waka-postgres -p 5432:5432 \
    -e POSTGRES_USER=waka -e POSTGRES_PASSWORD=waka -e POSTGRES_DB=waka postgres:16
  ```

- 一个 [AI Gateway API 密钥](https://vercel.com/docs/ai-gateway)，用于模型回复。没有它控制台照常可用，但 agent 无法回答。

```bash
pnpm install --frozen-lockfile
pnpm dev:all                  # http://localhost:3000
```

`pnpm dev:all` 会用 `.env.example` 生成根目录 `.env`（附随机的 `BETTER_AUTH_SECRET`），创建数据库，执行迁移，未配置 S3 时把工作区文件存到 `.data/blobs`，然后启动应用。之后每次启动也用它。接着：

1. 在根目录 `.env` 里加上 `AI_GATEWAY_API_KEY=...`，重启 `pnpm dev:all`。
2. 打开 <http://localhost:3000/login> 创建账号。没配邮件时可以用密码登录。

根目录脚本读取仓库根目录的 `.env`，请放在根目录，不要放在 `apps/web`。[本地运行](docs/deploy/self-host-on-vercel.md#run-locally)

## 开发

```bash
pnpm lint        # web 跑 ESLint，其余包跑类型检查
pnpm typecheck   # TypeScript
pnpm test        # 在一次性数据库上跑单元和集成测试
pnpm e2e         # 在带假服务的本地栈上跑端到端流程
pnpm build       # 生产构建
```

见[测试](docs/testing.md)。

## 项目结构

```
apps/web/                   Next.js 控制台和 API
apps/web/agent/             Eve agent：渠道、工具、技能、定时任务、沙盒
packages/db/                Drizzle schema、迁移、存储和数据访问
packages/connector-client/  OOMOL 连接器客户端
docs/                       文档
scripts/                    开发、测试、e2e 和构建脚本
```

## 文档

| 主题 | 页面 |
| --- | --- |
| 组件、请求流程、数据模型 | [架构](docs/architecture.md) |
| agent：提示词、工具、文件、沙盒 | [Agent](docs/agent.md) |
| 网页聊天、WhatsApp、Telegram、Slack | [渠道](docs/channels.md) |
| 技能 | [技能](docs/skills.md) |
| 连接器和自定义 MCP 服务 | [集成](docs/integrations.md) |
| 定时任务 | [定时任务](docs/scheduled-tasks.md) |
| 登录、团队、角色、邀请 | [登录与团队](docs/auth-and-teams.md) |
| 额度和 Stripe | [计费](docs/billing.md) |
| 哪些数据会离开你的部署，以及默认关闭的遥测开关 | [隐私与遥测](docs/privacy.md) |
| 遥测和产品分析 | [可观测性](docs/observability.md) |
| 部署和配置 | [在 Vercel 上自部署](docs/deploy/self-host-on-vercel.md) · [环境变量](docs/deploy/env.md) |
| 测试和检查 | [测试](docs/testing.md) |
| 写给编码 agent 的说明 | [AGENTS.md](AGENTS.md) |

文档为英文。

## 参与贡献

欢迎提 Issue 和 PR，见 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 许可证

[OpenWaka 许可证](LICENSE)：Apache License 2.0，加两条附加条件。在一个部署里运营多个团队，要先取得 AIsa 的书面授权。使用网页前端时，要保留 Waka 的 logo 和版权信息。第三方代码和素材保留各自的许可证，见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

<div align="center">
<sub>由 <a href="https://aisa.one">AIsa</a> 打造。</sub>
</div>
