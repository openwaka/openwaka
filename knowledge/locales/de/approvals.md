---
id: approvals
title: Freigaben
summary: Einige Aktionen warten auf Ihre Freigabe, bevor Setall sie ausführt. Sie geben im Chat frei oder lehnen ab. Geplante Automatisierungen können auch in Ihrem privaten Chat fragen.
---

## Überblick

Setall erledigt [worum Sie eindeutig bitten](approval-modes.md) ohne Karte, wenn es im Unternehmen bleibt und sich rückgängig machen lässt. Ist es nicht sicher, bittet eine Karte um Ihre Freigabe. Bei Ablehnung entfällt die Aktion. Das gilt für:

- Slack-DMs, auch an Gruppen und an Sie selbst, und Ihre [Antwort](channel-slack.md) auf eine DM-Frage aus dem Team. Empfänger und Text prüfen.
- [Slack-Kanäle erstellen, ihnen beitreten, sie verlassen oder archivieren, das Thema ändern oder Personen einladen oder entfernen](slack-channel-management.md).
- Änderungen durch Admins im Chat an [Stil und Anweisungen](personalization-and-brand-kit.md), [Einstellungen](change-settings-in-chat.md) oder Einladungen.
- Versand, Weiterleitung, Löschen, Überschreiben in [SharePoint](sharepoint.md) und Kalenderänderungen mit Gästen oder Meldungen in verbundenen Apps.
- Konten umbenennen oder mit bestimmten Kollegen teilen.
- Änderungen über [eigene APIs](custom-integrations.md) und [MCP-Tools](custom-mcp-servers.md), die etwas ändern können.
- [Automatisierungen bei einem Ereignis](event-triggers.md) ändern oder fortsetzen.
- [Geplante Automatisierungen](scheduled-tasks.md) ändern, verschieben, fortsetzen, sofort ausführen oder Ergebnisse erneut senden.
- Ein [Doc](online-docs.md) umbenennen oder ändern, wer im Team es öffnen kann.

Immer eine Freigabe brauchen:

- Posts, Rundsendungen, Teilen, Zahlungen, Erstattungen, Käufe und Steuerbelege (NF-e, NFS-e) in verbundenen Apps, sofern das Tool nicht auf Auto steht.
- Tool-Rechte, externe Fragen in Slack, das Trennen oder Verlassen von Konten, das Teilen mit allen und Änderungen an [Werbe-](ad-campaigns.md) oder [Social-Media-Konten](social-media.md) des Teams. Externe Fragen nutzen Team-Guthaben und freigegebene Tools. Antworten erscheinen ohne Prüfung für alle im Kanal.
- API-Methoden auf Fragen, alle Schreibzugriffe in externen Slack-Kanälen und MCP-Tools auf Fragen oder, ohne Einstellung, mit der Kennzeichnung „destruktiv“.
- Änderungen auf [Websites](use-websites.md) und der erste Schritt nach Anmeldung.
- Geplante Automatisierungen endgültig abbrechen, Sichtbarkeit ändern, Schritte vorab freigeben oder Ausgaben erhöhen. Neue mit eigenem Budget brauchen immer eine Freigabe.
- Ändern, Verschieben, Fortsetzen, Sofortstart oder erneutes Senden bei positivem AIsa-Budget sowie Sofortstart, erneutes Senden oder Beibehalten freigegebener Schritte. Externe Ziele erfordern immer eine Freigabe.
- Automatisierungen bei einem Ereignis außer [Seitenbeobachtungen](watch-pages.md) erstellen, live testen oder löschen sowie jedes Skript darin.
- 10 oder mehr Personen oder jemanden außerhalb des Unternehmens einladen und einen [eingereichten Skill](skill-submissions.md) veröffentlichen.
- Einen [externen Skill](skills.md) aus einer ZIP-Datei, einem Ordner oder einem öffentlichen Repository installieren. Auch bei automatischer Freigabe muss ein Admin die Vorschau prüfen und bestätigen.
- Ein öffentliches Doc aktualisieren oder ein Doc öffentlich machen (Link sofort aktuell), eine Version wiederherstellen oder ein Doc löschen.
- [Live-Daten](sites.md) hinzufügen oder ändern. Felder und Personen mit Zugriff prüfen.
- Eine [Website mit Anmeldung](sites-with-sign-in.md) veröffentlichen oder ändern, Daten ändern, Kunden hinzufügen oder entfernen.
- Daten über 0,30 USD je Anfrage (Standard) oder über dem Chat- oder Laufbudget. Setall warnt vor Mehrkosten. Einmal freigeben, ablehnen oder ein Chatbudget für 7 Tage setzen. Budgetänderungen immer bestätigen.

Im Chat nach meist 25 Minuten **Freigeben** oder **Stoppen** wählen (Team-, sonst Kontosprache). Kostenlimits sind optional. Konto und Umfang prüfen. Kontowechsel oder Neuverbindung hebt offene Freigaben auf.

Läuft Ihre [Automatisierung](scheduled-tasks.md) im selben privaten Chat im Web, in WhatsApp, Telegram oder Slack, liest Setall neue Nachrichten mit. Bitten Sie nach dem Lauf erneut um andere Aktionen, die eine Freigabe brauchen.

Nur wer die Automatisierung erstellt hat, kann mit **Fortsetzen** die volle Zeit erneut nutzen. Bei **Hier aufhören**, nach 24 Stunden ohne Antwort oder ohne sichere Rückfrage sendet Setall die Ergebnisse und nennt Lücken. Andere Nachrichten im selben Chat bei offener Karte beenden den Lauf. Dann antwortet Setall. In Gruppen und iMessage entfällt die Karte.

