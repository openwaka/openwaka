---
id: signed-in-devices
title: Signed-in devices
summary: See every browser and phone where you are signed in to Setall, and sign out a lost phone or all other devices, in Profile or in a private chat.
category: team-and-security
visibility: public
status: shipped
coversTools: [user_settings]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/auth-and-teams.md
---

## What it does

Profile lists the devices on which you are signed in to Setall, such as “Chrome on Mac”. Each one shows when you signed in and about when it was last used. The device you are using comes first and is marked **This device**.

You can sign out any other device, for example a phone you lost, or all others at once.

## Availability and prerequisites

- Everyone with a Setall account can use the list. It covers all your teams.
- You see only your own devices. Admins cannot see them or sign them out.
- In chat, ask Setall in your one-to-one chat. It does not work in channels, group chats or automations.

## How to use it

1. Open Settings → Profile and go to **Signed-in devices**.
2. Choose **Sign out** next to a device, or **Sign out all others**. You do not need to sign in again first.
3. To sign out on the device you are using, choose **Sign out** at the top of Profile.

In chat, say “Where am I signed in?”, “I lost my iPhone, sign it out” or “Sign me out everywhere else”. Setall does it right away. If you ask in Slack or another chat app, “everywhere else” means all your devices, because you are not using Setall's website there.

If you do not recognize a device, sign it out.

## Limits and boundaries

- A signed-out device has to sign in again the next time it is used. A page that is already open there can keep showing what it had loaded until someone reloads it or goes on. An answer that Setall was writing at that moment still finishes there.
- “Active in the last 24 hours” and “Last active around” a date are as exact as it gets. Setall notes the use of a device about once a day.
- The name comes from what the browser says about itself. An iPad often appears as a Mac. If the browser says nothing, you see “Unknown device”.
- The list shows no location.
- A device that nobody uses for about a week is signed out by itself and leaves the list.
- Chat apps such as Slack or WhatsApp are not on the list. Signing out devices leaves them connected. Disconnect your own in Chat apps.
- If you went on in another browser from a link that Setall sent you, that browser shows the time of your original sign-in.

## Common misconceptions

- “Signing out a device deletes something.” No. Your chats, files and automations stay as they are.
- “This is the list of websites Setall is signed in to for me.” No. Those are the [websites you stay signed in to](use-websites.md), also in Profile.
