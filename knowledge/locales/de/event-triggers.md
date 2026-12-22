---
id: event-triggers
title: Auf Webhooks, Slack-Nachrichten und verbundene Apps reagieren
summary: Waka oder ein kleines Skript reagiert auf Bestellungen, E-Mails, Dateikommentare oder Slack-Nachrichten. Prüfen Sie die Vorschau, wählen Sie das Ziel und beheben Sie Fehler.
source: e53d0295f411
---

## Überblick

Waka kann reagieren, sobald eine App ein Update sendet, jemand in Slack schreibt oder in einer verbundenen App etwas Neues erscheint. Die Quelle bestimmt, wo Waka auf Ereignisse achtet. Die Aktion legt fest, was dann passiert. So kann Waka etwa Bestellungen markieren, bei denen ein Anruf nötig ist.

Diese verbundenen Apps können eine Aktion auslösen:

- **Gmail**: neue E-Mails oder nur solche, die zu einer Gmail-Suche passen.
- **Google Drive**: Kommentare, Antworten und Änderungen in allen Dateien oder in einer, die Sie nennen.
- **Linear**: Aktualisierungen von Issues oder nur die eines Teams.
- **GitHub**: Ihre Benachrichtigungen oder nur die eines Repositorys.

Das Ergebnis erhält nur der Ersteller, im privaten Webchat oder in seiner eigenen Slack-Direktnachricht.

Für jede Aktion gibt es zwei Arten:

- **Agent**: Waka liest jedes Ereignis und entscheidet, was zu sagen ist. Das passt, wenn eine Einschätzung nötig ist, etwa bei verärgerten Kunden. Jedes Ereignis verbraucht Guthaben wie eine normale Anfrage.
- **Skript**: Ein kleines Python-Programm prüft jedes Ereignis. Sie erhalten den Text, den es ausgibt. Das passt bei häufigen Ereignissen mit festen Regeln, etwa Bestellungen über 500 US-Dollar. Waka kann das Skript für Sie schreiben. Dabei läuft kein KI-Modell, deshalb wird kein Guthaben verbraucht.

## Verfügbarkeit und Voraussetzungen

Nutzen Sie einen internen Chat, in dem Sie angemeldet oder mit Ihrem Konto verknüpft sind. Verbinden Sie Slack und laden Sie Waka in den Kanal ein. Für andere Apps [verbinden Sie zuerst das Konto](connected-accounts.md). Richten Sie Aktionen für Slack und für Ihre privaten Konten im privaten Chat ein. Nur Sie können diese Aktionen sehen und verwalten. Das gilt auch gegenüber Admins. Aktionen für Webhooks und Teamkonten sieht das ganze Team, einschließlich der Skripte und der letzten Fehler. Ersteller und Admins können sie verwalten. Was ein Skript zuletzt gesendet hat, sieht nur der Ersteller.

## Verwendung

