---
id: resume-runs
title: Eine angehaltene Automatisierung fortsetzen
summary: Setzen Sie eine Automatisierung nach Zeitplan fort, die mittendrin angehalten hat, auf der Seite des Durchlaufs oder mit einer Antwort in Slack. Wer das kann und wie lange.
source: f79fd3f2b2a9
---

## Überblick

Eine [Automatisierung nach Zeitplan](scheduled-tasks.md) kann anhalten, bevor sie fertig ist, etwa weil ein Schritt Ihre Freigabe braucht, eine Datei fehlt oder der Durchlauf sein Limit erreicht hat. Sie können diesen Durchlauf dann fortsetzen. Waka weiß, welche Schritte erledigt sind, und wiederholt sie nicht.

## Verfügbarkeit und Voraussetzungen

Sie müssen die Automatisierung erstellt haben. Andere Mitglieder können Ihren Durchlauf nicht fortsetzen, auch Admins nicht. Sie haben dafür 7 Tage Zeit, nachdem der Durchlauf angehalten hat.

## Verwendung

1. Antworten Sie in Slack im Thread der Nachricht, die den Stopp meldet. Schreiben Sie „Weitermachen“, ergänzen Sie, was gefehlt hat, oder senden Sie die Datei. Sie müssen @Waka nicht erwähnen, auch nicht in einem Kanal.
2. Läuft die Automatisierung in einem anderen Chat, öffnen Sie den Durchlauf über den Link in der Nachricht und wählen Sie **Fortsetzen**. Schreiben Sie dann Ihre Nachricht im Web-Chat.
3. Geben Sie die Schritte frei, die das brauchen. Die Anfragen erscheinen wie gewohnt.

## Grenzen

- In einem Slack-Kanal liest Waka nur die Namen der Schritte und ob sie geklappt haben, weil andere mitlesen können. Waka fragt Sie vielleicht nach Einzelheiten. In einer Direktnachricht kennt Waka den ganzen Hintergrund.
- Kann Waka nicht erkennen, ob ein Schritt geklappt hat, prüft es das oder fragt Sie, bevor es ihn wiederholt.
- In Slack zählt nur eine Antwort in diesem Thread. Eine neue Nachricht außerhalb beginnt eine neue Anfrage.
- Haben mehrere Ihrer Automatisierungen im selben Thread angehalten, gilt Ihre Antwort für die letzte. Nennen Sie den Namen der Automatisierung, wenn Sie eine andere meinen.
- Hat jemand den Thread mit `!mute` stummgeschaltet, erwähnen Sie @Waka in Ihrer Antwort.
- Hat das Team keine Credits mehr, laden Sie zuerst Guthaben auf oder wenden Sie sich an einen Admin.
- Konnte Waka ein Ergebnis nicht zustellen, nutzen Sie den Link in der Nachricht.
- Ihre Nachrichten verbrauchen Credits wie jede andere Anfrage.

## Häufige Irrtümer

Beim Fortsetzen läuft nicht die ganze Automatisierung neu, und der Zeitplan bleibt gleich. Wenn Sie im Thread einem Kollegen schreiben, versteht Waka das nicht als Bitte, die Automatisierung fortzusetzen.
