# Distribute Waka in Microsoft Teams

The Teams pilot uses a custom app in each participating Microsoft organization's app catalog. Use this procedure to make it available to selected employees. The public Teams Store listing below is a draft for a separate review.

## Install in an organization

1. **Deployment operator.** Enable the Teams pilot for the intended Waka team. Configure the Entra application and the Azure bot with the same application ID, enable the Teams channel and point the messaging endpoint at the deployment's HTTPS origin followed by `/eve/v1/teams`. Register the sign-in callback and configure the bot certificate if offering personal files. [Deployment instructions](self-host-on-vercel.md#microsoft-teams)
2. **Waka team admin.** The public `/teams` page links to the Teams manual and support. Sign in to Waka and select the pilot team. In **Chat apps**, choose **Connect Microsoft Teams** and sign in with a Microsoft Global Administrator account for the intended tenant. Check the linked tenant before selecting **Download Teams app package (.zip)**. One Microsoft tenant links to one Waka team. [Connection requirements](../channels.md#microsoft-teams-installation)
3. **Teams admin.** Check that the ZIP contains `manifest.json`, `color.png` and `outline.png` at its root. Verify the manifest app ID and bot ID against the registration, and review the names, version, domains and permissions. In the Teams admin center, open **Teams apps → Manage apps**, select **Upload new app** (under **Actions** in some tenants) and upload the ZIP. Restrict app availability to the intended pilot users or groups. Catalog changes can take several hours to appear. [Microsoft's custom app administration guide](https://learn.microsoft.com/en-us/microsoftteams/teams-custom-app-policies-and-settings)
4. **Employee or room owner.** In Teams **Apps**, find Waka under the apps built for your organization. Add it to your personal chat or select the internal team or group chat that should have access. For a default team installation, approve read access to channel membership in that team (`ChannelMember.Read.Group`). Existing installations must update and grant the new permission before channel requests work. For a shared installation, review the request to receive all new messages in that team or chat, including messages without a mention. The separate, optional Microsoft Graph file-reading grant is tenant-wide and requires its own setup. [Room permissions and file access](../channels.md#file-requests-in-internal-teams-rooms)
5. **Verify before widening access.** Send `help` in a personal chat. Test standard, private and shared channels separately. In a pilot channel, select Waka from the mention menu and send `@Waka help`. Check that the replies appear privately and in the original thread respectively. If the app is missing, check the catalog and user availability. If it installs but stays silent, check the pilot flag, tenant binding, bot ID and endpoint, member eligibility and room consent. [Message admission](../channels.md#internal-teams-message-adapter)

## When Teams rejects the membership permission

If Teams reports an unrecognized permission, check the installed version and try the default package first. For tenants that reject `ChannelMember.Read.Group`, expand **Teams doesn’t recognize a permission?** in **Chat apps** and download the alternative package. Both ZIPs use the same app and bot IDs. Choose one for the catalog. The alternative omits the team membership request but keeps message consent. Downloading or installing it grants no additional directory access.

For channel use, a Microsoft administrator must separately grant the **bot** application the Microsoft Graph **application** permission [ChannelMember.Read.All](https://learn.microsoft.com/en-us/graph/permissions-reference#channelmemberreadall) in the linked tenant. This permits reading channel membership across the organization, even in teams without Waka. It does not grant message or file access. Review that scope before granting admin consent. If that access is unacceptable, keep it off. Without a verified roster, Waka withholds channel results. Personal and group chats do not need this grant.

The alternative has a higher patch version than the matching default. To switch back, use a newer default release and confirm team consent. Changing packages or disconnecting Waka leaves the tenant grant in place. Revoke it separately in Microsoft Entra under the bot’s enterprise application permissions, allow existing access tokens to expire and retest channel replies.

## Update an installation

Download the package for the new release. Compare the old and new manifest files: the app ID should match, the package `version` should increase and each new permission should have an explanation. The personal file permission changes for packages built from January 15, 2027 UTC. Download a fresh package then. [Package builder](../../apps/web/lib/teams-manifest.ts)

Open the existing catalog app's details in **Manage apps**, select **Upload file** and choose the new ZIP. Existing app availability policies carry forward. Have users or room owners complete any update or consent prompt in Teams, including for the personal installation when updating personal file access. Verify the installed version, run both help checks and test the feature that required the update. [Microsoft's update and consent guide](https://learn.microsoft.com/en-us/microsoftteams/apps-update-experience)

## Remove or retire the app

- **Remove one installation.** In Teams **Apps → Manage your apps**, expand Waka and remove the personal or team installation at the intended scope. For a group chat, use the chat's app management controls. Other installations can still use the tenant link. [Microsoft's client app management guide](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/apps/apps-upload)
- **Retire the tenant pilot.** A Waka admin disconnects Microsoft Teams in **Chat apps** to stop Waka delivery for the linked team. The Teams admin can block availability or delete the custom app from the organization's catalog using **More commands → Actions → Delete** on its details page. Catalog deletion affects everyone in that tenant. Check that the Waka connection shows disconnected and that an employee can no longer add the retired app. [Microsoft's catalog deletion guide](https://learn.microsoft.com/en-us/microsoftteams/teams-custom-app-policies-and-settings#delete-custom-apps-from-your-organizations-catalog)
- **Retire the alternative package.** Revoke the [separate channel membership grant](#when-teams-rejects-the-membership-permission) in Entra.
- **Revoke optional shared-file access.** If the tenant granted the dedicated application permission to read shared files, a Microsoft admin must revoke that grant separately in Entra. [Shared file access setup and revocation](self-host-on-vercel.md#optional-direct-reads-of-shared-teams-files)

## Draft Teams Store listing

**Name:** Waka

**Short description:** Ask Waka questions and schedule tasks in Microsoft Teams.

**Full description:** Ask Waka to summarize a document in a private chat, or mention Waka in an internal group chat or channel to discuss work with colleagues. Schedule a reminder in the conversation where you want it delivered. Review approval requests in your private chat. With the room owner's consent, Waka receives new messages, including those without a mention, to understand recent channel posts and respond to follow-up questions. Your organization needs a pilot-enabled Waka team, a linked Microsoft tenant and an administrator to install the app. Model requests use the Waka team's credits.

## Readiness checklist for a public submission

- [ ] Confirm the publisher's Partner Center account, app ownership, intended markets and support contact. Decide how a new customer and Microsoft's reviewers will obtain pilot access. [Microsoft Teams Store publishing process](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/appsource/publish)
- [ ] Align the final names, publisher, descriptions and icons in the listing and package. Check the publicly accessible product page (`/teams`), support (`/support`), privacy (`/privacy`) and terms (`/terms`) on the actual release origin. Describe credit requirements and explain message access, retention and optional file consent. [Common validation failures](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/appsource/common-reasons-for-app-validation-failure)
- [ ] Run Microsoft's Teams app validation tool on the release ZIP and complete its manual checklist. Record the manifest version, package version, results and outstanding issues. [Microsoft's submission checklist](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/appsource/prepare/submission-checklist)
- [ ] Verify installation, upgrade, consent and removal in an authorized test tenant. Exercise a DM, a channel mention, a group-chat follow-up, private approval, a file and a scheduled reminder. Record the client, version, expected result and actual result for each scope.
- [ ] Prepare store screenshots and a demo video from the tested release. Give reviewers setup and test steps plus dedicated admin and ordinary-user accounts with pilot access and credits through Partner Center's private review fields. Keep credentials out of the ZIP, listing, screenshots and repository. [Microsoft's reviewer instructions](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/appsource/prepare/submission-checklist)

Public submission and Microsoft certification are separate from organization catalog installation. The checklist records work for the release owner before submitting in Partner Center.
