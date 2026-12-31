---
id: activity
title: Aktivität: was auf Sie wartet und was erledigt ist
summary: Sehen Sie auf einer Seite, welche Freigaben, Fragen zu Zielen und geplanten Automatisierungen auf Sie warten und wie frühere endeten. Öffnen, ausblenden oder entfernen Sie jeden Eintrag.
---

## Überblick

**Aktivität** im Menü der Konsole zeigt auf einer Seite, was Sie braucht, welche Dokument-Zugriffsanfragen Sie gesendet haben und was erledigt ist. Die Zahl daneben zählt ungelesene wartende Einträge sowie offene Dokument-Zugriffsanfragen, die auf Ihre Entscheidung warten.

Unter **Wartet auf Sie** stehen:

- Karten zur Freigabe, die Setall Ihnen im Webchat, in Slack, Teams, WhatsApp, Telegram, iMessage oder per [E-Mail](channel-email.md) geschickt hat.
- Fragen, die Setall stellt, während es an einem von Ihnen gestarteten Ziel arbeitet.
- Ihre eigenen geplanten Automatisierungen, deren letzter Durchlauf fehlgeschlagen ist, verpasst wurde, blockiert ist oder fragt, ob es weitergehen soll.
- Dokument-Zugriffsanfragen von Teammitgliedern für eingeschränkte Dokumente, die Sie erstellt haben (oder deren Ersteller das Team verlassen hat, wenn Sie Admin sind). Sie können dort direkt **Ansehen erlauben** oder **Nicht erlauben** wählen. Nur wer Zugriff erhält, wird benachrichtigt.

**Von Ihnen gesendet** erscheint, wenn Sie in den letzten 14 Tagen Zugriff auf ein Dokument angefragt haben. Sobald Sie Zugriff haben, erscheint der Titel des Dokuments; andernfalls bleibt der Eintrag als gesendet stehen, ohne zu bestätigen, ob das Dokument existiert oder abgelehnt wurde.

**Erledigt** behält abgeschlossene Einträge nach Tagen und zeigt, wie sie endeten: freigegeben, abgelehnt, beantwortet, abgelaufen, zurückgezogen, ausgeblendet sowie erlaubt, nicht geteilt oder beendet bei Dokumentanfragen. Dort stehen auch die übrigen Durchläufe Ihrer geplanten Automatisierungen und der Kanal, in den ein Ergebnis ging. Ein blauer Punkt markiert ein neues Ergebnis, ein gelber etwas, das auf Sie wartet, und ein roter einen fehlgeschlagenen Durchlauf.

## Verfügbarkeit und Voraussetzungen

Alle Mitglieder haben die Seite. Wenn Sie sie nicht sehen, ist sie in Ihrer Installation nicht eingeschaltet. Sie sehen nur Ihre eigenen Einträge. Admins sehen Ihre nicht.

## Verwendung

1. Öffnen Sie **Aktivität**. Um nur eine Art zu sehen, wählen Sie oben eine App, **Ziele**, **Automatisierungen** oder **Anfragen**.
2. Wählen Sie einen Eintrag. Eine Freigabe öffnet die Nachricht in Slack oder Teams, Ihre Anfrage im Gruppenchat oder Kanal in Teams oder den zugehörigen Chat. Eine Freigabe aus einer E-Mail öffnet eine Seite mit **Freigeben** und **Ablehnen**. Ein Ziel öffnet seine Seite. Eine Automatisierung öffnet diesen Durchlauf. Bei einer erhaltenen Dokumentanfrage können Sie direkt in der Zeile **Ansehen erlauben** oder **Nicht erlauben** wählen oder den Dokument-Link öffnen.
3. Erledigen Sie es dort. Der Eintrag wechselt von selbst zu **Erledigt**.
4. Einen wartenden Eintrag legen Sie mit **Ausblenden** beiseite. Einen erledigten nehmen Sie auf einem breiten Bildschirm mit **Entfernen** von der Seite. Die Zeile bleibt mit **Rückgängig** an ihrem Platz, bis Sie die Liste verlassen, auf einem Touchscreen einige Sekunden lang.

## Grenzen

- Freigabekarten können auf dieser Seite nicht freigegeben werden; nutzen Sie die Schaltflächen der Karte oder antworten Sie im jeweiligen Chat. Siehe [Freigaben](approvals.md). Erhaltene Dokument-Zugriffsanfragen können direkt auf dieser Seite entschieden werden.
- Anfragen bleiben 14 Tage erhalten, laufen danach ab und verschwinden aus der Liste. Unter **Von Ihnen gesendet** wird nie bestätigt, ob ein Dokument existiert oder abgelehnt wurde.
- Nur Sie sehen Ihre Seite. Auch Admins können sie nicht öffnen.
- Eine Freigabe wartet, bis sie beantwortet, zurückgezogen oder ungültig ist. Eine Teams-Karte, ein [Schritt einer geplanten Automatisierung](automation-approvals.md), eine Anfrage per E-Mail und die Vorschau für einen externen Slack-Kanal laufen nach 24 Stunden ab.
- Ein Durchlauf wartet 7 Tage oder bis die Automatisierung erneut läuft. Danach steht er unter **Erledigt**. Ein Durchlauf, der nur einen Teil erledigt hat, steht sofort dort.
- **Erledigt** reicht 12 Monate zurück. Freigaben und Fragen aus der Zeit, bevor die Seite sie behielt, fehlen.
- Von einer Freigabe behält die Seite die erste Zeile der Karte und ihren Ort. Den Text eines Ergebnisses zeigt sie nie.
- Ihre Einträge werden gelöscht, wenn Sie das Team verlassen. Die aus Slack werden auch mit [den übrigen Slack-Daten](channel-slack.md) gelöscht, nachdem das Team Slack getrennt hat.
- In WhatsApp, Telegram und iMessage öffnet ein Eintrag den Chat, nicht die genaue Nachricht.

## Häufige Irrtümer

- Eine Freigabe auszublenden lehnt sie nicht ab, und eine Frage auszublenden beantwortet sie nicht. Die Karte oder das Ziel wartet weiter auf Sie.
- Das Ausblenden ändert die Automatisierung nicht. Schlägt der nächste Durchlauf fehl, erscheint sie wieder.
- Aktivität ist kein Posteingang. Kanalnachrichten und Erwähnungen werden dort nicht gesammelt.