## Verfügbarkeit und Voraussetzungen

Nur wer anfragt, entscheidet. Über [eingereichte Skills](skill-submissions.md) entscheidet jeder Admin. Klicken oder genaue Beschriftung bzw. Nummer der passenden Karte eingeben. Bei einer Nummer nur die Ziffern eingeben, zum Beispiel `1` ohne Punkt.

- Web: Tasten unter der Antwort sperren nach Wahl oder neuer Nachricht. Offene Karten erscheinen nach Neuverbindung erneut. Karten zu [Google-Kommentaren](google-comments.md) bleiben offen: nur per Klick.
- WhatsApp zeigt Tasten oder eine nummerierte Liste, iMessage immer eine Liste. Bei [E-Mail](channel-email.md) antworten Sie mit einer Nummer, `approve` oder `deny` oder öffnen den Link.
- Telegram-Tasten gelten nur im verknüpften Privatchat für die jeweilige Anfrage.
- Slack: Auch berechtigte Externe entscheiden selbst. Sprechen Sie nur Setall an. Antworten und Posts in [Slack Connect](channel-slack.md) prüfen Sie ohne Automatik im internen Thread, in dem Sie gefragt haben, oder binnen 24 Stunden [in Ihrer DM](slack-notices.md). Zustimmung sendet Entwurf und Dateien ans angegebene Ziel und macht neue Docs per Link öffentlich. Änderungen erneut prüfen. Ablehnen verwirft Entwurf und unveränderte neue Docs.

## Verwendung

Wenn eine einzelne Aktion auf Ihre Freigabe wartet, können Sie zuerst fragen „Wer bekommt die Nachricht?“. Setall antwortet, ohne die Nachricht zu senden. Falls Ihre Entscheidung noch nötig ist, nutzen Sie die neue Karte oder die nummerierte Liste unter der Antwort. Die alten Schaltflächen sind nicht mehr aktiv.

Für eine Aktion im selben Chat kann „Ja, so abschicken“ einmal gelten. „Ja, aber um 15 Uhr“ führt zu einer neuen Karte. Fragen, Zögern, Ablehnung und Themenwechsel geben nichts frei. Für Browserschritte, mehr Zeit, Auto und neue Budgets die Karte nutzen.

Sagen Sie „Ich möchte das erst freigeben“, zeigt Setall auch für Aktionen verbundener Apps eine Karte, die sonst direkt laufen.

Wenn Setall den Inhalt eines Gmail-Anhangs kennt, zeigt die Karte seinen Namen und seine Größe. Ändert sich die Datei, ist eine neue Freigabe nötig.

In Slack-Threads können Kollegen nicht für Sie zustimmen. Änderungen gehen in verfolgten Threads ohne @Setall. Zum Freigeben klicken oder nur @Setall erwähnen. Antworten an andere, `!stop` und `!mute` gelten nie.

In [Teams](channel-teams.md) erscheinen Freigaben, auch für [andere Chats](teams-other-rooms.md), im internen Gruppenchat oder Kanal, in dem Sie gefragt haben. Alle dort können sie lesen, aber nur Sie können antworten. Sonst kommen sie per DM. Fehlende Karten dort anfordern und externe Entwürfe binnen 24 Stunden freigeben.

## Grenzen

- Automatisierungen stoppen bei Anmeldung und überspringen freigabepflichtige Aktionen. Im Chat erneut fragen. Geplante Automatisierungen dürfen [Schritte ausführen, die Sie vorab oder auf Nachfrage freigeben](automation-approvals.md), und bezahlte AIsa-Abfragen im genehmigten Budget nutzen.
- Ohne Freigabe kann ein geplanter Lauf die eigene persönliche Automatisierung abbrechen oder eine einmalige verschieben (bis zu 3 Mal in 7 Tagen ohne eigenes AIsa-Budget).
- Keine codierten Rohmails, Header oder Zugangsdaten. Empfänger und Text angeben, bei Auszügen in Slack **Alles ansehen** wählen oder Volltext anfordern.
- In privaten Chats in WhatsApp, iMessage, Telegram und Teams kommen Angaben verbundener Apps, die nicht auf die Karte passen, etwa viele Empfänger, vorher in bis zu sechs nummerierten Nachrichten. Antworten Sie erst nach der Karte. Längere Listen gehen in den Web-Chat. Langer Nachrichtentext wird nur gekürzt.
- Bei 2–20 Aktionen pro Konto im Web, in Slack oder in Teams auswählen, in Telegram Nummern antippen, in WhatsApp, iMessage oder per E-Mail Nummern, ALL oder NONE senden. Setall meldet Fehler und Auslassungen. Läuft der Zugang ab, stoppt Setall. Änderungen erneut bestätigen.
- GitHub je Repository prüfen (Pfade, Branch, Commit-Text, Ersetzungen, Löschungen). Inhalte ausgeblendet. Ein Commit je gewählter Datei.
- Freigaben erweitern keine Rechte.
- Setalls eigene [Prüfungsnachrichten und Vertretungsantworten](proactive-updates.md) kommen ohne Freigabe.

## Häufige Irrtümer

- **Dieses Tool immer genehmigen** aktiviert Auto für Kontoverwalter bei Einzelaktionen im Web, Slack, Telegram, WhatsApp, iMessage und Teams. In internen Slack-Threads bestätigen nur Sie den Erstzugriff je Privatkonto, auch Lesen mit Auto, außer Sie haben es dort verbunden. Alle sehen das Ergebnis. [Rechte](connected-accounts.md) privat ändern.
