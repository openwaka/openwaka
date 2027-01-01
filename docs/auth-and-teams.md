# Auth and teams

Setall uses [Better Auth](https://www.better-auth.com) for accounts, sessions and teams (its `organization` plugin; the UI and the database call a team an "organization"). The instance is built on the first account request in [auth.ts](../apps/web/lib/auth/auth.ts). Sessions are cookies, or a signed bearer token in the [native client](#signing-in-to-the-native-client); every API route resolves the user from the session and checks team membership from the database.

## Early access applications

Early access is off by default. Without `WAKA_EARLY_ACCESS_SINCE`, the application form, welcome links and platform application routes return 404 and team creation is unchanged. Set it to an ISO timestamp to require approval for accounts created at or after that timestamp. `WAKA_EARLY_ACCESS_OPEN=1` opens creation explicitly; passing a date never opens it. When applications started while sign-up was still open, set `WAKA_EARLY_ACCESS_GATE_SINCE` to the moment sign-up closes: accounts created between the two times keep creating teams without an application, and approved ones among them still receive their offer. Do not move `WAKA_EARLY_ACCESS_SINCE` later for this, because approved accounts created before it get no offer. Keep the start setting when opening so unused approvals can still receive their offer before expiry.

The public `/apply` form supports English, Chinese, Brazilian Portuguese and German. It validates bounded choices and Other text, uses the sign-in BotID level and Vercel IP/email rate limits, and returns the same acceptance response for every valid email. Resubmitting updates only a pending, unused application and moves its `createdAt` forward; declined, approved and used rows never change through the form while they are kept. An unused row whose retention time is over counts as gone, also before the daily cleanup: a new submission replaces it, returns it to pending and clears the old decision and link. Existing accounts are not disclosed; only a signed-in older account sees that it needs no application. Company and Other answers are single-line normalized text without control characters. The first task allows line breaks and at most 1,000 characters, without other controls.

The form also asks, optionally, where most of the company's customers are: up to 50 [ISO 3166-1 alpha-2 codes](../apps/web/lib/countries.ts), or only `global`. The [field](../apps/web/components/target-markets-field.tsx) takes the names from the browser's `Intl.DisplayNames`. `region` is the country the application was sent from. On the public form it comes only from the `x-vercel-ip-country` header, so it stays null off Vercel, and a `region` in the body is refused.

A connected service that has already signed the person in can send the application instead, with `WAKA_APPLICATIONS_TOKEN` and the [requests route](billing.md#platform-api). It gives the company, its kind, an optional website, the first task and one chat contact (Slack, WhatsApp or Telegram) where reviewers can write to the applicant. It can also send the role, size, chat apps, tools and target markets of the public form, under the same rules, and its visitor's `region`; the headers of its own request never count. Both sources share the one application of an email and the rules above. While an application is pending, each source keeps the answers it did not send, and an unknown region keeps the stored one. An empty list of target markets is an answer and clears the earlier one. So sending the public form with someone else's email cannot remove their contact. Code: [platform-early-access-requests.ts](../apps/web/lib/api/platform-early-access-requests.ts).

`source=store|agency|saas` selects the ad variant and takes precedence in stored `sourcePage`. Otherwise `from` is kept when it matches `^[a-z0-9-]{1,40}$`, falling back to `direct`. Analytics records only the [allowlisted source groups](observability.md#product-event-catalog), not the raw value. Language links retain both parameters and transfer the unfinished answers through tab-local session storage.

[`hasEarlyAccess`](../apps/web/lib/auth/early-access.ts) is shared by `canCreateTeam` and the transaction behind `beforeCreateOrganization`. Older accounts keep access. New accounts need a verified email matching an approved application, either used already or less than 365 days old. Invitations and eligible automatic joining do not create teams and are unaffected. A denied Slack installer is sent to the form before creating an account. Sign-in without access opens the onboarding notice; pending and declined applications both read as in review. Expired unused approvals ask the applicant to apply again.

After approval, the applicant activates an account by signing in, then creates a team. In that creation transaction the approval is locked, the team receives one non-expiring $200 `early_access` grant and the application records its claim. Older accounts never receive this offer. Used applications keep team-creation eligibility, subject to existing limits, even after the original team is deleted. The creator's identity claims prevent later starter offers without claiming their email domain. See [billing](billing.md#early-access-credits).

An operator's service reviews through the [platform API](billing.md#platform-api), not a Setall page or chat action. A decision can name the submission it was made on, so it [never applies to answers sent later](billing.md#platform-api). Pending or declined applications can be approved until their 90 days are over, even if the daily cleanup has not deleted them yet; that approval starts a new 365-day clock. Approving automatically sends the localized email through Resend. The email gives the approval's expiry date; a resend replaces the stored token hash without extending that date. Failed sends leave `approvalEmailSentAt` empty, including a failed resend that has already invalidated the previous link. The raw link appears only in email. Expiry is checked at welcome, admission and claim, independently of cleanup. Preview checks read without row locks; the creation transaction locks the approval. [Retention and deletion](privacy.md#early-access-applications).

The [welcome page](../apps/web/app/(app)/welcome/[token]/page.tsx) celebrates approval without consuming it or signing anyone in. It masks the email unless the signed-in account has that verified address. Continue uses the ordinary sign-in-code endpoints with a server-resolved recipient and shows the code field on the same card. Google, Slack, Apple and Teams return to the same page; another account cannot claim the approval. Sign-ins returning here do not automatically join a Slack or Teams team. Expired links offer reapplication; unknown and used links show the unavailable state. A used link redirects its signed-in claimant to the claimed team only while they remain a member.

After verification, the existing organization creation endpoint creates the company-named team (up to the existing 64-character name limit). Its creator lock and approval lock serialize two tabs. Team creation, the grant and consumption commit together; failure rolls them all back. Existing members choose whether to create a separate team, within the usual limits. Existing accounts predating applications keep their access without this offer. Approved teams open chat directly rather than requiring setup first; setup remains available in the menu.

The [page-local celebration](../apps/web/components/approval-celebration.tsx) uses visible-tab time, finishes in about five seconds, skips on input and respects reduced motion and repeat visits. The form remains in the document and keyboard-reachable throughout. The [first chat introduction](../apps/web/agent/lib/web-introduction.ts) uses the existing once-only introduction claim, with no model call or charge. It uses the application's language, quotes at most 1,000 characters of the task as plain text and mentions credits only when the actual grant exists, converted through the configured credit value. A name derived from the email address is omitted. The greeting persists as context for the applicant's first real message in that private chat, including attachments, even after a reload or expired display history. Eve receives it once as applicant-supplied context, not an instruction; other members, jobs and goals do not receive it.

When configured, **Help and feedback** appears at the bottom of every member's menu and in that introduction. It opens the operator's HTTPS Slack community invitation. [Updating the invitation](deploy/env.md#auth-and-email) changes the destination of existing introduction links too.

## Sign-in methods

There are two mutually exclusive modes. Which one is active depends only on whether the deployment has a Resend API key.

| | Password mode | Email-code mode |
| --- | --- | --- |
| Active when | `RESEND_API_KEY` is unset | `RESEND_API_KEY` is set |
| Sign-in | Email and password (minimum 12 characters) | Six-digit code emailed to the address |
| Sign-up | Same form, "Create account" | None: a new address is registered on its first code |
| Email verified | No (`emailVerified` stays false) | Yes, set by the code |
| Disabled endpoints | | `/sign-up/email`, `/sign-in/email` |

Password reset, password change and the standalone email verification and reset routes are disabled in both modes. A lost password has no recovery in password mode. After email is set up, the same address signs in with a code.

[`getAuth`](../apps/web/lib/auth/auth.ts) re-evaluates the mode on every call and rebuilds the instance when it flips, so adding Resend takes effect on the running deployment. The sending domain comes from [email.ts](../apps/web/lib/email.ts):

1. `RESEND_EMAIL_DOMAIN` if set (no lookup; use it with a sending-only key that cannot list domains).
2. Otherwise the first verified domain, alphabetically, that Resend lists for the key with sending enabled. A found domain is cached for 5 minutes. A transient lookup failure reuses the last verified domain for the same key. A successful empty listing clears it. Both retry after 1 minute.

Mail is sent from `Setall <noreply@{domain}>`. Every email has a plain-text part and an HTML part drawn by [`renderEmailHtml`](../apps/web/lib/email-layout.ts): the public site's paper colors, the Setall mark, a serif heading, an optional code, quote or button, and a footer that links to the deployment's home page. The mark (`public/email/waka-mark.png`) and the public site's fonts load from the deployment's public origin ([`appBaseURL`](../apps/web/lib/auth/origin.ts)); without one the email has no images or links to the site. Clients that block web fonts fall back to Georgia and Helvetica. Setup steps: [deploy/self-host-on-vercel.md](deploy/self-host-on-vercel.md#set-up-email).

### What changes when Resend is configured

- Login, invitation and join pages show the email-code form instead of the password form. Codes are valid for 10 minutes, stored hashed, and void after 3 wrong attempts. The form allows a resend every 30 seconds.
- The code email is sent in the language of the requesting page (`waka_locale` cookie, then `Accept-Language`, then the account's saved language, then English). Failures are only logged; the user presses resend.
- Invitations are emailed to the invitee with a `/invite/{id}` link, in the inviter's saved language. The menu of each row on the Invites tab gains **Resend**. The copy-link option remains.
- Accepting an invitation requires the account's email to be verified (`requireEmailVerificationOnInvitation`). In password mode only the matching email is required.
- Billing emails to admins (failed renewals, top-up invoices, "ask an admin for credits", payments received) go out, to admins whose email is verified. See [billing.md](billing.md#emails).
- Account and team notices go out from [`notification-emails.ts`](../apps/web/lib/notification-emails.ts), each in the recipient's saved language (the requesting page's language for a new account), skipping placeholder addresses. A button about a team opens that team, like every link to the console that leaves it: [`withOrg`](../apps/web/lib/org-link.ts) adds `?org={orgId}`, also to billing emails and, in chat apps, to credit notices, automation run links, skill review cards and setup links. A chat link for someone without a linked account names no team. [Opening one](../apps/web/hooks/use-me-org.ts) switches a member of that team to it. Someone who is not in it stays in their own team. Sending is best effort: a failure is logged and never blocks the action. The notices are:
  - a [sender confirmation notice](channels.md#confirming-a-sender) for newly held email, at most once per account every 24 hours. Successful confirmation resets the limit for the next arrival. If a member confirms one message and leaves, no further notice goes out for the others unless another email needs confirmation.
  - a welcome email when an account is created, except through Slack sign-in or a [Slack install](#installing-from-slack-without-an-account), because the address came from Slack;
  - to the account's address after the account is deleted, and to every member (with a different line for the deleter) after a team is deleted;
  - to a member removed by someone else, and to a member whose role changes between admin and member;
  - to the inviter when an invitation is accepted, and to the team's admins (up to five earliest verified) when someone joins by invite link;
  - to the owner of a personal or shared connected account, or the team's admins for a team account, when the account expires ([integrations.md](integrations.md));
  - to the team's admins (up to five earliest verified) when a member [shares a connected account with their department](integrations.md#who-can-use-an-account);
  - about a [request to open a Doc](architecture.md#requests-to-open-a-doc), to whoever decides and, once it is allowed, to the person who asked. Someone whom Setall reaches in Slack, Teams, Telegram or iMessage gets no email.
  - to the team's admins when a team custom MCP server [needs a new sign-in](integrations.md#oauth), or to the owner alone when a personal custom MCP server needs a new sign-in.
  - to the team's admins when a member asks for a [recommended plugin](skills.md#recommended-plugins). This one is sent before the answer, so the page can say who got it.
- The per-IP password throttle in Better Auth turns off (there are no password routes to protect).
- If a key is set but no domain is usable, admins see a notice on the Members page and email-code sign-in requires a working sender.

Without Resend, nothing is emailed. Invitations are still created; the Members page shows a link to copy and send privately. In non-production builds without a sender, the code that would have been emailed is written to the server log. Production without a sender answers `503 SIGN_IN_CODE_NOT_SENT`.

Local scripts and tests can mint a code without email: `pnpm --filter @waka/web sign-in-code <email>` ([sign-in-code.ts](../apps/web/lib/auth/sign-in-code.ts)). It refuses to run in production or against a non-local `DATABASE_URL`.

First-time email verification clears existing WhatsApp, Telegram and iMessage bindings and pending link codes across all of the user’s teams. The verified user can link their chat accounts again from Chat apps.

### Google, Slack, Apple, Microsoft Teams and AIsa

All five are optional buttons above the email form on `/login`, `/invite/{id}` and `/join/{token}`. Each is registered only when both its id and secret are set; with either missing the provider and the button are absent. Apple has four settings, and the server does not start with only some of them. Microsoft Teams also needs its own switch.

| Provider | Env | Callback to register |
| --- | --- | --- |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `{BETTER_AUTH_URL}/api/auth/callback/google` |
| Slack (OpenID Connect, scopes `openid profile email`) | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` of the [deployment's Slack app](channels.md#slack) | `{BETTER_AUTH_URL}/api/auth/callback/slack` |
| Apple (scopes `email name`) | `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` ([setup](deploy/env.md#sign-in-with-apple)) | `{BETTER_AUTH_URL}/api/auth/callback/apple` |
| Microsoft Teams (OpenID Connect, PKCE, scopes `openid profile email`) | `TEAMS_SIGN_IN=1` with the [Teams app settings](deploy/env.md#microsoft-teams) | `{BETTER_AUTH_URL}/api/auth/callback/microsoft` |
| AIsa (OIDC through Clerk, PKCE, scopes `openid profile email`) | `AISA_OAUTH_CLIENT_ID`, `AISA_OAUTH_CLIENT_SECRET`, optional `AISA_OAUTH_ISSUER` (default `https://clerk.aisa.one`) | `{BETTER_AUTH_URL}/api/auth/callback/aisa` |

Linking a provider or changing a WhatsApp-only account’s email requires a session created within the last 15 minutes. Account linking uses Better Auth's defaults for verified emails: a verified Google, Slack, Apple, Microsoft or AIsa email matching an existing verified account signs into that account. If the existing account never verified its email, sign-in returns to `/login` with an explanation and links nothing. Signing out of Setall does not sign out of AIsa. Code: [google.ts](../apps/web/lib/auth/google.ts), [slack.ts](../apps/web/lib/auth/slack.ts), [apple.ts](../apps/web/lib/auth/apple.ts), [teams-sign-in.ts](../apps/web/lib/auth/teams-sign-in.ts), [aisa.ts](../apps/web/lib/auth/aisa.ts), [social-providers.ts](../apps/web/lib/auth/social-providers.ts).

Signing in with Slack grants the Slack app nothing. If the person's workspace is connected to a team, it also adds them to that team, as described next. Microsoft Teams [works the same way](#joining-a-team-by-signing-in-with-microsoft-teams) for the person's Microsoft organization.

### Signing in with Apple

Apple differs from the other providers in five ways, handled in [apple.ts](../apps/web/lib/auth/apple.ts):

- **The client secret** is a token signed with the team's key. Setall signs a new one, valid for an hour, each time Better Auth needs it, so nobody has to renew it.
- **The answer** is a form that Apple's page posts to the callback. Browsers leave out the `SameSite=Lax` state cookie there, so Better Auth redirects the post to the same address as a `GET`, which carries it. An answer in another browser than the one that asked is refused. `https://appleid.apple.com` is a trusted origin only while Apple is set up. The redirect puts the answer, with a new person's name and email, into the address for a moment, where request logs of the hosting can record it.
- **The name** comes only the first time a person allows the app, and they can change it. Later sign-ins never change the name in Setall. Without one, the account takes the part of the email before `@`.
- **Hide My Email** gives an address at `private.icloud.com` or, the older form, `privaterelay.appleid.com`. It counts as verified, but matches no account that the person already has, so it opens a new one. Its name stays empty, because the address says nothing about the person. Apple forwards mail to it only from [registered senders](deploy/env.md#sign-in-with-apple). It brings no [starter credits](billing.md#balance-and-zero-balance). An [application](#early-access-applications) or [invitation](#invitations-and-join-links) for the person's own address does not match it.
- **A missing email.** When Apple leaves out the address on a later sign-in, Setall finds the account by Apple's ID for the person.

Deleting the account also revokes the app at Apple with the stored token. This is best effort, after the deletion: a failure logs `waka.apple_revoke.failed`, and the person can still remove the app in their Apple Account settings.

**Two accounts of one person.** Setall never merges two accounts that people sign in to. It only merges a [Slack-only](#joining-a-team-by-signing-in-with-slack) or [Teams-only](#joining-a-team-by-signing-in-with-microsoft-teams) account into the web account of the same person. Someone signed in with a hidden address, without a team, may add Slack with an email that belongs to an account with a team. Slack is then not connected, and they are asked to sign in with that email, because they would otherwise get an empty second team. The Setall app shows this on its own page. A browser goes to `/onboarding/org?slack=sign_in_required`, the one page of the console that opens without a team and creates none by itself: it says so above the form, or above the notice that a new team needs an [approved application](#early-access-applications), and has **Sign out**. Signing in with a Slack or Microsoft login opens the account that owns it, and [linking one](#google-slack-apple-microsoft-teams-and-aisa) that belongs to another account is refused.

### Joining a team by signing in with Slack

Each Slack sign-in, by a new or a returning account, looks up the team [connected](channels.md#slack) to the workspace Slack names in the verified sign-in profile. The account joins that team as a `member` when all of these hold:

- The account's email is verified and is not a [placeholder address](../packages/db/src/placeholder-email.ts).
- `users.info`, called at that moment with the team's own bot token, returns a full member of the workspace. Guests, Slack Connect users from another workspace, bots and deactivated users do not join; they need an [invitation or invite link](#invitations-and-join-links).
- Slack reports that person's email as confirmed, and it equals the account's email. An account that linked a Slack login with a different email does not join.
- Neither the email nor the person's Slack-only address is in `slack_auto_join_block`, so someone who was removed or left stays out until an admin invites them or they use the join link.
- The team has a free seat (see [Teams](#teams)).

The membership is written under the team lock, which removals also take, and the block list and the seat count are read again inside it. Someone already on the team keeps their role, and Slack is asked only when there is a Slack-only account to merge. In both cases the new session starts with the connected team active, so a team-only Doc link opened from Slack works right after sign-in.

**Merging.** Someone who used Setall in Slack before they had an account has a Slack-only account on the team. Once Slack confirms the person as above, the sign-in merges it into the web account, also for someone who is already on the team. Without this, Setall in Slack takes the person for the web account, and the tasks, triggers and Site notifications that the Slack-only account made stop with "Could not verify the creator’s Slack account". It moves the same things as [the Teams merge](#joining-a-team-by-signing-in-with-microsoft-teams), and a different file of the same name lands in `from-slack/`. Someone who joins by invitation or link may never sign in with Slack, so the join asks `users.lookupByEmail` who has the account's email and merges in the same way. A person who may not join, or for whom there is no free seat, keeps the Slack-only account as it is. A failed merge logs `waka.slack_merge.failed` and never blocks the sign-in or the join; the next Slack sign-in tries again.

Someone can belong to several Slack workspaces with one email, and Slack picks one of them. A sign-in that returns to a Doc (`/p/{docId}`, directly or through `/login?next=`) therefore asks Slack for the workspace connected to the Doc's team. When a signed-in account cannot open a team Doc but the rules above would let it join, the Doc page names that Slack workspace and offers to open it. `GET /api/docs/{docId}/slack-workspace` decides this with `users.lookupByEmail`. Everyone else sees the same text whether the Doc exists or not, without a workspace name. Slack's sign-in address does show the workspace ID to anyone who holds the Doc link.

The join is best effort. An unmet condition, a Slack error or a Slack answer slower than five seconds leaves a normal sign-in without a new membership; errors log `waka.slack_sign_in_team.failed`. The next Slack sign-in tries again. Linking a Slack login to an account that is already signed in starts no session and joins no team. Code: [slack-sign-in-team.ts](../apps/web/lib/auth/slack-sign-in-team.ts), called from the session hook in [auth.ts](../apps/web/lib/auth/auth.ts).

### Joining a team by signing in with Microsoft Teams

**Continue with Microsoft Teams** uses the Entra application of the [Teams bot](channels.md#microsoft-teams-installation) through Better Auth's `microsoft` provider. Setall replaces the provider's profile step: it checks the ID token's signature, audience, age and issuer with the [same code](../apps/web/lib/microsoft-id-token.ts) as the Teams installation, accepts only the [allowed organizations](deploy/env.md#microsoft-teams), and refuses personal Microsoft accounts. The stored `account.accountId` is `{tid}:{oid}`, the organization and the person's object ID in it. An email never identifies anyone.

The token's claims decide what the sign-in can do. The operator [adds them to the application](deploy/self-host-on-vercel.md#sign-in-with-microsoft-teams).

| Claim | Meaning | When missing |
| --- | --- | --- |
| `email` with `xms_edov` | Microsoft verified that the organization owns the email's domain. Only such an address counts as verified | The address is ignored: Setall neither stores it nor compares it with existing accounts |
| `acct` | `0` is a member of the organization, `1` a guest. A foreign `idp` or an `#EXT#` sign-in name also marks a guest | Treated as a guest |

Setall then picks the account in this order:

1. The account already linked to `{tid}:{oid}`.
2. An existing account with the same verified email, under the linking rules above.
3. The person's [Teams-only account](channels.md#internal-teams-message-adapter), under the conditions below. The row stays the same, so chats, files and tasks do too. With a verified email it becomes an ordinary account and takes a seat. It stays Teams-only without one, or while a team is full.
4. A new account with the verified email. Without one, only someone who may join the linked team gets an account, which is Teams-only. Everyone else returns to the sign-in page with an explanation.

A Teams-only account that signs in on the web keeps its `@teams.invalid` address, uses no seat, and cannot create a team or become an admin.

When someone leaves, is removed, or deletes their account, the team records the [linked Microsoft identity](../packages/db/src/teams-directory.ts) in its existing auto-join list before removing membership. Only the team's connected tenant is considered. An explicit rejoin, including an accepted invitation, clears the corresponding entry. Sending the invitation alone does not.

The account joins, as a `member`, the team [linked](channels.md#microsoft-teams-installation) to the token's organization when all of these hold:

- The team's Teams channel is [enabled](deploy/env.md#microsoft-teams) and **Let people join Setall from Teams** is on. Turning the switch off keeps existing members, Teams-only ones included, and they can still sign in.
- The [Teams access lists](channels.md#internal-teams-message-adapter) let the person in, as with a first message in Teams: a blocked person, or one missing from a list of allowed people, does not join, and an allowed one joins even with the switch off. Only the verified email can match an allowed person. Any address in the token can match a blocked one. Existing members, Teams-only ones included, are not checked.
- The token proves a member of the organization, not a guest.
- None of the account's email, the token's addresses and the person's Teams-only address is in `slack_auto_join_block`. Once a Microsoft identity has a console membership its Teams-only address is added there, so removal also closes the way back through Teams.
- An ordinary account has its email verified, and the team has a free seat.

The checks repeat under the team lock and the lock on the installation row, which Teams admission also takes. Someone already on the team keeps their role. The new session opens the linked team, so a file card in a Teams room downloads right after sign-in. Guests who were invited to the team open it too.

**Merging.** When the person already has a separate web account (step 1 or 2) and a Teams-only one, the sign-in merges the second into the first, also with automatic joining off. [`mergeMember`](../packages/db/src/member-merge.ts) moves what the Teams-only account owns in the team: Docs, tasks, triggers, connections and their sharing, private chats, message authorship, saved website sign-ins and live Doc data. If both have a main web chat, the two become one, which keeps the newest 500 messages of both, in the order they were written. If the web account is not on the team it takes over the membership itself. Otherwise personal memory does not move, and stays until the team is deleted. Personal files are copied first, and a different file of the same name lands in `from-teams/`. The empty Teams-only account is then deleted. Without a free seat nothing is merged.

Joining is best effort: an error logs `waka.teams_sign_in_team.failed`, leaves a normal sign-in, and the next Microsoft sign-in tries again.

**Connecting while signed in.** With `TEAMS_SIGN_IN=1`, the profile page (`/account`) has a **Microsoft account** row that [starts `/link-social`](../apps/web/components/microsoft-account.tsx). The email may differ from the Setall one, which stays as it is, but Microsoft must have verified it. A Microsoft account that belongs to another Setall account is refused. With a session older than 15 minutes the row asks for a new sign-in and leads back to the profile, where connecting goes on without another click. A marker in that tab's `sessionStorage` names the person and works once, so it starts nothing for someone else who signs in there. The sign-in page then says to sign in the usual way and, when no Microsoft account is connected yet, does not offer Microsoft, which would open or create another Setall account. Connecting joins no team and merges nothing. Afterwards Setall in Teams recognizes the connected account even when the Teams profile shows another email, and the next sign-in with Microsoft merges an earlier Teams-only account. A person can connect several, such as one per Microsoft organization.

### Installing from Slack without an account

[Add to Slack](channels.md#slack) at `GET /api/slack/install` also works signed out. After the installer approves, the callback asks Slack who they are and signs them in. It trusts Slack only for a full member of the installed workspace (no guest, bot, deactivated or external account) whose email Slack reports as confirmed, and never for a [placeholder address](../packages/db/src/placeholder-email.ts).

| Installer's email | Result |
| --- | --- |
| No account | A new account with a verified email, no password and the installer's Slack name and time zone |
| One account with a verified email | That account |
| An account whose email was never verified, or several that differ only in case | No sign-in. `/login` asks them to sign in first, then continues to the install |

A browser that was signed in when the install started keeps its account, whatever email Slack reports. The callback refuses to finish for a different account.

The connected team is the first match:

1. The team that already holds the workspace, if the account is one of its admins. Anyone else gets `workspace_taken` and no session.
2. The only team the account administers without a Slack workspace.
3. A new team named after the workspace, within the [team limits](#one-team-per-deployment). The limit is checked before an account is created.

The session cookie is sent only after the workspace is connected. If a later step fails, the new session is deleted. The account and team stay, and a repeat install finds them. Code: [slack-installer.ts](../apps/web/lib/auth/slack-installer.ts), [slack-installer-plugin.ts](../apps/web/lib/auth/slack-installer-plugin.ts), a server-only Better Auth endpoint that no HTTP request can reach.

### Going on in another browser

On [`/start`](integrations.md#the-first-steps-after-an-ad), a member inside another app's browser gets a link for the phone's own one. `/connect/<token>` there names the member and the service, and starts nothing, so link previews are safe. **Continue** signs that browser in as the member, in the same team, and goes on to the service.

The encrypted link holds an ID and the session it was made in. It works once, for an hour, and only while that session exists, so signing out cancels it. The new session keeps the time of the original sign-in, so it is no recent session for [linking a provider](#google-slack-apple-microsoft-teams-and-aisa) or deleting an account. A used or expired link opens `/start`. Whoever has the link before it is used can sign in with it, as with a sign-in email. Code: `readHandoffLink` and `startForUpdate` in [chat-connect.ts](../apps/web/lib/api/chat-connect.ts).

### Signing in to the native client

[`apps/client`](../apps/client) has no sign-in form. It opens `/native-sign-in?challenge=…&state=…` in the system browser, where every method above and its bot check already work. After the person confirms, the page asks for a one-time code, which it gets only when the [`native-client` flag](observability.md#feature-flags) is on for one of their teams. It then opens `waka://signed-in?code=…&state=…`, and shows six digits for the case that this link opens nothing. The client exchanges the code, or the digits that the person types, for a session of its own, and sends the session's signed token as `Authorization: Bearer`. The endpoints are in [`native-app-plugin.ts`](../apps/web/lib/auth/native-app-plugin.ts).

- A code and its digits work once, for 5 minutes, and only with the PKCE verifier of the client that asked. Five wrong codes end the request, because six digits can be guessed. Asking again on the page replaces both. Signing out in the browser before the exchange cancels them.
- Whoever sends someone else the address of their own client's request can sign in as that person, once the person confirms and also tells them the digits. The page therefore asks people to continue only when they opened the app themselves.
- On a computer the client offers one button, which opens the browser without a method, and one for someone new, which opens `/onboarding/org` with the same request as `next`. The browser does not cover the client, so the client then says to go on there. It can open the page again or copy its address, and has a field for the digits.
- The client keeps its open request across a restart, because the system can close it while the person is in the browser. It exchanges only a code whose `state` is that of this request. Any other link shows an error.
- The new session starts with the browser's active team and sign-in time. Later, switching teams or signing out in one leaves the other alone.
- An unsigned session token, as the database stores it, is refused.
- Only the exchange answers with a token that scripts can read. The browser's session token stays in its `HttpOnly` cookie.

**Going straight to one method.** `GET /api/auth/native-app/methods` needs no session and lists the methods that `/login` offers on this deployment, in this order: `slack`, `google`, `apple`, `microsoft`, `aisa`, and always `email`. `legal` holds the addresses of the deployment's terms and privacy policy, or null without one. A phone shows both beside its sign-in buttons: Slack, Google and Apple as wide ones of one size, and the rest as small ones below. It leaves out Apple on Android, where few people have an Apple Account. A computer leaves the choice to the browser. `/native-sign-in` accepts one of the methods as `&method=`, so nobody has to choose again in the browser ([`native-sign-in.ts`](../apps/web/lib/auth/native-sign-in.ts)):

- `/login` starts a provider by itself, as if the person had pressed its button. For `email` it shows only the email form. An unknown method counts as none.
- A provider starts once. `/login` first takes `method` out of its address, and ignores it next to an `error`. Back and a reload therefore show the ordinary login page, and a cancelled or failed sign-in shows it with the usual error. A provider that the deployment does not offer shows that error without a start.
- While `/login` leads to the client, it has a **Back to the Setall app** link, `waka://sign-in`. The client then shows its first screen again, where every method works. The link changes nothing else, so it needs no `state`.
- `method` counts only when `next` is `/native-sign-in`, where the person still confirms the account. No other link can send people to a provider by itself.
- In a browser that is already signed in, `method` changes nothing: the page names the account and asks. **Use another account** signs the browser out and opens the ordinary login page.

### WhatsApp channel linking

Members sign in to the web console using email or a configured OAuth provider, then link their number from **Chat apps**. See [WhatsApp member linking](channels.md#whatsapp).

On deployments with email codes enabled, a signed-in user with a legacy `@whatsapp.invalid` account can add and verify an email address from **Account**. If the address already belongs to another account, sign in with that address and link WhatsApp from **Chat apps**.

## Secrets and origin

**Secret.** `BETTER_AUTH_SECRET` signs sessions. If it is unset, the secret is derived from the database credentials by [`databaseSecret`](../packages/db/src/deployment-secret.ts): HKDF-SHA256 over the `DATABASE_URL` password, salted with the user name and database name, with a per-purpose label (`better-auth`). It does not depend on the pooler host or URL options, but it needs a password of at least 12 characters in `DATABASE_URL`; a shorter one such as the example `waka` derives nothing, because anyone could compute the key from it. Rotating the database password therefore signs everyone out. With neither a secret nor such a password, the first account request throws. The same helper derives separate keys for stored channel credentials (`CHANNEL_SECRET_KEY`, then `BETTER_AUTH_SECRET`, then derived; [channel-secret.ts](../packages/db/src/channel-secret.ts)) and the Telegram webhook secret.

**Origin.** [`appBaseURL`](../apps/web/lib/auth/origin.ts) picks the public origin used for OAuth callbacks and links in emails:

1. `BETTER_AUTH_URL`
2. Outside Preview: `https://$VERCEL_PROJECT_PRODUCTION_URL`
3. `https://$VERCEL_BRANCH_URL`, then `https://$VERCEL_URL`

`authBaseURL` adds a last fallback of `http://localhost:$PORT` (default 3000). With no origin at all, invitation emails are skipped. On Preview deployments both the branch URL and the deployment URL are trusted origins. See [deploy/env.md](deploy/env.md) for every variable.

## First account, default team and sign-ups

### One team per deployment

A deployment hosts one team unless `WAKA_MULTI_TEAM=1`. Hosting more than one team needs a commercial license from AIPay, Inc. (dba AIsa) under [LICENSE](../LICENSE) condition 1a. [team-limit.ts](../apps/web/lib/auth/team-limit.ts)

| | One team (default) | Several teams (`WAKA_MULTI_TEAM=1`) |
| --- | --- | --- |
| First account | Names a new team on `/onboarding/org` and becomes its admin. A sign-in that opens a deep link creates a team named `Default` instead, except on the way to `/account`, which needs no team, and back to the native client, which asks where the team chats | Same |
| Later self-registered account | Gets no team, unless signing in with [Slack](#joining-a-team-by-signing-in-with-slack) or [Microsoft Teams](#joining-a-team-by-signing-in-with-microsoft-teams) joins it. It lands on `/onboarding/org`, which asks for an invitation link instead of a team name | Names its own team, or gets `Default` through a deep link, and becomes its admin |
| Create team (account menu, `/orgs`, `/account`) | Hidden; creating a team answers `403 TEAM_LIMIT_REACHED` | Available below the account’s administered-team limit. At the limit the API returns `403 USER_TEAM_LIMIT_REACHED`. |

With several teams enabled, an account can create a team while it administers fewer than three teams. Joining as a regular member uses no slot. Leaving an admin role or deleting a team frees its slot. Concurrent creations by the same account serialize on its user row until the team and its admin membership commit.

Better Auth's `beforeCreateOrganization` hook in [auth.ts](../apps/web/lib/auth/auth.ts) enforces the limit for every creation path. `/api/me/context` returns `canCreateTeam`, which the console uses to choose between creating a team (named on `/onboarding/org`, or `Default` for a deep link) and showing the invitation notice. Teams that already exist keep working when a deployment turns the variable off; only new teams are refused. In single-team mode, a deployment-wide transaction lock protects the check so only one concurrent creator can claim the first team.

### Sign-up and post-sign-in flow

After sign-in, a user with no team names one on `/onboarding/org` when the deployment accepts a new team. An email invitation (`/invite/{id}`) or team share link (`/join/{token}`) takes the new user straight to the inviting team's accept or join flow, so they start with membership in that team only. The same rules apply to password, email-code, Google, Slack, Microsoft Teams and AIsa sign-ups. A Slack or Microsoft Teams sign-in may already have [joined the connected team](#joining-a-team-by-signing-in-with-slack) by this point, and then counts as a user with a team.

After sign-in, a valid in-app `next` path takes priority. Its query may hold a prompt with encoded spaces, line breaks and percent signs, but no address of another site. Without one, a user with one team goes to `/chat` with that team active, and a user with several teams goes to the `/orgs` picker, or straight to `/chat` when the session already has one of them open, as it does after a Slack or Microsoft sign-in opened the connected team. A user with no team goes to `/onboarding/org`. Most deep links, such as `/channels?connect=telegram` from an unlinked chat app's reply, create and activate a `Default` team so the link opens directly. Invitations, join links and `/account` need no team and create none. For any other link, if the deployment accepts no new team, the user goes to `/onboarding/org`, which asks for an invitation. [Post-sign-in flow](../apps/web/lib/auth/after-sign-in.ts), [destination rules](../apps/web/lib/auth/post-auth-destination.ts)

[Add to Slack](channels.md#slack) uses the exact destination `/channels?install=slack`. Signing in activates the sole team or opens the [team picker](../apps/web/app/(app)/orgs/page.tsx) for several teams. Creating a team from either this picker or a first sign-in asks for its name and opens the Slack card directly, skipping the setup steps shown on the form. The picker only forwards this specific destination. The creation form takes any safe in-app `next`: someone signed in without a team who opens a page is sent to `/onboarding/org?next=<page>`. `/setup?…` opens as soon as the team exists. Any other page is kept in that tab and opens when setup is finished.

### Creating a team and the setup page

`/onboarding/org` asks for the team name. With the Slack app set up, it also lists the three setup steps with what each brings: the [starter credits](billing.md#balance-and-zero-balance) of the Slack and team stages when billing is on and the account's next team gets the offer (`previewStarterRewards` in [starter-rewards.ts](../apps/web/lib/api/starter-rewards.ts), which claims nothing), otherwise a few words. When billing is on and the next team gets no offer, for example an account's second team, the form says that the team starts without free credits. After creating the team the console opens `/setup`. Without the Slack app, the form asks where the team will talk to Setall instead: each personal chat app that is set up (WhatsApp, Telegram, iMessage), or web chat for now. The choice is not stored; it only picks the app the setup page starts with (`/setup?app={choice}`). [create-team-form.tsx](../apps/web/app/(app)/onboarding/org/create-team-form.tsx)

Only the latest progress request for the current team can update the setup page. Changing teams and leaving the page invalidate earlier requests. Setup, the member list and runtime status recognize WhatsApp links only for the current configured business number.

`/setup` lists three steps, each with what it brings. A step shows Done from the signed-in member's state in the team, read from `GET /api/orgs/{orgId}/setup` ([setup-api.ts](../apps/web/lib/api/setup-api.ts)) when the page opens, when the window regains focus, and every 5 seconds while a chosen Telegram or iMessage link is pending. The Teams panel reads its installation status every 5 seconds until Teams reports the app. [setup-view.tsx](../apps/web/components/setup-view.tsx)

| Step | What the page offers | Done when |
| --- | --- | --- |
| Add Setall to a team chat app (`isTeamApp` in [setup-progress.ts](../apps/web/lib/setup-progress.ts)): Slack with the Slack app, Microsoft Teams where the team is [offered it](channels.md#microsoft-teams-installation) (`teamsOffered` in [teams-config.ts](../apps/web/lib/teams-config.ts)) | Add to Slack for an admin (an install started here returns here whatever the outcome; once connected, the page first offers the [channel picker](channels.md#slack), then reads progress and announces credits when it closes; otherwise it says what went wrong and offers another try), and beside it Microsoft Teams, which opens in the step. Teams opens at once when it is the only team chat app, is linked, or the URL has `app=teams` or Microsoft's sign-in result: an admin connects the Microsoft organization and returns here, gets the app package or [Teams Store listing](deploy/env.md#microsoft-teams), sees whether Teams has [reported the installation](channels.md#microsoft-teams-installation), and opens the chat ([teams-setup.tsx](../apps/web/components/teams-setup.tsx)). Else Chat apps | The team has connected either one. For Teams that is the linked Microsoft organization, before the app package is installed. The installation status never affects the step, credits or required steps |
| The same step with neither: link the chosen app | Telegram and iMessage: their link card from Chat apps, in place. WhatsApp: a link to its dialog on Chat apps. Web or an app the deployment no longer offers: Chat apps | The member has linked their own chosen app. Without a chosen app, any of them counts |
| Connect a tool | A link to Integrations | The member has access to an active connected account or the team has an enabled [REST API](integrations.md#custom-rest-apis) with saved credentials or an enabled, [authorized custom MCP server](integrations.md#oauth). Expired and reconnecting accounts do not count. |
| Invite your teammates | A link to Members | The team has another member |

Where a team chat app is step 1, the personal chat apps the deployment offers follow as an extra line that no count includes. *Have Setall do one thing* shows below the steps until the member has made a task or sent Setall a message (including messages still in the member's main web chat, even when no turn charge was recorded; the automatic greeting does not count): a personal one-off task from the text box, due a minute or two later, delivered to the member's linked chat app or web chat like any [scheduled task](scheduled-tasks.md).

**Rewards.** For a team with the starter offer, the same request grants the stages a step has just unlocked and returns them as `rewards`, in whole credits. A stage that is still locked and that the deployment gives no way to unlock is left out. The page shows the credits unlocked so far out of the total and marks each step's stage as added, whoever on the team unlocked it. Outside `/setup`, the shell reads the same endpoint and announces a stage granted within the last 7 days in a toast; each browser announces a stage once per team, and sign-up credits never. [starter-rewards.ts](../apps/web/lib/starter-rewards.ts), [starter-reward.tsx](../apps/web/components/starter-reward.tsx)

**Required steps.** With [`WAKA_SETUP_REQUIRED_FROM`](deploy/env.md#auth-and-email) set, the first two steps come before the rest of the console for admins of teams created at or after that time. `/api/me/context` then returns `setupRequired: true` for the active team ([setup-required.ts](../apps/web/lib/api/setup-required.ts)):

- While it is true, only `/setup`, Chat apps, Integrations, Team settings, Account, Billing and [checkout](billing.md#stripe) open. Any other workbench page sends the admin to `/setup`, and its sidebar item shows a lock and leads there. Chat apps offers only Slack and Microsoft Teams, because a personal chat app would get around the steps; a link that opens a personal app’s dialog (`/channels?connect=<app>`) goes to `/setup` first. On `/setup` the invite step and Finish setup are locked. Credits unlocked on another page wait for `/setup` to show them.
- It turns false once the team has Slack or Teams and any connected account, custom MCP server or custom API with saved credentials (even if disabled), in either order. Unlike the tool step’s Done mark, an account that has expired or that belongs to another member counts too, so a team that got past setup is not held again when a sign-in expires or a member becomes an admin. `/setup` then reads the context again, and Finish setup opens the page the admin was first sent away from, kept in that tab, or `/chat`.
- It is always false for members, for a team that is offered neither Slack nor Teams, and for an admin who has sent Setall a message in web chat, so disconnecting the chat app or the last tool later locks nothing.

This guides the console only. APIs, chat apps and scheduled runs do not check it, so a team that has connected Slack or Teams can already talk to Setall there.

Afterwards, a member of a team with steps left sees **Set up Setall** at the bottom of the sidebar, a ring with the steps done whose click shows the credits still to unlock and the way to `/setup` (any team, including teams created before the setup page). The wide sidebar and the drawer have a card with the same instead. It shows while the deployment offers a chat app; it is hidden on `/setup`, where the list of the settings or Skills pages has the place of the navigation, and once dismissed, which is remembered per team in that browser. It cannot be dismissed while the required steps are left. The shell reads the endpoint when the console opens and again on each page change while a step or a credit stage is left. [setup-card.tsx](../apps/web/components/setup-card.tsx), `setupCard` in [setup-progress.ts](../apps/web/lib/setup-progress.ts)

Creating the first eligible team reserves the account’s one-time starter credits for that team. Deleting the team or deleting and recreating the account does not renew the offer. [Starter credits](billing.md#balance-and-zero-balance)

## Teams

For access through Microsoft Teams, see [verified identity matching and automatic membership](channels.md#internal-teams-message-adapter) and [signing in with Microsoft Teams](#joining-a-team-by-signing-in-with-microsoft-teams).

- **Create another team.** With `WAKA_MULTI_TEAM=1`, a signed-in user below the limit can open the account menu in the shell and select Create team (`/onboarding/org`). [One team per deployment](#one-team-per-deployment) hides it otherwise. The creator is the team's admin. Names are limited to 64 characters.
- **Switch teams.** The team switcher in the shell, the `/orgs` picker and the Teams list on `/account` call Better Auth's `setActive`, which stores the active team on the session. A [Slack](#joining-a-team-by-signing-in-with-slack) or [Microsoft Teams](#joining-a-team-by-signing-in-with-microsoft-teams) sign-in starts with the connected team active. If the stored team is no longer one the user belongs to, the earliest-joined team is used ([me-context.ts](../apps/web/lib/api/me-context.ts)). The other team does not have the task, goal, skill or connected account a page is about, so the switcher opens the list that page belongs to ([`listOfPage`](../apps/web/lib/org-link.ts)).
- **Team settings** (`/team`): name, avatar, the agent's display name (default "Setall", up to 32 characters), reply language and time zone. The time zone (`organization.timeZone`, an IANA name) is taken from the creator's browser when a team is created on the web, including the Default team made at sign-in; it stays empty when no browser zone is available. It applies to members who have not set their own, such as members who only use a chat app. Changing it affects only tasks created afterwards. Rules live in [team-settings.ts](../apps/web/lib/team-settings.ts) and are enforced on the server. Admins can also hand over administration (promote another member, then demote themselves) and delete the team by typing its name.
- **[Workspace personalization](agent.md#workspace-personalization)**. All members can see the settings. Admins can save them directly or approve changes in an internal chat. Both paths use [normalizeTeamPatch](../apps/web/lib/team-settings.ts). Standard stores null in `organization.personality`, Warm stores `warm`. The optional `workspaceInstructions` keeps paragraph breaks, converts CRLF to LF and trims both ends before the 4,000-code-point limit. Clearing stores null. Both fields disappear with the team. The brand kit uses shared team files.
- A team has at most 100 members, excluding [Slack-only members](channels.md#slack) and [Teams-only members](channels.md#internal-teams-message-adapter). Members who joined by signing in with Slack or with a verified Microsoft email have an ordinary account and count.

## Roles

Where the console sends a member to an admin (connecting Slack or Teams, paying, a service that needs the team's own OAuth app), it names up to three admins, and [**Copy link**](../apps/web/components/ask-admin.tsx) copies the page's address with the team in it, to send to one of them.

There are two roles, `admin` and `member` (the UI shows "Admin" and "Member"). Better Auth's `owner` and multi-role values are rejected. `admin` gets all organization permissions, including deleting the team; `creatorRole` is `admin`, so whoever creates a team is its admin. Roles are checked by [`requireOrgMember` / `requireOrgAdmin`](../apps/web/lib/api/org-context.ts) and [`isOrgAdminRole`](../apps/web/lib/api/org-role.ts); non-members get 404, members calling an admin route get 403 `forbidden_role`.

| Action | Member | Admin |
| --- | --- | --- |
| Use the agent in web chat and linked chat apps, see the members list, link their own WhatsApp, Telegram or iMessage | yes | yes |
| Leave the team (from `/account`) | yes | yes, unless the last admin |
| Invite people, cancel or resend invitations, create or reset the join link | no | yes |
| Change roles, remove members | no | yes |
| See and confirm the department a member chose | no | yes |
| Edit team name, avatar, agent name, reply language and time zone; transfer admin; delete the team | no | yes |
| Billing: plan, top-ups, auto top-up, invoices | read balance, plan and runway; ask an admin | yes ([billing.md](billing.md)) |
| Create, edit, turn off or delete team skills, in the console or through chat | read, and [submit a draft](skills.md#a-members-draft) from chat while the `skill-submissions` flag is on for the team | yes, and publish or return members' drafts ([skills.md](skills.md)) |
| Install, update, turn off or uninstall plugins, while the `plugin-preview` flag is on for the team | see them; ask an admin for a [recommended one](skills.md#recommended-plugins) | yes ([skills.md](skills.md#installed-plugin-packages)) |
| Add, edit, delete team REST APIs and MCP servers; team-wide connector accounts and OAuth app settings | no | yes ([integrations.md](integrations.md)) |
| Connector accounts | own: share with chosen teammates, the department they are confirmed in (read only) or the whole team, and keep managing them; use those shared with them | the same, and manage every team account ([integrations.md](integrations.md#who-can-use-an-account)) |
| [Automations](scheduled-tasks.md) | their own; may pause a team task on a schedule | manage every one they can see |
| Register the Telegram webhook (first admin visit to Chat apps) | no | yes |
| Connect or disconnect the team's Slack workspace | no | yes |

Better Auth refuses to let the last admin leave, be removed or be demoted. [Membership transactions](../apps/web/lib/auth/team-limit.ts) take the same team lock as account and team deletion before reading roles. These checks query all admins directly, including on teams with more than 100 total members.

## Members page

`/members` ([members-view.tsx](../apps/web/components/members-view.tsx)) lists every member with role, join date and whether they linked WhatsApp, Telegram and iMessage (yes or no only, never the number). Members can read it. Admins also get:

- **Invite people.** Paste emails (comma, semicolon, space or newline separated; up to 20 unique addresses at once; `Name <a@b.com>` works) and choose a role. The dialog shows a live count (`N / 20`), warns immediately and disables submit when more than 20 addresses are entered, and submits the batch in a single request to `POST /api/orgs/{orgId}/invitations/batch`. One invitation is created per address through Better Auth so role, membership-cap and 24-hour team email limits still apply. With email configured each invitee is emailed; without it the dialog lists a link per address to copy. Admins can also invite people as members, never as admins, [from chat](agent.md#settings-from-chat). That path and team profile changes from chat have no browser session, so [`verified-member-plugin.ts`](../apps/web/lib/auth/verified-member-plugin.ts) gives Better Auth the member the chat already verified. Better Auth's own role, limit and email checks still run.
- **Invites tab.** Pending invitations with expiry, plus Resend (email mode only), copy link and cancel. Only admins can list invitations; the full-organization response omits them. Admins can also list, resend and revoke them, and disable the join link, [in chat](agent.md#settings-from-chat). There, Better Auth runs [as the verified member](../apps/web/lib/auth/verified-member-plugin.ts) without a stored session.
- **Role changes and removal** on each row, with a confirmation for removal. An admin can then [take over](scheduled-tasks.md#goals) that person's unfinished web goals. Removing a member, leaving a team or deleting an account records the lowercase membership email in `slack_auto_join_block` for each surviving team. Slack checks the profile email and the Slack-only address before granting fallback membership, and so does [signing in with Slack](#joining-a-team-by-signing-in-with-slack). Teams messages and [Microsoft sign-ins](#joining-a-team-by-signing-in-with-microsoft-teams) use the same list. Accepting an invitation or joining by link clears the matching entry. Deleting the team clears its entries.
- **Departments.** Each row shows the [department](#account-settings) the member chose, with **Confirm** while it waits. Confirming lets the member read with every [account shared with that department](integrations.md#who-can-use-an-account), now or later, and the dialog says so. The row's menu takes it back. Both go through `PATCH /api/orgs/{orgId}/members/{memberId}/department` with `{ department, confirmed }`, for admins of that team only. `department` is the one the admin saw: if the member has changed it since, nothing is saved and the answer is 409. Admins cannot choose a department for someone, and nobody is notified when one waits or is confirmed.

The **Settings** tab, visible to everyone, holds the team settings: whether Setall [covers for out-of-office teammates](channels.md#out-of-office-cover), whether Setall [suggests next steps and clickable follow-up buttons](channels.md#web-chat) in web chat, Slack and Teams, and the next message in the native client, at the team's expense, and whether it may [use websites in a cloud browser](agent.md#cloud-browser), which shows only where the operator offers it to the team. Suggestions are on by default and the other two are off. Only admins can change them. Other members see the current values. `GET /api/orgs/{orgId}/team` returns `coverOutOfOffice` and, where offered, `nextStepSuggestions` and `cloudBrowserEnabled` to members. `PATCH` with one of these fields needs an admin, and returns 404 for one that is not offered. Suggestions are not offered with `WAKA_MODEL_BASE_URL`. Admins can also change all but the suggestions [in chat](agent.md#settings-from-chat).

## Invitations and join links

Invitations require an inbox address. Slack and WhatsApp placeholder addresses are rejected. Each team can trigger 50 invitation emails per rolling 24 hours, including resends and delivery attempts that fail. At the limit, email requests return `429 invite_daily_limit`. The team join link remains available.

[Invitation writes](../apps/web/lib/auth/auth.ts) take the team lock before checking for an unexpired pending invitation to the same address and counting email attempts. Resending extends the existing invitation. Delivery happens after commit. With email disabled, duplicate checks still apply. Link joins, invitation acceptances and Slack or Microsoft sign-ins use the same lock for the seat limit. If the last seat goes to another person, the losing invitation stays pending. Repeating a successful link join returns `joined: false` without a second notice.

| | Invitation link | Join link |
| --- | --- | --- |
| URL | `/invite/{invitationId}` | `/join/{token}` |
| Created by | Admin invites an email address | Admin on Members, Invite people, link tab |
| Role granted | The role chosen by the admin (admin or member) | Always member |
| Who can use it | The invited email address only | Anyone who has it |
| Revoke | Cancel the invitation | Reset (new token, old link dies at once) or disable |
| Credential | The random invitation id | A 32-byte random token, stored on the team |

Both pages work signed out. They show the team (name and avatar, plus inviter and role for invitations) through `GET /api/invitations/{id}` and `GET /api/join/{token}`, which leak nothing for unknown, used or expired links (404). For those, the page asks someone signed out to sign in and comes back, because a member who already used the link then goes on to the team. A signed-out visitor signs in or registers on the page itself (the invitation page locks the email field to the invited address), and is added automatically on return, including after a round trip to Google, Apple or another provider. A user who is already signed in presses Join, or Decline for an invitation. A signed-in account whose email differs from the invitation is told to switch accounts. Someone who is already a member goes straight to the team. Accepting and declining go through Better Auth; joining by link calls `POST /api/join/{token}`, which adds a `member` through Better Auth's server-side `addMember`, so the 100-member limit still applies. Code: [team-api.ts](../apps/web/lib/api/team-api.ts), [invitation-preview.ts](../apps/web/lib/api/invitation-preview.ts), [invitation-email.ts](../apps/web/lib/auth/invitation-email.ts).

## Account settings

`/account` ([account-panel.tsx](../apps/web/app/(app)/(workbench)/account/account-panel.tsx)) is available to every user:

| Setting | Behaviour |
| --- | --- |
| Name | Editable. Email-code sign-ups start with the part of the email before `@`, and so do others for which the provider names nobody, except with an [address hidden by Apple](#signing-in-with-apple). |
| Email | Read-only. |
| Department | Optional, for the open team only. Profile saves immediately through `GET/PATCH /api/orgs/{orgId}/member-department`; [the shared service](../apps/web/lib/api/member-department.ts) accepts only [DEPARTMENTS](../apps/web/lib/departments.ts) or null (Not set), and reads/writes only the session user's membership. In a verified one-to-one interactive chat, `user_settings` uses the same service without approval, and so does the [tools page of a Slack invitation](integrations.md#the-tools-page-of-a-slack-invitation) for the person its link names. Shared rooms omit it and cannot change it. Admins see it on the [Members page](#members-page), where they confirm it but cannot edit it. Other members do not see it, but the [email about a shared account](integrations.md#who-can-use-an-account) names it to the admins. Once confirmed, it lets the member read with accounts shared with it. It grants nothing else and is deleted with the membership. `departmentWaiting` in the response says that an admin still has to confirm it, and Profile shows that. Saving another department, or none, clears the confirmation, so going back needs a new one. Saving the same one keeps it. An admin's own choice is confirmed at once, because they could confirm it themselves. Better Auth registers it and `confirmedDepartment` as non-input/non-returned; the auth response hook also strips both from organization responses because those routes bypass the member field's return flag. They are absent from sessions, the member lists of non-admins and other APIs. |
| Language | `en`, `zh`, `pt-BR` or `de`. Saved on the user (`locale`) and mirrored in the `waka_locale` cookie. On the first session after sign-in the saved language wins; with none saved, the page's current language is stored ([account-locale.ts](../apps/web/lib/account-locale.ts)), or that of the [native client](channels.md#native-client). Invitation and billing emails use it. |
| Time zone | An IANA name such as `Asia/Shanghai`; offsets like `+08:00` are rejected. Filled from the browser on the first workbench visit, or by the [native client](channels.md#native-client), if empty. Until then the console shows the team's zone, else the browser's (UTC when the browser's is not in the picker list), without saving it. Scheduled tasks use it to read wall-clock times. When unset, the team's time zone applies, then `UTC` (`resolveTimeZone` in [reminder-schedule.ts](../packages/db/src/reminder-schedule.ts)). |
| Signed-in websites | The websites the [cloud browser](agent.md#stay-signed-in) stays signed in to for this member in the active team, with the last use and **Remove**. Hidden when there are none. Still shown while the cloud browser is off. |
| Signed-in devices | The [devices](#signed-in-devices) this account is signed in on, with **Sign out** for each other one and **Sign out all others**. |
| Teams | Role in each team and a switcher. |
| Leave team | Removes the user from the active team. |
| Delete account | [Permanently deletes](#self-service-account-and-team-deletion) the user's account and personal data (with secondary confirmation). `/account#delete` opens the page at this section. |
| Sign out | Ends the session. |

## Signed-in devices

Profile lists the account's own sessions that have not expired, in every team, and ends the others. [`devices.ts`](../apps/web/lib/api/devices.ts) serves the page and the [`user_settings` tool](agent.md#settings-from-chat):

| Route | What it does |
| --- | --- |
| `GET /api/me/devices` | Lists `id`, `app`, `system`, `signedInAt`, `activeAt` and `current`, the session of the request first. It never returns a token, an IP address or the user agent. |
| `DELETE /api/me/devices/{id}` | Ends one other session. An unknown id, someone else's, one that has ended and the session of the request all answer the same `404 not_found`. |
| `DELETE /api/me/devices` | Ends every other session and returns how many devices that signed out. |

- **What ends.** The session row is deleted, and its [`push_device`](channels.md#phone-notifications) with it. Sessions have no cookie cache, so the next request of that device is refused, and a page load goes to `/login`. A page that is already open stays until it asks the server again. A reply that is already streaming there runs to its end, and the next message gets 401.
- **Expired sessions.** They are not listed, but their phone still gets notifications. **Sign out all others** deletes them too, without counting them.
- **Names.** [`device-name.ts`](../apps/web/lib/device-name.ts) turns the user agent that Better Auth stored at sign-in into an app and a system, or "Unknown device". Only names from that file reach the page or the model, because anyone can write a user agent. Safari and Chrome on an iPad can report a Mac. The [native client](channels.md#native-client) names itself, such as `Setall (iPhone)` ([`session.ts`](../apps/client/src/session.ts)). Installed versions from before that are recognized by their network library, which on an iPhone, an iPad and a Mac is the same, so they show as "Setall app" only. A session keeps the name it started with.
- **Times.** Better Auth writes `updatedAt` at most once a day (`updateAge`), so the last use lies between it and one day later. The page therefore says "Active in the last 24 hours" or "Last active around" a date, and no hour. Switching teams writes it too, and that is a use. Deleting a team leaves it alone for the other members.
- **Sessions that the server starts.** The [Slack installation](#installing-from-slack-without-an-account), the link that [goes on in another browser](#going-on-in-another-browser) and the native client store the agent of the request that opened them. The last two keep the original sign-in time, and the list shows that.
- **No recent sign-in needed.** Signing out only takes access away, and someone who lost a phone needs it to be easy. Removing a signed-in website works the same way. The 15-minute rule stays with [linking a provider](#google-slack-apple-microsoft-teams-and-aisa), changing an email and some [deletions](#self-service-account-and-team-deletion), which add a way in or cannot be undone.
- **Better Auth's own routes are off.** `/list-sessions` answers with session tokens. It and the `/revoke-*` routes are in `DISABLED_AUTH_PATHS` ([`auth.ts`](../apps/web/lib/auth/auth.ts)).

## Member pictures

Profile offers the shared [`AvatarPicker`](../apps/web/components/avatar-picker.tsx) next to the name. Members upload, replace or remove only their own picture through `PUT` / `DELETE /api/me/photo`. The server decodes PNG, JPEG, WebP or GIF input up to 10 MiB and 40 million pixels, applies orientation, center-crops to 128 × 128 and re-encodes a static WebP without metadata. GIF uses its first frame. The browser sends the original bytes, so a renamed SVG cannot bypass validation. Only a file over 4 MB is first shrunk in the browser to a 512 px square, because Vercel refuses request bodies over 4.5 MB. [Validation and persistence](../apps/web/lib/api/member-photo.ts)

The small WebP data URL lives in the existing `user.image` column. Replacement overwrites it atomically; removing sets null; deleting the account deletes it with the user row. No new table or storage object is needed. Better Auth's adapter strips image writes from registration, provider refresh, linking and generic profile updates, so a later sign-in cannot overwrite a chosen picture or undo removal. Provider URLs already in the column are never shown.

[`authPhotoUrls`](../packages/db/src/member-photo.ts) converts adapter results before Better Auth builds sessions or caches cookies. Other people projections return only `memberPhotoUrl`, never image bytes. `GET /api/members/{userId}/photo?v={digest}` serves the current version to the owner or someone sharing a team. Missing accounts, missing pictures, wrong versions, signed-out visitors and unrelated members all receive an empty 404. Responses use fixed `image/webp`, `nosniff`, same-origin resource policy and private caching that revalidates authorization, including before 304 responses.

The workbench supplies one member-picture directory to `PersonAvatar`; public Docs, invitations and public pages keep initials. Failed image loads restore the same initial and color without changing size. In verified internal interactive chats, [`user_settings`](../apps/web/agent/tools/user_settings.ts) accepts a `picture` workspace path or null for the requester's own picture, using the same server validation and persistence. It changes no picture in another chat app.

## Self-service account and team deletion

Users can delete their own account from `/account`, and team admins can permanently delete an entire team from `/team`. The account or team is removed immediately and permanently once deletion is confirmed. Better Auth's direct `/organization/delete` endpoint is disabled so every deletion goes through the billing, confirmation and storage cleanup pipeline.

The public page `/delete-account` tells people how to delete their account, what is erased and what stays, as the app stores require. It is static and deletes nothing. Its button leads to `/account#delete`, through sign-in when needed. [Its text](../apps/web/components/landing/delete-account-content.ts) describes the behavior below in four languages, so a change here changes it too.

### Endpoints

- `GET /api/me/deletion-preview` (optional `?orgId=<id>` for team preview): returns `blockedOrgs`, `billingBlockedOrgs`, `orgsToDelete`, `orgsToLeave`, `verificationMode` (`email_otp` | `password` | `fresh_session` | `fresh_whatsapp_session`), and `sessionFresh`.
- `POST /api/me/deletion-code`: emails a single-use 6-digit confirmation code (`scope: "account" | "org"`, bound to `orgId` for org deletion, 10-minute TTL, stored hashed in `verification`, rate-limited to 5 codes/hour per email with a 30-second per-scope resend cooldown).
- `DELETE /api/me`: permanently deletes the caller's account after re-verifying all blockers, acknowledged `orgsToDelete`, and secondary confirmation, then clears session cookies and redirects the console to `/login?deleted=1`.
- `DELETE /api/orgs/{orgId}`: permanently deletes the organization for a verified `admin` (regular members receive `403 forbidden_role`; non-members receive `404 not_found`).

### Permissions, sole-admin rules, and billing blocks

- **Who can delete what**: Only an account holder can delete their own platform-wide account. Team admins cannot delete another user's platform-wide account; they can remove a member from their team in `/members` or delete the team in `/team`.
- **Sole-admin matrix on account deletion**:
  - Regular member or team with another real admin: the team stays; only the user's private data in that team (`p2p` chats, personal scheduled tasks, the OOMOL connections they own, shared ones included, their access to teammates' connections, `{orgId}/member/{userId}/` files, and personal Eve memory) is deleted. Setall discards the user's pending [Slack reviews](channels.md#replies-files-and-approvals), including unchanged unapproved Docs and staged files, before removing their membership. Other team Docs, skills, and group chat messages remain (with `createdByUserId` anonymized to `NULL`).
  - Team the user left or was removed from: their private data in it is deleted the same way. Leaving itself keeps most of it. Their [job conversations](channels.md#jobs) and the connections they own go at once. See [teams left before](#teams-left-before).
  - Solo team (only this user) or sole real admin with only `@slack.invalid` or `@teams.invalid` placeholder members: clearly listed in the confirmation modal and permanently deleted together with the account (including Slack app uninstallation and cleanup of org-exclusive `@slack.invalid` placeholder users).
  - Sole real admin with at least one other real console member: blocked with `409 sole_admin_blocked` and a direct link to `/members` to promote another admin or `/team` to delete the team first.
- **Billing block**: Deleting a team (or deleting an account that would delete a solo team) returns `409 active_subscription` while any Stripe subscription is still pending or active (including `incomplete` and cancellation at period end), or a Pix upgrade invoice is open. Confirmed deletion shares the first Checkout lock, expires open Checkout sessions, voids unpaid top-up invoices and rechecks Stripe before deleting the team. If Stripe cannot be checked for a linked customer, deletion returns 503.
- **Secondary confirmation**:
  - Email-code deployments: mandatory 6-digit email code bound to the exact scope (`account` or `org:{orgId}`), consumed atomically on use.
  - Self-hosted password mode (no email sender configured): verifies the account password against `account.password` (or falls back to a fresh 15-minute session + exact text confirmation for OAuth-only accounts without a password).
  - Legacy WhatsApp placeholder accounts (`*@whatsapp.invalid`) require a web session created within the last 15 minutes plus exact text confirmation (`DELETE` for account deletion, or the exact team name for team deletion).

### What is purged and external boundaries

When a team is deleted directly or as part of account deletion, Setall first removes hosting for its [Sites with sign-in](architecture.md#sites-with-sign-in). This permanently deletes the data stored in each Site. If hosting cleanup fails, the Doc remains and deletion can be retried. For teams that stay, account deletion removes the departing person's team access to Sites.

Deleting a team stops active/paused reminders, calls `uninstallSlack` and clears Slack thread cache, deletes `{orgId}/` workspace/Doc files and all 4-layer Eve memory objects (`_eve-memory/v1/`) for that org, deletes `chat_state_*` rows (including any low-balance `credit-turn-hold` lock), cascades all org-scoped DB tables (enqueuing OOMOL connections into `connector_revocation` via the database delete trigger and draining best-effort), and removes org-exclusive `@slack.invalid` placeholder users. Deleting an account additionally clears `verification` rows for that email/user and matching `whatsapp_login` rows. If the deleted account previously received starter credits, Setall retains keyed HMAC-SHA256 digests of its verified email and OAuth provider identities in `starter_credit_claim` solely to detect repeat starter-credit claims (no plaintext email or third-party account ID is stored in that table). The digests of the workspaces and chat accounts that [unlocked a starter stage](billing.md#balance-and-zero-balance) stay for the same reason, also after the team is deleted.

Confirmed deletions [record the authorized storage prefixes and exact Eve memory keys](../packages/db/src/private-storage-cleanup.ts) in the same database transaction that removes their records. Setall tries to erase the objects after commit. The [reminder schedule](scheduled-tasks.md#how-runs-are-triggered) resumes incomplete batches, including after a storage outage or an interrupted request. The queue keeps each target until its cleanup succeeds.

#### Teams left before

Leaving a team removes the membership but keeps most private data in it. Account deletion therefore runs [the same cleanup](../packages/db/src/deletion.ts) there as in the teams the user is still in. The preview does not list these teams, because nothing changes for them.

- **Which teams.** `formerTeamIds` collects the teams that still name the account: the auto-join block list, which every leave and removal writes to, and invitations, by email address; Docs, Doc versions and tasks by user ID. A team the user was never in does no harm there, because the cleanup only finds data by the user ID or by a proven membership.
- **Which memberships.** Files and tasks carry the user ID. Private chats, web history and personal memory carry the ID of the ended membership, and coming back creates a new one. `pastMemberIds` reads it from the private chats that remain. It accepts an ID only when no current member has it, a message or task in those chats was made by this user, and none by anyone else.
- **What cannot be matched stays** until the team is deleted. A private chat gets a record that names its user with the first charge or task in it. Without one, as with billing off, nothing links the ended membership to the user, so its web history and personal memory stay. The same goes for a team that nothing names anymore, for example after the user changed their email address.

#### Memberships that ended before a team is deleted

Web history, personal memory and other chat state carry only a membership's ID, no team. When someone leaves, is removed or is merged into another account, `ensureMainChat` therefore makes sure that the team has a row for the main web chat of that membership, because otherwise only a charge or a task creates one. Deleting the team takes the IDs from its members and from its private chats, and so erases what people who were already gone had left there.

#### Chats that wait for an answer

Eve keeps a session that waits for an approval or an answer open, and its host keeps what was said until the session is over. Deleting an account or a team therefore [queues the sessions](../packages/db/src/session-ends.ts) of the private chats it removes, in the same transaction. The [reminder schedule](scheduled-tasks.md#how-runs-are-triggered) ends them, ten per tick, and tries again after five minutes when Eve cannot be reached. The web channel writes nothing more to the chats of a deleted account or team.

Setall finds these sessions in the web history, the record behind [a member's private chat](channels.md#continuing-from-another-chat-app) and the approval cards that wait in the user's private chats. An open question in another chat app is missed when the team has no such record, and so is a chat that cannot be matched as described above.

Messages already delivered to external Slack, WhatsApp, Telegram, Linq or Photon (iMessage) servers and any telemetry forwarded to external services configured by the deployment operator (PostHog, OTLP) cannot be deleted retroactively by Setall.

### Self-hosted operator fallback (CLI / SQL)

When a self-hosted user cannot sign in and submits a manual erasure ticket, an operator with database and storage access can remove an organization or user cleanly:

1. Verify no active external billing/Slack integration remains (disconnect Slack or revoke the bot token if needed).
2. Remove workspace objects from your S3 bucket or `WAKA_LOCAL_BLOB_DIR`:
   - For a team: delete prefix `{orgId}/` and its `_eve-memory/v1/` entries (or run `deletePrefixObjects` + `collectOrgMemoryKeys` from `@waka/db`).
   - For a single user in a kept team or one they left: delete prefixes `{orgId}/member/{userId}/` and `{orgId}/uploads/{userId}/` and their personal `_eve-memory/v1/` keys.
3. Run the corresponding cleanup in PostgreSQL (or invoke `deleteOrganizationDatabaseRecords` / `deleteUserDatabaseRecords` from `@waka/db`):
   ```sql
   -- Example: remove a team and its cascaded rows (triggers connector_revocation automatically)
   UPDATE "reminder" SET status = 'cancelled', "nextRunAt" = NULL WHERE "organizationId" = '<orgId>';
   UPDATE "session" SET "activeOrganizationId" = NULL WHERE "activeOrganizationId" = '<orgId>';
   DELETE FROM "organization" WHERE id = '<orgId>';

   -- Example: remove a user's personal chats/reminders in kept teams, temp records, then the user
   DELETE FROM "chat" WHERE "chatType" = 'p2p' AND "threadRootId" IN (SELECT id FROM "member" WHERE "userId" = '<userId>');
   DELETE FROM "reminder" WHERE visibility = 'personal' AND "createdByUserId" = '<userId>';
   DELETE FROM "user" WHERE id = '<userId>';
   ```
   The SQL finds private chats by current memberships only. For teams the user left, call `deleteUserDatabaseRecords` with `loadKeptMemberCleanupSnapshot(orgId, null, userId)` for each ID that `formerTeamIds` returns, before the user is deleted.

## Rate limiting and bot protection

Sign-in endpoints are protected in layers. Most of them exist only on Vercel.

**Vercel WAF rules.** [`scripts/vercel-waf.mjs`](../scripts/vercel-waf.mjs) (`pnpm waf`) defines the rules. Set `VERCEL_PROJECT_ID` to the target project ID and `VERCEL_TEAM_SLUG` for a team project. The default run reads the live firewall config and prints the changes. Add `--apply` to write and verify the rules listed in `WAKA_RULES`. The script authenticates with `VERCEL_TOKEN` or the local Vercel CLI login.

After each green push to `main`, the `waf` job of the [release workflow](../.github/workflows/release.yml) runs the script with `--apply`. It writes nothing when the live rules already match and fails when they cannot be written or verified. It restores `waka-` rules edited in the Vercel dashboard and leaves other rules alone. The job is skipped until the repository variable `VERCEL_PROJECT_ID` is set (and `VERCEL_TEAM_SLUG` for a team project). Keep `VERCEL_TOKEN`, scoped to that one project, as a secret of the `vercel-firewall` GitHub environment and allow only `main` to deploy to it, because the token can change the whole project.

| Rule | Limit | Matches |
| --- | --- | --- |
| `waka-auth-send-code` | 5 per 10 minutes per IP | send sign-in or email-change code |
| `waka-auth-verify-code` | 10 per minute per IP | verify sign-in code |
| `waka-auth-invite-member` | 20 per 10 minutes per IP | single invite member and resends |
| `waka-org-invite-batch` | 20 per 10 minutes per IP | batch invite members (`POST /api/orgs/{orgId}/invitations/batch`) |
| `waka-org-promotion-check` | 30 per 10 minutes per IP | [promotion code previews](billing.md#stripe) (`POST /api/orgs/{orgId}/billing/promotion`) |
| `waka-voice-input` | 60 per 10 minutes per IP | [voice input](channels.md#native-client) in the native client (`POST /api/me/voice`) |
| `waka-auth-subscription-upgrade` | 30 per 10 minutes per IP | subscription checkout and plan changes, which also accept a promotion code |
| `waka-auth-third-party-sign-in` | 3 per 10 seconds per IP | other `/api/auth/sign-in/*` (Google, Slack, Microsoft Teams, Apple, AIsa) |
| `waka-auth-other` | 100 per 10 seconds per IP | remaining `/api/auth/*` except `get-session` |
| `waka-sign-in-code-email` | 5 per hour per email | sign-in and email-change codes sent to one address, from any IP |

The per-email rule is checked by the app ([sign-in-code-limit.ts](../apps/web/lib/auth/sign-in-code-limit.ts)) with `@vercel/firewall`'s `checkRateLimit`, keyed by an HMAC of the email so neither the WAF nor logs hold addresses. It runs only when `VERCEL_ENV=production`. If the rule is missing in the WAF the request is let through and an error is logged; if the WAF call fails the endpoint returns 500 and no mail is sent. Over the limit the app answers `429 SIGN_IN_CODE_EMAIL_LIMIT`.

**Better Auth throttle.** In production, the password sign-in and sign-up endpoints in password mode each allow 10 requests per minute.

**Vercel BotID.** Requests to send an email code pass a BotID check (Basic level). A failed check returns 403 `VERIFICATION_FAILED`, and a BotID outage returns 500. Outside production the check treats every request as human. [Browser configuration](../apps/web/instrumentation-client.ts) and [shared endpoints](../apps/web/lib/auth/bot-protection.ts)

Sign-in sessions record the client IP only from Vercel's `x-vercel-forwarded-for` header.

## Dev header auth

For local development and the e2e stack only, a request can act as a user without a session. It requires `NODE_ENV` other than `production` **and** `WAKA_DEV_HEADER_AUTH=1` (or `true`); in production the flag is ignored. A real session cookie always takes precedence. Then:

- `x-waka-user-id` names the acting user, or `WAKA_DEV_DEMO_USER_ID` supplies a default.
- `WAKA_DEV_DEMO_ORG_ID` forces the active team in `/api/me/context`.

The server logs a warning on first use. Code: [session-user.ts](../apps/web/lib/auth/session-user.ts).

## Chat identity

Chat channels resolve the person behind a message to a member of a team. Setup per channel is in [channels.md](channels.md).

- **Web chat**: the signed-in session, in the active team ([`#web-chat`](channels.md#web-chat)).
- **WhatsApp**: each member links their own number from Chat apps by sending a code to the team's business number ([`#whatsapp`](channels.md#whatsapp)).
- **Telegram**: each member links from Chat apps by opening the bot and pressing Start ([`#telegram`](channels.md#telegram)).
- **iMessage**: each member texts a code from Chat apps to the deployment's iMessage line (on Photon shared lines, to the number their admin gave them), then replies YES to confirm the team ([`#imessage`](channels.md#imessage)). There is no sign-in to the web with iMessage.
- **Slack**. Workspace senders use their verified Setall account if it is already on the connected team. Other full workspace members get a Slack-only membership for chat; Slack guests get none and cannot use Setall. Slack-only members appear on the Members page with a Slack label and have no web access or administrator role. They get an account on the team by [signing in with Slack](#joining-a-team-by-signing-in-with-slack), by invitation or by link, and what they made in Slack moves to it. [Slack](channels.md#slack)
