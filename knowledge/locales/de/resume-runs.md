---
id: resume-runs
title: Eine angehaltene Automatisierung fortsetzen
summary: Setzen Sie eine Automatisierung nach Zeitplan fort, die mittendrin angehalten hat, auf der Seite des Durchlaufs oder mit einer Antwort in Ihrer Chat-App. Wer das kann und wie lange.
---

## Überblick

Eine [Automatisierung nach Zeitplan](scheduled-tasks.md) kann anhalten, bevor sie fertig ist, etwa weil ein Schritt nicht freigegeben wurde, eine Datei fehlt oder der Durchlauf sein Limit erreicht hat. Sie können diesen Durchlauf dann fortsetzen. Setall weiß, welche Schritte erledigt sind, und wiederholt sie nicht.

## Verfügbarkeit und Voraussetzungen

Sie müssen die Automatisierung erstellt haben. Andere Mitglieder können Ihren Durchlauf nicht fortsetzen, auch Admins nicht. Sie haben dafür 7 Tage Zeit, nachdem der Durchlauf angehalten hat.

## Verwendung

1. Antworten Sie auf die Nachricht, die den Stopp meldet. Schreiben Sie „Weitermachen“, ergänzen Sie, was gefehlt hat, oder senden Sie die Datei.
   - **Slack**: Antworten Sie im Thread dieser Nachricht. Sie müssen @Setall nicht erwähnen, auch nicht in einem Kanal.
   - **Telegram, WhatsApp, iMessage oder Einzelchat in Teams**: Schreiben Sie im selben Chat. Sie müssen die Nachricht nicht zitieren.
   - **Gruppenchat oder Kanal in Teams**: Antworten Sie auf diese Nachricht und erwähnen Sie @Setall.
2. Läuft die Automatisierung im Web-Chat oder möchten Sie dort weitermachen, öffnen Sie den Durchlauf über den Link in der Nachricht und wählen Sie **Fortsetzen**. Schreiben Sie dann Ihre Nachricht im Web-Chat.
3. Geben Sie die Schritte frei, die das brauchen. Die Anfragen erscheinen wie gewohnt.

## Grenzen

- In einem Slack-Kanal, einem Teams-Kanal oder einem Gruppenchat liest Setall nur die Namen der Schritte und ob sie geklappt haben, weil andere mitlesen können. Setall fragt Sie vielleicht nach Einzelheiten. In einem Einzelchat kennt Setall den ganzen Hintergrund.
- Kann Setall nicht erkennen, ob ein Schritt geklappt hat, prüft es das oder fragt Sie, bevor es ihn wiederholt.
- Es zählt Ihre erste Nachricht nach der Meldung. In Slack und in Teams-Kanälen zählt nur eine Antwort in diesem Thread. Eine neue Nachricht außerhalb beginnt eine neue Anfrage.
- Wartet Setall im Chat auf Ihre Freigabe oder Antwort, erledigen Sie das zuerst. Antworten Sie danach, um fortzusetzen.
- In WhatsApp kommt die Meldung manchmal erst an, nachdem Sie Setall wieder geschrieben haben. Antworten Sie dann noch einmal, wenn Sie sie gelesen haben.
- Haben mehrere Ihrer Automatisierungen im selben Chat angehalten, gilt Ihre Antwort für die letzte. Nennen Sie den Namen der Automatisierung, wenn Sie eine andere meinen.
- Hat jemand einen Slack-Thread mit `!mute` stummgeschaltet, erwähnen Sie @Setall in Ihrer Antwort.
- Hat das Team keine Credits mehr, laden Sie zuerst Guthaben auf oder wenden Sie sich an einen Admin. Danach geht die Automatisierung nicht von selbst weiter, anders als eine [Anfrage im Chat](top-ups.md).
- Konnte Setall ein Ergebnis nicht zustellen, nutzen Sie den Link in der Nachricht.
- Ihre Nachrichten verbrauchen Credits wie jede andere Anfrage.

## Häufige Irrtümer

Beim Fortsetzen läuft nicht die ganze Automatisierung neu, und der Zeitplan bleibt gleich. Wenn Sie im Chat einem Kollegen schreiben, versteht Setall das nicht als Bitte, die Automatisierung fortzusetzen.
