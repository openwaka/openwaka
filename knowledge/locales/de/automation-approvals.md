---
id: automation-approvals
title: Schritte einer Automatisierung freigeben
summary: Eine geplante Automatisierung etwas senden, teilen oder ändern lassen. Geben Sie Schritte vorab frei oder auf der Karte, wenn ein Lauf fragt. Was beides abdeckt und was es beendet.
source: 5108aba1c0c8
---

## Überblick

Eine [geplante Automatisierung](scheduled-tasks.md) braucht für manche Schritte in einer verbundenen App Ihre Freigabe, zum Beispiel um eine E-Mail zu senden. Dafür gibt es zwei Wege.

**Wenn ein Lauf fragt.** Gehen die Ergebnisse in Ihren privaten Chat, schickt Waka dort während des Laufs eine Karte und wartet. Sie zeigt den Schritt, das Konto, die Empfänger und den Inhalt. Auch bestehende Automatisierungen fragen so. Wählen Sie:

- **Nur dieses Mal**: Waka führt den Schritt einmal aus.
- **Bei Aufgabe immer**: Auch spätere Läufe dürfen ihn ausführen, mit denselben Empfängern oder derselben Datei. Das gibt es bei Schritten, die sich auch vorab freigeben lassen, wenn sich die Automatisierung wiederholt. Nicht bei Antworten.
- **Nicht erlauben**: Waka überspringt den Schritt.

**Vorab.** Wenn Sie die Automatisierung erstellen oder ändern, enthält die Karte den Abschnitt „Nach der Freigabe führt diese Aufgabe Folgendes aus, ohne erneut zu fragen, eventuell mehrmals pro Ausführung“. Er nennt für jeden Schritt die App, das Konto, was gleich bleibt und was Waka bei jeder Ausführung ausfüllt.

Vorab freigeben können Sie:

- E-Mails an die Empfänger auf der Karte, zum Beispiel über Gmail oder Outlook, und Antworten auf eine Outlook-Nachricht oder in einer Gmail-Unterhaltung an den Empfänger auf der Karte.
- Nachrichten an einen Chat oder eine Nummer in Slack, Microsoft Teams, Telegram, WhatsApp, Feishu, Lark, WeCom, DingTalk oder Twilio.
- Dateien aus Google Drive oder SharePoint mit genannten Personen, einer Gruppe, einer Domain oder Ihrer Organisation teilen. Jeder Lauf darf eine andere Datei oder einen anderen Ordner teilen. Links, die alle öffnen können, sind nicht möglich.
- Neuer Inhalt in einer Datei in Google Sheets, Excel, OneDrive, SharePoint oder Google Drive, einer Notion-Seite, einem Dokument oder einer Tabelle in Feishu oder Lark oder einer Linear-Projektbeschreibung.
- Kommentare zu einem Linear-Ticket oder einer Notion-Seite sowie Termine in Feishu oder Lark mit festen Gästen.
- Zeilen in Google Sheets hinzufügen, Gmail-Entwürfe und neue Linear-Tickets, wenn diese Tools auf **Fragen** stehen. Nutzt Ihr Team den [Freigabemodus](approval-modes.md) Streng, gilt das auch für Zeilen und Tickets ohne diese Einstellung.

Die Freigabe gilt nur für diese Automatisierung und dieses Konto. Im Chat fragt Waka weiterhin nach.

## Verfügbarkeit und Voraussetzungen

- Ein Lauf fragt nur im privaten Chat der Person, die die Automatisierung erstellt hat: im Web, in WhatsApp, Telegram, einer Slack-Direktnachricht oder einem Einzelchat in Teams. Nur sie kann antworten. In Kanälen, Gruppen und iMessage wird der Schritt übersprungen.
- Für eine Freigabe vorab bitten Sie Waka im Web-Chat, in Ihrem verknüpften WhatsApp, Telegram oder iMessage oder in einem internen Chat in Slack oder Teams.
- Eine persönliche Automatisierung nutzt Ihre Konten, eine des Teams nur [Teamkonten](connected-accounts.md). Bei einer persönlichen kann nur die Person Schritte freigeben, die sie erstellt hat.
- Wer die Anweisung einer Automatisierung lesen kann, sieht auch ihre freigegebenen Schritte. Widerrufen können sie nur die Person, die sie erstellt hat, und Admins.
- Wurde ein Tool bewusst auf **Fragen** gestellt, kann es für spätere Läufe nur freigeben, wer das Konto verwaltet.

## Verwendung

