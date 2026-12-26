---
id: approvals
title: Freigaben
summary: Einige Aktionen warten auf Ihre Freigabe, bevor Waka sie ausführt. Sie geben im Chat frei oder lehnen ab. Geplante Automatisierungen können auch in Ihrem privaten Chat fragen.
source: da29df7f0603
---

## Überblick

Bei Ablehnung entfällt die Aktion. Im Modus [Autonom](approval-modes.md) können gewünschte Slack-Nachrichten, Kanaländerungen, viele Teameinstellungen, Änderungen über eigene APIs und einige Doc-Änderungen ohne Karte laufen. Waka fragt vor:

- jeder Slack-DM, um die Sie bitten, auch an Gruppen und an Sie selbst. Vorschau und alle Empfänger prüfen.
- Ihrer [Antwort](channel-slack.md) auf eine DM-Frage aus dem Team, ob im Thread oder privat.
- [Slack-Kanäle erstellen, ihnen beitreten, sie verlassen oder archivieren, das Thema ändern oder Personen einladen oder entfernen](slack-channel-management.md).
- Änderungen durch Admins im Chat an [Stil und Anweisungen](personalization-and-brand-kit.md), [Einstellungen](change-settings-in-chat.md) oder Einladungen. Externe Fragen in Slack nutzen Team-Guthaben und freigegebene Tools. Antworten erscheinen ohne Prüfung für alle im Kanal.
- Versand, Weiterleitung, Posts, Rundsendungen, Einladungen, Freigaben, Zahlungen, Erstattungen, Käufen, Steuerbelegen (NF-e, NFS-e), Löschen, Überschreiben in [SharePoint](sharepoint.md) und Kalenderänderungen mit Gästen oder Meldungen in verbundenen Apps ([Modus Standard](approval-modes.md)).
- Änderungen an Tool-Rechten im Chat, Kontonamen, Zugriff und [Werbe-](ad-campaigns.md) oder [Social-Media-Konten](social-media.md) des Teams sowie dem Trennen von Konten.
- [API](custom-integrations.md)-Methoden auf Fragen und allen Schreibzugriffen in externen Slack-Kanälen. Standardmäßig bei [MCP-Tools](custom-mcp-servers.md) ohne Schreibschutz oder mit der Kennzeichnung „destruktiv“.
- Änderungen auf [Websites](use-websites.md) und dem ersten Schritt nach Anmeldung.
- Neuen Automatisierungen, die auf ein Ereignis reagieren, außerhalb dieses Chats posten, ein AIsa-Budget oder vorab freigegebene Schritte haben, und [einigen weiteren](scheduled-tasks.md).
- Änderungen im Chat an Auftrag, Zeitplan, Sichtbarkeit oder Slack-Kanal, Fortsetzen, AIsa-Budget aktivieren oder erhöhen. Pausieren, Umbenennen und Senken gehen direkt.
- Endgültigem Abbruch oder Sofortstart einer Automatisierung und erneutem Senden eines gespeicherten Ergebnisses.
- Öffentliche Docs aktualisieren (Version prüfen, Link sofort aktuell), [Docs](online-docs.md) umbenennen, wiederherstellen, löschen oder den Zugriff ändern (Warnung bei öffentlichen Links).
- [Live-Daten](sites.md) hinzufügen oder ändern. Felder und Personen mit Zugriff prüfen.
- Eine [Website mit Anmeldung](sites-with-sign-in.md) veröffentlichen oder ändern, Daten ändern, Kunden hinzufügen oder entfernen.
- Daten über 0,30 USD je Anfrage (Standard) oder über dem Chat- oder Laufbudget. Waka warnt vor Mehrkosten. Einmal freigeben, ablehnen oder ein Chatbudget für 7 Tage setzen. Budgetänderungen immer bestätigen.
- [Automatisierungen bei einem Ereignis](event-triggers.md) im Chat erstellen, ändern, fortsetzen, live testen oder löschen.

Im Chat nach meist 25 Minuten **Freigeben** oder **Stoppen** wählen (Team-, sonst Kontosprache). Kostenlimits sind optional. Konto und Umfang prüfen. Kontowechsel oder Neuverbindung hebt offene Freigaben auf.

Läuft Ihre [Automatisierung](scheduled-tasks.md) im selben privaten Chat im Web, in WhatsApp, Telegram oder Slack, liest Waka neue Nachrichten mit. Bitten Sie nach dem Lauf erneut um andere Aktionen, die eine Freigabe brauchen.

Nur wer die Automatisierung erstellt hat, kann mit **Fortsetzen** die volle Zeit erneut nutzen. Bei **Hier aufhören**, nach 24 Stunden ohne Antwort oder ohne sichere Rückfrage sendet Waka die Ergebnisse und nennt Lücken. Andere Nachrichten im selben Chat bei offener Karte beenden den Lauf. Dann antwortet Waka. In Gruppen und iMessage entfällt die Karte.

