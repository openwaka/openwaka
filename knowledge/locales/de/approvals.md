---
id: approvals
title: Freigaben
summary: Einige Aktionen warten auf Ihre Freigabe, bevor Waka sie ausführt. Sie geben im Chat frei oder lehnen ab, und geplante Läufe geben nie von selbst frei.
source: 867ad4d93b43
---

## Überblick

Bei Ablehnung entfällt die Aktion. Waka fragt vor:

- jeder Slack-DM, um die Sie bitten, auch an Sie selbst und bei Antworten. Vorschau und Empfänger prüfen.
- [Slack-Kanal erstellen, beitreten oder einladen](slack-channel-management.md).
- Änderungen durch Admins im Chat an [Stil und Anweisungen](personalization-and-brand-kit.md), [Einstellungen](change-settings-in-chat.md) oder Einladungen.
- Versand, Weiterleitung, Posts, Rundsendungen, Einladungen, Freigaben, Zahlungsanfragen, Steuerbelegen (NF-e, NFS-e), Löschen und Kalenderänderungen mit Gästen oder Meldungen in verbundenen Apps (Standard).
- Änderungen an Tool-Rechten im Chat sowie beim Umbenennen oder Trennen von Konten, bei Änderungen am Kontozugriff oder an den [Werbekonten](ad-campaigns.md) oder [Social-Media-Konten](social-media.md) des Teams.
- [API](custom-integrations.md)-Methoden auf Fragen und allen Schreibzugriffen in externen Slack-Kanälen. MCP fragt außer bei als schreibgeschützt markierten Tools.
- Im Pilotversuch einem Schritt, der etwas auf einer [Website](use-websites.md) ändert, und dem ersten Schritt auf einer Website, auf der Sie sich angemeldet haben.
- Aufgabenplanung außer persönlichen Einzelaufgaben für diesen Chat binnen 7 Tagen ohne eigenes AIsa-Budget bei unter 5 aktiven Einzelaufgaben.
- Änderungen im Chat an Auftrag, Zeitplan, Sichtbarkeit oder Slack-Kanal, Fortsetzen, AIsa-Budget aktivieren oder erhöhen. Pausieren, Umbenennen und Senken gehen direkt.
- Endgültigem Abbruch oder Sofortstart einer Aufgabe.
- Öffentliche Docs aktualisieren (Version prüfen, Link sofort aktuell), [Docs](online-docs.md) umbenennen, wiederherstellen, löschen oder den Zugriff einschränken (Warnung bei öffentlichen Links).
- [Live-Daten](sites.md) hinzufügen oder ändern. Felder und Personen mit Zugriff prüfen.
- Daten über 0,30 USD je Anfrage (Standard) oder Chat-/Aufgabenbudget. Bei möglicher Überschreitung der Schätzung erscheint ein Hinweis. Einmal freigeben, ablehnen oder Chatbudget für 7 Tage setzen. Budgetänderungen im Chat immer bestätigen.
- [Ereignisregeln](event-triggers.md) im Chat erstellen, ändern, fortsetzen, live testen oder löschen.

Nach 15 Minuten meist **Freigeben** oder **Stoppen** in Team-, sonst Kontosprache. Kostenlimits sind optional. Geplante Läufe stoppen ohne Nachfrage. Konto und Umfang prüfen. Wechsel oder Neuverbindung hebt offene Freigaben auf.

## Verfügbarkeit und Voraussetzungen

Nur wer anfragt, entscheidet. Nutzen Sie die Schaltfläche oder tippen Sie die genaue Beschriftung oder Nummer ein. Bei mehreren Anfragen wählen Sie die passende Karte.

- Im Web stehen die Schaltflächen unter der Antwort. Nach Auswahl oder neuer Nachricht sind sie gesperrt. Offene Anfragen erscheinen nach Verbindungsabbruch erneut.
- WhatsApp zeigt Tasten oder eine nummerierte Liste, iMessage immer eine Liste.
- Telegram-Tasten gelten nur im verknüpften Privatchat für die jeweilige Anfrage.
- Slack: Auch berechtigte Externe entscheiden selbst. Sprechen Sie nur Waka an. [Slack Connect](channel-slack.md) schickt Antworten und Posts ohne Automatik als DM zur Prüfung. Nur der Empfänger entscheidet binnen 24 Stunden. Zustimmung sendet Entwurf und Dateien ans angegebene Ziel und macht neue Docs per Link öffentlich. Änderungen erneut prüfen. Ablehnen verwirft Entwurf und unveränderte neue Docs.

