---
id: old-chat-connections
title: 移除旧的聊天连接
summary: 在「集成」里断开旧的 Slack、Slack Bot、Teams、Teams Bot、Telegram、WhatsApp 或 iMessage 账号，再到对应平台核对或撤销权限，同时保留团队正在用的 Setall。
---

## 功能说明

以前可以在「集成」里连接 Slack、Teams、Telegram、WhatsApp 和 iMessage 账号。现在这些聊天平台改在「聊天应用」里连接。旧账号仍留在「集成」里，方便你断开，但不能重新登录。

断开后，Setall 不再使用这个账号，保存的登录信息也会移除。对方平台可能仍显示这项授权，密钥也可能还能在别处使用。下面说明去哪里核对和撤销。

## 适用范围和前提条件

- 你可以断开自己的账号。管理员还可以断开团队账号。
- 在对方平台操作，可能需要那边的管理员，或当初创建机器人、密钥的人。
- 开始前，先记下「集成」里的账号名称和添加人，并确认还有谁在用同一个应用、机器人或密钥。

## 使用方法

1. 在「集成」里打开这个账号，进入「设置」，选择「断开」。
2. 在下表找到对应的服务，核对权限是否还在。

在对方平台移除之前：

- **分不清两个应用时，都不要移除，先问管理员**。团队聊天里的 Setall 和旧账号是两个不同的应用。
- **多个工具共用一个机器人、令牌或密钥时，先核对影响**。撤销后它们都会停用，请先在那些工具里换好新的。

| 旧账号 | 授权方式 | 核对和撤销 |
| --- | --- | --- |
| Slack | 你的 Slack 账号 | 打开工作区的应用管理页，依次进入 **Installed Apps**、旧应用和 **Configuration**。在 **Authorizations** 下找到对应的人，选择 **Revoke**。不要点 **Remove App**，那会为所有人移除这个应用。 |
| Slack Bot | 工作区里的机器人应用 | 打开同一页面，撤销与旧账号对应的授权。确认没有其他人在用这个应用后，才由 Slack 管理员选择 **Remove App**。 |
| Microsoft Teams | 你的工作账号 | 打开 myapps.microsoft.com，在应用菜单里选择 **Manage your application**，再选 **Revoke permissions**。如果权限是管理员授予的，请 Microsoft 365 管理员在 Entra 管理中心的 **Enterprise apps** 里核对。 |
| Microsoft Teams Bot | 应用 ID 和客户端密钥 | 在 Entra 管理中心打开 **App registrations**，找到机器人的应用，进入 **Certificates & secrets**，删除当初给 Setall 的密钥。 |
| Telegram | 机器人令牌 | 由机器人的主人在 Telegram 里打开 @BotFather，发送 /mybots，选择机器人，再选 **API Token**，在那里撤销当前令牌。 |
| WhatsApp | Meta 的访问令牌 | 由管理员在 Meta 的商务管理设置里打开 **System users**，找到令牌所属的用户，撤销这个令牌。 |
| Chat API for WhatsApp | 令牌和实例 ID | 在该服务商的账号里更换令牌或关闭实例。再用手机打开 WhatsApp 的「已关联设备」，退出不再需要的会话。 |
| iMessage | 其他服务商的密钥 | 在该服务商的账号里更换或删除密钥。 |

如果看不到这个应用，或没有权限，请把「集成」里显示的账号名称、添加人和日期发给管理员，请对方只移除这一项授权或密钥。

## 限制和边界

- **请保留团队平时聊天用的 Setall 应用**。移除后，它就不会再在 Slack 或 Teams 里回复。如果从 Slack 卸载 Setall 后没有重新连接，Setall 会删除自己保存的 Slack 对话、频道触发器、频道记忆和仅 Slack 成员。Slack 里的原消息不受影响。详见 [Slack](channel-slack.md)。
- Setall 无法替你核对或撤销对方平台里的权限。
- 其他平台的菜单名称可能会变。

## 常见误解

- “在「集成」里断开，会把 Setall 从 Slack 或 Teams 移除。”只会移除旧账号。「聊天应用」里的 Setall 照常使用。
- “以后还能重新添加旧账号。”不能。请改在「聊天应用」里连接这个平台，但旧账号不会恢复。
