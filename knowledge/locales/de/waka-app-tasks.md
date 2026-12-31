---
id: waka-app-tasks
title: Automatisierungen, Aktivität und Ziele in der Waka-App
summary: Sehen Sie in der Waka-App, was wann läuft, legen Sie Automatisierungen an, bestimmen Sie, wer sie sieht, erledigen Sie Wartendes und verfolgen Sie Ihre Ziele.
---

## Überblick

[Die Waka-App](waka-app.md) hat neben Ihrem Chat und Ihren Aufträgen drei Seiten:

- **Automatisierungen** zeigt, was Waka zu festen Zeiten [von selbst tut](scheduled-tasks.md).
- **Aktivität** zeigt, [was auf Sie wartet](activity.md): Freigaben, Fragen, Teammitglieder, die ein Dokument sehen möchten, und Automatisierungen, die nicht fertig wurden.
- **Ziele** zeigt, [woran Waka für Sie arbeitet](slack-goals.md).

## Verfügbarkeit und Voraussetzungen

- Sie brauchen die Waka-App.
- **Aktivität** und **Ziele** erscheinen nur, wenn Ihre Installation sie eingeschaltet hat.
- Ergebnisse können an Slack gehen, sobald es verbunden ist. Nur ein Admin kann eine Automatisierung in der App an einen Slack-Kanal senden lassen.

## Verwendung

1. Öffnen Sie **Automatisierungen**. Auf dem Smartphone tippen Sie auf Ihr Bild, um alle drei Seiten zu finden. Bei jeder Automatisierung steht, ob sie aktiv ist, wann sie das nächste Mal läuft und wohin ihr Ergebnis geht. **Fehlerhaft** heißt, dass der letzte Lauf fehlgeschlagen ist oder ausfiel. Filtern Sie nach Status, oder wählen Sie **Beendet**, um abgelaufene zu sehen. Sie können auch suchen. Auf dem Smartphone erscheint die Suche ab acht Automatisierungen. **Kalender** zeigt eine Woche mit dem, was lief und was noch läuft.
2. Für eine neue wählen Sie **Neue Automatisierung**. Geben Sie einen Titel ein, sagen Sie, was Waka tun soll, und wählen Sie Tage, Uhrzeit und Ziel des Ergebnisses. **Vorlagen ansehen** bietet Updates für den Morgen wie Shop-Umsatz oder Werbeausgaben, jeweils um 8:30 Uhr. Braucht eines ein Tool, verbinden Sie es gleich dort.
3. Um eine Automatisierung zu ändern, wählen Sie **Mehr** am Ende der Zeile. Am Computer geht auch ein Rechtsklick, auf dem Smartphone halten Sie sie gedrückt. Dort führen Sie sie sofort aus, pausieren sie, ändern Tage, Uhrzeit oder Ziel oder löschen sie. Neue Tage oder eine neue Uhrzeit setzen eine pausierte Automatisierung auch wieder fort.
4. **Wer sie sehen kann** macht Ihre eigene Automatisierung für das ganze Team sichtbar oder nur für Sie. Eine Team-Automatisierung nutzt nur die gemeinsamen Konten des Teams. Eine nur für Sie nutzt Ihre eigenen Konten, deshalb zeigt die App Ihnen vorher, was sie tut.
5. Öffnen Sie **Aktivität**, um Wartendes zu erledigen. Die Schaltfläche eines Eintrags öffnet den Chat, die Automatisierung oder die Seite, auf der Sie antworten. Ist eine Anmeldung abgelaufen, wählen Sie **Neu verbinden** und melden sich wieder an. Ein Dokument können Sie gleich dort freigeben. **Ausblenden** legt einen Eintrag beiseite, **Rückgängig** holt ihn zurück.
6. Öffnen Sie **Ziele**, um zu sehen, wie weit jedes ist und worauf es wartet. Ein Ziel öffnet sich im Browser.

## Grenzen

- In der App legen Sie Automatisierungen an, die täglich, werktags oder einmal pro Woche laufen. Für andere Zeiten sagen Sie es Waka im Chat.
- Automatisierungen, die mit einem Ereignis starten, und das, was Waka von sich aus für das Team tut, gibt es nur in der Web-Konsole.
- Nur wer eine Automatisierung angelegt hat, bestimmt, wer sie sieht. Eine, die in eine Teams-Gruppe schreibt, kann nicht privat werden.
- Eine Team-Automatisierung kann jede Person pausieren. Wieder einschalten kann sie nur, wer sie angelegt hat, oder ein Admin.
- Gehen die Ergebnisse einer Automatisierung einmal an Slack, können sie nicht zurück in die App. Dafür legen Sie eine neue an.
- Das Löschen einer Automatisierung lässt sich nicht rückgängig machen. Ihre bisherigen Läufe bleiben in der Web-Konsole.
- Freigaben erteilen Sie nicht auf der Seite **Aktivität** selbst. Sie führt Sie zur Karte.

## Häufige Irrtümer

- „Ausblenden ist eine Antwort.“ Nein. Die Freigabe, die Frage oder die Automatisierung wartet weiter an ihrem Ort.
- „Beendete Automatisierungen wurden gelöscht.“ Nein. Sie sind von selbst zu Ende gegangen, etwa eine für einen einzigen Tag.
