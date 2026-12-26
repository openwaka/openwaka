---
id: activity
title: Aktivität: was auf Sie wartet und was erledigt ist
summary: Sehen Sie auf einer Seite, welche Freigaben, Fragen zu Zielen und geplanten Automatisierungen auf Sie warten und wie frühere endeten. Öffnen, ausblenden oder entfernen Sie jeden Eintrag.
source: 161b9f78bf19
---

## Überblick

**Aktivität** im Menü der Konsole listet auf, was Sie braucht und was erledigt ist. Die Zahl daneben zählt wartende Einträge, die Sie noch nicht geöffnet haben.

Unter **Wartet auf Sie** stehen:

- Karten zur Freigabe, die Waka Ihnen im Webchat, in Slack, Teams, WhatsApp, Telegram oder iMessage geschickt hat.
- Fragen, die Waka stellt, während es an einem von Ihnen gestarteten Ziel arbeitet.
- Ihre eigenen geplanten Automatisierungen, deren letzter Durchlauf fehlgeschlagen ist, verpasst wurde, blockiert ist oder fragt, ob es weitergehen soll.

**Erledigt** behält sie nach Tagen und zeigt, wie sie endeten: freigegeben, abgelehnt, beantwortet, abgelaufen, zurückgezogen oder ausgeblendet. Dort stehen auch die übrigen Durchläufe Ihrer geplanten Automatisierungen und der Kanal, in den ein Ergebnis ging. Ein Punkt markiert ein neues Ergebnis.

## Verfügbarkeit und Voraussetzungen

Alle Mitglieder haben die Seite. Wenn Sie sie nicht sehen, ist sie in Ihrer Installation nicht eingeschaltet. Sie sehen nur Ihre eigenen Einträge. Admins sehen Ihre nicht.

## Verwendung

1. Öffnen Sie **Aktivität**. Für nur eine Art wählen Sie oben eine App, **Ziele** oder **Automatisierungen**.
2. Wählen Sie einen Eintrag. Eine Freigabe öffnet die Nachricht in Slack oder Teams, Ihre Anfrage im Gruppenchat oder Kanal in Teams oder den zugehörigen Chat. Ein Ziel öffnet seine Seite. Eine Automatisierung öffnet diesen Durchlauf.
3. Erledigen Sie es dort. Der Eintrag wechselt von selbst zu **Erledigt**.
4. Einen wartenden Eintrag legen Sie mit **Ausblenden** beiseite. Einen erledigten nehmen Sie auf einem breiten Bildschirm mit **Entfernen** von der Seite. **Rückgängig** in der Meldung nimmt beides zurück.

## Grenzen

- Auf dieser Seite können Sie nichts freigeben. Nutzen Sie die Schaltflächen der Karte oder antworten Sie im jeweiligen Chat. Siehe [Freigaben](approvals.md).
- Nur Sie sehen Ihre Seite. Auch Admins können sie nicht öffnen.
- Eine Freigabe wartet, bis sie beantwortet, zurückgezogen oder ungültig ist. Eine Teams-Karte, ein [Schritt einer geplanten Automatisierung](automation-approvals.md) und die Vorschau für einen externen Slack-Kanal laufen nach 24 Stunden ab.
- Ein Durchlauf wartet 7 Tage oder bis die Automatisierung erneut läuft. Danach steht er unter **Erledigt**. Ein Durchlauf, der nur einen Teil erledigt hat, steht sofort dort.
- **Erledigt** reicht 12 Monate zurück. Freigaben und Fragen aus der Zeit, bevor die Seite sie behielt, fehlen.
- Von einer Freigabe behält die Seite die erste Zeile der Karte und ihren Ort. Den Text eines Ergebnisses zeigt sie nie.
- Ihre Einträge werden gelöscht, wenn Sie das Team verlassen. Die aus Slack werden auch mit [den übrigen Slack-Daten](channel-slack.md) gelöscht, nachdem das Team Slack getrennt hat.
- In WhatsApp, Telegram und iMessage öffnet ein Eintrag den Chat, nicht die genaue Nachricht.

## Häufige Irrtümer

- Eine Freigabe auszublenden lehnt sie nicht ab, und eine Frage auszublenden beantwortet sie nicht. Die Karte oder das Ziel wartet weiter auf Sie.
- Das Ausblenden ändert die Automatisierung nicht. Schlägt der nächste Durchlauf fehl, erscheint sie wieder.
- Aktivität ist kein Posteingang. Kanalnachrichten und Erwähnungen werden dort nicht gesammelt.
