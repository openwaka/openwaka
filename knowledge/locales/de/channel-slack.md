---
id: channel-slack
title: Waka in Slack
summary: Waka zu Slack hinzufügen, Antworten ohne @Erwähnung aktivieren, Kanäle finden, Nachrichten und Dateien lesen, Beiträge posten und DMs freigeben.
source: 7374fe5fb437
---

## Überblick

Schreiben Sie Waka eine DM, erwähnen Sie Waka im Kanal oder antworten Sie im verfolgten Thread. Kanal- und Gruppen-DM-Threads sind meist gemeinsam nutzbar, auch für Nachträge.

Bei einer @Erwähnung außerhalb von Threads liest Waka bis zu 20 Nachrichten der letzten 24 Stunden (teils 15/Minute). Fragen Sie nach älteren Beiträgen, Threads, Bildern oder Dateien. Empfang und Versand bis 100 MB pro Datei.

Waka begrüßt neue Kanäle, bei verifizierten internen Kanälen mit Teamkonten auch mit Toolliste. Wer installiert oder als Vollmitglied eine leere DM öffnet oder schreibt, erhält einmal eine DM. Automatische Sprache nach Einladung oder Mitglied, dann Admin, dann Englisch. Grüße, Winken, DM-`help`, `!stop` und `!mute` sind gratis. Kanal-`help` zählt als Anfrage.

## Verfügbarkeit und Voraussetzungen

Verfügbarkeit unter Chat-Apps, auch auf openwaka.com. Ein Waka-Team pro Slack-Workspace und umgekehrt. Nur Admins verbinden (Slack-Installationsrecht nötig) oder trennen. Mitglieder sehen den Status. Für neue Funktionen ggf. neu verbinden.

Verifizierte Slack-E-Mails ordnen Teamkonten zu. Vollmitglieder ohne Treffer erhalten bei der ersten DM, Erwähnung oder einem passenden Beitrag in einem dafür aktivierten Kanal reinen Slack-Zugang.

## Verwendung

Bei neuen Beiträgen ist @Waka standardmäßig nötig. Team-Admins können Waka direkt im Kanal bitten, hier oder überall ohne Erwähnung zu antworten, oder im Direktchat einen Kanal nennen, und die Änderung bestätigen. Oder unter **Chat-Apps → Slack → Kanäle verwalten** ganz oben **In allen internen Kanälen ohne @Erwähnung antworten** aktivieren. Das gilt auch für Kanäle, denen Waka später beitritt. Mit **Bearbeiten** legen Sie für einen Kanal eine Ausnahme fest, die beim Umschalten bestehen bleibt. Kanäle mit Gästen oder Externen brauchen immer eine @Erwähnung. Eindeutiger Smalltalk und Ankündigungen werden kostenlos übersprungen. Alle anderen Beiträge liest Waka. Sie kosten Credits, auch ohne Antwort. Bei Fragen, Bitten, Fehlermeldungen und Feedback hilft Waka im Thread. Bei Nachrichten an andere bleibt Waka still.

Admins wählen das [Kanalmodell](model-selection.md). Einmalig gehen `!fast` und `!deep`.

1. Auf Wakas Slack-Seite **Zu Slack hinzufügen** wählen. [Ohne Konto](who-can-use-waka.md) übernimmt Waka Anmeldung, Team und Verbindung für alle. Admins können Webchat oder Chat-Apps nutzen. Binnen 30 Minuten im selben Browser bestätigen.
2. Nach Einrichtung oder unter **Kanäle verwalten → Zu Channels hinzufügen** öffentliche Kanäle wählen (geteilte einzeln), [Waka bitten](slack-channel-management.md) oder privat per `/invite @Waka` einladen. DMs ohne Einladung.
3. Vollmitglieder stoppen die letzte Thread-Antwort mit **Stopp** oder `!stop`, in DMs nur die eigene. Waka nennt die Person. Geplante Läufe gehen weiter.
4. Nach Beitrag, Datei oder Gruß folgt Waka dem Thread 7 Tage ohne neue Erwähnung. Im Kanal pausiert `!mute` Antworten für 7 Tage, behält den Kontext. @Waka setzt fort.
5. Prüfungen und Anmeldung per DM. Antworten und [geplante Ergebnisse](scheduled-tasks.md) bleiben meist im Thread oder in der DM.
6. Per DM oder Kanal um Posts bitten oder Thread-Link für Antworten senden. Andere Ziele zeigen Ihren Namen, falls bekannt. DM-Vorschau prüfen. Waka muss Mitglied sein, in privaten oder geteilten Kanälen auch Sie. Externe posten nur hier bei Automatik.
7. Kanäle auflisten oder täglich #vertrieb zusammenfassen lassen. Private und geteilte nur bei Mitgliedschaft dort oder in Ihrer Einzel-DM sehen und lesen. Kanal in DMs nennen. Aufgaben ebenso, für andere Kanäle nur mit verifiziertem Ersteller. In Ihrer DM mit Waka kann Waka frühere Unterhaltungen dort nachschlagen, etwa den Bericht vom letzten Monat. Keine DMs oder Gruppen-DMs für Aufgaben.
8. Bei DM-Aufträgen Empfänger und Text prüfen, bei gleichen Namen Handles nutzen. Andere Vollmitglieder sehen Ihren Namen. Eigene DMs und bestätigte Weiterleitung von Antworten möglich. Keine Kanalsuche oder Kollegen-DMs aus Slack Connect, Gast- oder ungeprüften Räumen. Dort nur interaktiv lokalen Verlauf lesen. Fremde DMs bleiben privat.

