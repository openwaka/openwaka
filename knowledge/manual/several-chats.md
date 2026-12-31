---
id: several-chats
title: Several web chats
summary: Keep separate chats with Waka in the web console: start and switch chats while Waka works, what the dots in the list mean, how to search, rename, pin and archive chats, and what deleting one does.
category: chat-apps
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web]
ownerDoc: docs/channels.md
---

## What it does

Besides your main chat you can keep other private chats with your team’s Waka, one per topic. Each has its own messages, so comparing suppliers does not get mixed up with planning a launch.

## Availability and prerequisites

- Everyone who can use [web chat](web-chat.md) can start as many chats as they like. There is nothing to set up.
- Only you can read your chats, not even admins can. Each team has its own.

## How to use it

- **Start.** Click the pen at the top right of Chat. The first line you send becomes the title. A chat without a message is not saved.
- **See them all.** The button at the top left of Chat opens the list, with the latest under **Recent**. On a phone, open the menu. To keep the list in view on a computer, choose the wide sidebar under Profile → Appearance.
- **Search.** Click the magnifier above the list, or press Cmd+K on a Mac and Ctrl+K elsewhere, on any page of the console. Type a word from the title or from a message. Archived chats and your main chat are searched too. The arrow keys and Enter open a result. The search also finds the pages of the console.
- **Switch.** Open another chat at any time, also while Waka works. It goes on, and its reply only appears in the chat where you asked.
- **See what is new.** A spinner means that Waka is working in that chat, an amber dot that it waits for your answer, a blue dot that there is a new reply, a red dot that a reply failed. Chat shows the same for your main chat while another one is open.
- **Come back.** Your browser’s Back button, a bookmark or a reload opens the same chat again. Results by email, cards in [Activity](activity.md) and the details of an automation’s run link to the chat where the work happened.
- **Rename, pin, archive or delete.** Point at the chat and open its **⋯** menu. The open chat also has this menu at the top. Or [ask Waka](change-settings-in-chat.md) in the chat: “Rename this chat to Office chairs.” It can do all of these but delete.
  - **Rename** gives the chat another title. It then stays, and an automation in the chat keeps its own name.
  - **Pin** keeps the chat on top under **Pinned**, the one you pinned last first.
  - **Archive** puts the chat away under **Archived** at the end of the list. **Undo** stands in its place for a few seconds, and Unarchive in the menu brings it back at any time.
  - **Delete** removes it for good. Waka says first if this also cancels automations.

## Limits and boundaries

- Deleting a chat deletes its messages and cancels the [automations](scheduled-tasks.md) you created in it. This cannot be undone. A teammate’s automation goes on. Files you uploaded stay in your private files.
- The main chat cannot be renamed, pinned, archived or deleted.
- An archived chat keeps its messages as long as any other, and its automations go on. It comes back to the list by itself when Waka writes in it. A chat that waits for your answer cannot be archived.
- The search lists up to 30 chats with a matching message. It cannot find messages that have expired.
- Each chat shows its latest 500 messages, which expire after 90 days without a new one. The chat itself stays in the list.
- Waka does not read one chat while it answers in another. Your files, connections and what it remembers about you apply in all of them.
- Unsent text and files stay with their chat while you switch. Leaving the Chat page clears them.
- [Goals](slack-goals.md) have pages of their own and are not in the list. Automations are on the Automations page.

## Common misconceptions

- "A new chat starts with an empty memory." No. Only the messages are new. Waka still knows what it [remembers](memory.md) about you and your team.
- "My teammates can see my chats in the list." No. Everyone sees only their own.
