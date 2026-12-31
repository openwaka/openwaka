# Self-host on Vercel

Setall runs in production on Vercel only. [Why Vercel only?](../../README.md#why-vercel-only-can-i-run-it-with-docker-or-on-a-vps) To try it on one machine without a Vercel account, [run it with Docker Compose](../../docker/README.md).

Enable Fluid Compute on the Vercel project. Eve's Workflow function requests the plan's maximum duration. Pro supports up to 800 seconds per step, about 13 minutes. [Vercel function duration limits](https://vercel.com/docs/functions/configuring-functions/duration)

## Deploy

1. Click **Deploy with Vercel** in the README. Choose your Vercel team and Git namespace. Provision Neon Postgres and Amazon S3 when prompted. Keep the Root Directory at `apps/web` and **Include files outside the root directory in the Build Step** enabled.
2. Wait for the build and open the project's production URL. Leave OIDC and system environment variables enabled. The integrations supply the database and storage environment variables. The build applies Drizzle migrations over Neon's direct URL and the app uses its pooled URL at runtime. Start with an empty database for a new installation.
3. Open **Sign in** and create your account. Password sign-up is available until you configure a Resend key. With a key, complete [email setup](#set-up-email) to receive codes. The first account becomes admin of the deployment's one team; people who sign up later without an invitation are asked for one ([one team per deployment](../auth-and-teams.md#one-team-per-deployment)). To bring someone into your team, use **Members → Invite people** or share the team join link. While email is unavailable, copy the invitation link and share it privately with the invitee. Team admins can upload a skill under **Skills**.
4. Give the Vercel team AI Gateway credits before you message the agent. Every model call goes through [Vercel AI Gateway](https://vercel.com/docs/ai-gateway); on Vercel the app authenticates with the project's OIDC token, so there is no API key to set. The model is `WAKA_MODEL`, an AI Gateway model ID (default `anthropic/claude-sonnet-5.6`). On a new Vercel account, open **AI Gateway** in the Vercel dashboard and add a payment card first: in our test on a new Hobby account, the agent could not reply until a card was added. Until then each chat reply is "Setall’s AI needs a payment method before it can reply. Ask your deployment admin to add one in Vercel AI Gateway." If the configured model is unavailable on your plan, the reply says so instead. In both cases **Chat apps** shows the same notice until a later turn succeeds ([turn-failure.ts](../../apps/web/agent/lib/turn-failure.ts), [ai-readiness.ts](../../apps/web/lib/ai-readiness.ts)).
5. Web chat at `/chat` works now. Follow [Connect WhatsApp](#connect-whatsapp), [Telegram](#telegram), [iMessage](#imessage) or [Slack](#slack) when you are ready.

On the Hobby plan, scheduled automations are checked every 15 minutes instead of every minute (see [Environment variables](#environment-variables)).

### Recover an existing S3 connection

If Vercel created the bucket but reports “This project already has an existing environment variable with name AWS_REGION”, Neon has already supplied that name. Neon can also set `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_ENDPOINT_URL_S3`.

In Vercel Storage, open the existing S3 bucket, connect it to the affected project and enter `WAKA` as the connection name. Confirm that the target environment has `WAKA_S3_BUCKET_NAME`, `WAKA_AWS_REGION` and `WAKA_AWS_ROLE_ARN`, then redeploy with the version that supports the prefix.

For a project running an older version, remove the Neon-supplied AWS variables listed above if nothing else uses them, reconnect the same S3 bucket without a prefix and redeploy. Keep Neon's database URLs in both cases.

## Set up email

Email is optional and needs a domain you own. Without it, people sign up and sign in with email and password, and admins share invite links themselves. To turn email on later, add **Resend** to your project from the [Vercel Marketplace](https://vercel.com/marketplace/resend) (it sets `RESEND_API_KEY`), then open Resend and verify a sending domain. For domains bought through Vercel, **Auto configure** adds the required DNS records. Configuring the key immediately enables email-code sign-in. Delivery starts once a verified domain is available. Setall retries pending domain lookups after one minute. Existing password users can then sign in with a code sent to the same email address.

Setall selects the first verified sending domain alphabetically. Set `RESEND_EMAIL_DOMAIN` to choose a specific verified domain or to use a sending-only key that cannot list domains. [Resend Marketplace setup](https://resend.com/docs/guides/vercel-marketplace-integration) · [API key permissions](https://resend.com/docs/api-reference/api-keys/create-api-key)

## Connect WhatsApp

1. Prepare a Meta app with WhatsApp Business Cloud API and a business phone number.
2. In the Vercel project's **Settings → Environment Variables**, add all five variables to the environment you are deploying.

   | Variable | Value |
   | --- | --- |
   | `WHATSAPP_PHONE_NUMBER_ID` | The Meta Cloud API phone number ID. |
   | `WHATSAPP_DISPLAY_NUMBER` | The business phone number with its country code. |
   | `WHATSAPP_ACCESS_TOKEN` | A Meta access token with `whatsapp_business_messaging` permission. |
   | `WHATSAPP_APP_SECRET` | The secret from Meta's **App settings → Basic**. |
   | `WHATSAPP_VERIFY_TOKEN` | A verification token you choose for the webhook. |

3. Redeploy. In Meta's **WhatsApp → Configuration**, append `/eve/v1/whatsapp` to your public app origin and enter the resulting URL. Use the value you chose for `WHATSAPP_VERIFY_TOKEN` and subscribe to the `messages` webhook field.
4. Each member can now open **Chat apps**, select **Connect** in the WhatsApp row and send the provided code to the business number. The number serves all teams in the deployment.

### Automation notices

In Meta's WhatsApp Manager, submit `scheduled_task_ready` under **Utility**. Use a body with one positional text variable and no header, footer, or buttons.

| Language code | Body |
| --- | --- |
| `en` | Your automation "{{1}}" has a new result. Reply to this message to see it. |
| `zh_CN` | 您的自动任务「{{1}}」有新结果。请回复此消息查看。 |
| `pt_BR` | Há um novo resultado para sua automação "{{1}}". Responda a esta mensagem para vê-lo. |

Use `Daily inventory report` as the sample value for `{{1}}`. After Meta approves the template, set `WHATSAPP_SCHEDULED_TEMPLATE=scheduled_task_ready` and redeploy. Setall picks the member's account language and uses English when the language is unsupported or Meta reports that the localized template is missing. See [scheduled task delivery](../scheduled-tasks.md#delivery) for when Setall sends this notice.

### Where WhatsApp AI chat is available

By default, Setall answers only senders in the markets of Meta's WhatsApp AI provider terms: Brazil, Türkiye, and the EU and EEA countries (Austria, Belgium, Bulgaria, Croatia, Cyprus, Czechia, Denmark, Estonia, Finland, France, Germany, Greece, Hungary, Iceland, Ireland, Italy, Latvia, Liechtenstein, Lithuania, Luxembourg, Malta, the Netherlands, Norway, Poland, Portugal, Romania, Slovakia, Slovenia, Spain and Sweden). The country comes from the sender's phone number in Meta's signed webhook. A sender anywhere else gets a short notice that AI chat isn't available for their number, and no model turn runs. Any number can still be linked. The list is `AI_MARKETS` in [`packages/db/src/whatsapp.ts`](../../packages/db/src/whatsapp.ts).

| Variable | Effect |
| --- | --- |
| `WHATSAPP_AI_REGION_RESTRICTION` | Optional. `false` (any case) turns the restriction off: every linked number gets AI chat, and **Chat apps** stops showing the region note. Any other value, or leaving it unset, keeps the restriction on. |
| `WHATSAPP_AI_EXEMPT_ORGS` | Optional. Enter the organization IDs of teams whose linked members can use AI chat in any region, separated by commas. IDs must match exactly after trimming. Both phone numbers and Meta business-scoped usernames qualify. |

Check Meta's current terms before you widen access.

## Telegram

1. Open [BotFather](https://t.me/BotFather) in Telegram and send `/newbot`. Copy the bot token. Then send `/setjoingroups`, choose the bot and select **Disable**: Setall works in private chats only, so nobody should be able to add it to a group.
2. Set `TELEGRAM_BOT_TOKEN` for your deployment and redeploy. Use a separate bot for each environment because Telegram keeps one webhook per bot (see [development and production instances](env.md#development-and-production-instances)). The public deployment URL must be HTTPS and reachable by Telegram.
3. Open **Chat apps** as an admin. Setall gets the bot name with `getMe` and registers `/eve/v1/telegram` for messages and button presses. The first link a member requests with **Connect** also completes registration if needed. Setall caches successful registration and repeats the check on a new server instance. The webhook secret is derived from the bot token and the existing server secret. After rotating either, open **Chat apps** again.
4. In the Telegram row, select **Connect → Open Telegram**, then tap **Start** in the private chat before sending your first message.

Telegram supports private chats, inline approvals, and replies to automations created in Telegram. Replies post after generation. `send_file` is available in WhatsApp.

## iMessage

Setall reaches iMessage through one hosted provider: [Linq](https://linqapp.com), an API for iMessage, RCS and SMS, or [Photon](https://photon.codes). Choose one; a deployment that has variables of both turns iMessage off. A deployment has one line or Photon project, and every team and member in the deployment texts Setall through it. Both providers deliver to the same webhook, `https://<your origin>/eve/v1/imessage`, which must be HTTPS.

### Linq

1. In Linq ([docs](https://docs.linqapp.com/channel/imessage)), get a line (a phone number) and an API token for your account.
2. Create a webhook subscription in Linq that sends `message.received` and `message.failed` to your public app origin followed by `/eve/v1/imessage`. With the [Linq CLI](https://www.npmjs.com/package/@linqapp/cli): `linq webhooks create --url https://<your origin>/eve/v1/imessage --events message.received,message.failed`. Keep the subscription's signing secret (`whsec_…`).
3. In the Vercel project's **Settings → Environment Variables**, add all three variables to the environment you are deploying, remove any `PHOTON_*` variables, then redeploy.

   | Variable | Value |
   | --- | --- |
   | `LINQ_PHONE_NUMBER` | The Linq line with its country code, such as `+14155550100`. |
   | `LINQ_API_KEY` | The Linq API token. |
   | `LINQ_WEBHOOK_SECRET` | The webhook subscription's signing secret. |

4. Open **Chat apps**. iMessage is listed under **Personal chat apps**. Select **Connect**, text the code to the line, and reply YES when Setall asks which team to link. Then send a message.

### Photon

Setall works with Photon 2.0 projects (IDs start with `pho_prj_`), not with 1.0 (Spectrum) projects. Photon calls 2.0 a beta and recommends 1.0 for production, but has retired its Chat SDK adapter for 1.0.

On the Business plan the project has a dedicated line: set `PHOTON_PHONE_NUMBER`, and members text that number, as with Linq. On the Free and Pro plans it uses shared lines: leave `PHOTON_PHONE_NUMBER` unset. Photon then gives each person you add a number from its pool.

1. In the [Photon dashboard](https://app.beta.photon.codes), create a project and copy its ID. Under **API keys**, create a key with `project:read` and `project:write`.
2. Under **Webhooks**, add a destination for `https://<your origin>/eve/v1/imessage` with API version `2026-07-01` and the events `message.received` and `message.failed`. Copy its signing secret right away; Photon shows it once.
3. In the Vercel project's **Settings → Environment Variables**, add the variables to the environment you are deploying, remove any `LINQ_*` variables, then redeploy.

   | Variable | Value |
   | --- | --- |
   | `PHOTON_PROJECT_ID` | The project ID. |
   | `PHOTON_API_KEY` | The API key. |
   | `PHOTON_WEBHOOK_SECRET` | The webhook's signing secret. |
   | `PHOTON_PHONE_NUMBER` | Dedicated line only: the number with its country code, such as `+14155550100`. Leave it unset on shared lines. |

4. Shared lines only: add each member who will use Setall, with the phone number or Apple ID email their iMessage sends from, on the **iMessage** page. Give them the number Photon assigns them. Setall does not add anyone to Photon. Photon refuses to send to anyone else, so a sender you have not added gets no reply at all, not even the sign-in hint. If someone you added gets no reply, [debug.photon.codes](https://debug.photon.codes) shows which address their iMessage really sends from.
5. Open **Chat apps** and select **Connect** in the iMessage row. On a dedicated line the dialog works as with Linq. On shared lines it shows only the code: the member texts it from iMessage to the number Photon assigned them (step 4), then replies YES when Setall names the team.

### Check the setup

- `/eve/v1/imessage` answers 503 until one provider's variables are complete, and while variables of both Linq and Photon are set.
- A webhook that is not signed with the provider's secret gets 401. Linq and Photon both use [Standard Webhooks](https://www.standardwebhooks.com) headers.
- The [channel health](../observability.md#channel-health) check logs `channel.health` with `platform: imessage`: `token_invalid` when the provider rejects the credentials, `line_missing` when the Linq line is not one of the account's (Photon's number is not checked), `unexpected_response` when Photon answers in another shape, and `provider_conflict` when the variables contradict each other.
- A message that Linq or Photon could not deliver is logged as `channel.send_failed` with a `linq_<code>` or `photon_<code>` reason.

### What to know before you offer it

- **SMS senders can be forged.** Setall knows a member by the number a message comes from. iMessage authenticates that number and SMS does not. On Linq, Setall accepts SMS, so someone who knows a linked member's number can text Setall as that member, approve a pending action, or move the number to their own account. Replies still go to the real number. Offer a Linq line only where that risk is acceptable. On Photon, Setall ignores anything that did not come over iMessage.
- **One-to-one chats only.** Group chats are ignored.
- **Android phones** reach a Linq number over RCS or SMS. SMS loses formatting and is not end-to-end encrypted. On Photon, members need iMessage: a text that goes out as a green bubble gets no answer, and Setall logs that it ignored it.
- **Strangers.** A number that is not linked gets one short reply a day with a sign-in link, and no turn runs. On Photon shared lines, a number you have not added gets no reply.
- **Approvals are typed.** Members can type the number or label, or reply in their own words to a single action. See [typed approvals](../channels.md).
- **Let members text first.** Providers can flag a line that mostly sends messages nobody answers ([Photon's guidance](https://photon.codes/docs/best-practices/imessage-deliverability)). Linq's free shared line allows only a few contacts, so give a team a dedicated line.
- **Photon's Free and Pro plans** cap the number of users at 25 and 100 as of December 2026 ([pricing](https://photon.codes/pricing)).
- **Changing the line or the provider** shows members as not connected until they text Setall through the new setup, which reconnects them without a new code. Tasks scheduled in the old chat stop and record `imessage_not_linked`; members ask for them again in the new chat.
- **iPhone photos.** A photo from the iPhone camera usually arrives as HEIC, which Setall cannot open yet. Screenshots, and photos sent as JPEG, work.
- **Checked live: Photon on shared lines.** A dedicated Photon line has run only against local stand-ins.

[iMessage](../channels.md#imessage) covers the identity checks, the limits and how the providers differ.

## Email

Members can email Setall from their login address and get the answer in the same thread. This needs [Resend](#set-up-email) with a verified sending domain. One address serves every team in the deployment.

1. Choose the address, for example `waka@example.com`. In Resend, [turn on receiving](https://resend.com/docs/dashboard/receiving/introduction) for its domain, or use a subdomain if the domain already receives mail elsewhere.
2. In Resend, add a webhook for `https://<your origin>/eve/v1/email` with the event `email.received`. Copy its signing secret.
3. In the Vercel project's **Settings → Environment Variables**, set `RESEND_API_KEY` to a full-access key, because a sending-only key cannot read received emails. Add the variables below and redeploy.

   | Variable | Value |
   | --- | --- |
   | `WAKA_EMAIL_ADDRESS` | The address from step 1. |
   | `WAKA_EMAIL_WEBHOOK_SECRET` | The webhook's signing secret (`whsec_…`). |
   | `WAKA_EMAIL_ORGS` | `*` for every team, or [selected teams](env.md#email). |

4. Open **Chat apps**. Email is listed under **Personal chat apps**. Select **Manage**, copy the address and write to it from your login email.

**An address on Google Workspace.** Keep the domain's MX records. Create a regular mailbox (not a Google Group, which adds `List-ID` and `Precedence: list` headers that Setall ignores as mailing-list mail), forward it to a Resend receiving address and set that one as `WAKA_EMAIL_INBOUND_ADDRESS`. Verify the domain in Resend for sending, so replies still come from `WAKA_EMAIL_ADDRESS`. Send a test email after setup: forwarding breaks SPF, so the original DKIM signature has to survive for DMARC to pass.

**When authentication fails.** Members can [confirm a message](../channels.md#confirming-a-sender) in Chat apps within 24 hours. For automatic handling without a DMARC pass, allow outbound HTTPS to Resend's raw mail downloads and DNS TXT lookups for DKIM verification.

## Microsoft Teams

On self-hosted deployments, Teams is off by default. It supports private messages with [files](../channels.md#files-in-private-teams-chats), internal mentions and [follow-ups in verified internal conversations](../channels.md#channel-context-and-follow-ups). To try [reviewed text replies in external rooms](../channels.md#external-teams-text-preview), enable the external permissions flag separately for the same team. Real tenant installation and client behavior still require verification before rollout.

1. For a new Azure Bot, select **Single Tenant** and use an Entra application for accounts in this organizational directory only, unless you will [serve several organizations](#serve-several-microsoft-organizations). Set `TEAMS_TENANT_ID` to the application’s **Directory (tenant) ID** on the web and Eve deployments. Existing multitenant bots can keep their configuration with this variable unset. Register the web redirect URI `/api/teams/oauth/callback` on your configured HTTPS origin. Use the same application ID for the Teams bot.
2. Set `groupMembershipClaims` to `DirectoryRole` in the Entra application manifest. The [sign-in checks](../channels.md#microsoft-teams-installation) require the Teams Administrator or Global Administrator role in the ID token. Connecting the Teams bot requires no Microsoft Graph file permissions.
3. To read private SharePoint files and send files to OneDrive after [personal consent](../channels.md#sending-files-in-teams), register the public certificate on the bot application and provide its PEM certificate and matching private key in the [Teams variables](env.md#microsoft-teams). Keep the bot password for sign-in and messaging. From March 1, 2027 UTC, temporary links alone cannot authorize file downloads. Redeploy after configuration. On the setup page or in **Chat apps**, a team admin chooses **Connect Microsoft Teams**, signs in as a Microsoft Teams Administrator or Global Administrator and downloads the ZIP for the Teams administrator.
4. Configure a Microsoft Teams bot using the same application ID and the HTTPS messaging endpoint `/eve/v1/teams` on the app origin. Allow the package in your organization. Install it or upgrade the existing app in each intended team or group chat. Whoever installs it, a team owner for a team or any member for a group chat, must consent to message access so Teams delivers new messages even without a mention. For files sent directly in personal chats, install or upgrade the personal app as well. Starting January 15, 2027 UTC, download a freshly built package and reinstall or upgrade it so the personal file permission takes effect. To limit access, enable Teams only for selected Setall teams.
5. Check that adding the personal app sends one welcome. Send `help` privately, then test a mention in an internal room. Check that the answer and an approval card stay in the original thread, that only the requester can answer the card, and that a room with a guest gets no approval card. Turn the flag off to stop new admissions and delivery. Disconnecting the Setall team and uninstalling in Teams are separate operations.

### Serve several Microsoft organizations

One bot can serve several organizations, each linked to its own Setall team. The Azure Bot stays **Single Tenant**: [the Entra application decides](https://learn.microsoft.com/en-us/microsoftteams/platform/agents-in-teams/agent-tenancy) which organizations can use it.

1. In the bot's Entra application, open **Authentication** and set the supported account types to several organizations (`signInAudience` is `AzureADMultipleOrgs`). Do not include personal accounts.
2. Keep `TEAMS_TENANT_ID` on the directory where the bot is registered. List every organization that may connect in [`TEAMS_ALLOWED_TENANTS`](env.md#microsoft-teams), and enable Teams for the intended Setall teams. Redeploy.
3. In each organization, a Teams Administrator or Global Administrator connects the Setall team, then a Teams admin [installs the package](teams-distribution.md#install-in-an-organization).

To move a Setall team to another organization, disconnect it in **Chat apps**, then connect the new one. Disconnecting clears the team's stored Teams excerpts, pending drafts and unfinished uploads. Taking an organization off the list stops new connections and sign-ins from it, but does not disconnect a team that is already linked.

### Sign in with Microsoft Teams

Optional. It lets people who use Setall in Teams open the web console and download files from Teams rooms without an invitation. In the Entra application of the bot:

1. Under **Authentication**, add the **Web** redirect URI `https://<your-deployment>/api/auth/callback/microsoft`. Keep `/api/teams/oauth/callback`.
2. Under **Token configuration**, add the optional ID token claims `acct`, `email` and `xms_edov`. If the portal does not list one, add it under `optionalClaims.idToken` in the manifest. Without `acct` nobody joins the team automatically. Without `email` and `xms_edov` people get a Teams-only account, and their email does not match an existing Setall account.
3. If your organization blocks user consent, grant admin consent for the delegated permissions `openid`, `profile` and `email`.
4. Set `TEAMS_SIGN_IN=1` on the web deployment and redeploy.

Then sign in with an employee and with a guest account: the employee opens the linked team, the guest does not. The switch also shows **Microsoft account** on the profile page, where people whose emails differ connect the account they use in Teams. [What each sign-in does](../auth-and-teams.md#joining-a-team-by-signing-in-with-microsoft-teams).

### Optional direct reads of shared Teams files

1. Register a separate multitenant Microsoft Entra application. Register the HTTPS Web redirect URI `/api/teams/files/consent/callback` on the Setall app origin. Configure only the Microsoft Graph **application** permission `Files.Read.All`. The consent and token requests use `https://graph.microsoft.com/.default`, which covers the app's configured permissions.
2. Register a certificate on this app and set the [three Graph variables](env.md#microsoft-teams) on the deployment. Keep the private key server-side.
3. In **Chat apps**, a Setall team admin opens the linked Teams installation and starts shared file access setup. A Microsoft administrator authorized to grant tenant-wide application permissions approves the request in the linked tenant. Setall checks that the app can read the tenant root site's drive before enabling direct reads.
4. To stop direct reads for this installation, disable the feature in Setall. To revoke the application's tenant-wide permission, a Microsoft administrator must also revoke the grant in Microsoft Entra **Enterprise applications**.

## Slack

1. In [Slack app settings](https://api.slack.com/apps), create one app for this deployment from the [Setall manifest](slack-app-manifest.yaml). Replace both OAuth redirect URLs (Add to Slack and Sign in with Slack) and both webhook URLs with your public HTTPS addresses.
2. Copy the **Client ID**, **Client Secret** and **Signing Secret** from **Basic Information** into the [Slack environment variables](env.md#slack) and redeploy. In Slack, verify the Events API request URL after the deployment has the signing secret.
3. In **Manage Distribution**, activate **Public Distribution** to let other workspaces install the app.
4. Team admins open **Chat apps**, choose **Add to Slack**, and approve the install for their workspace. People without an account can start at `{BETTER_AUTH_URL}/api/slack/install`, which the public `/slack` page links to: approving the install [signs them in and sets up their team](../auth-and-teams.md#installing-from-slack-without-an-account). Use this address wherever Slack asks for a direct install URL.

To let admins choose public channels during setup or later in Chat apps → Slack → Manage, include the `channels:join` bot scope. For existing installations, apply the updated manifest and reconnect once. Private channels still use `/invite @Setall`. Welcome DMs use `chat:write` and the existing DM subscription.

An app created from an older manifest needs `https://<your-deployment>/api/auth/callback/slack` added under **OAuth & Permissions > Redirect URLs** before anyone can sign in with Slack. **Continue with Slack** appears as soon as the client ID and secret are set, so add the URL before you upgrade. No workspace has to reinstall for it.

Such an app also needs two bot events under **Event Subscriptions**: `member_joined_channel` for the channel greeting and `app_home_opened` for the [Messages tab welcome](../channels.md#thread-behavior). It needs the `reactions:write` bot scope under **OAuth & Permissions** so Setall can add a `:wave:` reaction when another member joins a channel (existing workspaces need an admin to reconnect Slack once to grant the new scope). Creating channels, inviting people and joining public channels need the `channels:manage`, `groups:write` and `channels:join` bot scopes. Slack canvases need `canvases:read` and `canvases:write`. Slack Lists need `lists:read` and `lists:write`. Opening group DMs needs `mpim:write`. Reading reactions needs `reactions:read`. Public search needs `search:read.public`, `search:read.files` and `search:read.users`. Add these scopes to the Slack app before deploying a version that requests them. For an app listed in the Slack Marketplace, Slack must also approve them first, or installation fails with [`unapproved_scope`](https://docs.slack.dev/authentication/installing-with-oauth). Existing workspaces then need one reconnection to use these actions. To enable Slack's Agent messaging experience (`AGENT` badge, starter prompts, and native stop button), add `features.agent_view`, set `features.app_home.agent_tasks_enabled: false`, and subscribe to `agent_session_stopped` from the [Setall manifest](slack-app-manifest.yaml). The greeting, welcome and Agent features use the existing scopes (`channels:read`, `groups:read`, `im:history`, `users:read`, `assistant:write`, and `chat:write`).

See [Slack](../channels.md#slack) for identity and delivery behavior.

## Environment variables

[Environment variables](env.md) lists every variable the code reads, with what it does and whether Vercel or local development needs it. The Neon and AWS integrations supply the database and storage variables; the channel sections above name the variables each one needs.

For additional Preview deployments, use a separate Neon branch and set `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, and `WAKA_PRODUCTION_DB_ENDPOINT` (the production endpoint ID) in the Preview environment. The build refuses to migrate a Preview database if the guard is missing or either connection points to the production endpoint. Use Preview-specific provider credentials.

Eve deploys a private Vercel Schedule that checks for due automations every minute on Pro and Enterprise and every 15 minutes on Hobby (the plan is read from the Vercel OIDC token). It runs whether or not a chat app is configured, since web chat needs none. WhatsApp results outside Meta's 24-hour conversation window need the [notice template](#automation-notices). See [Integrations](../integrations.md) for the optional OOMOL and AIsa keys. For connected app events, also [configure the project webhook](env.md#app-events).

## Run locally

Follow [Set up](../../CONTRIBUTING.md#set-up) in the contributing guide for prerequisites and `pnpm dev:all`. To run the steps by hand instead:

```bash
cp .env.example .env
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm dev
```

In `.env`, set `BETTER_AUTH_SECRET` (the example `waka:waka` password is too short to derive one) and `WAKA_LOCAL_BLOB_DIR` to an absolute directory. To use a separate development bucket instead, set `S3_BUCKET_NAME`, `AWS_REGION` and AWS credentials.

Open <http://localhost:3000/login>. For testing with a development Meta app, set `BETTER_AUTH_URL` to a public HTTPS origin that forwards to the local app. Use development instances of every external service and never copy a production value into `.env` ([details](env.md#development-and-production-instances)). Use local mock services for automated verification.