## Verwendung

Bei einer Aktion können Sie im ursprünglichen Chat frei antworten. „Ja, so abschicken“ kann genau diese Aktion einmal freigeben. „Ja, aber um 15 Uhr“ führt zu einer neuen Karte. Fragen, Zögern, Ablehnung oder ein Themenwechsel geben nichts frei. Für Browserschritte, mehr Zeit, automatische Freigaben und neue Budgets nutzen Sie die Kartenoptionen.

In gemeinsamen Slack-Threads können andere nicht für Sie zustimmen. In verfolgten Threads können Sie Änderungen ohne @Waka anfordern. Zur Freigabe klicken Sie oder erwähnen nur @Waka. Antworten ohne Erwähnung, Nachrichten an andere, `!stop` und `!mute` geben nichts frei.

Im [Teams-Pilotprojekt](channel-teams.md) erhalten Sie Anmelde- und Freigabekarten, auch für [Nachrichten an andere Orte](teams-other-rooms.md), im privaten Chat. Schreiben Sie Waka dort, wenn eine Karte fehlt. In der Vorschau für externe Unterhaltungen können Sie den Entwurf dort innerhalb von 24 Stunden zum Teilen freigeben.

## Grenzen

- Geplante Aufgaben stoppen bei Rückfragen oder nötiger Freigabe. Fordern Sie die Aktion im Chat an. Bezahlte AIsa-Abfragen im vorab genehmigten Aufgabenbudget sind ausgenommen.
- Ein geplanter Lauf kann seine eigene persönliche Aufgabe weiterhin ohne Freigabe abbrechen oder eine einmalige Aufgabe nach hinten verschieben (bis zu 3 Mal innerhalb von 7 Tagen, ohne ausdrückliches AIsa-Budget).
- Waka lehnt rohe codierte Nachrichten, Header oder Zugangsdaten in Freigabevorschauen ab. Geben Sie Empfänger und Inhalt ausdrücklich an.
- Bei 2 bis 20 Aktionen pro Konto sehen Sie je eine Zeile, bei E-Mails Empfänger, Betreff und Vorschau. Im Web, in Slack oder auf Karten im Teams-Pilotprojekt ankreuzen, in Telegram Nummern antippen, in WhatsApp und iMessage mit Nummern, ALL oder NONE antworten. Nur die Auswahl wird gesendet. Waka meldet Ausfälle und übersprungene Einträge. Läuft die Anmeldung ab, stoppt der Versand. Änderungen brauchen eine neue Freigabe. Bei Einzel- und Sammelversand sehen Sie den ganzen Text, sofern er passt. Ist ein Auszug gekennzeichnet, fragen Sie vor der Freigabe bei Bedarf nach dem vollständigen Text.
- Ihre bestehenden Zugriffsrechte gelten auch nach der Freigabe.
- Wakas eigene [Prüfungsnachrichten und Vertretungsantworten](proactive-updates.md) in Slack kommen ohne Freigabe.

## Häufige Irrtümer

- Standardmäßig läuft das Speichern eines Entwurfs automatisch. Vor dem Versand fragt Waka.
- „Ein Kollege kann meine Anfrage freigeben.“ Nur die Person, die gefragt hat, kann sie beantworten.
- **Dieses Tool immer genehmigen** führt die Aktion aus und aktiviert Auto für dieses Tool auf diesem Konto. Nur wer das Konto verwaltet, sieht die Option bei Einzelanfragen in internen Chats im Web, in Slack, Telegram, WhatsApp oder in privaten Teams-Chats. Ändern Sie dies unter [Tools](connected-accounts.md).
- „Meine geplante Aufgabe wartet, bis ich freigebe.“ Sie wird stattdessen abgelehnt. Fordern Sie die Aktion im Chat an.
