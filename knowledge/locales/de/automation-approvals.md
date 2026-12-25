---
id: automation-approvals
title: Schritte einer Automatisierung vorab freigeben
summary: Einmal freigeben, dann sendet, teilt oder aktualisiert eine geplante Automatisierung bei jedem Lauf. Was vorab möglich ist, was nicht und was die Freigabe beendet.
source: 012580455952
---

## Überblick

Während eine [geplante Automatisierung](scheduled-tasks.md) läuft, ist niemand da, der einen Schritt freigibt. Sie können Schritte in einer verbundenen App einmalig freigeben, wenn Sie die Automatisierung erstellen oder ändern. Die Karte enthält dann den Abschnitt „Nach der Freigabe führt diese Aufgabe Folgendes aus, ohne erneut zu fragen“. Er nennt für jeden Schritt die App, das Konto, was gleich bleibt und was Waka bei jeder Ausführung ausfüllt.

Freigeben können Sie:

- Eine E-Mail oder Chatnachricht an die auf der Karte genannten Empfänger senden oder weiterleiten oder in einer Mail- oder Chatunterhaltung antworten.
- Genannte Gäste zu einem Kalendertermin oder einer Buchung hinzufügen.
- Eine Datei oder einen Ordner mit den auf der Karte genannten Personen teilen. Eine andere Datei je Lauf ist nur bei genannten Personen oder Ihrer Organisation möglich, nicht bei einem Link, den alle öffnen können.
- Den Inhalt einer bestimmten Tabelle, Seite, Datei oder eines bestimmten Eintrags aktualisieren.

Die Freigabe gilt nur für diese Automatisierung und dieses Konto. Im Chat fragt Waka weiterhin nach.

## Verfügbarkeit und Voraussetzungen

- Bitten Sie Waka im Web-Chat, in Ihrem verknüpften WhatsApp, Telegram oder iMessage oder in einem internen Chat in Slack oder Teams. Auf der Seite Automatisierungen lassen sich keine freigegebenen Schritte hinzufügen.
- Eine persönliche Automatisierung nutzt Ihre Konten, eine des Teams nur [Teamkonten](connected-accounts.md). Bei einer persönlichen kann nur die Person Schritte freigeben, die sie erstellt hat.
- Wurde ein Tool bewusst auf **Fragen** gestellt, kann es hier nur freigeben, wer das Konto verwaltet.

## Verwendung

1. Sagen Sie, was bei jedem Lauf passieren soll und wer es bekommt, zum Beispiel „Sende jeden Montag um 9 Uhr die Verkaufsübersicht von meinem Gmail-Konto an anna@example.com“ oder „Trage jeden Abend die Bestellungen des Tages in die Tabelle Verkauf ein“.
2. Prüfen Sie auf der Karte das Konto, die Empfänger oder die Datei und die Teile, die Waka ausfüllt. Wählen Sie dann **Freigeben**.
3. Freigegebene Schritte sehen Sie später mit der Frage „Was dürfen meine Automatisierungen ohne Rückfrage tun?“
4. Um eine Freigabe zurückzunehmen, schreiben Sie „Entferne die freigegebenen Schritte aus meinem Wochenbericht“. Die Automatisierung bleibt bestehen.

## Grenzen

- Nie vorab: löschen, leeren, verschieben oder absagen, Zahlungen, Werbeausgaben, Rechnungen, öffentliche Beiträge und Antworten, Mitglieder und Rollen, mehrere Elemente auf einmal, [eigene APIs](custom-integrations.md), [eigene MCP-Tools](custom-mcp-servers.md) sowie Werbe- und Social-Media-Tools.
- Bis zu 10 Schritte pro Automatisierung. Empfänger und das zu ändernde Element bleiben fest.
- Ein Schritt, der nicht auf der Liste steht oder davon abweicht, wird weiterhin übersprungen. Waka nennt ihn im Ergebnis, und Sie können ihn im Chat anfordern.
- Diese Änderungen beenden eine Freigabe: eine neue Anweisung oder Sichtbarkeit, ein neuer Zeitplan oder ein neues Ziel durch eine andere Person und das Abbrechen. Ändern Sie die Anweisung im Chat, kann Waka die Schritte auf der neuen Karte wieder aufführen. Eine Kopie beginnt ohne Freigaben.
- Sie gilt auch nicht mehr, wenn das Konto getrennt oder neu verbunden wird, das Tool auf **Aus** steht oder die freigebende Person das Team verlässt oder den Zugriff auf das Konto verliert.
- Pausieren, Umbenennen oder ein Zeitplan, den Sie selbst ändern, lassen sie bestehen.
- WhatsApp zeigt nur kurze Karten. Passt Ihre nicht, wird nichts gespeichert. Fragen Sie im Web-Chat oder speichern Sie die Automatisierung ohne diese Schritte.
- Nicht für [durch ein Ereignis gestartete Automatisierungen](event-triggers.md), Ziele, Anfragen in Google-Kommentaren oder Chats mit Personen außerhalb Ihres Teams.

## Häufige Irrtümer

- Ein Tool auf **Auto** zu stellen reicht weiter: Es gilt für alle Chats und Automatisierungen mit diesem Konto. Ein freigegebener Schritt gilt für eine einzige Automatisierung.
- Schritte, die ohnehin ohne Rückfrage laufen, stehen nicht auf der Karte.
