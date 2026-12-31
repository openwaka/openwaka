---
id: slack-channel-management
title: Slack-Kanäle verwalten und Verfügbarkeit prüfen
summary: Kanäle erstellen oder archivieren, Themen ändern, Personen einladen oder entfernen, Setall beitreten oder austreten lassen und den Slack-Status von Kollegen prüfen.
---

## Überblick

Gewünschte Kanaländerungen führt Setall direkt aus. Es [fragt zuerst](approval-modes.md), wenn sie mindestens 10 Personen hinzufügen oder entfernen, über Ihren Auftrag hinausgehen oder sich möglicherweise nicht rückgängig machen lassen. Die Verfügbarkeit von Kollegen können Sie ohne Freigabe prüfen.

Beim Erstellen fügt Setall Sie und alle genannten Personen hinzu. Der Kanal ist öffentlich, sofern Sie keinen privaten verlangen.

## Verfügbarkeit und Voraussetzungen

- Fragen Sie in Ihrer Einzel-Direktnachricht mit Setall oder in einem Kanal oder Gruppenchat, in dem nur Ihr Team ist.
- Team-Admins können Setall auch im Web-Chat, im verifizierten internen Teams-Chat oder im verknüpften WhatsApp, Telegram oder iMessage bitten, einem öffentlichen Kanal beizutreten. Dafür müssen sie kein Slack-Mitglied sein. Alle anderen Anfragen auf dieser Seite sind nur in Slack möglich.
- In Slack müssen Sie Vollmitglied des Workspaces sein. Gäste und Personen aus anderen Unternehmen können dies nicht nutzen.
- Um einen Kanal zu erstellen, müssen Sie außerdem Admin oder Inhaber des Slack-Workspaces sein. Die Admin-Rolle in Setall reicht nicht aus. Andere Vollmitglieder können Setall weiterhin bitten, Personen einzuladen oder einem öffentlichen Kanal beizutreten.
- Sie müssen im Kanal sein, um das Thema zu ändern, Personen zu entfernen, den Kanal zu archivieren oder Setall austreten zu lassen. Zum Entfernen oder Archivieren müssen Sie außerdem den Kanal erstellt haben oder Admin oder Inhaber des Slack-Workspaces sein.
- Teams, die Slack vor dieser Funktion verbunden haben, brauchen einen Admin, der Slack unter „Chat-Apps“ einmal neu verbindet. Bis dahin meldet Setall die fehlende Berechtigung, alles andere funktioniert weiter.
- Wenn Ihr Slack-Workspace einschränkt, wer Kanäle erstellen darf, kann auch Setall abgelehnt werden. Ein Admin des Slack-Workspaces kann das ändern.

## Verwendung

1. Erstellen: „Erstelle einen Kanal namens launch-plan und lade Anna und Ben ein.“ Für einen privaten Kanal sagen Sie „privat“.
2. Einladen: „Füge Clara zu #launch-plan hinzu.“ Ist Setall noch nicht in dem öffentlichen Kanal, tritt Setall zuerst bei.
3. Beitreten: „Tritt #vertrieb bei.“ Bei öffentlichen Kanälen ersetzt das /invite @Setall. Außerhalb von Slack sagen Sie „Tritt unserem Slack-Kanal #vertrieb bei.“
4. „Ändere das Thema von #vertrieb in Vertragsverlängerungen im Juni.“ Das Thema darf bis zu 250 Zeichen lang sein.
5. „Entferne Clara aus #vertrieb.“ Clara bleibt im Workspace. Um Setall selbst zu entfernen, sagen Sie „Verlasse #vertrieb“. Setall antwortet dort dann nicht mehr.
6. „Archiviere #launch-plan.“ Niemand kann dort posten, bis ein Slack-Admin den Kanal wiederherstellt. Bei 4 bis 6 tritt Setall öffentlichen Kanälen bei Bedarf zuerst bei. Erscheint eine Karte, prüfen Sie Kanal und Änderungen und geben Sie die Aktion frei oder lehnen Sie sie ab.
7. „Ist @Anna gerade da?“ Setall zeigt an, ob ein Vollmitglied aktiv oder abwesend ist, die Ortszeit, den aktuellen Status und ob die Person in einem Huddle ist. Aktivität garantiert keine schnelle Antwort.

Bei gleichen Namen fragt Setall nach, wen Sie meinen. Eine @Erwähnung ist eindeutig.

## Grenzen

- Sie können bis zu 20 Vollmitglieder des Workspaces auf einmal einladen oder entfernen. Gäste, Bots und Personen aus anderen Unternehmen sind ausgeschlossen.
- Um einen privaten Kanal zu verwalten, müssen Sie und Setall darin sein. Fragen Sie dort oder in einer Einzel-Direktnachricht an Setall. Neue Mitglieder können frühere Nachrichten lesen.
- Einem privaten Kanal kann Setall nicht selbst beitreten. Jemand aus dem Kanal muss /invite @Setall verwenden.
- Mit anderen Unternehmen geteilte Kanäle und Gruppenchats können Sie nicht als Kanäle verwalten. Admins können Setall trotzdem über einen anderen Chat oder unter „Chat-Apps“ zu einem öffentlichen geteilten Kanal hinzufügen. Die Karte weist dann darauf hin, dass Personen außerhalb des Teams Setalls Beiträge sehen.
- Admins können [Slack-Einstellungen](change-settings-in-chat.md) in jedem verifizierten internen Chat verwalten, auch in Gruppen-DMs. Gruppen sehen öffentliche Kanäle, den aktuellen Kanal und die Anzahl ausgelassener privater Kanäle. Nennen Sie einen anderen privaten Kanal, sehen alle im Chat seinen Namen auf der Karte.
- Setall kann den allgemeinen Kanal nicht archivieren und keine Kanäle umbenennen oder löschen.
- Automatisierungen können weder Kanäle verwalten noch die Verfügbarkeit prüfen.
- Kanalnamen haben keine Leerzeichen und höchstens 80 Zeichen.

## Häufige Irrtümer

- Eine Freigabe erstellt den Kanal genau einmal. Bestätigt Slack das Ergebnis nicht, sehen Sie erst in Slack nach, bevor Sie erneut fragen.
- Setall meldet, wer hinzugefügt oder entfernt wurde, wer schon im Kanal oder außerhalb war und welche Aktionen scheiterten oder unbestätigt blieben.
