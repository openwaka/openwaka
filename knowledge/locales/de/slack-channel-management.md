---
id: slack-channel-management
title: Slack-Kanäle erstellen und Personen einladen
summary: Bitten Sie Waka in Slack, einen öffentlichen oder privaten Kanal zu erstellen, Kollegen einzuladen oder selbst einem öffentlichen Kanal beizutreten. Admins können das auch in anderen Chats.
source: 8794f237a6ef
---

## Überblick

In Slack kann Waka einen Kanal erstellen, Kollegen in einen Kanal einladen oder einem öffentlichen Kanal beitreten. Waka bittet jedes Mal zuerst um Ihre Freigabe.

Beim Erstellen fügt Waka Sie und alle genannten Personen hinzu. Der Kanal ist öffentlich, sofern Sie keinen privaten verlangen.

## Verfügbarkeit und Voraussetzungen

- Fragen Sie in Ihrer Einzel-Direktnachricht mit Waka oder in einem Kanal oder Gruppenchat, in dem nur Ihr Team ist.
- Team-Admins können Waka auch im Web-Chat, im verifizierten internen Teams-Chat oder im verknüpften WhatsApp, Telegram oder iMessage bitten, einem öffentlichen Kanal beizutreten. Dafür müssen sie kein Slack-Mitglied sein. Kanäle erstellen und Personen einladen geht nur in Slack.
- In Slack müssen Sie Vollmitglied des Workspaces sein. Gäste und Personen aus anderen Unternehmen können dies nicht nutzen.
- Um einen Kanal zu erstellen, müssen Sie außerdem Admin oder Inhaber des Slack-Workspaces sein. Die Admin-Rolle in Waka reicht nicht aus. Andere Vollmitglieder können Waka weiterhin bitten, Personen einzuladen oder einem öffentlichen Kanal beizutreten.
- Teams, die Slack vor dieser Funktion verbunden haben, brauchen einen Admin, der Slack unter „Chat-Apps“ einmal neu verbindet. Bis dahin meldet Waka die fehlende Berechtigung, alles andere funktioniert weiter.
- Wenn Ihr Slack-Workspace einschränkt, wer Kanäle erstellen darf, kann auch Waka abgelehnt werden. Ein Admin des Slack-Workspaces kann das ändern.

## Verwendung

1. Erstellen: „Erstelle einen Kanal namens launch-plan und lade Anna und Ben ein.“ Für einen privaten Kanal sagen Sie „privat“.
2. Einladen: „Füge Clara zu #launch-plan hinzu.“ Ist Waka noch nicht in dem öffentlichen Kanal, tritt Waka zuerst bei.
3. Beitreten: „Tritt #vertrieb bei.“ Bei öffentlichen Kanälen ersetzt das /invite @Waka. Außerhalb von Slack sagen Sie „Tritt unserem Slack-Kanal #vertrieb bei.“
4. Prüfen Sie auf der Karte den Kanalnamen, ob der Kanal öffentlich oder privat ist, und die Personen. Wählen Sie dann Freigeben oder Ablehnen.

Bei gleichen Namen fragt Waka nach, wen Sie meinen. Eine @Erwähnung ist eindeutig.

## Grenzen

- Waka lädt nur Vollmitglieder Ihres Slack-Workspaces ein, höchstens 20 auf einmal. Gäste, Bots und Personen aus anderen Unternehmen lädt Waka nicht ein.
- Für Einladungen in einen privaten Kanal müssen Sie und Waka darin sein. Fragen Sie in diesem Kanal oder in Ihrer Einzel-Direktnachricht mit Waka. Neue Mitglieder können frühere Nachrichten lesen.
- Einem privaten Kanal kann Waka nicht selbst beitreten. Jemand aus dem Kanal muss /invite @Waka verwenden.
- In Kanälen, die mit anderen Unternehmen geteilt sind, und in Gruppenchats funktioniert es nicht. Admins können Waka trotzdem über einen anderen Chat oder unter „Chat-Apps“ zu einem öffentlichen geteilten Kanal hinzufügen. Die Karte weist dann darauf hin, dass Personen außerhalb des Teams Wakas Beiträge sehen.
- Admins können [Slack-Einstellungen](change-settings-in-chat.md) in jedem verifizierten internen Chat verwalten, auch in Gruppen-DMs. Gruppen sehen öffentliche Kanäle, den aktuellen Kanal und die Anzahl ausgelassener privater Kanäle. Nennen Sie einen anderen privaten Kanal, sehen alle im Chat seinen Namen auf der Karte.
- Waka kann Kanäle nicht umbenennen, archivieren oder löschen und keine Personen entfernen.
- Geplante Aufgaben können keine Kanäle erstellen, niemanden einladen und keinem Kanal beitreten.
- Kanalnamen haben keine Leerzeichen und höchstens 80 Zeichen.

## Häufige Irrtümer

- Eine Freigabe erstellt den Kanal genau einmal. Bestätigt Slack das Ergebnis nicht, sehen Sie erst in Slack nach, bevor Sie erneut fragen.
- Konnte jemand nicht hinzugefügt werden, nennt Waka die Person. Die anderen sind trotzdem im Kanal.