1. Bitten Sie Waka etwa „Melde neue Bestellungen mit mehr als einer Woche Lieferzeit“, „Achte in #vertrieb auf Angebotsanfragen“ oder „Sag mir in Slack Bescheid, wenn mich jemand in einem Kommentar zur Preisliste erwähnt“. Für ein Skript sagen Sie zum Beispiel „Schreib ein Skript, das mir Bestellungen über 500 US-Dollar meldet und den Rest ignoriert“. Prüfen Sie die Quelle und die Anweisung vor der Freigabe. Waka testet ein Skript vorher, und die Freigabe zeigt es vollständig. Ist es für Ihre Chat-App zu lang, bittet Waka Sie, im Webchat weiterzumachen.
2. Öffnen Sie bei einem Webhook den Einrichtungslink im privaten Webchat. Melden Sie sich an und wählen Sie **Zugangsdaten anzeigen**. Kopieren Sie die Angaben in die sendende App. Kann sie Updates nicht signieren, bitten Sie beim Einrichten um eine Adresse mit gemeinsamem Token. Halten Sie die gesamte Adresse geheim.
3. Testen Sie die Aktion mit einer Beispielbestellung. Die Vorschau zeigt den Antwortentwurf oder das Ergebnis des Skripts, ohne etwas zu senden, auf das Internet zuzugreifen oder in anderen Apps etwas zu ändern. Ein echter Test erfordert Ihre Freigabe.
4. Wählen Sie unter **Geplante Aufgaben** den Bereich **Ereignisaktionen**. **Neue Aktion** erstellt dort eine Webhook-Aktion. Unter **Skript testen** probieren Sie mit **Vorschau ausführen** Ihr eigenes Skript an einem Beispiel aus. Wählen Sie **Slack-DM** oder **Web-Chat** für die Ergebnisse. Öffnen Sie eine Zeile, um das Skript zu lesen, den letzten Lauf zu prüfen oder die Aktion zu pausieren, fortzusetzen oder zu löschen. **Neuer Einrichtungslink** ersetzt den alten Link. Jeder Link gilt einmal innerhalb von 30 Minuten.
5. Schlägt ein Skript fehl, fragen Sie Waka „Warum kommt meine Bestellmeldung nicht mehr? Behebe den Fehler und teste mit einer Beispielbestellung“. Geben Sie das korrigierte Skript frei und setzen Sie die Aktion dann fort.

## Grenzen

Waka prüft verbundene Apps etwa einmal pro Minute und meldet nur, was nach dem Erstellen der Aktion neu ist, höchstens 20 Einträge pro Prüfung. Was während einer Pause geschieht, wird nicht gemeldet. Google Drive meldet manche Kommentare spät oder gar nicht. Nennen Sie daher die Datei, wenn Kommentare wichtig sind.

Wählen Sie in Slack einen oder alle geeigneten Kanäle mit Lesezugriff. Waka überspringt Bots, Direktnachrichten, unternehmensübergreifende Kanäle, Kanäle mit Gästen und solche, die sich nicht verifizieren lassen. Jede Quelle akzeptiert bis zu 240 Updates pro Minute. Pro Team dürfen bis zu 240 Läufe warten oder laufen, darunter höchstens 10 Skriptläufe gleichzeitig und 30 Skriptstarts pro Minute.

Ein Skript darf pro Ereignis bis zu 10 Minuten laufen. Manche Installationen beenden es früher. Es läuft für sich in einer abgeschotteten Umgebung, ohne Ihre Dateien, verbundenen Konten oder Erinnerungen. Echte Läufe können auf das Internet zugreifen, Vorschauen laufen ohne Internetzugang. Schreiben Sie keine Passwörter in ein Skript. Ein Skript darf bis zu 16.000 Zeichen lang sein und pro Ereignis bis zu 8.000 Zeichen senden. Gibt es nichts aus, wird nichts gesendet.

Nach drei Fehlern in Folge pausiert Waka die Aktion. Überschreitet ein Skript die Zeit, zählt das als Fehler; ein vorübergehender Systemausfall pausiert eine funktionierende Aktion hingegen nicht. Beheben Sie den Fehler vor dem Fortsetzen. Läuft die Anmeldung eines verbundenen Kontos ab, verbinden Sie es erneut, und die Aktion läuft weiter. Für Ergebnisse in Slack muss Ihr Slack-Konto dieselbe E-Mail-Adresse haben wie Ihr Waka-Konto.

## Häufige Irrtümer

Beim Löschen entfällt auch der Verlauf dieser Aktion. Andere Aktionen derselben Quelle laufen weiter. Wird ein Konto getrennt, werden seine Aktionen gelöscht. Mit einem neuen Link lassen sich dieselben Zugangsdaten erneut anzeigen. Die in Ihrer App gespeicherten Daten bleiben gültig.

Ein Skript hält sich genau an seine Regeln. Es kann keinen Tonfall einschätzen und keine Tools von Waka nutzen. Wählen Sie dafür **Agent**. Um die Art zu wechseln, erstellen Sie eine neue Aktion und löschen die alte.