## Verfügbarkeit und Voraussetzungen

Nur wer anfragt, entscheidet. Über [eingereichte Skills](skill-submissions.md) entscheidet jeder Admin. Klicken oder genaue Beschriftung bzw. Nummer der passenden Karte eingeben.

- Web: Tasten unter der Antwort sperren nach Wahl oder neuer Nachricht. Offene Karten erscheinen nach Neuverbindung erneut. Karten zu [Google-Kommentaren](google-comments.md) bleiben offen: nur per Klick.
- WhatsApp zeigt Tasten oder eine nummerierte Liste, iMessage immer eine Liste.
- Telegram-Tasten gelten nur im verknüpften Privatchat für die jeweilige Anfrage.
- Slack: Auch berechtigte Externe entscheiden selbst. Sprechen Sie nur Waka an. Antworten und Posts in [Slack Connect](channel-slack.md) prüfen Sie ohne Automatik im internen Thread, in dem Sie gefragt haben, oder binnen 24 Stunden [in Ihrer DM](slack-notices.md). Zustimmung sendet Entwurf und Dateien ans angegebene Ziel und macht neue Docs per Link öffentlich. Änderungen erneut prüfen. Ablehnen verwirft Entwurf und unveränderte neue Docs.

## Verwendung

Für eine Aktion im selben Chat kann „Ja, so abschicken“ einmal gelten. „Ja, aber um 15 Uhr“ führt zu einer neuen Karte. Fragen, Zögern, Ablehnung und Themenwechsel geben nichts frei. Für Browserschritte, mehr Zeit, Auto und neue Budgets die Karte nutzen.

Sagen Sie „Ich möchte das erst freigeben“, zeigt Waka auch für Aktionen verbundener Apps eine Karte, die sonst direkt laufen.

In Slack-Threads können Kollegen nicht für Sie zustimmen. Änderungen gehen in verfolgten Threads ohne @Waka. Zum Freigeben klicken oder nur @Waka erwähnen. Antworten an andere, `!stop` und `!mute` gelten nie.

Im [Teams-Pilotprojekt](channel-teams.md) erscheinen Freigaben, auch für [andere Chats](teams-other-rooms.md), im internen Gruppenchat oder Kanal, in dem Sie gefragt haben. Alle dort können sie lesen, aber nur Sie können antworten. Sonst kommen sie per DM. Fehlende Karten dort anfordern und externe Entwürfe binnen 24 Stunden freigeben.

## Grenzen

- Automatisierungen stoppen bei Anmeldung und überspringen freigabepflichtige Aktionen. Im Chat erneut fragen. Geplante Automatisierungen dürfen [Schritte ausführen, die Sie vorab oder auf Nachfrage freigeben](automation-approvals.md), und bezahlte AIsa-Abfragen im genehmigten Budget nutzen.
- Ohne Freigabe kann ein geplanter Lauf die eigene persönliche Automatisierung abbrechen oder eine einmalige verschieben (bis zu 3 Mal in 7 Tagen ohne eigenes AIsa-Budget).
- Keine codierten Rohmails, Header oder Zugangsdaten. Empfänger und Text angeben, bei Auszügen in Slack **Alles ansehen** wählen oder Volltext anfordern.
- In privaten Chats in WhatsApp, iMessage, Telegram und Teams kommen Angaben verbundener Apps, die nicht auf die Karte passen, etwa viele Empfänger, vorher in bis zu sechs nummerierten Nachrichten. Antworten Sie erst nach der Karte. Längere Listen gehen in den Web-Chat. Langer Nachrichtentext wird nur gekürzt.
- Bei 2–20 Aktionen pro Konto im Web, Slack oder Teams auswählen, in Telegram Nummern antippen, in WhatsApp oder iMessage Nummern, ALL oder NONE senden. Waka meldet Fehler und Auslassungen. Läuft der Zugang ab, stoppt Waka. Änderungen erneut bestätigen.
- GitHub je Repository prüfen (Pfade, Branch, Commit-Text, Ersetzungen, Löschungen). Inhalte ausgeblendet. Ein Commit je gewählter Datei.
- Freigaben erweitern keine Rechte.
- Wakas eigene [Prüfungsnachrichten und Vertretungsantworten](proactive-updates.md) in Slack kommen ohne Freigabe.

## Häufige Irrtümer

- Im Modus Standard fragt Waka erst beim Versand von Entwürfen.
- **Dieses Tool immer genehmigen** aktiviert Auto für Kontoverwalter bei Einzelaktionen im Web, Slack, Telegram, WhatsApp und privaten Teams-Chat. In internen Slack-Threads bestätigen nur Sie den Erstzugriff je Privatkonto, auch Lesen mit Auto, außer Sie haben es dort verbunden. Alle sehen das Ergebnis. [Rechte](connected-accounts.md) privat ändern.