1. Sagen Sie, was bei jedem Lauf passieren soll und wer es bekommt, zum Beispiel „Sende jeden Montag um 9 Uhr die Verkaufsübersicht von meinem Gmail-Konto an anna@example.com“ oder „Trage jeden Abend die Bestellungen des Tages in die Tabelle Verkauf ein“.
2. Prüfen Sie auf der Karte das Konto, die Empfänger oder die Datei und die Teile, die Waka ausfüllt. Wählen Sie dann **Freigeben**.
3. Um freigegebene Schritte später zu sehen, öffnen Sie die Automatisierung auf der Seite Automatisierungen. **Freigegebene Schritte** nennt jeden Schritt, wer ihn freigegeben hat und wann. Oder fragen Sie „Was dürfen meine Automatisierungen ohne Rückfrage tun?“
4. Um eine Freigabe zurückzunehmen, wählen Sie daneben **Widerrufen**. Um alle zu entfernen, schreiben Sie „Entferne die freigegebenen Schritte aus meinem Wochenbericht“. Die Automatisierung bleibt bestehen.

## Grenzen

- Nach 24 Stunden ohne Antwort überspringt Waka den Schritt, erledigt den Rest und sagt Ihnen das. Steht es auf der Karte, hat eine andere Nachricht von Ihnen dieselbe Wirkung.
- Ein Lauf fragt immer nur nach einem Schritt, höchstens fünfmal. Bleibt eine Karte unbeantwortet, fragt erst der nächste Lauf wieder.
- Waka wartet nie auf eine Karte, die es Ihnen nicht zeigen konnte, zum Beispiel in WhatsApp, wenn Ihre letzte Nachricht mehr als 24 Stunden her ist. Der Schritt wird übersprungen.
- Weiterleiten, Einladungen in Google Kalender und Outlook, Löschen, Verschieben, Zahlungen, Rechnungen und öffentliche Beiträge lassen sich nur einzeln freigeben, wenn ein Lauf fragt. Läufe überspringen mehrere Elemente auf einmal, [eigene APIs](custom-integrations.md), [eigene MCP-Tools](custom-mcp-servers.md) sowie Werbe- und Social-Media-Tools.
- Nutzt Ihr Team den Freigabemodus Manuell, können Sie nur **Nur dieses Mal** wählen, und früher freigegebene Schritte zählen nicht. Diese gelten in einem anderen Modus wieder, sofern keine Änderung der Automatisierung sie beendet hat.
- Bis zu 10 Schritte pro Automatisierung. Empfänger und das zu ändernde Element bleiben fest.
- Ein Lauf, der nicht fragen kann, überspringt Schritte, die nicht auf der Liste stehen. Waka nennt sie im Ergebnis, und Sie können sie im Chat anfordern.
- Diese Änderungen beenden eine Freigabe: eine neue Anweisung oder Sichtbarkeit, ein neuer Zeitplan oder ein neues Ziel durch eine andere Person und das Abbrechen. Ändern Sie die Anweisung im Chat, kann Waka die Schritte auf der neuen Karte wieder aufführen. Eine Kopie beginnt ohne Freigaben.
- Sie gilt auch nicht mehr, wenn das Konto getrennt oder neu verbunden wird, das Tool auf **Aus** steht oder die freigebende Person das Team verlässt oder den Zugriff auf das Konto verliert. Dasselbe gilt, wenn das Tool auf **Fragen** steht und diese Person das Konto nicht verwaltet.
- Pausieren, Umbenennen, sofortiges Ausführen oder ein Zeitplan, den Sie selbst ändern, lassen sie bestehen. Im Freigabemodus Manuell beendet eine Änderung des Zeitplans im Chat die Freigabe.
- Steht das Tool auf **Auto**, führen Läufe den Schritt auch nach dem Widerruf aus. Um das zu stoppen, stellen Sie das Tool in den [Tool-Berechtigungen des Kontos](connected-accounts.md) auf **Fragen** oder **Aus**.
- WhatsApp zeigt nur kurze Karten. Passt Ihre nicht, wird nichts gespeichert. Fragen Sie im Web-Chat oder speichern Sie die Automatisierung ohne diese Schritte.
- Nicht für [durch ein Ereignis gestartete Automatisierungen](event-triggers.md), Ziele, Anfragen in Google-Kommentaren oder Chats mit Personen außerhalb Ihres Teams.

## Häufige Irrtümer

- Ein Tool auf **Auto** zu stellen reicht weiter: Es gilt für alle Chats und Automatisierungen mit diesem Konto. Ein freigegebener Schritt gilt für eine einzige Automatisierung.
- Schritte, die ohnehin ohne Rückfrage laufen, stehen nicht auf der Karte.