Trennen in Chat-Apps oder Deinstallation stoppt Antworten und leert den Cache (max. 30 Tage). Ohne Neuverbindung löscht Waka Chats, Auslöser, Kanalgedächtnis und reine Slack-Mitglieder binnen 14 Werktagen. Workspace-Wechsel ebenso, außer Chats mit Konsolenzugang.

## Grenzen

- Eindeutige @Namen benachrichtigen ggf. intern. In DMs, Vorschauen und Slack Connect nur Text.
- DMs nutzen persönliche und Teamressourcen, geprüfte interne Räume Teamdateien, Aufgaben, Docs, MCP und Skills. Ohne **Teamkonten in Slack-Kanälen** (unter Chat-Apps oder im Chat) dort nur [Privatkonten](connected-accounts.md) des Fragenden, auch externe Teamkonten aus. Antworten ggf. öffentlich.
- Slack Connect, Gast- und ungeprüfte Räume standardmäßig mit temporären Dateien. Entwürfe, Dateien und neue Docs binnen 24 Stunden per DM prüfen. Posts machen neue Docs per Link öffentlich. Änderungen erneut prüfen. Ablehnen verwirft Entwurf und unveränderte neue Docs.
- Erst altes Team trennen, erneut versuchen oder Webchat nutzen.
- Nur Vollmitglieder im Team können in verfolgten Threads ohne Erwähnung antworten. Waka ignoriert Bots. [Vertretung](proactive-updates.md) hat Vorrang.
- Bei offener Freigabe, Antwort oder Anmeldung Änderungen ohne @Waka anfordern. Zur Freigabe klicken Sie oder erwähnen nur @Waka. Ohne Erwähnung gibt Ihre Antwort nichts frei.
- Reiner Slack-Zugang bietet Team- und Kanalgedächtnis, keine Konsole, Adminrolle oder persönliche Erinnerung. Slack-Anmeldung bei Waka gibt regulären Zugang. Gäste brauchen Admineinladung und passende verifizierte E-Mail.
- Admins pausieren Slack Connect oder erlauben Teamressourcen. Antworten und Posts standardmäßig per DM prüfen. Nur als **Extern** markierte Teamkonten, [APIs](custom-integrations.md) und [MCP-Server](custom-mcp-servers.md) (Standard aus). Keine Privatkonten oder Verbindung und Trennung im Chat.
- **Posten und hier nicht mehr fragen** oder die Bitte eines Admins im Direktchat beendet Prüfungen auch nach Umbenennung. Andere Freigaben bleiben.
- **+ Extern** aktiviert automatische Antworten. Externe nutzen erlaubte Teamtools und Guthaben, bestätigen, veröffentlichen Docs, pflegen Team- und Kanalgedächtnis und verwalten Teamaufgaben ohne Platz, Konsole oder Privatkonten.
- Zugriffshinweise meist privat. Bei öffentlicher Anzeige erste Ablehnung pro Thread öffentlich, dann 10 Minuten privat.

## Häufige Irrtümer

Einzel-DMs, Externe und Räume nur mit Privatkonten trennen Sitzungen pro Person. Nur Anfragende entscheiden. Fehlt der Gruß, hat Slack Waka eventuell nicht benachrichtigt.
