---
id: social-media
title: Social media posts
summary: Members connect X, Instagram, LinkedIn, TikTok and more, on the Integrations page or in chat, read results and draft, schedule or publish posts. Admins disconnect accounts.
category: integrations
visibility: public
status: shipped
coversTools: [integration_search, integration_execute, integration_connect]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/integrations.md
---

## What it does

Waka can work with your team's social media accounts through AIsa Social: X, Instagram, Facebook, Threads, LinkedIn, TikTok, YouTube, Pinterest and Google Business Profile. It reads your posts, comments, messages and analytics, and it drafts, schedules or publishes posts when you ask, for example "schedule a post on X and LinkedIn for Friday at 9am about our winter sale".

By default, Waka asks before publishing, scheduling, editing, deleting or replying.

To see the tool settings of one account, open it in Integrations and choose **Tools**, or ask Waka. A team admin can change or reset them there, or in chat after reviewing the card. Off blocks the action. Ask requires approval even for a read. With Auto, a change still needs a card if Waka cannot verify that you requested it. Admin-only changes always need an admin's card approval. Automations can only read.

## Availability and prerequisites

AIsa Social works only if your installation has an AIsa key configured.

Any full member of the company can connect an account: on the Integrations page, from a direct chat with Waka (web chat, a Slack DM, Telegram, WhatsApp or iMessage) or in an internal Slack channel. Slack guests and people from other companies cannot. After that every team member can use it in chats with team access, including Slack channels where team accounts are allowed. Accounts belong to the team: no other team sees or posts with them.

## How to use it

- Connect: open the platform in Integrations and choose Add account, or ask "connect our Instagram account". In chat, Waka shows a connect button that works only for you, also in a Slack channel. First check which account your browser is signed in to there, because that one gets connected. Approve access and you can close the page: usually within a minute, Waka names the account and goes on with your request. Waka tells the other admins, who can disconnect it with one click. If an account stops working, an admin can reconnect it in Integrations or ask Waka to.
- See what is connected: open the platform in Integrations, or ask "which social media accounts do we have connected?"
- Read: "how did our LinkedIn posts do this month?" or "show the latest comments on our last Instagram post". Reads run right away by default.
- Post: describe the post in plain words, with the text, any images or videos as links, the accounts and the time. By default, Waka shows an approval with the accounts, the text, a link to every image or video, any first comment and platform options, when it goes out with the time zone, and the most it can cost. Approve to run it, or deny.
- Publish now, schedule or draft: Waka publishes right away only when you say so, for example "post it now". Otherwise it schedules the post for the time you gave, or saves a draft.
- Edit, delete or reply: ask in plain words, for example "move the Friday post to 10am" or "reply thanks to that comment". Each one asks for approval by default. If an edit removes a post from some accounts, the approval names them.
- Disconnect: choose Disconnect in the account's settings in Integrations, or ask "disconnect our TikTok account". Waka asks you to confirm first.

## Limits and boundaries

- By default, every post, edit, delete, reply or other change asks the person who requested it, and only that person can approve. Only a free draft you ask for is saved [without a card](approval-modes.md).
- Give a scheduled time with its time zone, or Waka asks for it. The approval shows both, so check them.
- Publishing uses your team's [credits](credits-and-billing.md), a small amount per platform, more for an X post with a link. The approval shows the most it can cost, and drafts are free. A published or scheduled post holds that amount until it is out. Then you pay only for the platforms that published it. Cancelling it or turning it back into a draft frees the credits. Deleting a live X post costs credits too. Some analytics reads cost very little and run without approval by default.
- Without enough credits, Waka does not publish or schedule the post.
- Automations can read posts and analytics and send reports, but they cannot post or change anything. Ask for changes in chat. [Script](event-triggers.md) automations cannot read them.
- Only team admins disconnect or reconnect accounts, in Integrations or in chat.
- Changing which Facebook Page, LinkedIn organization or Google Business Profile location a connected account posts as, or its default Pinterest board, subreddit or YouTube playlist, affects every later post, so only team admins can.
- Waka does not work with social media accounts in Slack Connect channels, even for your own team members. Use a direct chat or an internal channel. They are not available in Microsoft Teams.
- Images and videos must be public links to the file itself. Waka cannot attach a file you send in the chat.
- An approval must fit in one chat message. Waka never shortens it: if a change is too long for the chat app, you get a link to do it in web chat.
- Publishing can take a moment. Ask Waka afterwards which platforms published the post. If a request times out, Waka checks whether it went out and never repeats it on its own.
- Disconnecting removes only Waka's access. Published posts stay, but posts still scheduled for that account may not go out, so check them first.
- Reddit, Snapchat, Bluesky and Telegram channel accounts cannot be connected from chat. Waka can do only what AIsa Social offers per platform.

## Common misconceptions

- "Mentioning a post publishes it." Waka publishes immediately only if you ask it to.
- "I give Waka my social media password." You sign in on the platform through a private link; Waka never sees the password.
- "Only admins can connect an account." Any full member can.
- "A teammate can approve my post." Only the person who asked can approve it.
- "Disconnecting deletes our posts." It only removes Waka's access. Published posts stay on the platform.
